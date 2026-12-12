//! SQLite storage.

use crate::retention::Recording;
use crate::settings::AppSettings;
use crate::{Error, Result};
use league::{EventType, Involvement};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::path::Path;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS matches (
    id              INTEGER PRIMARY KEY,
    started_at      INTEGER NOT NULL,          -- unix seconds
    duration        REAL    NOT NULL DEFAULT 0, -- recording length, seconds
    champion        TEXT    NOT NULL DEFAULT '',
    game_mode       TEXT    NOT NULL DEFAULT '',
    queue           TEXT    NOT NULL DEFAULT '',
    result          TEXT    NOT NULL DEFAULT '', -- 'win', 'loss' or ''
    recording_path  TEXT,                       -- NULL once deleted by retention
    recording_bytes INTEGER NOT NULL DEFAULT 0,
    thumbnail_path  TEXT
);
CREATE TABLE IF NOT EXISTS players (
    id        INTEGER PRIMARY KEY,
    match_id  INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    team      TEXT    NOT NULL DEFAULT '',
    is_me     INTEGER NOT NULL DEFAULT 0,
    name      TEXT    NOT NULL DEFAULT '',
    champion  TEXT    NOT NULL DEFAULT '',
    position  TEXT    NOT NULL DEFAULT '',
    rank_tier TEXT    NOT NULL DEFAULT '',
    rank_division TEXT NOT NULL DEFAULT '',
    rank_lp   INTEGER NOT NULL DEFAULT 0,
    wins      INTEGER NOT NULL DEFAULT 0,
    losses    INTEGER NOT NULL DEFAULT 0,
    kills     INTEGER NOT NULL DEFAULT 0,
    deaths    INTEGER NOT NULL DEFAULT 0,
    assists   INTEGER NOT NULL DEFAULT 0,
    cs        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS players_match ON players(match_id);
CREATE TABLE IF NOT EXISTS events (
    id            INTEGER PRIMARY KEY,
    match_id      INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    game_event_id INTEGER,               -- NULL for manual marks
    type          TEXT    NOT NULL,
    involvement   TEXT    NOT NULL,
    rec_time      REAL    NOT NULL,      -- seconds into the recording
    game_time     REAL    NOT NULL,
    detail        TEXT    NOT NULL DEFAULT '',
    UNIQUE (match_id, game_event_id)
);
CREATE INDEX IF NOT EXISTS events_match ON events(match_id, rec_time);
CREATE TABLE IF NOT EXISTS clips (
    id         INTEGER PRIMARY KEY,
    match_id   INTEGER REFERENCES matches(id) ON DELETE SET NULL,
    start_time REAL    NOT NULL,
    end_time   REAL    NOT NULL,
    path       TEXT    NOT NULL,
    thumbnail_path TEXT,
    title      TEXT    NOT NULL DEFAULT '',
    auto       INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS clips_match ON clips(match_id);
CREATE INDEX IF NOT EXISTS clips_recent ON clips(created_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS gold_samples (
    match_id  INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    rec_time  REAL    NOT NULL,   -- seconds into the recording
    game_time REAL    NOT NULL,
    diff      INTEGER NOT NULL    -- my team's item gold minus the enemy team's
);
CREATE INDEX IF NOT EXISTS gold_samples_match ON gold_samples(match_id, rec_time);
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
-- What the online match history holds: one row per uploaded match, with
-- hashes of what was sent. No foreign key, so deleted matches stay listed
-- until they are deleted online too.
CREATE TABLE IF NOT EXISTS cloud_sync (
    match_id INTEGER PRIMARY KEY,
    hash     TEXT NOT NULL
);
-- Clips in the online history: their web copy's hash and size, and a hash
-- of what was said about them (title, favorite, ...).
CREATE TABLE IF NOT EXISTS cloud_clips (
    clip_id   INTEGER PRIMARY KEY,
    file_hash TEXT NOT NULL,
    meta_hash TEXT NOT NULL,
    bytes     INTEGER NOT NULL DEFAULT 0
);
";

#[derive(Debug, Clone, Default)]
pub struct NewMatch {
    pub started_at: i64,
    pub champion: String,
    pub game_mode: String,
    pub recording_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MatchRow {
    pub id: i64,
    pub started_at: i64,
    pub duration: f64,
    pub champion: String,
    pub game_mode: String,
    pub queue: String,
    pub result: String,
    pub recording_path: Option<String>,
    pub recording_bytes: i64,
    pub thumbnail_path: Option<String>,
    /// The League client's region (e.g. "NA"), for op.gg links; empty if unknown.
    pub region: String,
    /// What each audio track of the recording holds (see `audiomix`);
    /// empty for recordings with one track made before this was kept.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub audio_tracks: Vec<String>,
}

/// A match plus the numbers the match list shows.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MatchSummary {
    #[serde(flatten)]
    pub row: MatchRow,
    pub kills: i64,
    pub deaths: i64,
    pub assists: i64,
    pub clip_count: i64,
    /// The account that played: my Riot ID ("Name#TAG"), or my name in the
    /// game when the Riot ID is unknown; empty without player information.
    pub account: String,
}

/// A match's timeline from the League client, with which of the match's
/// players (by their place in `players()`) each participant id (1-10) is.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct MatchTimeline {
    pub timeline: league::timeline::Timeline,
    /// `players[participant id - 1]`: index into the match's players, or -1.
    pub players: Vec<i64>,
}

fn build_text(b: &Option<league::lcu::PlayerBuild>) -> String {
    b.as_ref().and_then(|b| serde_json::to_string(b).ok()).unwrap_or_default()
}

fn is_zero(n: &i64) -> bool {
    *n == 0
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct PlayerRow {
    pub team: String,
    /// Full Riot ID ("Name#TAG"), or empty if unknown.
    pub riot_id: String,
    pub is_me: bool,
    pub name: String,
    pub champion: String,
    pub position: String,
    pub rank_tier: String,
    pub rank_division: String,
    pub rank_lp: i64,
    pub wins: i64,
    pub losses: i64,
    pub kills: i64,
    pub deaths: i64,
    pub assists: i64,
    pub cs: i64,
    /// Mastery of the champion played (0 when unknown).
    pub mastery_level: i64,
    pub mastery_points: i64,
    /// Summoner profile icon id (0 when unknown).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub profile_icon: i64,
    /// Items, runes and end-of-game numbers, once read from the League
    /// client's match history after the game.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<league::lcu::PlayerBuild>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewEvent {
    pub game_event_id: Option<i64>,
    pub ty: EventType,
    pub involvement: Involvement,
    pub rec_time: f64,
    pub game_time: f64,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EventRow {
    pub id: i64,
    pub match_id: i64,
    pub game_event_id: Option<i64>,
    #[serde(rename = "type")]
    pub ty: EventType,
    pub involvement: Involvement,
    pub rec_time: f64,
    pub game_time: f64,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewClip {
    pub match_id: Option<i64>,
    pub start: f64,
    pub end: f64,
    pub path: String,
    pub thumbnail_path: Option<String>,
    pub title: String,
    pub auto: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ClipRow {
    pub id: i64,
    /// Starred by the user; shown in Favorites.
    pub favorite: bool,
    pub match_id: Option<i64>,
    pub start: f64,
    pub end: f64,
    pub path: String,
    pub thumbnail_path: Option<String>,
    pub title: String,
    pub auto: bool,
    pub created_at: i64,
    /// The clip's sound (an `audiomix` preset); empty for the recording's own.
    pub audio: String,
    /// On the website: 0 by the rules (favorites, recent days), 1 always, -1 never.
    pub web: i64,
    /// What each audio track of the clip file holds (see `audiomix`): the
    /// clip's sound first, then each source; empty for one-track clips.
    pub audio_tracks: Vec<String>,
}

/// Add a column to an existing table if it is not there yet.
/// Add a column if it is missing; true when it was added.
fn add_column(conn: &Connection, table: &str, column: &str, decl: &str) -> rusqlite::Result<bool> {
    let exists = conn
        .prepare(&format!("PRAGMA table_info({table})"))?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|c| c.ok())
        .any(|c| c == column);
    if !exists {
        conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {decl}"))?;
    }
    Ok(!exists)
}

/// Moments of a later part of a rejoined match get their game ids shifted by
/// a multiple of this, so they never clash with an earlier part's.
pub const PART_ID_STEP: i64 = 1_000_000;

pub struct Library {
    conn: Connection,
}

const MATCH_COLS: &str =
    "m.id, m.started_at, m.duration, m.champion, m.game_mode, m.queue, m.result, m.recording_path, m.recording_bytes, m.thumbnail_path, m.region, m.audio_tracks";

fn match_row(r: &Row) -> rusqlite::Result<MatchRow> {
    Ok(MatchRow {
        id: r.get(0)?,
        started_at: r.get(1)?,
        duration: r.get(2)?,
        champion: r.get(3)?,
        game_mode: r.get(4)?,
        queue: r.get(5)?,
        result: r.get(6)?,
        recording_path: r.get(7)?,
        recording_bytes: r.get(8)?,
        thumbnail_path: r.get(9)?,
        region: r.get(10)?,
        audio_tracks: serde_json::from_str(&r.get::<_, String>(11)?).unwrap_or_default(),
    })
}

fn clip_row(r: &Row) -> rusqlite::Result<ClipRow> {
    Ok(ClipRow {
        id: r.get(0)?,
        match_id: r.get(1)?,
        start: r.get(2)?,
        end: r.get(3)?,
        path: r.get(4)?,
        thumbnail_path: r.get(5)?,
        title: r.get(6)?,
        auto: r.get(7)?,
        created_at: r.get(8)?,
        favorite: r.get(9)?,
        audio: r.get(10)?,
        web: r.get(11)?,
        audio_tracks: serde_json::from_str(&r.get::<_, String>(12)?).unwrap_or_default(),
    })
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct ClipQuery {
    pub filter: String,
    pub search: String,
    pub champion: String,
    pub involvement: String,
    pub since: i64,
    pub until: i64,
    pub offset: u32,
}

const CLIP_COLS: &str = "id, match_id, start_time, end_time, path, thumbnail_path, title, auto, created_at, favorite, audio, web, audio_tracks";

impl Library {
    pub fn open(path: &Path) -> Result<Self> {
        Self::init(Connection::open(path)?)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
        conn.execute_batch(SCHEMA)?;
        // Columns added after the first release.
        add_column(&conn, "matches", "region", "TEXT NOT NULL DEFAULT ''")?;
        add_column(&conn, "matches", "audio_tracks", "TEXT NOT NULL DEFAULT ''")?;
        add_column(&conn, "clips", "audio", "TEXT NOT NULL DEFAULT ''")?;
        add_column(&conn, "clips", "web", "INTEGER NOT NULL DEFAULT 0")?;
        add_column(&conn, "clips", "audio_tracks", "TEXT NOT NULL DEFAULT ''")?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS timelines (
                match_id INTEGER PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
                data TEXT NOT NULL
             );",
        )?;
        add_column(&conn, "players", "riot_id", "TEXT NOT NULL DEFAULT ''")?;
        add_column(&conn, "clips", "favorite", "INTEGER NOT NULL DEFAULT 0")?;
        // Whether the after-match work (finalize, picture, automatic clips)
        // completed. Matches from before this column whose recording is kept
        // but that have no automatic clips are finished once more.
        add_column(&conn, "matches", "audio_shift_ms", "REAL NOT NULL DEFAULT 0")?;
        add_column(&conn, "players", "mastery_level", "INTEGER NOT NULL DEFAULT 0")?;
        add_column(&conn, "players", "mastery_points", "INTEGER NOT NULL DEFAULT 0")?;
        add_column(&conn, "players", "profile_icon", "INTEGER NOT NULL DEFAULT 0")?;
        add_column(&conn, "players", "build", "TEXT NOT NULL DEFAULT ''")?;
        // My lead over my lane opponent (item gold), for par; NULL before this.
        add_column(&conn, "gold_samples", "lane_diff", "INTEGER")?;
        if add_column(&conn, "matches", "post_done", "INTEGER NOT NULL DEFAULT 1")? {
            conn.execute_batch(
                "UPDATE matches SET post_done = 0 WHERE recording_path IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM clips c WHERE c.match_id = matches.id AND c.auto = 1)",
            )?;
        }
        let lib = Library { conn };
        lib.tidy_unit_names()?;
        Ok(lib)
    }

    /// Earlier versions stored raw game names such as
    /// `Turret_TChaos_L1_P0_…`; rewrite them as readable ones.
    fn tidy_unit_names(&self) -> Result<()> {
        let pattern = "(detail LIKE '%Turret#_%' ESCAPE '#' OR detail LIKE '%Minion#_%' ESCAPE '#'
                        OR detail LIKE '%Barracks#_%' ESCAPE '#' OR detail LIKE '%SRU#_%' ESCAPE '#')";
        let my_team = |match_id: Option<i64>| -> String {
            match_id
                .and_then(|id| {
                    self.conn
                        .query_row("SELECT team FROM players WHERE match_id = ?1 AND is_me = 1", [id], |r| r.get::<_, String>(0))
                        .ok()
                })
                .unwrap_or_default()
        };
        for (table, col) in [("events", "detail"), ("clips", "title")] {
            let sql = format!("SELECT id, match_id, {col} FROM {table} WHERE {}", pattern.replace("detail", col));
            let rows: Vec<(i64, Option<i64>, String)> = self
                .conn
                .prepare(&sql)?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<rusqlite::Result<_>>()?;
            for (id, match_id, text) in rows {
                let tidy = league::events::tidy_text(&text, &my_team(match_id));
                if tidy != text {
                    self.conn.execute(&format!("UPDATE {table} SET {col} = ?2 WHERE id = ?1"), params![id, tidy])?;
                }
            }
        }
        Ok(())
    }

    // ---- matches

    pub fn insert_match(&self, m: &NewMatch) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO matches (started_at, champion, game_mode, recording_path, post_done) VALUES (?1, ?2, ?3, ?4, 0)",
            params![m.started_at, m.champion, m.game_mode, m.recording_path],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Record how the match ended. `result` is "win", "loss" or "".
    pub fn finish_match(&self, id: i64, duration: f64, result: &str) -> Result<()> {
        self.changed(self.conn.execute(
            "UPDATE matches SET duration = ?2, result = ?3 WHERE id = ?1",
            params![id, duration, result],
        )?)
    }

    pub fn set_match_queue(&self, id: i64, queue: &str) -> Result<()> {
        self.changed(self.conn.execute("UPDATE matches SET queue = ?2 WHERE id = ?1", params![id, queue])?)
    }

    /// Point the match at its (remuxed) recording, or clear it with `None`.
    pub fn set_recording(&self, id: i64, path: Option<&str>, bytes: u64) -> Result<()> {
        self.changed(self.conn.execute(
            "UPDATE matches SET recording_path = ?2, recording_bytes = ?3 WHERE id = ?1",
            params![id, path, bytes as i64],
        )?)
    }

    /// Record what each audio track of the match's recording holds.
    pub fn set_match_audio_tracks(&self, id: i64, tracks: &[String]) -> Result<()> {
        let text = if tracks.is_empty() { String::new() } else { serde_json::to_string(tracks).unwrap_or_default() };
        self.changed(self.conn.execute("UPDATE matches SET audio_tracks = ?2 WHERE id = ?1", params![id, text])?)
    }

    /// Store a match's timeline from the League client.
    pub fn set_timeline(&self, match_id: i64, t: &MatchTimeline) -> Result<()> {
        let text = serde_json::to_string(t)?;
        self.conn.execute("INSERT OR REPLACE INTO timelines (match_id, data) VALUES (?1, ?2)", params![match_id, text])?;
        Ok(())
    }

    /// A match's timeline, if it has been read.
    pub fn timeline(&self, match_id: i64) -> Result<Option<MatchTimeline>> {
        let text: Option<String> = self.conn.query_row("SELECT data FROM timelines WHERE match_id = ?1", [match_id], |r| r.get(0)).optional()?;
        Ok(text.and_then(|t| serde_json::from_str(&t).ok()))
    }

    /// Ids of the matches that have a timeline.
    pub fn timeline_ids(&self) -> Result<std::collections::HashSet<i64>> {
        let mut stmt = self.conn.prepare("SELECT match_id FROM timelines")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Record what each audio track of a clip's file holds.
    pub fn set_clip_audio_tracks(&self, id: i64, tracks: &[String]) -> Result<()> {
        let text = if tracks.len() < 2 { String::new() } else { serde_json::to_string(tracks).unwrap_or_default() };
        self.changed(self.conn.execute("UPDATE clips SET audio_tracks = ?2 WHERE id = ?1", params![id, text])?)
    }

    /// Whether a clip goes on the website: 0 by the rules, 1 always, -1 never.
    pub fn set_clip_web(&self, id: i64, web: i64) -> Result<()> {
        self.changed(self.conn.execute("UPDATE clips SET web = ?2 WHERE id = ?1", params![id, web.clamp(-1, 1)])?)
    }

    /// Set a clip's sound (an `audiomix` preset; empty for the recording's own).
    pub fn set_clip_audio(&self, id: i64, audio: &str) -> Result<()> {
        self.changed(self.conn.execute("UPDATE clips SET audio = ?2 WHERE id = ?1", params![id, audio])?)
    }

    pub fn set_match_region(&self, id: i64, region: &str) -> Result<()> {
        self.changed(self.conn.execute("UPDATE matches SET region = ?2 WHERE id = ?1", params![id, region])?)
    }

    pub fn set_match_thumbnail(&self, id: i64, path: &str) -> Result<()> {
        self.changed(self.conn.execute("UPDATE matches SET thumbnail_path = ?2 WHERE id = ?1", params![id, path])?)
    }

    /// A match that started at exactly this time in this game mode (used so
    /// an interrupted import reuses the match it already made).
    pub fn find_match(&self, started_at: i64, game_mode: &str) -> Result<Option<i64>> {
        Ok(self
            .conn
            .query_row("SELECT id FROM matches WHERE started_at = ?1 AND game_mode = ?2 LIMIT 1", params![started_at, game_mode], |r| r.get(0))
            .optional()?)
    }

    pub fn set_match_champion(&self, id: i64, champion: &str) -> Result<()> {
        self.changed(self.conn.execute("UPDATE matches SET champion = ?2 WHERE id = ?1", params![id, champion])?)
    }

    pub fn set_match_result(&self, id: i64, result: &str) -> Result<()> {
        self.changed(self.conn.execute("UPDATE matches SET result = ?2 WHERE id = ?1", params![id, result])?)
    }

    /// Point a clip at its file (and thumbnail) after it was moved.
    /// Where a clip starts in its match (it was cut again and starts elsewhere).
    pub fn set_clip_start(&self, id: i64, start: f64) -> Result<()> {
        self.changed(self.conn.execute("UPDATE clips SET start_time = ?2 WHERE id = ?1", params![id, start])?)
    }

    pub fn set_clip_paths(&self, id: i64, path: &str, thumbnail: Option<&str>) -> Result<()> {
        self.changed(self.conn.execute("UPDATE clips SET path = ?2, thumbnail_path = ?3 WHERE id = ?1", params![id, path, thumbnail])?)
    }

    /// The most recently started match.
    pub fn latest_match(&self) -> Result<Option<MatchRow>> {
        Ok(self
            .conn
            .query_row(&format!("SELECT {MATCH_COLS} FROM matches m ORDER BY m.started_at DESC, m.id DESC LIMIT 1"), [], match_row)
            .optional()?)
    }

    /// The furthest game clock seen for a match (from its moments and gold
    /// samples), or 0.
    pub fn last_game_time(&self, match_id: i64) -> Result<f64> {
        Ok(self.conn.query_row(
            "SELECT MAX(COALESCE((SELECT MAX(game_time) FROM events WHERE match_id = ?1), 0),
                        COALESCE((SELECT MAX(game_time) FROM gold_samples WHERE match_id = ?1), 0))",
            [match_id],
            |r| r.get(0),
        )?)
    }

    /// Is this moment already stored for the match (same description at the
    /// same game clock)?
    pub fn has_event_like(&self, match_id: i64, detail: &str, game_time: f64) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM events WHERE match_id = ?1 AND detail = ?2 AND ABS(game_time - ?3) < 0.01)",
            params![match_id, detail, game_time],
            |r| r.get(0),
        )?)
    }

    /// How many times the game was rejoined (markers stored), for id shifts.
    pub fn rejoin_count(&self, match_id: i64) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM events WHERE match_id = ?1 AND type = 'manual' AND detail LIKE 'Game rejoined%'",
            [match_id],
            |r| r.get(0),
        )?)
    }

    /// A match is being recorded again (the game was rejoined): its
    /// after-match work has to run again.
    pub fn reopen_match(&self, id: i64) -> Result<()> {
        self.changed(self.conn.execute("UPDATE matches SET post_done = 0 WHERE id = ?1", [id])?)
    }

    /// Fold match `b` into match `a`: `b` is the rest of the same game
    /// (rejoined after a crash), recorded separately and starting `offset`
    /// seconds into `a`'s recording once the two are joined. Moments the game
    /// sent twice are kept once; `b`'s moments, gold samples and clips move
    /// to `a` shifted by `offset`; the scoreboard and result come from `b`.
    /// `recording` is the joined file. `b` is deleted.
    pub fn merge_matches(&mut self, a: i64, b: i64, offset: f64, recording: &str, bytes: u64) -> Result<()> {
        let second = self.get_match(b)?;
        let first = self.get_match(a)?;
        let tx = self.conn.transaction()?;
        // The same moment: same description at the same game clock (the
        // game's own ids may start over after a reconnect).
        tx.execute(
            "DELETE FROM events WHERE match_id = ?2 AND game_event_id IS NOT NULL AND EXISTS (
               SELECT 1 FROM events x WHERE x.match_id = ?1 AND x.detail = events.detail AND ABS(x.game_time - events.game_time) < 0.01)",
            params![a, b],
        )?;
        // Keep the rest apart from the first part's ids.
        tx.execute(
            "UPDATE events SET match_id = ?1, rec_time = rec_time + ?3,
               game_event_id = CASE WHEN game_event_id IS NULL THEN NULL ELSE game_event_id + ?4 END
             WHERE match_id = ?2",
            params![a, b, offset, PART_ID_STEP],
        )?;
        tx.execute(
            "INSERT INTO events (match_id, game_event_id, type, involvement, rec_time, game_time, detail)
             VALUES (?1, NULL, 'manual', 'none', ?2, 0, 'Game rejoined (the time it was closed is skipped)')",
            params![a, offset],
        )?;
        tx.execute("UPDATE gold_samples SET match_id = ?1, rec_time = rec_time + ?3 WHERE match_id = ?2", params![a, b, offset])?;
        tx.execute("UPDATE clips SET match_id = ?1, start_time = start_time + ?3, end_time = end_time + ?3 WHERE match_id = ?2", params![a, b, offset])?;
        tx.execute("DELETE FROM players WHERE match_id = ?1", [a])?;
        tx.execute("UPDATE players SET match_id = ?1 WHERE match_id = ?2", params![a, b])?;
        tx.execute(
            "UPDATE matches SET duration = ?2, result = ?3, queue = ?4, region = ?5, recording_path = ?6, recording_bytes = ?7, post_done = 1 WHERE id = ?1",
            params![
                a,
                offset + second.duration,
                second.result,
                if first.queue.is_empty() { &second.queue } else { &first.queue },
                if first.region.is_empty() { &second.region } else { &first.region },
                recording,
                bytes as i64
            ],
        )?;
        tx.execute("DELETE FROM matches WHERE id = ?1", [b])?;
        tx.commit()?;
        Ok(())
    }

    /// How many ms this match's sound was moved earlier (recording and clips).
    pub fn audio_shift(&self, id: i64) -> Result<f64> {
        self.conn.query_row("SELECT audio_shift_ms FROM matches WHERE id = ?1", [id], |r| r.get(0)).optional()?.ok_or(Error::NotFound)
    }

    pub fn set_audio_shift(&self, id: i64, ms: f64) -> Result<()> {
        self.changed(self.conn.execute("UPDATE matches SET audio_shift_ms = ?2 WHERE id = ?1", params![id, ms])?)
    }

    /// The after-match work for this match is complete.
    pub fn set_post_done(&self, id: i64) -> Result<()> {
        self.changed(self.conn.execute("UPDATE matches SET post_done = 1 WHERE id = ?1", [id])?)
    }

    /// Matches whose after-match work never completed (e.g. the app was
    /// closed while it ran), oldest first.
    pub fn unfinished_matches(&self) -> Result<Vec<i64>> {
        let mut st = self.conn.prepare("SELECT id FROM matches WHERE post_done = 0 ORDER BY started_at, id")?;
        let ids = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<i64>>>()?;
        Ok(ids)
    }

    pub fn get_match(&self, id: i64) -> Result<MatchRow> {
        self.conn
            .query_row(&format!("SELECT {MATCH_COLS} FROM matches m WHERE m.id = ?1"), [id], match_row)
            .optional()?
            .ok_or(Error::NotFound)
    }

    /// Newest first, with my K/D/A (from events) and the number of clips.
    pub fn list_matches(&self) -> Result<Vec<MatchSummary>> {
        // One pass over each table (grouped), not a lookup per match: with
        // thousands of matches and moments this is many times faster.
        // K/D/A counts my kill moments; a match without any uses the score
        // stored for me (imports).
        let sql = format!(
            "SELECT {MATCH_COLS},
                CASE WHEN COALESCE(e.any_kill, 0) > 0 THEN e.k ELSE COALESCE(p.kills, 0) END,
                CASE WHEN COALESCE(e.any_kill, 0) > 0 THEN e.d ELSE COALESCE(p.deaths, 0) END,
                CASE WHEN COALESCE(e.any_kill, 0) > 0 THEN e.a ELSE COALESCE(p.assists, 0) END,
                COALESCE(c.n, 0),
                CASE WHEN p.riot_id <> '' THEN p.riot_id ELSE p.name END
             FROM matches m
             LEFT JOIN (SELECT match_id,
                               SUM(type = 'champion_kill' AND involvement = 'killer') AS k,
                               SUM(type = 'champion_kill' AND involvement = 'victim') AS d,
                               SUM(type = 'champion_kill' AND involvement = 'assist') AS a,
                               SUM(type = 'champion_kill') AS any_kill
                        FROM events GROUP BY match_id) e ON e.match_id = m.id
             LEFT JOIN (SELECT match_id, COUNT(*) AS n FROM clips GROUP BY match_id) c ON c.match_id = m.id
             LEFT JOIN (SELECT match_id, MIN(id) AS id FROM players WHERE is_me = 1 GROUP BY match_id) me ON me.match_id = m.id
             LEFT JOIN players p ON p.id = me.id
             ORDER BY m.started_at DESC, m.id DESC"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            Ok(MatchSummary {
                row: match_row(r)?,
                kills: r.get(12)?,
                deaths: r.get(13)?,
                assists: r.get(14)?,
                clip_count: r.get(15)?,
                account: r.get::<_, Option<String>>(16)?.unwrap_or_default(),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Delete a match with its players and events. Its clips are kept.
    pub fn delete_match(&self, id: i64) -> Result<()> {
        self.conn.execute("DELETE FROM timelines WHERE match_id = ?1", [id])?;
        self.changed(self.conn.execute("DELETE FROM matches WHERE id = ?1", [id])?)
    }

    /// Matches that still have a recording on disk, for retention planning.
    pub fn recordings(&self) -> Result<Vec<Recording>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, started_at, recording_bytes FROM matches WHERE recording_path IS NOT NULL")?;
        let rows = stmt.query_map([], |r| {
            Ok(Recording { match_id: r.get(0)?, started_at: r.get(1)?, bytes: r.get::<_, i64>(2)?.max(0) as u64 })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    // ---- players

    /// Replace the player list of a match.
    pub fn set_players(&mut self, match_id: i64, players: &[PlayerRow]) -> Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM players WHERE match_id = ?1", [match_id])?;
        for p in players {
            tx.execute(
                "INSERT INTO players (match_id, team, is_me, name, champion, position, rank_tier, rank_division,
                                      rank_lp, wins, losses, kills, deaths, assists, cs, riot_id, mastery_level, mastery_points, profile_icon, build)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
                params![
                    match_id, p.team, p.is_me, p.name, p.champion, p.position, p.rank_tier, p.rank_division,
                    p.rank_lp, p.wins, p.losses, p.kills, p.deaths, p.assists, p.cs, p.riot_id, p.mastery_level, p.mastery_points,
                    p.profile_icon, build_text(&p.build)
                ],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn players(&self, match_id: i64) -> Result<Vec<PlayerRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT team, is_me, name, champion, position, rank_tier, rank_division, rank_lp, wins, losses,
                    kills, deaths, assists, cs, riot_id, mastery_level, mastery_points, profile_icon, build
             FROM players WHERE match_id = ?1 ORDER BY id",
        )?;
        let rows = stmt.query_map([match_id], |r| {
            Ok(PlayerRow {
                team: r.get(0)?,
                is_me: r.get(1)?,
                name: r.get(2)?,
                champion: r.get(3)?,
                position: r.get(4)?,
                rank_tier: r.get(5)?,
                rank_division: r.get(6)?,
                rank_lp: r.get(7)?,
                wins: r.get(8)?,
                losses: r.get(9)?,
                kills: r.get(10)?,
                deaths: r.get(11)?,
                assists: r.get(12)?,
                cs: r.get(13)?,
                riot_id: r.get(14)?,
                mastery_level: r.get(15)?,
                mastery_points: r.get(16)?,
                profile_icon: r.get(17)?,
                build: serde_json::from_str(&r.get::<_, String>(18)?).ok(),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Store builds for a match's players, by their place in `players()`
    /// order; players without one keep what they have.
    pub fn set_player_builds(&mut self, match_id: i64, builds: &[Option<league::lcu::PlayerBuild>]) -> Result<()> {
        let tx = self.conn.transaction()?;
        let ids: Vec<i64> = {
            let mut stmt = tx.prepare("SELECT id FROM players WHERE match_id = ?1 ORDER BY id")?;
            let rows = stmt.query_map([match_id], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        for (id, b) in ids.iter().zip(builds) {
            if b.is_some() {
                tx.execute("UPDATE players SET build = ?1 WHERE id = ?2", params![build_text(b), id])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// The players of several matches at once (the match history page asks
    /// for one screenful at a time). Matches without players are left out.
    pub fn players_for(&self, ids: &[i64]) -> Result<Vec<(i64, Vec<PlayerRow>)>> {
        let mut out = Vec::new();
        for &id in ids {
            let players = self.players(id)?;
            if !players.is_empty() {
                out.push((id, players));
            }
        }
        Ok(out)
    }

    // ---- events

    /// Insert an event. A game event already stored for this match (same
    /// `game_event_id`) is ignored; returns the row id either way.
    pub fn insert_event(&self, match_id: i64, e: &NewEvent) -> Result<i64> {
        self.conn.execute(
            "INSERT OR IGNORE INTO events (match_id, game_event_id, type, involvement, rec_time, game_time, detail)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![match_id, e.game_event_id, e.ty.as_str(), e.involvement.as_str(), e.rec_time, e.game_time, e.detail],
        )?;
        if self.conn.changes() > 0 {
            return Ok(self.conn.last_insert_rowid());
        }
        Ok(self.conn.query_row(
            "SELECT id FROM events WHERE match_id = ?1 AND game_event_id = ?2",
            params![match_id, e.game_event_id],
            |r| r.get(0),
        )?)
    }

    pub fn events(&self, match_id: i64) -> Result<Vec<EventRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, match_id, game_event_id, type, involvement, rec_time, game_time, detail
             FROM events WHERE match_id = ?1 ORDER BY rec_time, id",
        )?;
        let rows = stmt.query_map([match_id], |r| {
            let ty: String = r.get(3)?;
            let inv: String = r.get(4)?;
            Ok((
                EventRow {
                    id: r.get(0)?,
                    match_id: r.get(1)?,
                    game_event_id: r.get(2)?,
                    ty: EventType::Manual,
                    involvement: Involvement::None,
                    rec_time: r.get(5)?,
                    game_time: r.get(6)?,
                    detail: r.get(7)?,
                },
                ty,
                inv,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (mut e, ty, inv) = row?;
            // Rows written by a newer version with unknown kinds are skipped.
            if let (Some(ty), Some(inv)) = (EventType::parse(&ty), Involvement::parse(&inv)) {
                e.ty = ty;
                e.involvement = inv;
                out.push(e);
            }
        }
        Ok(out)
    }

    // ---- clips

    pub fn insert_clip(&self, c: &NewClip) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO clips (match_id, start_time, end_time, path, thumbnail_path, title, auto, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![c.match_id, c.start, c.end, c.path, c.thumbnail_path, c.title, c.auto, c.created_at],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Many clips in one transaction (much faster than one at a time).
    pub fn insert_clips(&mut self, clips: &[NewClip]) -> Result<Vec<i64>> {
        let tx = self.conn.transaction()?;
        let mut ids = Vec::with_capacity(clips.len());
        {
            let mut st = tx.prepare(
                "INSERT INTO clips (match_id, start_time, end_time, path, thumbnail_path, title, auto, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?;
            for c in clips {
                st.execute(params![c.match_id, c.start, c.end, c.path, c.thumbnail_path, c.title, c.auto, c.created_at])?;
                ids.push(tx.last_insert_rowid());
            }
        }
        tx.commit()?;
        Ok(ids)
    }

    /// Set many clips' thumbnails in one transaction.
    pub fn set_thumbnails(&mut self, thumbs: &[(i64, String)]) -> Result<()> {
        let tx = self.conn.transaction()?;
        {
            let mut st = tx.prepare("UPDATE clips SET thumbnail_path = ?2 WHERE id = ?1")?;
            for (id, t) in thumbs {
                st.execute(params![id, t])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Insert moments in one transaction; those already stored (same game
    /// event id) are skipped. Returns how many were new.
    pub fn insert_events(&mut self, match_id: i64, events: &[NewEvent]) -> Result<usize> {
        let tx = self.conn.transaction()?;
        let mut added = 0;
        {
            let mut st = tx.prepare(
                "INSERT OR IGNORE INTO events (match_id, game_event_id, type, involvement, rec_time, game_time, detail)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?;
            for e in events {
                added += st.execute(params![match_id, e.game_event_id, e.ty.as_str(), e.involvement.as_str(), e.rec_time, e.game_time, e.detail])?;
            }
        }
        tx.commit()?;
        Ok(added)
    }

    pub fn get_clip(&self, id: i64) -> Result<ClipRow> {
        self.conn
            .query_row(&format!("SELECT {CLIP_COLS} FROM clips WHERE id = ?1"), [id], clip_row)
            .optional()?
            .ok_or(Error::NotFound)
    }

    /// All clips, newest first; or only those of one match, in timeline order.
    pub fn clips(&self, match_id: Option<i64>) -> Result<Vec<ClipRow>> {
        let (sql, arg) = match match_id {
            Some(id) => (format!("SELECT {CLIP_COLS} FROM clips WHERE match_id = ?1 ORDER BY start_time, id"), id),
            None => (format!("SELECT {CLIP_COLS} FROM clips WHERE ?1 = 0 ORDER BY created_at DESC, id DESC"), 0),
        };
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map([arg], clip_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn clip_counts(&self) -> Result<(i64, i64)> {
        Ok(self.conn.query_row("SELECT count(*), coalesce(sum(favorite), 0) FROM clips", [],
            |r| Ok((r.get(0)?, r.get(1)?)))?)
    }

    /// The last row is a lookahead for the next page. Use the match date when
    /// available, falling back to creation time for clips kept after deletion.
    pub fn clip_page(&self, q: &ClipQuery) -> Result<Vec<ClipRow>> {
        let sql = format!("SELECT {CLIP_COLS} FROM clips WHERE
            CASE ?1 WHEN 'fav' THEN favorite = 1 WHEN 'manual' THEN auto = 0
                WHEN 'auto' THEN auto = 1 ELSE 1 END
            AND (?2 = '' OR instr(lower(title), lower(?2)) > 0 OR match_id IN
                (SELECT id FROM matches WHERE instr(lower(champion), lower(?2)) > 0))
            AND (?3 = '' OR match_id IN (SELECT id FROM matches WHERE champion = ?3))
            AND (?4 = '' OR EXISTS (SELECT 1 FROM events e WHERE e.match_id = clips.match_id
                AND e.rec_time BETWEEN clips.start_time - 0.5 AND clips.end_time AND e.involvement = ?4))
            AND (?5 = 0 OR coalesce((SELECT started_at FROM matches WHERE id = clips.match_id), created_at) >= ?5)
            AND (?6 = 0 OR coalesce((SELECT started_at FROM matches WHERE id = clips.match_id), created_at) < ?6)
            ORDER BY created_at DESC, id DESC LIMIT 121 OFFSET ?7");
        let mut st = self.conn.prepare(&sql)?;
        let rows = st.query_map(params![q.filter, q.search.trim(), q.champion, q.involvement,
            q.since, q.until, q.offset], clip_row)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn set_favorite(&self, id: i64, favorite: bool) -> Result<()> {
        self.changed(self.conn.execute("UPDATE clips SET favorite = ?2 WHERE id = ?1", params![id, favorite])?)
    }

    pub fn rename_clip(&self, id: i64, title: &str) -> Result<()> {
        self.changed(self.conn.execute("UPDATE clips SET title = ?2 WHERE id = ?1", params![id, title])?)
    }

    /// Remove the clip's row and return it so the caller can delete its files.
    pub fn delete_clip(&self, id: i64) -> Result<ClipRow> {
        let clip = self.get_clip(id)?;
        self.conn.execute("DELETE FROM clips WHERE id = ?1", [id])?;
        Ok(clip)
    }

    // ---- gold lead over the game

    pub fn insert_gold_sample(&self, match_id: i64, rec_time: f64, game_time: f64, diff: i64) -> Result<()> {
        self.insert_gold_sample_with_lane(match_id, rec_time, game_time, diff, None)
    }

    /// A gold sample with my lead over my lane opponent too.
    pub fn insert_gold_sample_with_lane(&self, match_id: i64, rec_time: f64, game_time: f64, diff: i64, lane: Option<i64>) -> Result<()> {
        self.conn.execute(
            "INSERT INTO gold_samples (match_id, rec_time, game_time, diff, lane_diff) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![match_id, rec_time, game_time, diff, lane],
        )?;
        Ok(())
    }

    /// (game time, my lane lead) for a match, oldest first; empty for
    /// matches recorded before lane leads were kept.
    pub fn lane_samples(&self, match_id: i64) -> Result<Vec<(f64, i64)>> {
        let mut stmt = self.conn.prepare("SELECT game_time, lane_diff FROM gold_samples WHERE match_id = ?1 AND lane_diff IS NOT NULL ORDER BY game_time")?;
        let rows = stmt.query_map([match_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// `(rec_time, game_time, diff)` in time order.
    pub fn gold_samples(&self, match_id: i64) -> Result<Vec<(f64, f64, i64)>> {
        let mut stmt = self.conn.prepare("SELECT rec_time, game_time, diff FROM gold_samples WHERE match_id = ?1 ORDER BY rec_time")?;
        let rows = stmt.query_map([match_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Ids of the matches played before `match_id`, newest first. Practice
    /// Tool games only count when `match_id` is one too.
    pub fn earlier_match_ids(&self, match_id: i64, limit: u32) -> Result<Vec<i64>> {
        let mut stmt = self.conn.prepare(
            "SELECT m.id FROM matches m, matches cur WHERE cur.id = ?1
               AND (m.started_at < cur.started_at OR (m.started_at = cur.started_at AND m.id < cur.id))
               AND (m.game_mode <> 'PRACTICETOOL' OR cur.game_mode = 'PRACTICETOOL')
             ORDER BY m.started_at DESC, m.id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![match_id, limit], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    // ---- settings

    pub fn settings(&self) -> Result<AppSettings> {
        let json: Option<String> =
            self.conn.query_row("SELECT value FROM settings WHERE key = 'app'", [], |r| r.get(0)).optional()?;
        match json {
            // Unknown or missing fields fall back to defaults instead of failing.
            Some(j) => {
                let mut s: AppSettings = serde_json::from_str(&j).unwrap_or_default();
                s.fix_hotkey_clashes();
                Ok(s)
            }
            None => Ok(AppSettings::default()),
        }
    }

    pub fn save_settings(&self, s: &AppSettings) -> Result<()> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES ('app', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [serde_json::to_string(s)?],
        )?;
        Ok(())
    }

    /// A value stored next to the settings under its own key (not part of
    /// `AppSettings`, so saving settings from the window never overwrites it).
    pub fn value(&self, key: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).optional()?)
    }

    /// Store a value under `key`, or remove it with `None`. `app` is refused.
    pub fn set_value(&self, key: &str, value: Option<&str>) -> Result<()> {
        if key == "app" {
            return Err(Error::NotFound);
        }
        match value {
            Some(v) => self.conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, v],
            )?,
            None => self.conn.execute("DELETE FROM settings WHERE key = ?1", [key])?,
        };
        Ok(())
    }

    // ---- online history

    /// Uploaded matches: id → hash of what was sent.
    pub fn cloud_synced(&self) -> Result<std::collections::HashMap<i64, String>> {
        let mut stmt = self.conn.prepare("SELECT match_id, hash FROM cloud_sync")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn set_cloud_synced(&mut self, rows: &[(i64, String)]) -> Result<()> {
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO cloud_sync (match_id, hash) VALUES (?1, ?2)
                 ON CONFLICT(match_id) DO UPDATE SET hash = excluded.hash",
            )?;
            for (id, hash) in rows {
                stmt.execute(params![id, hash])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn remove_cloud_synced(&mut self, ids: &[i64]) -> Result<()> {
        let tx = self.conn.transaction()?;
        for id in ids {
            tx.execute("DELETE FROM cloud_sync WHERE match_id = ?1", [id])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Forget everything uploaded (after signing out), so the next sign-in
    /// uploads the whole library again.
    pub fn clear_cloud_synced(&self) -> Result<()> {
        self.conn.execute("DELETE FROM cloud_sync", [])?;
        self.conn.execute("DELETE FROM cloud_clips", [])?;
        Ok(())
    }

    /// Clips online: id → (file hash, meta hash, bytes of the web copy).
    pub fn cloud_clips(&self) -> Result<std::collections::HashMap<i64, (String, String, i64)>> {
        let mut stmt = self.conn.prepare("SELECT clip_id, file_hash, meta_hash, bytes FROM cloud_clips")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?))))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn set_cloud_clip(&self, clip_id: i64, file_hash: &str, meta_hash: &str, bytes: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO cloud_clips (clip_id, file_hash, meta_hash, bytes) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(clip_id) DO UPDATE SET file_hash = excluded.file_hash, meta_hash = excluded.meta_hash, bytes = excluded.bytes",
            params![clip_id, file_hash, meta_hash, bytes],
        )?;
        Ok(())
    }

    pub fn remove_cloud_clips(&mut self, ids: &[i64]) -> Result<()> {
        let tx = self.conn.transaction()?;
        for id in ids {
            tx.execute("DELETE FROM cloud_clips WHERE clip_id = ?1", [id])?;
        }
        tx.commit()?;
        Ok(())
    }

    fn changed(&self, rows: usize) -> Result<()> {
        if rows == 0 {
            Err(Error::NotFound)
        } else {
            Ok(())
        }
    }
}
