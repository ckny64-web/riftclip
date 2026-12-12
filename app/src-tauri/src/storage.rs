//! The Storage page: what Riftclip keeps on this PC and what it has put
//! online, with ways to free space on either.

use crate::commands::now_unix;
use crate::AppState;
use engine::runner::db_path;
use library::Library;
use serde::Serialize;
use std::path::Path;
use tauri::State;

/// The free plan's storage, which the clips' web copies count against.
const ONLINE_QUOTA: i64 = 1 << 30;

#[derive(Serialize)]
pub struct RecordingItem {
    match_id: i64,
    champion: String,
    queue: String,
    result: String,
    started_at: i64,
    bytes: i64,
    clips: i64,
    /// Being recorded now: can't be deleted.
    live: bool,
}

#[derive(Serialize)]
pub struct OnlineClip {
    clip_id: i64,
    title: String,
    champion: String,
    created_at: i64,
    /// Web copy size; 0 for clips not online.
    bytes: i64,
    favorite: bool,
    /// The clip's own choice: 0 by the rules, 1 always, -1 never.
    web: i64,
}

#[derive(Serialize)]
pub struct Online {
    signed_in: bool,
    auto_upload: bool,
    /// The rules for clips: favorites, and every clip from this many days.
    favorites: bool,
    recent_days: u32,
    matches: usize,
    clips: Vec<OnlineClip>,
    clips_bytes: i64,
    quota_bytes: i64,
    /// The space limit for clips set in Settings (0: none).
    budget_bytes: i64,
    /// Clips kept off the website by hand.
    kept_off: Vec<OnlineClip>,
}

/// A source's tracks kept in clips, so their sound can still be changed.
#[derive(Serialize)]
pub struct ClipTracks {
    source: String,
    clips: usize,
    /// Estimated: the tracks are 192 kbps each.
    bytes: i64,
}

#[derive(Serialize)]
struct Drive {
    root: String,
    free: Option<i64>,
    total: Option<i64>,
    recordings: i64,
    clips: i64,
    other: i64,
    unavailable: usize,
}

type Drives = std::collections::BTreeMap<String, Drive>;

fn volume_root(path: &Path) -> String {
    if !path.is_absolute() { return "Unknown location".into(); }
    path.ancestors().last().unwrap_or(path).display().to_string().to_uppercase()
}

fn volume<'a>(drives: &'a mut Drives, path: &Path) -> &'a mut Drive {
    let root = volume_root(path);
    drives.entry(root.clone()).or_insert_with(|| {
        let (free, total) = drive_space(Path::new(&root));
        Drive { root, free, total, recordings: 0, clips: 0, other: 0, unavailable: 0 }
    })
}

fn measure(drives: &mut Drives, path: &str, clip: bool) -> i64 {
    let drive = volume(drives, Path::new(path));
    let Ok(meta) = std::fs::metadata(path) else {
        drive.unavailable += 1;
        return 0;
    };
    let size = meta.len() as i64;
    if clip { drive.clips += size; } else { drive.recordings += size; }
    size
}

#[derive(Serialize)]
pub struct Storage {
    /// Full recordings, largest first.
    recordings: Vec<RecordingItem>,
    recordings_bytes: i64,
    clips: usize,
    clips_bytes: i64,
    /// The sources' own tracks carried in clips, by source.
    clip_tracks: Vec<ClipTracks>,
    /// Clips carrying separate tracks at all.
    clips_with_tracks: usize,
    /// Web copies left over from uploads.
    cache_bytes: i64,
    /// The library database and downloaded game data (icons, names).
    data_bytes: i64,
    drives: Vec<Drive>,
    /// Kept for the policy in Settings › Storage.
    keep_recent: u32,
    retention_days: u32,
    max_gb: u32,
    online: Online,
}

fn file_len(path: &str) -> i64 {
    std::fs::metadata(path).map_or(0, |m| m.len() as i64)
}

fn dir_size(dir: &Path) -> i64 {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_size(&e.path()),
            Ok(_) => e.metadata().map_or(0, |m| m.len() as i64),
            Err(_) => 0,
        })
        .sum()
}

#[cfg(windows)]
fn drive_space(path: &Path) -> (Option<i64>, Option<i64>) {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let mut free = 0u64;
    let mut total = 0u64;
    let ok = unsafe { GetDiskFreeSpaceExW(&HSTRING::from(path.as_os_str()), Some(&mut free), Some(&mut total), None) }.is_ok();
    if ok {
        (Some(free as i64), Some(total as i64))
    } else {
        (None, None)
    }
}

#[cfg(not(windows))]
fn drive_space(_: &Path) -> (Option<i64>, Option<i64>) {
    (None, None)
}

fn open(state: &AppState) -> Result<Library, String> {
    Library::open(&db_path(&state.base_dir)).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn preview_upload(state: State<AppState>, favorites: bool, days: u32, mb: u32) -> Result<(usize, i64, usize, Vec<String>), String> {
    let opts = cloud::ClipOptions { favorites, recent_days: days, budget_bytes: i64::from(mb) * 1024 * 1024 };
    cloud::preview_clips(&open(&state)?, opts, now_unix()).map_err(|e| e.to_string())
}

/// Everything the Storage page shows.
#[tauri::command(async)]
pub fn storage_overview(state: State<AppState>) -> Result<Storage, String> {
    let lib = open(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let live = state.status.lock().unwrap().match_id;
    let matches = lib.list_matches().map_err(|e| e.to_string())?;
    let champion_of = |id: Option<i64>| id.and_then(|id| matches.iter().find(|m| m.row.id == id)).map(|m| m.row.champion.clone()).unwrap_or_default();

    let mut drives = Drives::new();
    let mut recordings: Vec<RecordingItem> = matches
        .iter()
        .filter_map(|m| {
            let path = m.row.recording_path.as_deref()?;
            let bytes = measure(&mut drives, path, false);
            (bytes > 0).then(|| RecordingItem {
                match_id: m.row.id,
                champion: m.row.champion.clone(),
                queue: m.row.queue.clone(),
                result: m.row.result.clone(),
                started_at: m.row.started_at,
                bytes,
                clips: m.clip_count,
                live: Some(m.row.id) == live,
            })
        })
        .collect();
    recordings.sort_by_key(|r| std::cmp::Reverse(r.bytes));
    let recordings_bytes = recordings.iter().map(|r| r.bytes).sum();

    let clips = lib.clips(None).map_err(|e| e.to_string())?;
    let clips_bytes = clips.iter().map(|c| measure(&mut drives, &c.path, true) + c.thumbnail_path.as_deref().map_or(0, |p| measure(&mut drives, p, true))).sum();

    let mut clip_tracks: Vec<ClipTracks> = Vec::new();
    for c in clips.iter().filter(|c| c.audio_tracks.len() > 1) {
        for t in library::audiomix::source_indexes(&c.audio_tracks).into_iter().map(|i| &c.audio_tracks[i]) {
            let bytes = ((c.end - c.start).max(0.0) * 24_000.0) as i64;
            match clip_tracks.iter_mut().find(|x| &x.source == t) {
                Some(x) => {
                    x.clips += 1;
                    x.bytes += bytes;
                }
                None => clip_tracks.push(ClipTracks { source: t.clone(), clips: 1, bytes }),
            }
        }
    }
    let order = |s: &str| ["game", "discord", "mic", "system"].iter().position(|x| *x == s).unwrap_or(9);
    clip_tracks.sort_by_key(|x| order(&x.source));
    let clips_with_tracks = clips.iter().filter(|c| c.audio_tracks.len() > 1).count();
    let data_bytes = file_len(&db_path(&state.base_dir).to_string_lossy()) + dir_size(&state.base_dir.join("ddragon")) + dir_size(&state.base_dir.join("ranks"));
    let where_recordings = settings.recordings_dir.clone().unwrap_or_else(|| state.base_dir.clone());
    volume(&mut drives, &where_recordings);
    let cache_bytes = dir_size(&state.base_dir.join("web-cache"));
    volume(&mut drives, &state.base_dir).other += data_bytes + cache_bytes;

    let online_ids = lib.cloud_clips().map_err(|e| e.to_string())?;
    let item = |c: &library::ClipRow, bytes: i64| OnlineClip {
        clip_id: c.id,
        title: c.title.clone(),
        champion: champion_of(c.match_id),
        created_at: c.created_at,
        bytes,
        favorite: c.favorite,
        web: c.web,
    };
    let mut online_clips: Vec<OnlineClip> = clips.iter().filter_map(|c| online_ids.get(&c.id).map(|(_, _, bytes)| item(c, *bytes))).collect();
    online_clips.sort_by_key(|c| std::cmp::Reverse(c.bytes));
    let kept_off = clips.iter().filter(|c| c.web == -1).map(|c| item(c, 0)).collect();

    Ok(Storage {
        recordings,
        recordings_bytes,
        clips: clips.len(),
        clips_bytes,
        clip_tracks,
        clips_with_tracks,
        cache_bytes,
        data_bytes,
        drives: drives.into_values().collect(),
        keep_recent: settings.keep_recent_recordings,
        retention_days: settings.retention_days,
        max_gb: settings.max_recordings_gb,
        online: Online {
            signed_in: cloud::load_session(&lib).is_some(),
            auto_upload: settings.cloud.auto_upload,
            favorites: settings.cloud.clips_favorites,
            recent_days: settings.cloud.clips_recent_days,
            matches: lib.cloud_synced().map_err(|e| e.to_string())?.len(),
            clips_bytes: online_clips.iter().map(|c| c.bytes).sum(),
            clips: online_clips,
            quota_bytes: ONLINE_QUOTA,
            budget_bytes: settings.cloud.clips_budget_mb as i64 * 1024 * 1024,
            kept_off,
        },
    })
}

/// Delete these matches' full recordings (their clips and timelines stay).
#[derive(Default, Serialize)]
pub struct Deleted {
    count: usize,
    bytes: i64,
    failed: Vec<String>,
}

#[tauri::command(async)]
pub fn delete_recordings(state: State<AppState>, ids: Vec<i64>) -> Result<Deleted, String> {
    let lib = open(&state)?;
    let mut report = Deleted::default();
    for id in ids {
        if Some(id) == state.status.lock().unwrap().match_id {
            report.failed.push(format!("Match {id} is recording."));
            continue;
        }
        let size = lib.get_match(id).ok().and_then(|m| m.recording_path).map(|p| file_len(&p));
        match engine::manage::delete_recording(&lib, id) {
            Ok(()) if size.is_some() => {
                report.count += 1;
                report.bytes += size.unwrap_or_default();
            }
            Ok(()) => (),
            Err(e) => report.failed.push(format!("Match {id}: {e}")),
        }
    }
    crate::log(&state.base_dir, &format!("storage: {} full recordings deleted", report.count));
    Ok(report)
}

#[cfg(all(test, windows))]
#[test]
fn groups_files_by_drive_and_share() {
    assert_eq!(volume_root(Path::new(r"d:\saved\clip.mp4")), "D:\\");
    assert_ne!(volume_root(Path::new(r"D:\saved")), volume_root(Path::new(r"C:\games")));
    assert_ne!(volume_root(Path::new(r"\\server\one\clip")), volume_root(Path::new(r"\\server\two\clip")));
}

/// Take a source's track out of every clip (`source`: "discord", "mic",
/// "system"; also out of each clip's sound), or every clip's separate tracks
/// (`source` empty: each keeps its sound as it is). Reports progress as
/// "tracks-progress".
#[tauri::command(async)]
pub fn remove_clip_tracks(app: tauri::AppHandle, state: State<AppState>, source: String) -> Result<engine::manage::TrackReport, String> {
    use tauri::Emitter;
    let lib = open(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = library::Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (see Settings › Hotkey and tools).".into());
    }
    let which = (!source.is_empty()).then_some(source.as_str());
    let report = engine::manage::remove_clip_tracks(&lib, &ffmpeg, which, &settings.audio, &mut |done, total| {
        let _ = app.emit("tracks-progress", (done, total));
    })?;
    state.cloud.kick();
    crate::log(&state.base_dir, &format!("clip tracks removed ({}): {} clips changed, {} failed", if source.is_empty() { "all separate tracks" } else { &source }, report.changed, report.failed.len()));
    for f in report.failed.iter().take(20) {
        crate::log(&state.base_dir, &format!("  not changed: {f}"));
    }
    Ok(report)
}

/// Remove web copies left over from uploads. Returns the bytes freed.
#[tauri::command(async)]
pub fn clear_web_cache(state: State<AppState>) -> Result<i64, String> {
    let dir = state.base_dir.join("web-cache");
    let freed = dir_size(&dir);
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for e in entries.flatten() {
            let _ = std::fs::remove_file(e.path());
        }
    }
    Ok(freed)
}

/// Whether a clip goes on the website: 0 by the rules, 1 always, -1 never.
/// The next upload applies it.
#[tauri::command]
pub fn set_clip_web(state: State<AppState>, id: i64, web: i64) -> Result<(), String> {
    open(&state)?.set_clip_web(id, web).map_err(|e| e.to_string())?;
    state.cloud.kick();
    Ok(())
}

/// Remove every match and clip this PC put online, and turn automatic
/// uploads off so they don't go straight back up.
#[tauri::command(async)]
pub fn cloud_wipe(state: State<AppState>) -> Result<cloud::WipeReport, String> {
    let lib = open(&state)?;
    let mut settings = lib.settings().map_err(|e| e.to_string())?;
    settings.cloud.auto_upload = false;
    lib.save_settings(&settings).map_err(|e| e.to_string())?;
    // Stop an upload that may be under way.
    state.cloud.stop.store(true, std::sync::atomic::Ordering::Relaxed);
    let mut session = cloud::load_session(&lib).ok_or("Sign in first (Settings › Online history).")?;
    let client = cloud::Config::new(&settings.cloud.url, &settings.cloud.anon_key).and_then(cloud::Client::new).map_err(|e| e.to_string())?;
    let report = cloud::wipe(&lib, &client, &mut session, now_unix()).map_err(|e| e.to_string())?;
    crate::log(&state.base_dir, &format!("online history removed: {} matches, {} clips; automatic uploads turned off", report.matches, report.clips));
    Ok(report)
}
