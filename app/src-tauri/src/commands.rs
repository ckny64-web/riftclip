//! Commands the library window can call.

use crate::AppState;
use engine::manage;
use engine::runner::{db_path, Command};
use library::{AppSettings, ClipRow, EventRow, Ffmpeg, Library, MatchRow, MatchSummary, PlayerRow};
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager, State};

fn lib(state: &AppState) -> Result<Library, String> {
    Library::open(&db_path(&state.base_dir)).map_err(|e| e.to_string())
}

pub fn now_unix() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

#[tauri::command]
pub fn list_matches(state: State<AppState>) -> Result<Vec<MatchSummary>, String> {
    lib(&state)?.list_matches().map_err(|e| e.to_string())
}

/// The players of a batch of matches, for the match history page.
#[tauri::command]
pub fn match_players(state: State<AppState>, ids: Vec<i64>) -> Result<Vec<(i64, Vec<PlayerRow>)>, String> {
    lib(&state)?.players_for(&ids).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct MatchDetails {
    #[serde(rename = "match")]
    row: MatchRow,
    players: Vec<PlayerRow>,
    events: Vec<EventRow>,
    clips: Vec<ClipRow>,
}

#[tauri::command]
pub fn match_details(state: State<AppState>, id: i64) -> Result<MatchDetails, String> {
    let lib = lib(&state)?;
    let e = |e: library::Error| e.to_string();
    Ok(MatchDetails {
        row: lib.get_match(id).map_err(e)?,
        players: lib.players(id).map_err(e)?,
        events: lib.events(id).map_err(e)?,
        clips: lib.clips(Some(id)).map_err(e)?,
    })
}

#[tauri::command(async)]
pub fn clip_counts(state: State<AppState>) -> Result<(i64, i64), String> {
    lib(&state)?.clip_counts().map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn clip_page(state: State<AppState>, query: library::db::ClipQuery) -> Result<Vec<ClipRow>, String> {
    lib(&state)?.clip_page(&query).map_err(|e| e.to_string())
}

/// Cut a clip out of a match's recording. Runs ffmpeg, so it is async to keep
/// the window responsive.
#[tauri::command(async)]
pub fn create_clip(state: State<AppState>, match_id: i64, start: f64, end: f64, title: String, audio: Option<String>) -> Result<ClipRow, String> {
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found. Install it (winget install Gyan.FFmpeg) or set its path in Settings.".into());
    }
    let audio = audio.unwrap_or_default();
    let clip = manage::create_clip(&lib, &ffmpeg, &state.base_dir, match_id, start, end, &title, &audio, &settings.audio, now_unix())?;
    state.cloud.kick();
    Ok(clip)
}

/// How each of my deaths in a match happened, and a few habits, from the
/// game's timeline (read from the League client after the game), with where
/// reading it stands while there is none.
#[derive(Serialize)]
pub struct DeathsInfo {
    pub report: Option<library::deaths::Report>,
    /// "ready", "reading", "waiting" (for the client to list the game),
    /// "client_closed" or "unavailable".
    pub state: &'static str,
    pub next_try: Option<i64>,
    pub error: String,
}

#[tauri::command(async)]
pub fn match_deaths(state: State<AppState>, match_id: i64) -> Result<DeathsInfo, String> {
    let lib = lib(&state)?;
    let report = library::deaths::for_match(&lib, match_id).map_err(|e| e.to_string())?;
    let s = state.details.status.lock().unwrap().clone();
    let st = if report.is_some() {
        "ready"
    } else if engine::backfill::details_unavailable(&lib, match_id, now_unix()).map_err(|e| e.to_string())? {
        "unavailable"
    } else if s.busy {
        "reading"
    } else if s.client_open == Some(false) {
        "client_closed"
    } else {
        "waiting"
    };
    Ok(DeathsInfo { report, state: st, next_try: s.next_try, error: s.last_error })
}

/// Look in the League client for game details now.
#[tauri::command]
pub fn fetch_details(state: State<AppState>) {
    state.details.look_now();
}

/// The microphones that can be recorded, as (device id, name).
#[tauri::command(async)]
pub fn list_microphones() -> Vec<(String, String)> {
    engine::real::microphones()
}

/// Cut a clip again with another sound (Game, Game + Discord, ...), from its
/// match's full recording.
#[tauri::command(async)]
pub fn set_clip_audio(state: State<AppState>, clip_id: i64, audio: String) -> Result<ClipRow, String> {
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (see Settings › Hotkey and tools).".into());
    }
    let clip = manage::set_clip_audio(&lib, &ffmpeg, clip_id, &audio, &settings.audio)?;
    state.cloud.kick();
    Ok(clip)
}

/// How many ms a match's sound is moved earlier now, and the setting new
/// recordings get.
#[derive(Serialize)]
pub struct AudioSync {
    current: f64,
    default: f64,
}

#[tauri::command]
pub fn audio_sync(state: State<AppState>, match_id: i64) -> Result<AudioSync, String> {
    let lib = lib(&state)?;
    Ok(AudioSync {
        current: lib.audio_shift(match_id).map_err(|e| e.to_string())?,
        default: lib.settings().map_err(|e| e.to_string())?.audio_shift_ms,
    })
}

/// Move a match's sound so it is `total_ms` earlier than as recorded, in its
/// full recording and all its clips (no re-encoding), and use the same
/// amount for new recordings. The window must not be playing these files.
/// Progress of `set_audio_sync`, sent to the window as "audio-sync-progress".
#[derive(Serialize, Clone)]
struct SyncProgress {
    /// 0 to 1 over all files, by their length.
    fraction: f64,
    /// 1-based number of the file being done, and how many there are.
    file: usize,
    files: usize,
    /// What is being done: "Full recording" or a clip's title.
    label: String,
}

#[tauri::command(async)]
pub fn set_audio_sync(app: AppHandle, state: State<AppState>, match_id: i64, total_ms: f64) -> Result<(), String> {
    if !total_ms.is_finite() || total_ms.abs() > 1000.0 {
        return Err("Enter a number of milliseconds between -1000 and 1000.".into());
    }
    if state.status.lock().unwrap().match_id == Some(match_id) {
        return Err("This match is still being recorded.".into());
    }
    let lib = lib(&state)?;
    let mut settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found. Install it (winget install Gyan.FFmpeg) or set its path in Settings.".into());
    }
    let m = lib.get_match(match_id).map_err(|e| e.to_string())?;
    let delta = total_ms - lib.audio_shift(match_id).map_err(|e| e.to_string())?;
    if delta.abs() >= 0.5 {
        // (file, length in seconds, label)
        let files: Vec<(String, f64, String)> = m
            .recording_path
            .map(|p| (p, m.duration, "Full recording".to_string()))
            .into_iter()
            .chain(lib.clips(Some(match_id)).map_err(|e| e.to_string())?.into_iter().map(|c| (c.path, c.end - c.start, c.title)))
            .filter(|(p, _, _)| Path::new(p).is_file())
            .collect();
        let total: f64 = files.iter().map(|(_, len, _)| len.max(1.0)).sum();
        let mut done = 0.0;
        for (i, (f, len, label)) in files.iter().enumerate() {
            let len = len.max(1.0);
            let mut last = -1.0;
            let mut report = |frac: f64| {
                let fraction = (done + frac * len) / total;
                if fraction - last >= 0.005 || frac >= 1.0 {
                    last = fraction;
                    let _ = app.emit("audio-sync-progress", SyncProgress { fraction, file: i + 1, files: files.len(), label: label.clone() });
                }
            };
            report(0.0);
            ffmpeg.shift_audio_with_progress(Path::new(f), delta, len, &mut report).map_err(|e| e.to_string())?;
            done += len;
        }
        lib.set_audio_shift(match_id, total_ms).map_err(|e| e.to_string())?;
        crate::log(&state.base_dir, &format!("audio of match {match_id} moved {delta:+.0} ms ({} files), now {total_ms:+.0} ms", files.len()));
    }
    settings.audio_shift_ms = total_ms;
    lib.save_settings(&settings).map_err(|e| e.to_string())?;
    state.send(Command::ReloadSettings);
    Ok(())
}

#[tauri::command]
pub fn rename_clip(state: State<AppState>, id: i64, title: String) -> Result<(), String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("A clip needs a name.".into());
    }
    lib(&state)?.rename_clip(id, title).map_err(|_| "That clip no longer exists.".to_string())?;
    state.cloud.kick();
    Ok(())
}

#[tauri::command]
pub fn set_favorite(state: State<AppState>, id: i64, favorite: bool) -> Result<(), String> {
    lib(&state)?.set_favorite(id, favorite).map_err(|_| "That clip no longer exists.".to_string())?;
    // A new favorite goes online (and an old one leaves) with the next upload.
    state.cloud.kick();
    Ok(())
}

#[tauri::command]
pub fn delete_clip(state: State<AppState>, id: i64, force: Option<bool>) -> Result<(), String> {
    manage::delete_clip_with(&lib(&state)?, id, force.unwrap_or(false))?;
    state.cloud.kick();
    Ok(())
}

#[tauri::command]
pub fn delete_recording(state: State<AppState>, match_id: i64, force: Option<bool>) -> Result<(), String> {
    if state.status.lock().unwrap().match_id == Some(match_id) {
        return Err("This match is still being recorded.".into());
    }
    manage::delete_recording_with(&lib(&state)?, match_id, force.unwrap_or(false))
}

#[tauri::command]
pub fn delete_match(state: State<AppState>, match_id: i64, force: Option<bool>) -> Result<(), String> {
    if state.status.lock().unwrap().match_id == Some(match_id) {
        return Err("This match is still being recorded.".into());
    }
    manage::delete_match_with(&lib(&state)?, match_id, force.unwrap_or(false))?;
    state.cloud.kick();
    Ok(())
}

#[tauri::command]
pub fn get_settings(state: State<AppState>) -> Result<AppSettings, String> {
    lib(&state)?.settings().map_err(|e| e.to_string())
}

/// Save settings and apply them: the recorder picks them up for the next
/// match, and the mark hotkey is re-registered. Returns a warning to show the
/// user if the hotkey could not be registered.
#[tauri::command]
pub fn save_settings(app: AppHandle, state: State<AppState>, settings: AppSettings) -> Result<Option<String>, String> {
    if !(1_000..=100_000).contains(&settings.bitrate_kbps) {
        return Err("Bitrate must be between 1,000 and 100,000 kbps.".into());
    }
    if ![30, 60].contains(&settings.fps) {
        return Err("Frame rate must be 30 or 60.".into());
    }
    let a = &settings.audio;
    if [a.game_volume, a.discord_volume, a.mic_volume, a.system_volume].iter().any(|v| *v > 200) {
        return Err("Volumes must be between 0% and 200%.".into());
    }
    let pads = [settings.auto_clips.pad_before, settings.auto_clips.pad_after];
    if pads.iter().any(|p| !p.is_finite() || !(0.0..=120.0).contains(p)) {
        return Err("Clip padding must be between 0 and 120 seconds.".into());
    }
    let h = &settings.hotkeys;
    for key in [&h.mark, &h.show_ranks, &h.replay_fullscreen, &h.replay_close] {
        engine::hotkey::parse(key)?;
    }
    if let Some(key) = settings.duplicate_hotkey() {
        return Err(format!("The hotkey {key} is used for two things. Give each one its own key."));
    }
    if !(0.5..=3.0).contains(&settings.overlay.scale) {
        return Err("Overlay size must be between 50% and 300%.".into());
    }
    if !(engine::replay::MIN_LENGTH_SECS..=engine::replay::MAX_LENGTH_SECS).contains(&settings.replay.length_secs) {
        return Err("Replay length must be between 3 and 30 seconds.".into());
    }
    if settings.heading_font.is_empty() || settings.heading_font.len() > 32 || !settings.heading_font.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Unknown heading font.".into());
    }
    let lib = lib(&state)?;
    lib.save_settings(&settings).map_err(|e| e.to_string())?;
    state.send(Command::ReloadSettings);
    if let Some(a) = &settings.archive_dir {
        let _ = app.asset_protocol_scope().allow_directory(a, true);
    }
    if let Err(e) = crate::autostart::apply(settings.start_with_windows) {
        crate::log(&state.base_dir, &e);
    }
    // Apply new recording limits now, never touching a match being recorded.
    let recording = state.status.lock().unwrap().match_id;
    match manage::apply_retention(&lib, &settings.retention_policy(), now_unix(), recording) {
        Ok(n) if n > 0 => crate::log(&state.base_dir, &format!("deleted {n} old full recording(s) after a settings change")),
        Err(e) => crate::log(&state.base_dir, &format!("could not delete old recordings: {e}")),
        _ => {}
    }
    Ok(crate::register_hotkeys(&app, &state).err())
}

/// What the app is doing right now, for the window's status line.
#[tauri::command]
pub fn get_status(state: State<AppState>) -> crate::StatusInfo {
    state.status.lock().unwrap().clone()
}

#[derive(Serialize)]
pub struct AppInfo {
    data_folder: String,
    ffmpeg_found: bool,
    /// This build's commit (short) and date, empty if unknown.
    version: String,
    version_date: String,
    /// Whether this build can update itself (its source folder is here).
    can_update: bool,
}

#[tauri::command]
pub fn app_info(state: State<AppState>) -> AppInfo {
    let ffmpeg_path = lib(&state).ok().and_then(|l| l.settings().ok()).and_then(|s| s.ffmpeg_path);
    AppInfo {
        data_folder: state.base_dir.to_string_lossy().into_owned(),
        ffmpeg_found: Ffmpeg::locate(ffmpeg_path.as_deref()).is_available(),
        version: crate::update::BUILT_COMMIT.chars().take(7).collect(),
        version_date: crate::update::BUILT_DATE.to_string(),
        can_update: crate::update::source_dir().is_some(),
    }
}

/// Open a file or folder with its default program.
pub fn reveal(path: &Path) {
    #[cfg(windows)]
    let _ = std::process::Command::new("explorer").arg(path).spawn();
    #[cfg(not(windows))]
    let _ = std::process::Command::new("xdg-open").arg(path).spawn();
}

fn inside_data_folder(state: &AppState, path: &str) -> Result<std::path::PathBuf, String> {
    let target = Path::new(path).canonicalize().map_err(|_| "That file no longer exists.".to_string())?;
    let base = state.base_dir.canonicalize().map_err(|e| e.to_string())?;
    if !target.starts_with(&base) {
        return Err("That file is outside the Riftclips folder.".into());
    }
    Ok(target)
}

/// Open a recording or clip in the default player. Only paths inside the
/// data folder are accepted.
#[tauri::command]
pub fn open_path(state: State<AppState>, path: String) -> Result<(), String> {
    reveal(&inside_data_folder(&state, &path)?);
    Ok(())
}

/// Show a file in File Explorer with it selected.
#[tauri::command]
pub fn show_in_folder(state: State<AppState>, path: String) -> Result<(), String> {
    let target = inside_data_folder(&state, &path)?;
    #[cfg(windows)]
    {
        // Explorer wants a plain path, not the \\?\ form canonicalize returns.
        let plain = target.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        let _ = std::process::Command::new("explorer").arg(format!("/select,{plain}")).spawn();
    }
    #[cfg(not(windows))]
    reveal(target.parent().unwrap_or(&target));
    Ok(())
}

#[tauri::command]
pub fn open_data_folder(state: State<AppState>) {
    reveal(&state.base_dir);
}

/// The replay page asks for its replay when it loads, in case the request
/// to play arrived before it was listening.
#[tauri::command]
pub fn replay_pending(state: State<AppState>) -> Option<crate::replay_window::Play> {
    state.replay.lock().unwrap().pending.clone()
}

/// The replay page finished playing: close the window.
#[tauri::command]
pub fn replay_finished(app: AppHandle) {
    crate::replay_window::hide(&app);
}

/// The replay page reports what it is doing, for the log.
#[tauri::command]
pub fn replay_log(state: State<AppState>, message: String) {
    let message: String = message.chars().take(300).collect();
    crate::log(&state.base_dir, &format!("replay page: {message}"));
}

/// op.gg links for a match's players (in the order `match_details` lists
/// them) and multi-search links for each team.
#[derive(Serialize)]
pub struct OpggLinks {
    players: Vec<Option<String>>,
    allies: Option<String>,
    enemies: Option<String>,
}

fn links_for(lib: &Library, match_id: i64) -> Result<OpggLinks, String> {
    let m = lib.get_match(match_id).map_err(|e| e.to_string())?;
    let players = lib.players(match_id).map_err(|e| e.to_string())?;
    let my_team = players.iter().find(|p| p.is_me).map(|p| p.team.clone()).unwrap_or_default();
    let team_ids = |mine: bool| -> Vec<&str> {
        players.iter().filter(|p| (p.team == my_team) == mine).map(|p| p.riot_id.as_str()).collect()
    };
    Ok(OpggLinks {
        players: players.iter().map(|p| league::opgg::profile_url(&m.region, &p.riot_id)).collect(),
        allies: league::opgg::multisearch_url(&m.region, &team_ids(true)),
        enemies: league::opgg::multisearch_url(&m.region, &team_ids(false)),
    })
}

#[tauri::command]
pub fn opgg_links(state: State<AppState>, match_id: i64) -> Result<OpggLinks, String> {
    links_for(&lib(&state)?, match_id)
}

/// Sites the window may open links to.
const LINK_SITES: [&str; 4] = ["https://www.op.gg/", "https://op.gg/", "https://www.onetricks.gg/", "https://summonerselect.com/"];

/// Open a link in the default browser. Only op.gg and onetricks.gg links are accepted.
#[tauri::command]
pub fn open_opgg(url: String) -> Result<(), String> {
    if !LINK_SITES.iter().any(|site| url.starts_with(site)) || url.chars().any(|c| c.is_whitespace() || c == '"') {
        return Err("Only op.gg and onetricks.gg links can be opened.".into());
    }
    open_url(&url);
    Ok(())
}

fn open_url(url: &str) {
    #[cfg(windows)]
    let _ = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    #[cfg(not(windows))]
    let _ = std::process::Command::new("xdg-open").arg(url).spawn();
}

/// Tray menu: the enemy team of the current match (or the latest one) on op.gg.
pub fn open_enemies_on_opgg(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Ok(lib) = lib(&state) else { return };
    let current = state.status.lock().unwrap().match_id;
    let match_id = current.or_else(|| lib.list_matches().ok().and_then(|m| m.first().map(|m| m.row.id)));
    match match_id.map(|id| links_for(&lib, id)) {
        Some(Ok(OpggLinks { enemies: Some(url), .. })) => {
            crate::log(&state.base_dir, &format!("opening op.gg: {url}"));
            open_url(&url);
        }
        _ => crate::log(&state.base_dir, "op.gg: no enemy players with a Riot ID in the current or latest match"),
    }
}

/// Full screen for the library window (the large player view).
#[tauri::command]
pub fn set_fullscreen(app: AppHandle, fullscreen: bool) -> Result<(), String> {
    let window = app.get_webview_window("library").ok_or("The library window is not open.")?;
    window.set_fullscreen(fullscreen).map_err(|e| e.to_string())
}

/// Performance numbers for a match and the matches before it.
#[tauri::command]
pub fn match_stats(state: State<AppState>, match_id: i64) -> Result<library::stats::StatsReport, String> {
    library::stats::report(&lib(&state)?, match_id, 20).map_err(|e| e.to_string())
}

/// My lane lead in a match against my champion's par (Summoner Select).
#[derive(Serialize)]
pub struct MatchPar {
    /// Why there is nothing to show, in plain words (empty when there is).
    reason: String,
    champion: String,
    role: String,
    patch: String,
    /// Games the champion's par is based on.
    games: u64,
    first_minute: f64,
    /// Per minute from `first_minute`: par, where its games usually stand,
    /// and the range half of them stand in.
    par: Vec<f64>,
    /// How much a lead is worth (log-odds per million gold), per minute.
    worth: Vec<f64>,
    usual: Vec<f64>,
    low: Vec<f64>,
    high: Vec<f64>,
    /// (minute, my lane lead) through the game.
    lane: Vec<(f64, i64)>,
    /// My standing at 10, 15 and 20 minutes, where the game got that far.
    points: Vec<ParPoint>,
    source: String,
}

#[derive(Serialize)]
pub struct ParPoint {
    minute: f64,
    lead: i64,
    par: i64,
    win_pct: f64,
}

#[tauri::command(async)]
pub fn match_par(state: State<AppState>, match_id: i64) -> Result<MatchPar, String> {
    const ROLES: [&str; 5] = ["Top", "Jungle", "Mid", "Bot", "Support"];
    let lib = lib(&state)?;
    let mut out = MatchPar {
        reason: String::new(), champion: String::new(), role: String::new(), patch: String::new(), games: 0, first_minute: 5.0,
        par: vec![], worth: vec![], usual: vec![], low: vec![], high: vec![], lane: vec![], points: vec![], source: league::par::SOURCE_URL.into(),
    };
    let me = lib.players(match_id).map_err(|e| e.to_string())?.into_iter().find(|p| p.is_me);
    let Some(me) = me.filter(|p| !p.champion.is_empty()) else {
        out.reason = "Par needs your champion and role, which this match does not have.".into();
        return Ok(out);
    };
    out.champion = me.champion.clone();
    let Some(role) = league::par::role_index(&me.position) else {
        out.reason = "Par is for games with lanes (Summoner's Rift); this match has no role for you.".into();
        return Ok(out);
    };
    out.role = ROLES[role].into();
    let lane: Vec<(f64, i64)> = lib.lane_samples(match_id).map_err(|e| e.to_string())?.into_iter().map(|(t, d)| (t / 60.0, d)).collect();
    if lane.is_empty() {
        out.reason = "Your lane gold lead is recorded for matches played from this version on.".into();
        return Ok(out);
    }
    let Some(table) = league::par::load(&state.base_dir.join("par")) else {
        out.reason = "Par data could not be downloaded from Summoner Select (no connection?).".into();
        return Ok(out);
    };
    let champs = league::ddragon::load(&state.base_dir.join("ddragon")).map(|d| d.champions);
    let dd = champs.as_ref().and_then(|c| c.dd_for_name(&me.champion).map(str::to_string)).unwrap_or_else(|| me.champion.replace([' ', '\'', '.'], ""));
    let Some(entry) = table.get(&dd, role) else {
        out.reason = format!("Summoner Select has no par for {} in {} (too few games).", me.champion, out.role);
        return Ok(out);
    };
    out.patch = table.patch.clone();
    out.games = entry.games;
    out.first_minute = table.first_minute;
    out.par = entry.par.clone();
    out.worth = entry.worth.clone();
    out.usual = entry.usual.clone();
    out.low = entry.low.clone();
    out.high = entry.high.clone();
    for minute in [10.0, 15.0, 20.0] {
        // The sample nearest that minute, if the game got there.
        let Some(&(t, lead)) = lane.iter().min_by(|a, b| (a.0 - minute).abs().total_cmp(&(b.0 - minute).abs())) else { continue };
        if (t - minute).abs() > 0.75 {
            continue;
        }
        out.points.push(ParPoint {
            minute,
            lead,
            par: entry.par_at(table.first_minute, minute).round() as i64,
            win_pct: (entry.win_chance(table.first_minute, minute, lead as f64) * 1000.0).round() / 10.0,
        });
    }
    out.lane = lane;
    Ok(out)
}

/// Local image files for champion portraits, by champion name. Missing ones
/// are downloaded once and cached in the data folder; names without an icon
/// are left out.
#[tauri::command(async)]
pub fn champion_icons(state: State<AppState>, names: Vec<String>) -> std::collections::HashMap<String, String> {
    let cache = state.base_dir.join("ddragon");
    let mut out = std::collections::HashMap::new();
    for name in names.into_iter().take(64) {
        if out.contains_key(&name) || name.trim().is_empty() {
            continue;
        }
        if let Some(path) = league::ddragon::champion_icon(&cache, &name) {
            out.insert(name, path.to_string_lossy().into_owned());
        }
    }
    out
}

/// Summoner profile icon image files by icon id, for the ids that have one;
/// downloaded once and cached in the data folder.
#[tauri::command(async)]
pub fn profile_icons(state: State<AppState>, ids: Vec<u32>) -> std::collections::HashMap<u32, String> {
    let cache = state.base_dir.join("ddragon");
    ids.into_iter()
        .filter(|&i| i > 0)
        .take(16)
        .filter_map(|i| league::ddragon::profile_icon(&cache, i).map(|p| (i, p.to_string_lossy().into_owned())))
        .collect()
}

/// Ranked emblem image files by tier (as given), for the tiers that have one.
#[tauri::command]
pub fn rank_icons(state: State<AppState>, tiers: Vec<String>) -> std::collections::HashMap<String, String> {
    let dir = state.base_dir.join("ranks");
    tiers
        .into_iter()
        .take(16)
        .filter_map(|t| league::ddragon::rank_emblem(&dir, &t).map(|p| (t, p.to_string_lossy().into_owned())))
        .collect()
}

/// The current champ select, or nothing when not in one.
#[tauri::command]
pub fn get_champ_select(state: State<AppState>) -> Option<engine::champselect::ChampSelectView> {
    state.champ_select.lock().unwrap().clone()
}

/// The tab the window was opened for (champ select), once.
#[tauri::command]
pub fn take_start_tab(state: State<AppState>) -> Option<String> {
    state.start_tab.lock().unwrap().take()
}

// ---------------------------------------------------------------- Outplayed import

#[derive(Serialize)]
pub struct ImportSummary {
    archive: String,
    /// Whether Outplayed's records were found (else only folders were searched).
    records: bool,
    games: usize,
    clips: usize,
    gigabytes: f64,
    /// Drives the clips are on, e.g. ["C:", "D:"].
    drives: Vec<String>,
    /// Unix times of the first and last game.
    first: Option<i64>,
    last: Option<i64>,
    /// Files that looked like clips but could not be read (left in place).
    skipped: usize,
    /// Clips in Outplayed's records that were found nowhere.
    missing: usize,
    /// Clips imported earlier, to gather into the archive.
    relocate: usize,
    relocate_gigabytes: f64,
}

/// Where imported clips go: the archive folder setting, or the data folder's clips folder.
pub fn archive_dir(base: &Path, settings: &AppSettings) -> std::path::PathBuf {
    settings.archive_dir.clone().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| base.join("clips"))
}

/// Plan an import: every League clip in Outplayed's records, wherever it is,
/// plus clips in Outplayed's folder (and `folder`, if given) the records miss,
/// all going to the archive folder (`archive` sets it). Remembers the plan.
#[tauri::command(async)]
pub fn outplayed_scan(app: AppHandle, state: State<AppState>, folder: Option<String>, archive: Option<String>) -> Result<ImportSummary, String> {
    let clean = |s: Option<String>| s.map(|f| f.trim().trim_matches('"').to_string()).filter(|f| !f.is_empty()).map(std::path::PathBuf::from);
    let lib = lib(&state)?;
    let mut settings = lib.settings().map_err(|e| e.to_string())?;
    if let Some(a) = clean(archive) {
        if !a.is_absolute() {
            return Err("Enter the archive folder as a full path, e.g. E:\\RiftclipArchive.".into());
        }
        if settings.archive_dir.as_ref() != Some(&a) {
            settings.archive_dir = Some(a);
            lib.save_settings(&settings).map_err(|e| e.to_string())?;
        }
    }
    let archive = archive_dir(&state.base_dir, &settings);
    std::fs::create_dir_all(&archive).map_err(|e| format!("could not use {} as the archive folder: {e}", archive.display()))?;
    let _ = app.asset_protocol_scope().allow_directory(&archive, true);

    let mut folders: Vec<std::path::PathBuf> = engine::import::default_folder().into_iter().filter(|f| f.is_dir()).collect();
    if let Some(f) = clean(folder) {
        if !f.is_dir() {
            return Err(format!("{} was not found.", f.display()));
        }
        folders.push(f);
    }
    let meta = engine::outplayed::load();
    let plan = engine::import::plan_all(&lib, &meta, &folders, &archive).map_err(|e| e.to_string())?;
    let summary = ImportSummary {
        archive: archive.display().to_string(),
        records: !meta.is_empty(),
        games: plan.games.len(),
        clips: plan.clip_count(),
        gigabytes: plan.bytes() as f64 / 1e9,
        drives: plan.drives(),
        first: plan.games.first().map(|g| g.start),
        last: plan.games.last().map(|g| g.start),
        skipped: plan.skipped,
        missing: plan.missing,
        relocate: plan.relocate.len(),
        relocate_gigabytes: plan.relocate_bytes() as f64 / 1e9,
    };
    *state.import_plan.lock().unwrap() = Some(plan);
    Ok(summary)
}

#[derive(Serialize, Clone)]
struct ImportProgress {
    stage: &'static str,
    done: usize,
    total: usize,
    game_start: i64,
}

#[derive(Serialize)]
pub struct ImportResult {
    matches: usize,
    clips: usize,
    failed: Vec<String>,
}

/// Carry out the plan from `outplayed_scan`, reporting "import-progress".
#[tauri::command(async)]
pub fn outplayed_import(app: AppHandle, state: State<AppState>) -> Result<ImportResult, String> {
    let plan = state.import_plan.lock().unwrap().take().ok_or("Look for clips first.")?;
    let mut lib = lib(&state)?;
    let ffmpeg = Ffmpeg::locate(lib.settings().map_err(|e| e.to_string())?.ffmpeg_path.as_deref());
    let mut last = 0usize;
    let archive = archive_dir(&state.base_dir, &lib.settings().map_err(|e| e.to_string())?);
    let report = engine::import::run(&mut lib, &ffmpeg, &archive, &plan, now_unix(), &mut |p| {
        // A stage change, every 1% or so, and the end.
        let step = (p.total / 100).max(5);
        if p.done == p.total || p.done >= last + step || p.done < last || p.done == 0 {
            last = p.done;
            let _ = app.emit("import-progress", ImportProgress { stage: p.stage, done: p.done, total: p.total, game_start: p.game_start });
        }
    })
    .map_err(|e| e.to_string())?;
    crate::log(&state.base_dir, &format!("imported from Outplayed into {}: {} matches, {} clips, {} not moved", archive.display(), report.matches, report.clips, report.failed.len()));
    for f in report.failed.iter().take(20) {
        crate::log(&state.base_dir, &format!("not imported: {f}"));
    }
    state.cloud.kick();
    Ok(ImportResult { matches: report.matches, clips: report.clips, failed: report.failed.into_iter().take(5).collect() })
}

#[derive(Serialize)]
pub struct FillResult {
    /// Filled in from Outplayed's own records, and moments added.
    from_outplayed: usize,
    moments: usize,
    /// Whether the League client was there to read match history from.
    client: bool,
    filled: usize,
    /// Matches still without a champion.
    remaining: usize,
    /// Games read from the match history, and the oldest one's time.
    history: usize,
    oldest: Option<i64>,
}

/// Fill in imported Outplayed matches: first from Outplayed's own records
/// (champion, K/D/A and the moments in each clip), then, for any
/// still without a champion, from the League client's match history if the
/// client is open.
#[tauri::command(async)]
pub fn fill_champions(state: State<AppState>) -> Result<FillResult, String> {
    let mut lib = lib(&state)?;
    let champs = league::ddragon::load(&state.base_dir.join("ddragon")).map(|d| d.champions);
    let name_of = |dd: &str| champs.as_ref().and_then(|c| c.name_for_dd_id(dd)).map(str::to_string);

    let backups = engine::outplayed::backup_files();
    let meta = engine::outplayed::load();
    let applied = engine::outplayed::apply(&mut lib, &meta, &name_of).map_err(|e| e.to_string())?;
    state.cloud.kick();
    crate::log(&state.base_dir, &format!(
        "Outplayed records ({}): {} sessions, {} clips known; {} matches filled in, {} moments added",
        engine::outplayed::describe(&backups), meta.sessions.len(), meta.clips.len(), applied.matches, applied.moments
    ));

    let missing: Vec<i64> = lib.list_matches().map_err(|e| e.to_string())?.into_iter().filter(|m| m.row.champion.is_empty()).map(|m| m.row.started_at).collect();
    let mut result = FillResult { from_outplayed: applied.matches, moments: applied.moments, client: false, filled: 0, remaining: missing.len(), history: 0, oldest: None };
    let Some(&oldest_needed) = missing.iter().min() else { return Ok(result) };
    let (Some(creds), Some(champs)) = (league::process::ProcessWatcher::new().client_credentials(), champs.as_ref()) else { return Ok(result) };
    let client = league::client::LcuClient::new(&creds);
    let Ok(puuid) = client.my_puuid() else { return Ok(result) };
    result.client = true;
    let history = engine::backfill::fetch_history(&client, &puuid, oldest_needed);
    result.filled = engine::backfill::fill_from_history(&mut lib, &history, champs).map_err(|e| e.to_string())?;
    result.remaining = lib.list_matches().map_err(|e| e.to_string())?.iter().filter(|m| m.row.champion.is_empty()).count();
    result.history = history.len();
    result.oldest = history.iter().map(|g| g.created).min();
    crate::log(&state.base_dir, &format!("match history: {} games read (oldest {:?}), {} matches filled in, {} still without a champion", result.history, result.oldest, result.filled, result.remaining));
    Ok(result)
}

#[derive(Serialize)]
pub struct DetectResult {
    filled: usize,
    needed: usize,
    stopped: bool,
    /// Why it stopped by itself (a game started), if it did.
    reason: Option<String>,
}

/// Recognise the champion of imported matches that still have none from the
/// ability icons in their clips, reporting "detect-progress". Matches are
/// saved as they are recognised; `stop_detect` ends it early.
#[tauri::command(async)]
pub fn detect_champions(app: AppHandle, state: State<AppState>) -> Result<DetectResult, String> {
    use std::sync::atomic::Ordering;
    let in_game = || state.status.lock().unwrap().match_id.is_some();
    if in_game() {
        return Err("A match is being recorded. Recognise champions after the game.".into());
    }
    let mut lib = lib(&state)?;
    let ffmpeg = Ffmpeg::locate(lib.settings().map_err(|e| e.to_string())?.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (see Settings → Hotkey and tools).".into());
    }
    let _ = app.emit("detect-progress", ImportProgress { stage: "Getting the ability icons", done: 0, total: 1, game_start: 0 });
    let icons = league::ddragon::ability_icons(&state.base_dir.join("ddragon")).ok_or("Could not get the ability icons from Riot's Data Dragon (no internet connection?).")?;
    let m = engine::champdetect::matcher(&icons);
    // Places found by earlier versions could be in the scenery: start afresh.
    let _ = std::fs::remove_file(state.base_dir.join("champion-layouts.json"));
    let layouts_file = state.base_dir.join("champion-layouts-2.json");
    let mut layouts = engine::champdetect::Layouts::load(&layouts_file);
    state.detect_stop.store(false, Ordering::Relaxed);
    let mut last = (0usize, "");
    let mut game_started = false;
    let report = engine::champdetect::run(&mut lib, &ffmpeg, &m, &mut layouts, &layouts_file, &state.detect_stop, &mut |p| {
        // It uses every core, so give way to a game.
        if in_game() {
            game_started = true;
            state.detect_stop.store(true, Ordering::Relaxed);
        }
        let step = (p.total / 200).max(1);
        if p.stage != last.1 || p.done == p.total || p.done >= last.0 + step || p.done < last.0 {
            last = (p.done, p.stage);
            let _ = app.emit("detect-progress", ImportProgress { stage: p.stage, done: p.done, total: p.total, game_start: p.game_start });
        }
    })
    .map_err(|e| e.to_string())?;
    crate::log(&state.base_dir, &format!(
        "recognised champions from video: {} of {} matches filled in, {} ability bar layouts known ({} new){}",
        report.filled, report.needed, layouts.count(), report.layouts_found, if report.stopped { ", stopped early" } else { "" }
    ));
    for note in &report.notes {
        crate::log(&state.base_dir, &format!("  {note}"));
    }
    state.cloud.kick();
    Ok(DetectResult {
        filled: report.filled,
        needed: report.needed,
        stopped: report.stopped,
        reason: game_started.then(|| "A game started.".to_string()),
    })
}

#[tauri::command]
pub fn stop_detect(state: State<AppState>) {
    state.detect_stop.store(true, std::sync::atomic::Ordering::Relaxed);
}

// ---------------------------------------------------------------- updates

/// The last update check (made in the background), if any.
#[tauri::command]
pub fn update_status(state: State<AppState>) -> Option<Result<crate::update::UpdateInfo, String>> {
    state.update.lock().unwrap().clone()
}

/// Check for updates now.
#[tauri::command(async)]
pub fn update_check(state: State<AppState>) -> Result<crate::update::UpdateInfo, String> {
    let result = crate::update::check(now_unix());
    *state.update.lock().unwrap() = Some(result.clone());
    result
}

/// Pull and install the update in a PowerShell window; Riftclips quits and
/// starts again when it is done. Refused while a match is being recorded.
#[tauri::command]
pub fn update_install(state: State<AppState>) -> Result<(), String> {
    if state.status.lock().unwrap().match_id.is_some() {
        return Err("A match is being recorded. Update after the game.".into());
    }
    crate::log(&state.base_dir, "installing an update (install.ps1 -Pull)");
    crate::update::install()
}

// ---- online match history

#[derive(Serialize)]
pub struct CloudInfo {
    signed_in: bool,
    email: String,
    /// Matches uploaded so far.
    uploaded: usize,
    #[serde(flatten)]
    status: crate::cloud_sync::CloudStatus,
}

#[tauri::command]
pub fn cloud_status(state: State<AppState>) -> Result<CloudInfo, String> {
    let lib = lib(&state)?;
    let session = cloud::load_session(&lib);
    let mut status = state.cloud.status.lock().unwrap().clone();
    if let Ok(clips) = lib.cloud_clips() {
        status.clips_online = clips.len();
        status.clips_bytes = clips.values().map(|c| c.2).sum();
    }
    Ok(CloudInfo {
        signed_in: session.is_some(),
        email: session.map(|s| s.email).unwrap_or_default(),
        uploaded: lib.cloud_synced().map(|m| m.len()).unwrap_or(0),
        status,
    })
}

/// Email a sign-in code. Stores the project URL and key in the settings.
#[tauri::command(async)]
pub fn cloud_send_code(state: State<AppState>, url: String, anon_key: String, email: String) -> Result<(), String> {
    let config = cloud::Config::new(&url, &anon_key).map_err(|e| e.to_string())?;
    let lib = lib(&state)?;
    let mut settings = lib.settings().map_err(|e| e.to_string())?;
    settings.cloud.url = config.url.clone();
    settings.cloud.anon_key = config.anon_key.clone();
    lib.save_settings(&settings).map_err(|e| e.to_string())?;
    cloud::Client::new(config).and_then(|c| c.send_code(&email)).map_err(|e| e.to_string())
}

/// Sign in with email and password (set on the website), then upload the
/// library. Stores the project URL and key in the settings.
#[tauri::command(async)]
pub fn cloud_sign_in(state: State<AppState>, url: String, anon_key: String, email: String, password: String) -> Result<(), String> {
    let config = cloud::Config::new(&url, &anon_key).map_err(|e| e.to_string())?;
    let lib = lib(&state)?;
    let mut settings = lib.settings().map_err(|e| e.to_string())?;
    settings.cloud.url = config.url.clone();
    settings.cloud.anon_key = config.anon_key.clone();
    lib.save_settings(&settings).map_err(|e| e.to_string())?;
    let session = cloud::Client::new(config).and_then(|c| c.sign_in_password(&email, &password)).map_err(|e| e.to_string())?;
    signed_in(&state, &lib, session)
}

fn signed_in(state: &AppState, lib: &Library, session: cloud::Session) -> Result<(), String> {
    // Another account (or project) holds none of what was uploaded before.
    if cloud::load_session(lib).is_none_or(|old| old.user_id != session.user_id) {
        lib.clear_cloud_synced().map_err(|e| e.to_string())?;
    }
    cloud::save_session(lib, &session).map_err(|e| e.to_string())?;
    crate::log(&state.base_dir, "online history: signed in");
    state.cloud.upload(false);
    Ok(())
}

/// Sign in with the emailed code, then upload the library.
#[tauri::command(async)]
pub fn cloud_verify(state: State<AppState>, email: String, code: String) -> Result<(), String> {
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let client = cloud::Config::new(&settings.cloud.url, &settings.cloud.anon_key).and_then(cloud::Client::new).map_err(|e| e.to_string())?;
    let session = client.verify(&email, &code).map_err(|e| e.to_string())?;
    signed_in(&state, &lib, session)
}

/// Upload changes now, or every match again with `full`.
#[tauri::command]
pub fn cloud_upload(state: State<AppState>, full: bool) {
    state.cloud.upload(full);
}

#[tauri::command]
pub fn cloud_stop(state: State<AppState>) {
    state.cloud.stop.store(true, std::sync::atomic::Ordering::Relaxed);
}

/// Sign out here. What was uploaded stays online.
#[tauri::command]
pub fn cloud_sign_out(state: State<AppState>) -> Result<(), String> {
    state.cloud.stop.store(true, std::sync::atomic::Ordering::Relaxed);
    cloud::sign_out(&lib(&state)?).map_err(|e| e.to_string())?;
    crate::log(&state.base_dir, "online history: signed out");
    Ok(())
}

/// Every match with the facts the analytics page works from.
#[tauri::command(async)]
pub fn insight_matches(state: State<AppState>) -> Result<Vec<library::insights::InsightMatch>, String> {
    library::insights::all(&lib(&state)?).map_err(|e| e.to_string())
}

/// Cut every clip again from its match's recording, where that is still kept,
/// so its sound is in step with the picture (older cuts could be up to a
/// second apart). Reports progress as "recut-progress".
#[tauri::command(async)]
pub fn recut_clips(app: AppHandle, state: State<AppState>) -> Result<manage::RecutReport, String> {
    let lib = lib(&state)?;
    let settings = lib.settings().map_err(|e| e.to_string())?;
    let ffmpeg = Ffmpeg::locate(settings.ffmpeg_path.as_deref());
    if !ffmpeg.is_available() {
        return Err("ffmpeg was not found (see Settings › Hotkey and tools).".into());
    }
    let recording = state.status.lock().unwrap().match_id;
    let report = manage::recut_clips(&lib, &ffmpeg, recording, &settings.audio, &mut |done, total| {
        let _ = app.emit("recut-progress", (done, total));
    })?;
    state.cloud.kick();
    crate::log(&state.base_dir, &format!("clips cut again: {} done, {} without a recording, {} failed", report.recut, report.no_recording, report.failed.len()));
    for f in report.failed.iter().take(20) {
        crate::log(&state.base_dir, &format!("  not cut again: {f}"));
    }
    Ok(report)
}
