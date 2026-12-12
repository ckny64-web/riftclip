//! Media recovery and deletion regression tests. Requires Windows and FFmpeg.
//! Every test creates its own disposable recording and in-memory database.
#![cfg(windows)]

use engine::{manage, post};
use league::{EventType, Involvement};
use library::{AutoClipRules, Ffmpeg, Library, NewEvent, NewMatch};
use std::{
    fs,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Command,
};

fn sample(root: &Path) -> (Library, i64, PathBuf) {
    let dir = root.join("matches");
    fs::create_dir(&dir).unwrap();
    let file = dir.join("sample.rec.mp4");
    let status = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x180:rate=12:duration=40",
            "-c:v",
            "libx264",
            "-threads",
            "1",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "12",
            "-movflags",
            "frag_keyframe+empty_moov+default_base_moof",
        ])
        .arg(&file)
        .status()
        .expect("FFmpeg is required");
    assert!(status.success());
    let db = Library::open_in_memory().unwrap();
    let id = db
        .insert_match(&NewMatch {
            started_at: 1,
            champion: "Gwen".into(),
            game_mode: "CLASSIC".into(),
            recording_path: Some(file.to_string_lossy().into_owned()),
        })
        .unwrap();
    for (n, t) in [(1, 10.0), (2, 30.0)] {
        db.insert_event(
            id,
            &NewEvent {
                game_event_id: Some(n),
                ty: EventType::ChampionKill,
                involvement: Involvement::Killer,
                rec_time: t,
                game_time: t,
                detail: "Gwen killed Ahri".into(),
            },
        )
        .unwrap();
    }
    assert!(db.unfinished_matches().unwrap().contains(&id));
    (db, id, file)
}

fn startup(age_days: i64) {
    let root = tempfile::tempdir().unwrap();
    let (mut db, id, _) = sample(root.path());
    let now = 1 + age_days * 86400;
    let rules = AutoClipRules {
        pad_before: 5.0,
        pad_after: 3.0,
        ..Default::default()
    };
    // Retention can also be triggered from Settings before recovery finishes.
    let policy = db.settings().unwrap().retention_policy();
    let deleted = manage::apply_retention(&db, &policy, now, None).unwrap();
    let pending = db.unfinished_matches().unwrap();
    for mid in pending {
        let r = post::resume(
            &mut db,
            &Ffmpeg::new("ffmpeg"),
            mid,
            root.path(),
            &rules,
            now,
        )
        .unwrap();
        eprintln!(
            "age={age_days} days, deleted={deleted}, clips={}, warnings={:?}",
            r.clips.len(),
            r.warnings
        );
    }
    let clips = db.clips(Some(id)).unwrap();
    assert_eq!(
        clips.len(),
        2,
        "both highlights must be recoverable before cleanup"
    );
    assert!(clips.iter().all(|c| Path::new(&c.path).is_file()));
}

#[test]
fn recent_control() {
    startup(1)
}
#[test]
fn expired_unfinished() {
    startup(15)
}

fn hold(file: &Path) -> fs::File {
    fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(file)
        .unwrap()
}

#[test]
fn busy_recording() {
    let root = tempfile::tempdir().unwrap();
    let (db, id, file) = sample(root.path());
    db.finish_match(id, 40.0, "win").unwrap();
    db.set_post_done(id).unwrap();
    let lock = hold(&file);
    let result = manage::delete_recording(&db, id);
    let tracked = db.get_match(id).unwrap().recording_path.is_some();
    eprintln!(
        "busy recording: {result:?}, on disk={}, tracked={tracked}",
        file.exists()
    );
    assert!(result.is_err() && file.exists() && tracked);
    drop(lock);
    manage::delete_recording(&db, id).unwrap();
    assert!(!file.exists());
}

#[test]
fn busy_clip() {
    let root = tempfile::tempdir().unwrap();
    let (mut db, id, _) = sample(root.path());
    let ff = Ffmpeg::new("ffmpeg");
    let rules = AutoClipRules {
        pad_before: 5.0,
        pad_after: 3.0,
        ..Default::default()
    };
    post::resume(&mut db, &ff, id, root.path(), &rules, 200).unwrap();
    let c = db.clips(Some(id)).unwrap().remove(0);
    let file = Path::new(&c.path);
    let lock = hold(file);
    let result = manage::delete_clip(&db, c.id);
    let tracked = db.clips(Some(id)).unwrap().iter().any(|row| row.id == c.id);
    eprintln!(
        "busy clip: {result:?}, on disk={}, tracked={tracked}",
        file.exists()
    );
    assert!(result.is_err() && file.exists() && tracked);
    drop(lock);
    manage::delete_clip(&db, c.id).unwrap();
    assert!(!file.exists());
}

#[test]
fn failed_cuts_and_missing_sources_are_retryable() {
    let root = tempfile::tempdir().unwrap();
    let (mut db, id, path) = sample(root.path());
    let rules = AutoClipRules { pad_before: 5.0, pad_after: 3.0, ..Default::default() };
    let offline = path.with_extension("offline");
    fs::rename(&path, &offline).unwrap();
    let ff = Ffmpeg::new("ffmpeg");
    let result = post::resume(&mut db, &ff, id, root.path(), &rules, 200).unwrap();
    assert!(!result.warnings.is_empty());
    assert!(db.unfinished_matches().unwrap().contains(&id));
    fs::rename(&offline, &path).unwrap();
    let broken = Ffmpeg::new("missing-ffmpeg-test.exe");
    let result = post::resume(&mut db, &broken, id, root.path(), &rules, 200).unwrap();
    assert_eq!(result.failed_cuts, 2);
    assert!(db.unfinished_matches().unwrap().contains(&id));
    db.set_recording(id, path.to_str(), 500).unwrap();
    let mut policy = library::retention::Policy { keep_recent: 0, max_age_days: 0, max_total_bytes: 1 };
    assert_eq!(manage::apply_retention(&db, &policy, 200, None).unwrap(), 0);
    policy.max_total_bytes = 0;
    policy.keep_recent = 1;
    db.insert_match(&NewMatch { started_at: 199, recording_path: Some("new.mp4".into()), ..Default::default() }).unwrap();
    assert_eq!(manage::apply_retention(&db, &policy, 200, None).unwrap(), 0);
    post::resume(&mut db, &ff, id, root.path(), &rules, 201).unwrap();
    assert!(!db.unfinished_matches().unwrap().contains(&id));
    assert_eq!(db.clips(Some(id)).unwrap().len(), 2);
}
