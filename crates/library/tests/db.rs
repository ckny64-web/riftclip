use league::{EventType, Involvement};
use library::*;

fn event(id: Option<i64>, ty: EventType, inv: Involvement, t: f64, detail: &str) -> NewEvent {
    NewEvent { game_event_id: id, ty, involvement: inv, rec_time: t, game_time: t + 15.0, detail: detail.into() }
}

fn new_match(started_at: i64) -> NewMatch {
    NewMatch { started_at, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: Some(format!("rec{started_at}.mp4")) }
}

#[test]
fn match_lifecycle_and_summary() {
    let mut lib = Library::open_in_memory().unwrap();
    let old = lib.insert_match(&new_match(100)).unwrap();
    let id = lib.insert_match(&new_match(200)).unwrap();

    lib.insert_event(id, &event(Some(2), EventType::ChampionKill, Involvement::Killer, 50.0, "Ahri killed Zed")).unwrap();
    lib.insert_event(id, &event(Some(3), EventType::ChampionKill, Involvement::Killer, 60.0, "k2")).unwrap();
    lib.insert_event(id, &event(Some(4), EventType::ChampionKill, Involvement::Victim, 70.0, "d")).unwrap();
    lib.insert_event(id, &event(Some(5), EventType::ChampionKill, Involvement::Assist, 80.0, "a")).unwrap();
    lib.insert_event(id, &event(Some(6), EventType::ChampionKill, Involvement::Enemy, 90.0, "other")).unwrap();
    lib.insert_event(id, &event(Some(7), EventType::Dragon, Involvement::Killer, 95.0, "dragon")).unwrap();

    lib.finish_match(id, 1700.0, "win").unwrap();
    lib.set_match_queue(id, "Ranked Solo/Duo").unwrap();
    lib.set_recording(id, Some("final.mp4"), 4_000_000_000).unwrap();
    lib.set_match_thumbnail(id, "thumb.jpg").unwrap();
    lib.set_players(id, &[
        PlayerRow { team: "ORDER".into(), is_me: true, name: "Mid Me".into(), champion: "Ahri".into(), rank_tier: "GOLD".into(), rank_division: "II".into(), rank_lp: 45, ..Default::default() },
        PlayerRow { team: "CHAOS".into(), name: "MidFoe".into(), champion: "Zed".into(), ..Default::default() },
    ]).unwrap();

    let list = lib.list_matches().unwrap();
    assert_eq!(list.iter().map(|m| m.row.id).collect::<Vec<_>>(), vec![id, old]); // newest first
    let m = &list[0];
    assert_eq!((m.kills, m.deaths, m.assists, m.clip_count), (2, 1, 1, 0));
    assert_eq!(m.row.result, "win");
    assert_eq!(m.row.queue, "Ranked Solo/Duo");
    assert_eq!(m.row.recording_path.as_deref(), Some("final.mp4"));
    assert_eq!(m.row.recording_bytes, 4_000_000_000);
    assert_eq!(lib.get_match(id).unwrap(), m.row);

    let players = lib.players(id).unwrap();
    assert_eq!(players.len(), 2);
    assert!(players[0].is_me);
    assert_eq!(players[0].rank_tier, "GOLD");
    // several matches at once, leaving out matches without players
    let batch = lib.players_for(&[old, id]).unwrap();
    assert_eq!(batch.len(), 1);
    assert_eq!((batch[0].0, batch[0].1.len()), (id, 2));
    // set_players replaces, it does not append
    lib.set_players(id, &players[..1]).unwrap();
    assert_eq!(lib.players(id).unwrap().len(), 1);

    assert!(matches!(lib.get_match(9999), Err(Error::NotFound)));
    assert!(matches!(lib.finish_match(9999, 1.0, ""), Err(Error::NotFound)));
}

#[test]
fn events_are_deduplicated_and_ordered() {
    let lib = Library::open_in_memory().unwrap();
    let id = lib.insert_match(&new_match(1)).unwrap();
    let a = lib.insert_event(id, &event(Some(7), EventType::Baron, Involvement::Team, 300.0, "baron")).unwrap();
    let again = lib.insert_event(id, &event(Some(7), EventType::Baron, Involvement::Team, 300.0, "baron")).unwrap();
    assert_eq!(a, again);
    // manual marks have no game id and never collide
    lib.insert_event(id, &event(None, EventType::Manual, Involvement::None, 10.0, "mark")).unwrap();
    lib.insert_event(id, &event(None, EventType::Manual, Involvement::None, 20.0, "mark")).unwrap();

    let ev = lib.events(id).unwrap();
    assert_eq!(ev.iter().map(|e| e.rec_time).collect::<Vec<_>>(), vec![10.0, 20.0, 300.0]);
    assert_eq!(ev[2].ty, EventType::Baron);
    assert_eq!(ev[2].involvement, Involvement::Team);
    assert_eq!(ev[2].game_time, 315.0);

    // the same game event id in another match is a different event
    let other = lib.insert_match(&new_match(2)).unwrap();
    lib.insert_event(other, &event(Some(7), EventType::Baron, Involvement::Enemy, 1.0, "x")).unwrap();
    assert_eq!(lib.events(other).unwrap().len(), 1);
}

#[test]
fn clips_survive_match_deletion() {
    let lib = Library::open_in_memory().unwrap();
    let id = lib.insert_match(&new_match(1)).unwrap();
    lib.insert_event(id, &event(Some(1), EventType::ChampionKill, Involvement::Killer, 5.0, "k")).unwrap();
    let clip = |start: f64, created: i64, auto: bool| NewClip {
        match_id: Some(id), start, end: start + 15.0, path: format!("clip{start}.mp4"), thumbnail_path: None,
        title: "Ahri killed Zed".into(), auto, created_at: created,
    };
    let c1 = lib.insert_clip(&clip(100.0, 10, true)).unwrap();
    let c2 = lib.insert_clip(&clip(40.0, 20, false)).unwrap();

    assert_eq!(lib.clips(Some(id)).unwrap().iter().map(|c| c.id).collect::<Vec<_>>(), vec![c2, c1]); // timeline order
    assert_eq!(lib.clips(None).unwrap().iter().map(|c| c.id).collect::<Vec<_>>(), vec![c2, c1]); // newest first
    assert_eq!(lib.list_matches().unwrap()[0].clip_count, 2);

    assert!(!lib.get_clip(c1).unwrap().favorite);
    lib.set_favorite(c1, true).unwrap();
    assert!(lib.get_clip(c1).unwrap().favorite);
    assert!(matches!(lib.set_favorite(9999, true), Err(Error::NotFound)));
    lib.rename_clip(c1, "Outplay").unwrap();
    assert_eq!(lib.get_clip(c1).unwrap().title, "Outplay");
    assert!(lib.get_clip(c1).unwrap().auto);

    lib.delete_match(id).unwrap();
    assert!(lib.events(id).unwrap().is_empty()); // cascade
    let left = lib.clips(None).unwrap();
    assert_eq!(left.len(), 2);
    assert_eq!(left[0].match_id, None);

    let removed = lib.delete_clip(c2).unwrap();
    assert_eq!(removed.path, "clip40.mp4");
    assert!(matches!(lib.delete_clip(c2), Err(Error::NotFound)));
}

#[test]
fn recordings_list_and_retention_plan() {
    let lib = Library::open_in_memory().unwrap();
    let day = 86_400;
    let a = lib.insert_match(&new_match(10 * day)).unwrap();
    let b = lib.insert_match(&new_match(28 * day)).unwrap();
    let c = lib.insert_match(&new_match(29 * day)).unwrap();
    for id in [a, b, c] {
        lib.set_recording(id, Some("x.mp4"), 5 << 30).unwrap();
    }
    let policy = library::retention::Policy { keep_recent: 0, max_age_days: 14, max_total_bytes: 5 << 30 };
    let plan = library::retention::plan(&lib.recordings().unwrap(), 30 * day, &policy);
    assert_eq!(plan, vec![a, b]); // a by age, b by size cap
    for id in plan {
        lib.set_recording(id, None, 0).unwrap();
    }
    assert_eq!(lib.recordings().unwrap().len(), 1);
    assert_eq!(lib.get_match(a).unwrap().recording_path, None);
}

#[test]
fn settings_roundtrip_and_persist_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lib.db");
    {
        let lib = Library::open(&path).unwrap();
        assert_eq!(lib.settings().unwrap(), AppSettings::default());
        let mut s = AppSettings { bitrate_kbps: 30_000, ..Default::default() };
        s.auto_clips.deaths = false;
        s.hotkeys.mark = "Ctrl+F8".into();
        lib.save_settings(&s).unwrap();
        lib.save_settings(&s).unwrap(); // upsert
        lib.insert_match(&new_match(5)).unwrap();
    }
    let lib = Library::open(&path).unwrap(); // reopening keeps data and re-running the schema is harmless
    let s = lib.settings().unwrap();
    assert_eq!(s.bitrate_kbps, 30_000);
    assert!(!s.auto_clips.deaths);
    assert_eq!(s.hotkeys.mark, "Ctrl+F8");
    assert_eq!(s.fps, 60);
    // Settings saved before a field existed load with that field's default.
    assert_eq!(s.replay, library::ReplaySettings::default());
    assert_eq!(s.hotkeys.replay_close, "F11");
    assert_eq!(lib.list_matches().unwrap().len(), 1);
}

#[test]
fn opening_an_older_database_adds_the_new_columns() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db");
    {
        // The first released schema, without matches.region and players.riot_id.
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE matches (id INTEGER PRIMARY KEY, started_at INTEGER NOT NULL, duration REAL NOT NULL DEFAULT 0,
                champion TEXT NOT NULL DEFAULT '', game_mode TEXT NOT NULL DEFAULT '', queue TEXT NOT NULL DEFAULT '',
                result TEXT NOT NULL DEFAULT '', recording_path TEXT, recording_bytes INTEGER NOT NULL DEFAULT 0, thumbnail_path TEXT);
             CREATE TABLE players (id INTEGER PRIMARY KEY, match_id INTEGER NOT NULL, team TEXT NOT NULL DEFAULT '',
                is_me INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL DEFAULT '', champion TEXT NOT NULL DEFAULT '',
                position TEXT NOT NULL DEFAULT '', rank_tier TEXT NOT NULL DEFAULT '', rank_division TEXT NOT NULL DEFAULT '',
                rank_lp INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0,
                kills INTEGER NOT NULL DEFAULT 0, deaths INTEGER NOT NULL DEFAULT 0, assists INTEGER NOT NULL DEFAULT 0,
                cs INTEGER NOT NULL DEFAULT 0);
             INSERT INTO matches (id, started_at, champion) VALUES (1, 100, 'Garen');
             INSERT INTO players (match_id, name, champion) VALUES (1, 'Me', 'Garen');",
        )
        .unwrap();
    }
    let mut lib = Library::open(&path).unwrap();
    let m = lib.get_match(1).unwrap();
    assert_eq!((m.champion.as_str(), m.region.as_str()), ("Garen", ""));
    assert_eq!(lib.players(1).unwrap()[0].riot_id, "");
    lib.set_match_region(1, "NA").unwrap();
    lib.set_players(1, &[PlayerRow { name: "Me".into(), riot_id: "Me#NA1".into(), ..Default::default() }]).unwrap();
    drop(lib);
    let lib = Library::open(&path).unwrap(); // opening again is harmless
    assert_eq!(lib.get_match(1).unwrap().region, "NA");
    assert_eq!(lib.players(1).unwrap()[0].riot_id, "Me#NA1");
    assert_eq!(lib.list_matches().unwrap()[0].row.region, "NA");
}

#[test]
fn raw_unit_names_from_older_versions_are_tidied_on_open() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lib.db");
    {
        let mut lib = Library::open(&path).unwrap();
        let id = lib.insert_match(&new_match(1)).unwrap();
        lib.set_players(id, &[PlayerRow { team: "ORDER".into(), is_me: true, name: "Me".into(), ..Default::default() }]).unwrap();
        lib.insert_event(id, &event(Some(1), EventType::ChampionKill, Involvement::Victim, 5.0, "Turret_TChaos_L1_P0_1017949901_0 killed Garen")).unwrap();
        lib.insert_event(id, &event(Some(2), EventType::Turret, Involvement::None, 9.0, "Turret destroyed by Minion_T100L1S31N0084")).unwrap();
        lib.insert_clip(&NewClip { match_id: Some(id), start: 0.0, end: 5.0, path: "c.mp4".into(), thumbnail_path: None,
            title: "Turret_TChaos_L1_P0_1017949901_0 killed Garen".into(), auto: true, created_at: 1 }).unwrap();
    }
    let lib = Library::open(&path).unwrap();
    let ev = lib.events(1).unwrap();
    assert_eq!(ev[0].detail, "Enemy turret killed Garen");
    assert_eq!(ev[1].detail, "Turret destroyed by allied minions");
    assert_eq!(lib.clips(None).unwrap()[0].title, "Enemy turret killed Garen");
}

#[test]
fn match_stats_and_history() {
    let mut lib = Library::open_in_memory().unwrap();
    let player = |team: &str, me: bool, k: i64, d: i64, a: i64, cs: i64| PlayerRow {
        team: team.into(), is_me: me, name: "p".into(), kills: k, deaths: d, assists: a, cs, ..Default::default()
    };
    // An earlier match, then the one we look at.
    let old = lib.insert_match(&new_match(100)).unwrap();
    lib.finish_match(old, 1200.0, "loss").unwrap();
    lib.set_players(old, &[player("ORDER", true, 2, 5, 3, 150), player("ORDER", false, 3, 1, 1, 100)]).unwrap();
    let id = lib.insert_match(&new_match(200)).unwrap();
    lib.finish_match(id, 900.0, "win").unwrap();
    lib.set_players(id, &[
        player("ORDER", true, 13, 4, 6, 164), player("ORDER", false, 7, 2, 9, 120), player("CHAOS", false, 9, 8, 2, 140),
    ]).unwrap();
    for (t, g, d) in [(10.0, 70.0, 0), (310.0, 370.0, 900), (610.0, 670.0, 3100), (890.0, 1200.0, 2400)] {
        lib.insert_gold_sample(id, t, g, d).unwrap();
    }

    let r = library::stats::report(&lib, id, 20).unwrap();
    let s = &r.stats;
    assert_eq!((s.kills, s.deaths, s.assists, s.cs), (13, 4, 6, 164));
    assert!((s.kda_ratio - 4.75).abs() < 1e-9);
    assert!((s.game_minutes - 20.0).abs() < 1e-9, "game clock wins over recording length");
    assert!((s.cs_per_min.unwrap() - 8.2).abs() < 1e-9);
    assert!((s.kill_share.unwrap() - 0.95).abs() < 1e-9); // 19 of 20 team kills
    assert_eq!((s.gold_final, s.gold_peak, s.gold_low), (Some(2400), Some(3100), Some(0)));
    assert_eq!(s.gold.len(), 4);
    assert_eq!(r.history.len(), 1);
    assert_eq!(r.history[0].match_id, old);
    assert_eq!(r.history[0].deaths, 5);
    assert!((r.history[0].kda_ratio - 1.0).abs() < 1e-9);
    assert!((r.history[0].cs_per_min.unwrap() - 7.5).abs() < 1e-9); // 150 CS over a 20-minute recording

    // The earlier match has no history of its own and no gold samples.
    let r = library::stats::report(&lib, old, 20).unwrap();
    assert!(r.history.is_empty() && r.stats.gold.is_empty() && r.stats.gold_final.is_none());
    // Deleting a match removes its samples.
    lib.delete_match(id).unwrap();
    assert!(lib.gold_samples(id).unwrap().is_empty());
}

#[test]
fn clip_pages_preserve_ties_filters_and_detached_clips() {
    use library::db::ClipQuery;
    let mut db = Library::open_in_memory().unwrap();
    let mid = db.insert_match(&new_match(100)).unwrap();
    db.insert_event(mid, &event(Some(1), EventType::ChampionKill, Involvement::Victim, 5.0, "death")).unwrap();
    let clips: Vec<_> = (0..123).map(|i| NewClip {
        match_id: Some(mid), start: i as f64 * 10.0, end: i as f64 * 10.0 + 9.0,
        path: format!("{i}.mp4"), thumbnail_path: None, title: format!("play {i}"),
        auto: i != 0, created_at: 200,
    }).collect();
    let ids = db.insert_clips(&clips).unwrap();
    db.set_favorite(ids[0], true).unwrap();
    assert_eq!(db.clip_counts().unwrap(), (123, 1));
    let mut q = ClipQuery { search: "ahRI".into(), since: 100, until: 101, ..Default::default() };
    let first = db.clip_page(&q).unwrap();
    assert_eq!(first.len(), 121);
    q.offset = 120;
    let next = db.clip_page(&q).unwrap();
    assert_eq!(next.len(), 3);
    assert_eq!(first[120].id, next[0].id);
    assert_eq!(next[0].id, ids[2]);
    q.offset = 0;
    q.involvement = "victim".into();
    assert_eq!(db.clip_page(&q).unwrap().len(), 1);
    q.filter = "auto".into();
    assert!(db.clip_page(&q).unwrap().is_empty());
    db.delete_match(mid).unwrap();
    let q = ClipQuery { filter: "fav".into(), since: 200, ..Default::default() };
    assert_eq!(db.clip_page(&q).unwrap()[0].id, ids[0]);
}
