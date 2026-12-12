//! Drives the engine through whole matches with a fake recorder and (where a
//! recording is involved) the real ffmpeg.

use engine::{ActiveRecording, Engine, Notice, PostJob, RecorderBackend, Status, Stopped};
use league::{AllGameData, EventType, Involvement, RawEvent};
use library::{AppSettings, AutoClipRules, Ffmpeg, Library};
use std::cell::Cell;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::rc::Rc;

#[derive(Clone, Default)]
struct Fake {
    /// File copied to the output path when a recording starts.
    template: Option<PathBuf>,
    clock: Rc<Cell<f64>>,
    window_open: Rc<Cell<bool>>,
    fail: bool,
    starts: Rc<Cell<u32>>,
    /// Used instead of `template` for the next recordings, in order.
    next_templates: Rc<std::cell::RefCell<Vec<PathBuf>>>,
}

struct FakeRec(Fake);

impl RecorderBackend for Fake {
    fn start(&mut self, output: &Path, _: &AppSettings) -> Result<Box<dyn ActiveRecording>, String> {
        if self.fail {
            return Err("no hardware encoder".into());
        }
        let next = { let mut q = self.next_templates.borrow_mut(); (!q.is_empty()).then(|| q.remove(0)) };
        if let Some(t) = next.as_ref().or(self.template.as_ref()) {
            std::fs::copy(t, output).map_err(|e| e.to_string())?;
        }
        self.starts.set(self.starts.get() + 1);
        self.clock.set(0.0);
        self.window_open.set(true);
        Ok(Box::new(FakeRec(self.clone())))
    }
}

impl ActiveRecording for FakeRec {
    fn elapsed(&self) -> f64 {
        self.0.clock.get()
    }
    fn is_running(&self) -> bool {
        self.0.window_open.get()
    }
    fn stop(self: Box<Self>) -> Result<Stopped, String> {
        Ok(Stopped { duration: self.0.clock.get(), note: Some("fake recorder".into()), audio_tracks: Vec::new() })
    }
}

fn ev(id: u32, name: &str, time: f64) -> RawEvent {
    RawEvent { event_id: id, event_name: name.into(), event_time: time, ..Default::default() }
}

/// The sample roster with a short scripted game: a double kill, a death, a win.
fn game_at(game_time: f64) -> AllGameData {
    let mut data = AllGameData::parse(include_str!("../../league/tests/fixtures/allgamedata_sample.json")).unwrap();
    let script = vec![
        ev(0, "GameStart", 0.0),
        RawEvent { killer_name: "Mid Me".into(), victim_name: "MidFoe".into(), ..ev(1, "ChampionKill", 10.0) },
        RawEvent { killer_name: "Mid Me".into(), victim_name: "JungleFoe".into(), ..ev(2, "ChampionKill", 12.0) },
        RawEvent { killer_name: "Mid Me".into(), kill_streak: 2, ..ev(3, "Multikill", 12.0) },
        RawEvent { killer_name: "JungleFoe".into(), victim_name: "Mid Me".into(), ..ev(4, "ChampionKill", 24.0) },
        RawEvent { result: "Win".into(), ..ev(5, "GameEnd", 27.0) },
    ];
    data.events.events = script.into_iter().filter(|e| e.event_time <= game_time).collect();
    data.game_data.game_time = game_time;
    data
}

fn have_ffmpeg() -> bool {
    ["ffmpeg", "ffprobe"].iter().all(|t| Command::new(t).arg("-version").output().is_ok_and(|o| o.status.success()))
}

/// A fragmented H.264/AAC file like the recorder writes: 60 fps, 1 s keyframes.
fn make_raw(path: &Path, seconds: u32) {
    let ok = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"])
        .args(["-t", &seconds.to_string(), "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-bf", "0", "-pix_fmt", "yuv420p"])
        .args(["-c:a", "aac", "-movflags", "frag_keyframe+empty_moov+default_base_moof"])
        .arg(path)
        .status()
        .unwrap()
        .success();
    assert!(ok);
}

fn duration(path: &Path) -> f64 {
    let out = Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1"])
        .arg(path)
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
}

fn engine_with(fake: &Fake, base: &Path, settings: &AppSettings) -> Engine {
    let lib = Library::open_in_memory().unwrap();
    lib.save_settings(settings).unwrap();
    Engine::new(lib, Box::new(fake.clone()), base.to_path_buf()).unwrap()
}

fn finished(notices: Vec<Notice>) -> Option<PostJob> {
    notices.into_iter().find_map(|n| match n {
        Notice::MatchFinished(job) => Some(job),
        _ => None,
    })
}

const NOW: i64 = 1_794_421_805; // 2026-11-11 18:30:05 UTC

#[test]
fn full_match_records_marks_events_and_cuts_clips() {
    if !have_ffmpeg() {
        eprintln!("skipping: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let template = dir.path().join("template.mp4");
    make_raw(&template, 34);
    let fake = Fake { template: Some(template), ..Default::default() };
    let settings = AppSettings {
        auto_clips: AutoClipRules { pad_before: 4.0, pad_after: 3.0, ..Default::default() },
        ..Default::default()
    };
    let base = dir.path().join("lib");
    let mut engine = engine_with(&fake, &base, &settings);

    // Game process exists but the API is not answering yet (loading screen).
    assert!(engine.tick(true, None, NOW).is_empty());
    assert_eq!(engine.status(), Status::Idle);
    assert_eq!(engine.mark(), None);

    // The API answers 4 s into the game: recording starts, so recording time = game time - 4.
    let mut job = None;
    let mut events_seen = Vec::new();
    for t in 0..=40 {
        fake.clock.set(t as f64);
        let notices = engine.tick(true, Some(&game_at(t as f64 + 4.0)), NOW + t);
        if t == 0 {
            assert!(matches!(&notices[0], Notice::MatchStarted { champion, recording: true, .. } if champion == "Ahri"));
        }
        if t == 15 {
            assert_eq!(engine.mark(), Some(15.0));
        }
        for n in &notices {
            if let Notice::Event { rec_time, event } = n {
                events_seen.push((event.ty, event.involvement, *rec_time));
            }
        }
        if let Some(j) = finished(notices) {
            assert_eq!(t, 31, "ends 8 s after GameEnd was seen at recording time 23");
            job = Some(j);
            break;
        }
    }
    let job = job.expect("the match finished");
    assert_eq!(engine.status(), Status::Idle);
    assert_eq!(
        events_seen,
        vec![
            (EventType::GameStart, Involvement::None, 0.0), // before the recording: clamped to its start
            (EventType::ChampionKill, Involvement::Killer, 6.0),
            (EventType::ChampionKill, Involvement::Killer, 8.0),
            (EventType::Multikill, Involvement::Killer, 8.0),
            (EventType::ChampionKill, Involvement::Victim, 20.0),
            (EventType::GameEnd, Involvement::None, 23.0),
        ]
    );
    assert_eq!(job.stem, "2026-11-11_18-30-05_Ahri");

    // Gold samples are only stored while a match is tracked; none here since
    // the test never fed gold reports.
    // Still on the end-of-game screen: must not start a second match.
    assert!(engine.tick(true, Some(&game_at(40.0)), NOW + 41).is_empty());
    assert_eq!(fake.starts.get(), 1);

    let report = job.run(engine.library_mut(), &Ffmpeg::locate(None)).unwrap();
    assert_eq!(report.warnings, Vec::<String>::new());
    let recording = report.recording.clone().unwrap();
    assert_eq!(recording, base.join("matches").join("2026-11-11_18-30-05_Ahri.mp4"));
    assert!(recording.is_file());
    assert!(!base.join("matches").join("2026-11-11_18-30-05_Ahri.rec.mp4").exists(), "raw file removed after remux");

    let lib = engine.library();
    let m = &lib.list_matches().unwrap()[0];
    assert_eq!((m.kills, m.deaths, m.assists, m.clip_count), (2, 1, 0, 2));
    assert_eq!(m.row.result, "win");
    assert_eq!(m.row.duration, 31.0);
    assert_eq!(m.row.champion, "Ahri");
    assert_eq!(m.row.recording_path.as_deref(), Some(recording.to_str().unwrap()));
    assert!(m.row.recording_bytes > 10_000);
    assert!(Path::new(m.row.thumbnail_path.as_ref().unwrap()).is_file());
    assert_eq!(lib.players(m.row.id).unwrap().len(), 10);
    assert_eq!(lib.players(m.row.id).unwrap().iter().filter(|p| p.is_me).count(), 1);
    let marks: Vec<f64> =
        lib.events(m.row.id).unwrap().iter().filter(|e| e.ty == EventType::Manual).map(|e| e.rec_time).collect();
    assert_eq!(marks, vec![15.0]);

    let clips = lib.clips(Some(m.row.id)).unwrap();
    assert_eq!(clips.iter().map(|c| c.title.as_str()).collect::<Vec<_>>(), vec!["Double kill by Ahri", "Lee Sin killed Ahri"]);
    // Clips start on the keyframe at or before the planned start (2 s and 16 s).
    let starts_near = |got: f64, planned: f64| got <= planned + 1e-6 && planned - got < 1.1;
    assert!(starts_near(clips[0].start, 2.0) && clips[0].end == 11.0, "{:?}", (clips[0].start, clips[0].end));
    assert!(starts_near(clips[1].start, 16.0) && clips[1].end == 23.0, "{:?}", (clips[1].start, clips[1].end));
    assert!(clips.iter().all(|c| c.auto));
    for (clip, want) in clips.iter().zip([9.0, 7.0]) {
        let d = duration(Path::new(&clip.path));
        assert!((want - 0.2..=want + 1.1).contains(&d), "{}: {d} s, wanted about {want}", clip.title);
        assert!(Path::new(clip.thumbnail_path.as_ref().unwrap()).is_file());
    }
    assert!(clips[0].path.ends_with("01_Double-kill-by-Ahri.mp4"));

    // The game closes; the next match starts a new recording, and closing the
    // game window mid-match ends it.
    assert!(engine.tick(false, None, NOW + 50).is_empty());
    let n = engine.tick(true, Some(&game_at(5.0)), NOW + 100);
    assert!(matches!(n[0], Notice::MatchStarted { recording: true, .. }));
    assert_eq!(fake.starts.get(), 2);
    fake.clock.set(3.0);
    fake.window_open.set(false);
    let job2 = finished(engine.tick(true, Some(&game_at(8.0)), NOW + 103)).expect("ends when the window closes");
    assert_eq!(job2.duration, 3.0);
}

#[test]
fn match_is_tracked_when_recording_cannot_start() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake { fail: true, ..Default::default() };
    let mut engine = engine_with(&fake, dir.path(), &AppSettings::default());

    let notices = engine.tick(true, Some(&game_at(11.0)), NOW);
    assert!(matches!(&notices[0], Notice::RecordingFailed(e) if e == "no hardware encoder"));
    assert!(matches!(notices[1], Notice::MatchStarted { recording: false, .. }));
    assert!(matches!(engine.status(), Status::InGame { recording: false, .. }));
    assert!(engine.live().is_some());

    // Game process exits.
    let job = finished(engine.tick(false, None, NOW + 60)).unwrap();
    assert!(job.raw_path.is_none());
    let report = job.run(engine.library_mut(), &Ffmpeg::new("ffmpeg-not-needed")).unwrap();
    assert_eq!(report.recording, None);
    assert!(report.clips.is_empty() && report.warnings.is_empty());

    let m = &engine.library().list_matches().unwrap()[0];
    assert_eq!(m.kills, 1); // the kill at game time 10 was still stored
    assert_eq!(m.row.recording_path, None);
}

#[test]
fn recording_can_be_switched_off() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    let settings = AppSettings { record_enabled: false, ..Default::default() };
    let mut engine = engine_with(&fake, dir.path(), &settings);
    let notices = engine.tick(true, Some(&game_at(1.0)), NOW);
    assert!(matches!(notices[0], Notice::MatchStarted { recording: false, .. }));
    assert_eq!(fake.starts.get(), 0);
    assert!(engine.stop(NOW + 5).is_some());
    assert!(engine.stop(NOW + 6).is_none());
}

#[test]
fn spectating_without_a_local_player_is_ignored() {
    let dir = tempfile::tempdir().unwrap();
    let mut engine = engine_with(&Fake::default(), dir.path(), &AppSettings::default());
    let mut data = game_at(5.0);
    data.active_player = Default::default();
    assert!(engine.tick(true, Some(&data), NOW).is_empty());
    assert_eq!(engine.status(), Status::Idle);
}

#[test]
fn retention_removes_old_recordings_but_not_the_new_one() {
    if !have_ffmpeg() {
        eprintln!("skipping: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let template = dir.path().join("template.mp4");
    make_raw(&template, 4);
    let fake = Fake { template: Some(template), ..Default::default() };
    let settings = AppSettings { retention_days: 14, ..Default::default() };
    let mut engine = engine_with(&fake, &dir.path().join("lib"), &settings);

    // A match from 30 days ago with a recording still on disk.
    let old_file = dir.path().join("old.mp4");
    std::fs::write(&old_file, b"old recording").unwrap();
    let old = engine
        .library()
        .insert_match(&library::NewMatch { started_at: NOW - 30 * 86_400, recording_path: Some(old_file.to_string_lossy().into()), ..Default::default() })
        .unwrap();
    engine.library().set_recording(old, Some(old_file.to_str().unwrap()), 13).unwrap();
    engine.library().set_post_done(old).unwrap();

    engine.tick(true, Some(&game_at(1.0)), NOW);
    fake.clock.set(4.0);
    let job = finished(engine.tick(false, None, NOW + 4)).unwrap();
    let report = job.run(engine.library_mut(), &Ffmpeg::locate(None)).unwrap();

    assert_eq!(report.recordings_deleted, 1);
    assert!(!old_file.exists());
    assert_eq!(engine.library().get_match(old).unwrap().recording_path, None);
    assert!(report.recording.unwrap().is_file());
}

#[test]
fn only_the_three_most_recent_recordings_are_kept_and_clips_stay() {
    if !have_ffmpeg() {
        eprintln!("skipping: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let template = dir.path().join("template.mp4");
    make_raw(&template, 4);
    let fake = Fake { template: Some(template), ..Default::default() };
    // Default settings: keep the last 3 recordings.
    let mut engine = engine_with(&fake, &dir.path().join("lib"), &AppSettings::default());

    // Four earlier matches, each with a recording and a clip on disk.
    let mut old = Vec::new();
    for i in 0..4i64 {
        let rec = dir.path().join(format!("old{i}.mp4"));
        let clip = dir.path().join(format!("old{i}-clip.mp4"));
        std::fs::write(&rec, b"recording").unwrap();
        std::fs::write(&clip, b"clip").unwrap();
        let lib = engine.library();
        let id = lib.insert_match(&library::NewMatch { started_at: NOW - (10 - i) * 3600, ..Default::default() }).unwrap();
        lib.set_recording(id, Some(rec.to_str().unwrap()), 9).unwrap();
        lib.set_post_done(id).unwrap();
        lib.insert_clip(&library::NewClip {
            match_id: Some(id), start: 0.0, end: 1.0, path: clip.to_string_lossy().into(), thumbnail_path: None,
            title: "c".into(), auto: true, created_at: 0,
        })
        .unwrap();
        old.push((id, rec, clip));
    }

    engine.tick(true, Some(&game_at(1.0)), NOW);
    fake.clock.set(4.0);
    let job = finished(engine.tick(false, None, NOW + 4)).unwrap();
    let report = job.run(engine.library_mut(), &Ffmpeg::locate(None)).unwrap();

    // The new match plus the two newest old ones keep their recordings.
    assert_eq!(report.recordings_deleted, 2);
    for (i, (id, rec, clip)) in old.iter().enumerate() {
        let kept = i >= 2;
        assert_eq!(rec.exists(), kept, "old match {i} recording");
        assert_eq!(engine.library().get_match(*id).unwrap().recording_path.is_some(), kept);
        assert!(clip.exists(), "clips are never deleted");
    }
    assert!(report.recording.unwrap().is_file());
    assert_eq!(engine.library().clips(None).unwrap().len(), 4);
}

#[test]
fn gold_lead_is_sampled_every_few_seconds() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    let mut engine = engine_with(&fake, dir.path(), &AppSettings::default());
    engine.tick(true, Some(&game_at(1.0)), NOW);
    let report = league::gold_report(&game_at(1.0), None).unwrap();
    for t in 0..=12 {
        fake.clock.set(t as f64);
        engine.record_gold(&report);
    }
    let id = match engine.status() { Status::InGame { match_id, .. } => match_id, _ => panic!("in game") };
    let times: Vec<f64> = engine.library().gold_samples(id).unwrap().iter().map(|s| s.0).collect();
    assert_eq!(times, vec![0.0, 5.0, 10.0]);
    assert_eq!(engine.library().gold_samples(id).unwrap()[0].2, 783);
    // No opponents (Practice Tool): nothing stored.
    let mut solo = game_at(1.0);
    solo.all_players.retain(|p| p.team == "ORDER");
    fake.clock.set(30.0);
    engine.record_gold(&league::gold_report(&solo, None).unwrap());
    assert_eq!(engine.library().gold_samples(id).unwrap().len(), 3);
}

/// The game closes halfway (a crash) and is rejoined: one match, one joined
/// recording, earlier events not announced again, clips from both parts.
#[test]
fn rejoined_game_continues_the_same_match() {
    if !have_ffmpeg() {
        eprintln!("skipping: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let (t1, t2) = (dir.path().join("part1.mp4"), dir.path().join("part2.mp4"));
    make_raw(&t1, 14);
    make_raw(&t2, 24);
    let fake = Fake { next_templates: Rc::new(std::cell::RefCell::new(vec![t1, t2])), ..Default::default() };
    let settings = AppSettings { auto_clips: AutoClipRules { pad_before: 4.0, pad_after: 3.0, ..Default::default() }, ..Default::default() };
    let base = dir.path().join("lib");
    let mut engine = engine_with(&fake, &base, &settings);
    let ffmpeg = Ffmpeg::locate(None);

    // Part 1: game time = recording time + 4; the game closes at recording time 14.
    let mut job1 = None;
    for t in 0..=14 {
        fake.clock.set(t as f64);
        if t == 14 {
            fake.window_open.set(false);
        }
        if let Some(j) = finished(engine.tick(true, Some(&game_at(t as f64 + 4.0)), NOW + t)) {
            job1 = Some(j);
        }
    }
    let job1 = job1.expect("the first part ended when the game closed");
    assert_eq!(job1.part_start, 0.0);
    engine.tick(false, None, NOW + 15); // game process gone
    job1.run(engine.library_mut(), &ffmpeg).unwrap();
    let first_id = engine.library().list_matches().unwrap()[0].row.id;

    // Part 2: rejoined two minutes later; the game clock is at 64 s and keeps going.
    let later = |gt: f64| {
        let mut d = game_at(gt);
        let mut script = game_at(24.0).events.events; // everything before the crash and a little after
        script.push(RawEvent { killer_name: "Mid Me".into(), victim_name: "MidFoe".into(), ..ev(6, "ChampionKill", 70.0) });
        script.push(RawEvent { result: "Win".into(), ..ev(7, "GameEnd", 80.0) });
        d.events.events = script.into_iter().filter(|e| e.event_time <= gt).collect();
        d.game_data.game_time = gt;
        d
    };
    let rejoin = NOW + 135;
    let mut announced = Vec::new();
    let mut job2 = None;
    for t in 0..=30 {
        fake.clock.set(t as f64);
        let notices = engine.tick(true, Some(&later(64.0 + t as f64)), rejoin + t);
        for n in &notices {
            match n {
                Notice::MatchStarted { match_id, .. } => assert_eq!(*match_id, first_id, "same match"),
                Notice::Event { rec_time, event } => announced.push((event.ty, *rec_time)),
                _ => {}
            }
        }
        if let Some(j) = finished(notices) {
            job2 = Some(j);
            break;
        }
    }
    let job2 = job2.expect("the rejoined part finished");
    // Only what happened after rejoining is announced (no replays of old deaths).
    assert_eq!(announced, vec![(EventType::ChampionKill, 20.0), (EventType::GameEnd, 30.0)]);
    assert_eq!(job2.part_start, 14.0);
    assert_eq!(job2.stem, "2026-11-11_18-30-05_Ahri");
    assert_eq!(job2.duration, 14.0 + 24.0);
    let report = job2.run(engine.library_mut(), &ffmpeg).unwrap();
    assert_eq!(report.warnings, Vec::<String>::new());

    let lib = engine.library();
    let matches = lib.list_matches().unwrap();
    assert_eq!(matches.len(), 1, "one match, not two");
    let m = &matches[0].row;
    assert_eq!((m.result.as_str(), m.duration), ("win", 38.0));
    let rec = PathBuf::from(m.recording_path.as_ref().unwrap());
    assert_eq!(rec, base.join("matches").join("2026-11-11_18-30-05_Ahri.mp4"));
    let len = duration(&rec);
    assert!((len - 38.0).abs() < 0.6, "joined recording is {len} s");
    let leftovers: Vec<_> = std::fs::read_dir(base.join("matches")).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(leftovers.len(), 1, "part files removed: {leftovers:?}");
    let rejoined: Vec<f64> = lib.events(m.id).unwrap().iter().filter(|e| e.ty == EventType::Manual).map(|e| e.rec_time).collect();
    assert_eq!(rejoined, vec![14.0], "a marker where the game was rejoined");
    let kills: Vec<f64> = lib.events(m.id).unwrap().iter().filter(|e| e.ty == EventType::ChampionKill && e.involvement == Involvement::Killer).map(|e| e.rec_time).collect();
    assert_eq!(kills, vec![6.0, 8.0, 20.0]);
    let clips: Vec<(f64, f64)> = lib.clips(Some(m.id)).unwrap().iter().map(|c| (c.start, c.end)).collect();
    // Part 1's double kill, and part 2's kill; the death while the game was
    // closed is shown at the rejoin point but not clipped.
    // Each starts on the keyframe at or before its planned start.
    assert_eq!(clips.len(), 2);
    for ((start, end), (want_start, want_end)) in clips.iter().zip([(2.0, 11.0), (16.0, 23.0)]) {
        assert!(*start <= want_start + 1e-6 && want_start - start < 1.1 && *end == want_end, "{:?}", (start, end));
    }
}

/// A new game right after a crash (different champions, clock from 0) is a new match.
#[test]
fn a_new_game_after_a_crash_is_a_new_match() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    let mut engine = engine_with(&fake, &dir.path().join("lib"), &AppSettings { record_enabled: false, ..Default::default() });
    for t in 0..=10 {
        fake.clock.set(t as f64);
        engine.tick(t < 10, Some(&game_at(t as f64 + 4.0)), NOW + t);
    }
    // Same champions but the clock starts again: a new game.
    engine.tick(true, Some(&game_at(5.0)), NOW + 120);
    assert_eq!(engine.library().list_matches().unwrap().len(), 2);
}

