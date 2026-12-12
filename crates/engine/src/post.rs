//! Work done after a match ends: make the recording seekable, cut the
//! automatic clips, and apply retention. Runs off the polling thread.

use crate::naming::{clips_dir, matches_dir, path_string, slug, thumbs_dir};
use library::{plan_clips, AutoClipRules, Ffmpeg, Library, NewClip};
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct PostJob {
    pub match_id: i64,
    pub started_at: i64,
    /// Base file name shared by the match's recording, thumbnail and clips.
    pub stem: String,
    /// The fragmented file the recorder wrote; `None` if nothing was recorded.
    pub raw_path: Option<PathBuf>,
    pub duration: f64,
    pub base_dir: PathBuf,
    pub rules: AutoClipRules,
    pub retention: library::retention::Policy,
    pub now_unix: i64,
    /// Set when the recorder reported a problem closing the file.
    pub stop_error: Option<String>,
    /// Where `raw_path` starts in the match: 0, or for a game rejoined after
    /// it closed, the length already recorded. A later part is joined onto
    /// the match's recording, and only its own moments are clipped.
    pub part_start: f64,
    /// What the recorder had to say about the recording, for the log.
    pub recorder_note: Option<String>,
    /// Move the sound this many ms earlier when finalizing (settings).
    pub audio_shift_ms: f64,
}

#[derive(Debug, Default, PartialEq)]
pub struct PostReport {
    pub recording: Option<PathBuf>,
    pub clips: Vec<PathBuf>,
    pub recordings_deleted: usize,
    /// Non-fatal problems, in plain words.
    pub warnings: Vec<String>,
    /// Keep the source pending until a subsequent retry can finish these cuts.
    pub failed_cuts: usize,
    /// Other things worth logging.
    pub notes: Vec<String>,
}

impl PostJob {
    pub fn run(&self, lib: &mut Library, ffmpeg: &Ffmpeg) -> library::Result<PostReport> {
        let mut report = PostReport::default();
        report.notes.extend(self.recorder_note.clone());
        if let Some(e) = &self.stop_error {
            report.warnings.push(format!("the recorder reported a problem closing the file: {e}"));
        }

        if let Some(raw) = self.raw_path.as_ref().filter(|p| p.is_file()) {
            // 1. Fragmented -> normal MP4 so players can seek instantly.
            let final_path = matches_dir(&self.base_dir).join(format!("{}.mp4", self.stem));
            let earlier = if self.part_start > 0.0 {
                lib.get_match(self.match_id)?.recording_path.map(PathBuf::from).filter(|p| p.is_file())
            } else {
                None
            };
            let mut discard = Vec::new();
            let recording = if let Some(first) = earlier {
                // Rejoined match: the earlier part, then this one.
                let joined = matches_dir(&self.base_dir).join(format!("{}.joined.mp4", self.stem));
                // The earlier part already had its sound moved; this part too.
                let part = matches_dir(&self.base_dir).join(format!("{}.part.mp4", self.stem));
                let second: &std::path::Path = if self.audio_shift_ms.abs() >= 0.5 && ffmpeg.remux_synced(raw, &part, self.audio_shift_ms).is_ok() { &part } else { raw };
                let joined_ok = ffmpeg.concat(&[&first, second], &joined);
                let _ = std::fs::remove_file(&part);
                match joined_ok {
                    Ok(()) => {
                        // Publish the joined file before disposing of either input.
                        std::fs::rename(&joined, &final_path)?;
                        if first != final_path { discard.push(first); }
                        discard.push(raw.clone());
                        final_path
                    }
                    Err(e) => {
                        let _ = std::fs::remove_file(&joined);
                        report.warnings.push(format!("could not join the parts of the rejoined match ({e}); the later part is kept as {}", raw.display()));
                        first
                    }
                }
            } else {
                match ffmpeg.remux_synced(raw, &final_path, self.audio_shift_ms) {
                    Ok(()) => {
                        discard.push(raw.clone());
                        lib.set_audio_shift(self.match_id, self.audio_shift_ms)?;
                        final_path
                    }
                    Err(e) => {
                        let _ = std::fs::remove_file(&final_path);
                        report.warnings.push(format!("could not finalize the recording, keeping the raw file: {e}"));
                        raw.clone()
                    }
                }
            };
            let bytes = std::fs::metadata(&recording)?.len();
            if bytes == 0 { return Err(std::io::Error::other("Empty recording").into()); }
            lib.set_recording(self.match_id, Some(&path_string(&recording)), bytes)?;
            for input in discard { let _ = std::fs::remove_file(input); }

            // 2. Full-resolution picture for the player (mid-game frame).
            let thumbs = thumbs_dir(&self.base_dir);
            std::fs::create_dir_all(&thumbs)?;
            let thumb = thumbs.join(format!("{}.jpg", self.stem));
            match ffmpeg.poster(&recording, poster_time(self.duration), &thumb) {
                Ok(()) => lib.set_match_thumbnail(self.match_id, &path_string(&thumb))?,
                Err(e) => report.warnings.push(format!("no thumbnail: {e}")),
            }

            // 3. Automatic clips.
            let where_ = ClipTarget { match_id: self.match_id, recording: &recording, base_dir: &self.base_dir, stem: &self.stem };
            cut_auto_clips(lib, ffmpeg, &where_, &self.rules, self.duration, self.part_start, self.now_unix, &mut report)?;
            report.recording = Some(recording);
        } else if self.raw_path.is_some() {
            report.warnings.push("the recording file is missing".into());
            return Ok(report);
        }

        if report.failed_cuts == 0 { lib.set_post_done(self.match_id)?; }

        // 4. Retention: only the most recent full recordings stay; clips stay.
        report.recordings_deleted = crate::manage::apply_retention(lib, &self.retention, self.now_unix, Some(self.match_id))
            .map_err(|e| library::Error::Ffmpeg(format!("cleanup: {e}")))?;
        Ok(report)
    }
}

struct ClipTarget<'a> {
    match_id: i64,
    recording: &'a std::path::Path,
    base_dir: &'a std::path::Path,
    stem: &'a str,
}

/// Cut the automatic clips planned from the match's moments. A clip that
/// already exists (same start and end) is not cut again, so this can resume
/// after an interruption. With `from` > 0 only moments after that time count
/// (the rejoined part of a match; moments from while the game was closed sit
/// exactly at `from` and are left out).
#[allow(clippy::too_many_arguments)]
fn cut_auto_clips(lib: &mut Library, ffmpeg: &Ffmpeg, t: &ClipTarget, rules: &AutoClipRules, duration: f64, from: f64, now_unix: i64, report: &mut PostReport) -> library::Result<()> {
    let events: Vec<_> = lib.events(t.match_id)?.into_iter().filter(|e| from <= 0.0 || e.rec_time > from).collect();
    let plans = plan_clips(&events, rules, duration);
    if plans.is_empty() {
        return Ok(());
    }
    let existing: Vec<(f64, f64)> = lib.clips(Some(t.match_id))?.iter().filter(|c| c.auto).map(|c| (c.start, c.end)).collect();
    // A copied cut keeps every track of the recording.
    let tracks = lib.get_match(t.match_id).map(|m| m.audio_tracks).unwrap_or_default();
    let dir = clips_dir(t.base_dir, t.stem);
    std::fs::create_dir_all(&dir)?;
    for (i, plan) in plans.iter().enumerate() {
        // Already made: a clip starts on the keyframe at or up to a couple of
        // seconds before the planned start, and ends where planned.
        if existing.iter().any(|&(s, e)| s <= plan.start + 0.01 && plan.start - s < 2.6 && (e - plan.end).abs() < 0.01) {
            continue;
        }
        let name = format!("{:02}_{}", i + 1, slug(&plan.title));
        let clip = dir.join(format!("{name}.mp4"));
        let start = match ffmpeg.cut(t.recording, plan.start, plan.end, &clip) {
            Ok(start) => start,
            Err(e) => {
                report.failed_cuts += 1;
                report.warnings.push(format!("could not cut clip '{}': {e}", plan.title));
                continue;
            }
        };
        if !std::fs::metadata(&clip).is_ok_and(|m| m.len() > 0) {
            report.failed_cuts += 1;
            report.warnings.push(format!("No video written for '{}'", plan.title));
            continue;
        }
        let clip_thumb = dir.join(format!("{name}.jpg"));
        let thumb_ok = ffmpeg.thumbnail(&clip, (plan.end - start) * 0.5, &clip_thumb).is_ok();
        let id = lib.insert_clip(&NewClip {
            match_id: Some(t.match_id),
            start,
            end: plan.end,
            path: path_string(&clip),
            thumbnail_path: thumb_ok.then(|| path_string(&clip_thumb)),
            title: plan.title.clone(),
            auto: true,
            created_at: now_unix,
        })?;
        if tracks.len() > 1 {
            lib.set_clip_audio_tracks(id, &tracks)?;
        }
        report.clips.push(clip);
    }
    Ok(())
}

/// Finish a match whose after-match work was interrupted (the app was closed
/// or stopped while it ran, or during the match): make the recording
/// seekable, take its picture and cut the automatic clips that are missing.
pub fn resume(lib: &mut Library, ffmpeg: &Ffmpeg, match_id: i64, base_dir: &std::path::Path, rules: &AutoClipRules, now_unix: i64) -> library::Result<PostReport> {
    let mut report = PostReport::default();
    let m = lib.get_match(match_id)?;
    let Some(mut recording) = m.recording_path.as_deref().map(PathBuf::from).filter(|p| p.is_file()) else {
        if m.recording_path.is_some() {
            report.warnings.push("Recording unavailable. Recovery will retry on next start.".into());
            return Ok(report);
        }
        lib.set_post_done(match_id)?;
        return Ok(report);
    };
    let file_name = recording.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let raw = file_name.ends_with(".rec.mp4");
    let stem = file_name.trim_end_matches(".mp4").trim_end_matches(".rec").to_string();

    if raw {
        let final_path = matches_dir(base_dir).join(format!("{stem}.mp4"));
        std::fs::create_dir_all(matches_dir(base_dir))?;
        match ffmpeg.remux(&recording, &final_path) {
            Ok(()) => {
                let bytes = std::fs::metadata(&final_path)?.len();
                if bytes == 0 { return Err(std::io::Error::other("Empty recording").into()); }
                lib.set_recording(match_id, Some(&path_string(&final_path)), bytes)?;
                let _ = std::fs::remove_file(&recording);
                recording = final_path;
            }
            Err(e) => {
                let _ = std::fs::remove_file(&final_path);
                report.warnings.push(format!("could not finalize the recording, keeping the raw file: {e}"));
            }
        }
    }

    // The length is only stored when the match ended normally; otherwise
    // cover every moment recorded.
    let events = lib.events(match_id)?;
    let duration = if m.duration > 0.0 {
        m.duration
    } else {
        events.iter().map(|e| e.rec_time).fold(0.0, f64::max) + rules.pad_after.max(0.0) + 5.0
    };

    if m.thumbnail_path.as_deref().is_none_or(|t| !std::path::Path::new(t).is_file()) {
        let thumbs = thumbs_dir(base_dir);
        std::fs::create_dir_all(&thumbs)?;
        let thumb = thumbs.join(format!("{stem}.jpg"));
        if ffmpeg.poster(&recording, poster_time(duration), &thumb).is_ok() {
            lib.set_match_thumbnail(match_id, &path_string(&thumb))?;
        }
    }

    let target = ClipTarget { match_id, recording: &recording, base_dir, stem: &stem };
    cut_auto_clips(lib, ffmpeg, &target, rules, duration, 0.0, now_unix, &mut report)?;
    if report.failed_cuts == 0 { lib.set_post_done(match_id)?; }
    report.recording = Some(recording);
    Ok(report)
}

/// When the match picture is taken: halfway, but no later than two minutes in.
pub fn poster_time(duration: f64) -> f64 {
    (duration * 0.5).min(120.0)
}

/// Match pictures narrower than this were made by older versions as small
/// thumbnails; they are replaced with full-resolution ones.
const POSTER_MIN_WIDTH: u32 = 1000;

/// Replace old small match pictures with full-resolution ones, for matches
/// whose recording is still kept. Returns how many were replaced.
pub fn upgrade_posters(lib: &mut Library, ffmpeg: &Ffmpeg) -> library::Result<usize> {
    let mut done = 0;
    for m in lib.list_matches()? {
        let row = &m.row;
        let (Some(rec), Some(thumb)) = (row.recording_path.as_deref(), row.thumbnail_path.as_deref()) else { continue };
        let (rec, thumb) = (std::path::Path::new(rec), std::path::Path::new(thumb));
        if !rec.exists() || library::ffmpeg::jpeg_width(thumb).is_none_or(|w| w >= POSTER_MIN_WIDTH) {
            continue;
        }
        if ffmpeg.poster(rec, poster_time(row.duration), thumb).is_ok() {
            done += 1;
        }
    }
    Ok(done)
}
