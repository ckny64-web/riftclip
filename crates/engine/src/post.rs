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

/// How long, and how many tries, unfinished after-match work (a clip that
/// won't cut, a recording that can't be found) is retried before the match
/// is let go: until then its full recording is kept from cleanup.
const RETRY_TRIES: u32 = 3;
const RETRY_SECS: i64 = 86_400;
const RETRY_KEY: &str = "post_retries";

/// Note one more unfinished try for a match. After enough tries over long
/// enough, stop retrying: mark it done (so storage limits apply to it again)
/// and say so. Returns whether it was let go.
fn retry_or_give_up(lib: &Library, match_id: i64, now_unix: i64, report: &mut PostReport) -> library::Result<bool> {
    let mut tries: Vec<(i64, i64, u32)> = lib.value(RETRY_KEY)?.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    let entry = match tries.iter_mut().find(|e| e.0 == match_id) {
        Some(e) => {
            e.2 += 1;
            *e
        }
        None => {
            tries.push((match_id, now_unix, 1));
            (match_id, now_unix, 1)
        }
    };
    let give_up = entry.2 >= RETRY_TRIES && now_unix - entry.1 >= RETRY_SECS;
    if give_up {
        tries.retain(|e| e.0 != match_id);
        lib.set_post_done(match_id)?;
        report.warnings.push(format!("stopped retrying after {} tries; its recording follows the storage limits again", entry.2));
    }
    lib.set_value(RETRY_KEY, Some(&serde_json::to_string(&tries).unwrap_or_default()))?;
    Ok(give_up)
}

/// Mark the after-match work done, forgetting any earlier failed tries.
fn finished(lib: &Library, match_id: i64) -> library::Result<()> {
    lib.set_post_done(match_id)?;
    if let Some(v) = lib.value(RETRY_KEY)? {
        let mut tries: Vec<(i64, i64, u32)> = serde_json::from_str(&v).unwrap_or_default();
        let before = tries.len();
        tries.retain(|e| e.0 != match_id);
        if tries.len() != before {
            lib.set_value(RETRY_KEY, Some(&serde_json::to_string(&tries).unwrap_or_default()))?;
        }
    }
    Ok(())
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
            retry_or_give_up(lib, self.match_id, self.now_unix, &mut report)?;
            return Ok(report);
        }

        if report.failed_cuts == 0 {
            finished(lib, self.match_id)?;
        } else {
            retry_or_give_up(lib, self.match_id, self.now_unix, &mut report)?;
        }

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
            retry_or_give_up(lib, match_id, now_unix, &mut report)?;
            return Ok(report);
        }
        finished(lib, match_id)?;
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
    if report.failed_cuts == 0 {
        finished(lib, match_id)?;
    } else {
        retry_or_give_up(lib, match_id, now_unix, &mut report)?;
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use library::NewMatch;

    /// A recording that is gone for good doesn't keep its match unfinished
    /// (and away from the storage limits) forever.
    #[test]
    fn a_match_that_cannot_be_finished_is_let_go_after_a_while() {
        let mut lib = Library::open_in_memory().unwrap();
        let id = lib.insert_match(&NewMatch { started_at: 1, recording_path: Some("Z:/gone/match.rec.mp4".into()), ..Default::default() }).unwrap();
        let ffmpeg = Ffmpeg::new("ffmpeg-not-needed");
        let rules = AutoClipRules::default();
        let dir = std::path::Path::new("unused");
        let day = RETRY_SECS;
        // Three tries within minutes: still retried.
        for t in [100, 160, 220] {
            resume(&mut lib, &ffmpeg, id, dir, &rules, t).unwrap();
        }
        assert!(lib.unfinished_matches().unwrap().contains(&id), "kept for a later retry");
        // A day after the first try: let go.
        let r = resume(&mut lib, &ffmpeg, id, dir, &rules, 100 + day).unwrap();
        assert!(!lib.unfinished_matches().unwrap().contains(&id));
        assert!(r.warnings.iter().any(|w| w.contains("stopped retrying")));
        assert_eq!(lib.value(RETRY_KEY).unwrap().as_deref(), Some("[]"), "nothing left to track");
    }

    #[test]
    fn finishing_forgets_earlier_failed_tries() {
        let lib = Library::open_in_memory().unwrap();
        let id = lib.insert_match(&NewMatch { started_at: 1, ..Default::default() }).unwrap();
        let mut report = PostReport::default();
        assert!(!retry_or_give_up(&lib, id, 100, &mut report).unwrap());
        finished(&lib, id).unwrap();
        assert_eq!(lib.value(RETRY_KEY).unwrap().as_deref(), Some("[]"));
        assert!(!lib.unfinished_matches().unwrap().contains(&id));
    }
}
