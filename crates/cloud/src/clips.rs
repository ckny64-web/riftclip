//! Clips in the online history: 720p60 web copies of favorite and recent
//! clips, with a thumbnail and a row describing each, in the user's own
//! private storage. Clips that stop qualifying (no longer favorite, older
//! than the recent days, deleted) are removed online.

use crate::api::{Client, Error, Session};
use library::{ClipRow, Ffmpeg, Library};
use serde_json::json;
use std::collections::HashSet;
use std::path::Path;

/// Which clips go online.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClipOptions {
    pub favorites: bool,
    /// Every clip made in this many recent days (0: none).
    pub recent_days: u32,
    /// Space the web copies may take in all (0: no limit). Clips kept online
    /// by hand come first, then favorites, then the newest; the rest stay off.
    pub budget_bytes: i64,
}

/// A web copy's likely size before it is made: 720p60 at about 4.3 Mbps.
fn estimate(c: &ClipRow) -> i64 {
    ((c.end - c.start).max(1.0) * 540_000.0) as i64 + 60_000
}

/// The clips that fit in the budget, in priority order (kept online by
/// hand, favorites, newest), and how many were left out for space.
pub fn fit_budget<'a>(mut wanted: Vec<&'a ClipRow>, sizes: &dyn Fn(&ClipRow) -> i64, budget: i64) -> (Vec<&'a ClipRow>, usize) {
    if budget <= 0 {
        return (wanted, 0);
    }
    wanted.sort_by_key(|c| (c.web != 1, !c.favorite, std::cmp::Reverse(c.created_at), c.id));
    let mut used = 0;
    let mut kept = Vec::new();
    let mut skipped = 0;
    for c in wanted {
        let size = sizes(c);
        if used + size <= budget {
            used += size;
            kept.push(c);
        } else {
            skipped += 1;
        }
    }
    (kept, skipped)
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ClipReport {
    pub uploaded: usize,
    /// Online already; only their title, favorite and so on were updated.
    pub updated: usize,
    pub removed: usize,
    pub unchanged: usize,
    /// Clips that could not be put online, with why.
    pub failed: Vec<String>,
    /// Clips online after this pass, and the bytes their web copies take.
    pub online: usize,
    pub online_bytes: i64,
    /// Clips that qualify but were left off to stay within the space limit.
    pub over_budget: usize,
}

/// Whether a clip belongs online: the clip's own choice, else the rules.
pub fn wanted(c: &ClipRow, opts: ClipOptions, now: i64) -> bool {
    match c.web {
        1 => true,
        -1 => false,
        _ => (opts.favorites && c.favorite) || (opts.recent_days > 0 && now - c.created_at < opts.recent_days as i64 * 86_400),
    }
}

/// The source file changed (re-cut, replaced): its path, size and change time.
fn file_hash(c: &ClipRow) -> Option<String> {
    let meta = std::fs::metadata(&c.path).ok()?;
    let modified = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
    Some(format!("{}|{}|{modified}", c.path, meta.len()))
}

fn meta(c: &ClipRow) -> serde_json::Value {
    json!({ "title": c.title, "start": c.start, "end": c.end, "auto": c.auto, "favorite": c.favorite, "created_at": c.created_at, "match_id": c.match_id })
}

fn hash(s: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h:016x}")
}

/// Preview the proposed rules without contacting the server or changing a clip.
pub fn preview(lib: &Library, opts: ClipOptions, now: i64) -> Result<(usize, i64, usize, Vec<String>), Error> {
    let e = |e: library::Error| Error::Other(e.to_string());
    let clips = lib.clips(None).map_err(e)?;
    let online = lib.cloud_clips().map_err(e)?;
    let candidates = clips.iter().filter(|c| wanted(c, opts, now) && Path::new(&c.path).is_file()).collect();
    let size = |c: &ClipRow| online.get(&c.id).map(|x| x.2).filter(|n| *n > 0).unwrap_or_else(|| estimate(c));
    let (selected, skipped) = fit_budget(candidates, &size, opts.budget_bytes);
    let mut mixes: Vec<_> = selected.iter().map(|c| c.audio_tracks.first().cloned()
        .unwrap_or_else(|| "original audio".to_string())).collect();
    mixes.sort();
    mixes.dedup();
    Ok((selected.len(), selected.into_iter().map(size).sum(), skipped, mixes))
}

/// Bring the clips online in line with `opts`. Web copies are made in
/// `work_dir` and removed once sent. `progress(done, total)`; `stop` is
/// checked between clips. Expects a fresh session (see [`crate::sync`]).
#[allow(clippy::too_many_arguments)]
pub fn sync_clips(
    lib: &mut Library,
    client: &Client,
    session: &mut Session,
    ffmpeg: &Ffmpeg,
    work_dir: &Path,
    opts: ClipOptions,
    now: i64,
    progress: &mut dyn FnMut(usize, usize),
    stop: &dyn Fn() -> bool,
) -> Result<ClipReport, Error> {
    let e = |e: library::Error| Error::Other(e.to_string());
    let clips = lib.clips(None).map_err(e)?;
    let online = lib.cloud_clips().map_err(e)?;
    let mut report = ClipReport::default();

    let wanted: Vec<&ClipRow> = clips.iter().filter(|c| wanted(c, opts, now) && Path::new(&c.path).is_file()).collect();
    let size = |c: &ClipRow| online.get(&c.id).map_or_else(|| estimate(c), |x| if x.2 > 0 { x.2 } else { estimate(c) });
    let (wanted, over_budget) = fit_budget(wanted, &size, opts.budget_bytes);
    report.over_budget = over_budget;
    let keep: HashSet<i64> = wanted.iter().map(|c| c.id).collect();
    let mut gone: Vec<i64> = online.keys().filter(|id| !keep.contains(id)).copied().collect();
    gone.sort_unstable();

    // Remove what no longer qualifies.
    for chunk in gone.chunks(100) {
        if stop() {
            return Ok(report);
        }
        let paths: Vec<String> = chunk.iter().flat_map(|id| [format!("{}/{id}.mp4", session.user_id), format!("{}/{id}.jpg", session.user_id)]).collect();
        client.delete_files(session, &paths)?;
        client.delete_rows(session, "clips", chunk)?;
        lib.remove_cloud_clips(chunk).map_err(e)?;
        report.removed += chunk.len();
    }

    // What to send: a new or changed file means a new web copy; changed
    // details only a new row.
    let todo: Vec<(&ClipRow, String, String, bool)> = wanted
        .iter()
        .filter_map(|c| {
            let fh = file_hash(c)?;
            let mh = hash(&meta(c).to_string());
            match online.get(&c.id) {
                Some((f, m, _)) if *f == fh && *m == mh => {
                    report.unchanged += 1;
                    None
                }
                Some((f, _, _)) => Some((*c, fh.clone(), mh, *f != fh)),
                None => Some((*c, fh, mh, true)),
            }
        })
        .collect();
    let total = todo.len();
    progress(0, total);
    std::fs::create_dir_all(work_dir).map_err(|x| Error::Other(format!("cannot create {}: {x}", work_dir.display())))?;
    for (i, (c, fh, mh, upload)) in todo.into_iter().enumerate() {
        if stop() {
            break;
        }
        if session.expiring(now) {
            *session = client.refresh(session)?;
            crate::save_session(lib, session)?;
        }
        let video_path = format!("{}/{}.mp4", session.user_id, c.id);
        let thumb_path = format!("{}/{}.jpg", session.user_id, c.id);
        let mut bytes = lib.cloud_clips().map_err(e)?.get(&c.id).map_or(0, |x| x.2);
        let sent = (|| -> Result<(), Error> {
            if upload {
                let video = work_dir.join(format!("clip-{}.mp4", c.id));
                let thumb = work_dir.join(format!("clip-{}.jpg", c.id));
                let made = ffmpeg.web_copy(Path::new(&c.path), &video).map_err(|x| Error::Other(format!("could not make the web copy: {x}")));
                let result = made.and_then(|_| {
                    let _ = ffmpeg.thumbnail(&video, ((c.end - c.start) * 0.5).max(0.0), &thumb);
                    let data = std::fs::read(&video).map_err(|x| Error::Other(x.to_string()))?;
                    bytes = data.len() as i64;
                    client.upload_file(session, &video_path, data, "video/mp4")?;
                    if let Ok(t) = std::fs::read(&thumb) {
                        client.upload_file(session, &thumb_path, t, "image/jpeg")?;
                    }
                    Ok(())
                });
                let _ = std::fs::remove_file(&video);
                let _ = std::fs::remove_file(&thumb);
                result?;
            }
            let mut info = meta(c);
            info["video"] = json!(video_path);
            info["thumb"] = json!(thumb_path);
            info["bytes"] = json!(bytes);
            client.upsert(session, "clips", &[json!({ "user_id": session.user_id, "id": c.id, "match_id": c.match_id, "created_at": c.created_at, "info": info })])?;
            Ok(())
        })();
        match sent {
            Ok(()) => {
                lib.set_cloud_clip(c.id, &fh, &mh, bytes).map_err(e)?;
                if upload {
                    report.uploaded += 1;
                } else {
                    report.updated += 1;
                }
            }
            // A lost sign-in stops everything; anything else skips this clip.
            Err(Error::SignedOut) => return Err(Error::SignedOut),
            Err(x) => report.failed.push(format!("{}: {x}", if c.title.is_empty() { "Clip" } else { &c.title })),
        }
        progress(i + 1, total);
    }
    let online = lib.cloud_clips().map_err(e)?;
    report.online = online.len();
    report.online_bytes = online.values().map(|x| x.2).sum();
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clip(id: i64, favorite: bool, created_at: i64) -> ClipRow {
        ClipRow { id, favorite, match_id: Some(1), start: 0.0, end: 10.0, path: String::new(), thumbnail_path: None, title: "x".into(), auto: true, created_at, audio: String::new(), web: 0, audio_tracks: Vec::new() }
    }

    #[test]
    fn which_clips_go_online() {
        let now = 10 * 86_400;
        let both = ClipOptions { favorites: true, recent_days: 7, budget_bytes: 0 };
        assert!(wanted(&clip(1, true, 0), both, now), "an old favorite");
        assert!(wanted(&clip(2, false, now - 86_400), both, now), "a recent clip");
        assert!(!wanted(&clip(3, false, now - 8 * 86_400), both, now), "an old, ordinary clip");
        let favs = ClipOptions { favorites: true, recent_days: 0, budget_bytes: 0 };
        assert!(!wanted(&clip(2, false, now - 86_400), favs, now));
        let none = ClipOptions { favorites: false, recent_days: 0, budget_bytes: 0 };
        assert!(!wanted(&clip(1, true, 0), none, now));
    }

    #[test]
    fn the_space_limit_keeps_the_most_wanted() {
        let mut pinned = clip(1, false, 100);
        pinned.web = 1;
        let fav = clip(2, true, 200);
        let newest = clip(3, false, 900);
        let older = clip(4, false, 500);
        let size = |_: &ClipRow| 10;
        let (kept, over) = fit_budget(vec![&older, &newest, &fav, &pinned], &size, 30);
        assert_eq!(kept.iter().map(|c| c.id).collect::<Vec<_>>(), vec![1, 2, 3], "pinned, favorite, newest");
        assert_eq!(over, 1);
        let (kept, over) = fit_budget(vec![&older, &newest], &size, 0);
        assert_eq!((kept.len(), over), (2, 0), "no limit");
    }
}
