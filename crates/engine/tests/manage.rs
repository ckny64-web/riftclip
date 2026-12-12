//! Manual clip cutting and deletions, against real files and the real ffmpeg.

use engine::manage::{create_clip, delete_clip, delete_match, delete_recording, recut_clips};
use library::{Ffmpeg, Library, NewMatch};
use std::path::{Path, PathBuf};
use std::process::Command;

fn have_ffmpeg() -> bool {
    ["ffmpeg", "ffprobe"].iter().all(|t| Command::new(t).arg("-version").output().is_ok_and(|o| o.status.success()))
}

fn duration(path: &Path) -> f64 {
    let out = Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1"])
        .arg(path)
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
}

/// A 20 s recording like the finished ones in the library, registered as a match.
fn setup(dir: &Path) -> (Library, i64, PathBuf) {
    let matches = dir.join("matches");
    std::fs::create_dir_all(&matches).unwrap();
    let rec = matches.join("2026-11-11_18-30-05_Ahri.mp4");
    let ok = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"])
        .args(["-t", "20", "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-bf", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart"])
        .arg(&rec)
        .status()
        .unwrap()
        .success();
    assert!(ok);
    let lib = Library::open_in_memory().unwrap();
    let id = lib.insert_match(&NewMatch { started_at: 100, champion: "Ahri".into(), ..Default::default() }).unwrap();
    lib.finish_match(id, 20.0, "win").unwrap();
    lib.set_recording(id, Some(rec.to_str().unwrap()), 1234).unwrap();
    let thumb = dir.join("thumb.jpg");
    std::fs::write(&thumb, b"jpg").unwrap();
    lib.set_match_thumbnail(id, thumb.to_str().unwrap()).unwrap();
    (lib, id, rec)
}

#[test]
fn cut_rename_and_delete() {
    if !have_ffmpeg() {
        eprintln!("skipping: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let (lib, id, rec) = setup(dir.path());
    let ff = Ffmpeg::locate(None);

    let clip = create_clip(&lib, &ff, dir.path(), id, 5.0, 11.0, "  Nice flash  ", "", &library::AudioSettings::default(), 1_794_421_805).unwrap();
    assert_eq!(clip.title, "Nice flash");
    assert_eq!((clip.start, clip.end, clip.auto, clip.match_id), (5.0, 11.0, false, Some(id)));
    assert!(clip.path.ends_with("2026-11-11_18-30-05_Nice-flash.mp4"));
    assert!(Path::new(&clip.path).starts_with(dir.path().join("clips").join("2026-11-11_18-30-05_Ahri")));
    let d = duration(Path::new(&clip.path));
    assert!((5.9..=7.1).contains(&d), "clip is about 6 s: {d}");
    assert!(Path::new(clip.thumbnail_path.as_ref().unwrap()).is_file());

    // Same title in the same second gets its own file; the range is clamped to the recording.
    let second = create_clip(&lib, &ff, dir.path(), id, -3.0, 500.0, "Nice flash", "", &library::AudioSettings::default(), 1_794_421_805).unwrap();
    assert_ne!(second.path, clip.path);
    assert_eq!((second.start, second.end), (0.0, 20.0));
    // An empty title falls back to "Clip".
    assert_eq!(create_clip(&lib, &ff, dir.path(), id, 1.0, 3.0, " ", "", &library::AudioSettings::default(), 1).unwrap().title, "Clip");

    // Refusals.
    assert!(create_clip(&lib, &ff, dir.path(), id, 5.0, 5.5, "x", "", &library::AudioSettings::default(), 1).unwrap_err().contains("at least"));
    assert!(create_clip(&lib, &ff, dir.path(), id, 9.0, 4.0, "x", "", &library::AudioSettings::default(), 1).is_err());
    assert!(create_clip(&lib, &ff, dir.path(), id, f64::NAN, 4.0, "x", "", &library::AudioSettings::default(), 1).is_err());
    assert!(create_clip(&lib, &ff, dir.path(), 999, 1.0, 5.0, "x", "", &library::AudioSettings::default(), 1).unwrap_err().contains("no longer exists"));

    // Deleting a clip removes its files.
    delete_clip(&lib, clip.id).unwrap();
    assert!(!Path::new(&clip.path).exists());
    assert!(!Path::new(clip.thumbnail_path.as_ref().unwrap()).exists());
    assert!(delete_clip(&lib, clip.id).is_err());
    assert_eq!(lib.clips(Some(id)).unwrap().len(), 2);

    // Deleting the recording keeps the match and its clips, and stops further cutting.
    delete_recording(&lib, id).unwrap();
    assert!(!rec.exists());
    assert_eq!(lib.get_match(id).unwrap().recording_path, None);
    assert!(create_clip(&lib, &ff, dir.path(), id, 1.0, 5.0, "x", "", &library::AudioSettings::default(), 1).unwrap_err().contains("no recording"));
    assert!(Path::new(&second.path).is_file());

    // Deleting the match removes its thumbnail; clips survive without a match.
    delete_match(&lib, id).unwrap();
    assert!(!dir.path().join("thumb.jpg").exists());
    assert!(lib.get_match(id).is_err());
    let left = lib.clips(None).unwrap();
    assert_eq!(left.len(), 2);
    assert!(left.iter().all(|c| c.match_id.is_none() && Path::new(&c.path).is_file()));
    assert!(delete_match(&lib, id).is_err());
}

#[test]
fn deleting_a_match_removes_its_recording_file() {
    let dir = tempfile::tempdir().unwrap();
    let rec = dir.path().join("rec.mp4");
    std::fs::write(&rec, b"video").unwrap();
    let lib = Library::open_in_memory().unwrap();
    let id = lib.insert_match(&NewMatch { started_at: 1, ..Default::default() }).unwrap();
    lib.set_recording(id, Some(rec.to_str().unwrap()), 5).unwrap();
    delete_match(&lib, id).unwrap();
    assert!(!rec.exists());
}

#[test]
fn clips_are_cut_again_from_their_recording() {
    if !have_ffmpeg() {
        eprintln!("skipping: ffmpeg/ffprobe not installed");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let (lib, id, _rec) = setup(dir.path());
    let ff = Ffmpeg::new("ffmpeg");
    let clip = create_clip(&lib, &ff, dir.path(), id, 5.5, 11.0, "Kill", "", &library::AudioSettings::default(), 1).unwrap();
    // As an older version stored it: the start asked for, not the keyframe.
    lib.set_clip_start(clip.id, 5.5).unwrap();
    std::fs::write(&clip.path, b"old file").unwrap();
    // A clip from a match whose recording is gone, and one with no match.
    let other = lib.insert_match(&NewMatch { started_at: 50, champion: "Zed".into(), ..Default::default() }).unwrap();
    let orphan = dir.path().join("orphan.mp4");
    std::fs::write(&orphan, b"x").unwrap();
    for m in [Some(other), None] {
        lib.insert_clip(&library::NewClip { match_id: m, start: 1.0, end: 4.0, path: orphan.to_str().unwrap().into(), thumbnail_path: None, title: "Old".into(), auto: true, created_at: 1 }).unwrap();
    }

    let mut seen = Vec::new();
    let r = recut_clips(&lib, &ff, None, &library::AudioSettings::default(), &mut |d, t| seen.push((d, t))).unwrap();
    assert_eq!((r.recut, r.no_recording, r.failed.len()), (1, 2, 0), "{r:?}");
    assert_eq!(seen.last(), Some(&(1, 1)));
    let after = lib.get_clip(clip.id).unwrap();
    assert!(after.start <= 5.5 && 5.5 - after.start < 1.1, "starts on the keyframe before 5.5 s: {}", after.start);
    let d = duration(Path::new(&after.path));
    assert!((d - (11.0 - after.start)).abs() < 0.2, "a real clip again: {d} s");
    assert!(!Path::new(&after.path).with_extension("recut.mp4").exists(), "no temporary file left");

    // The match being recorded is left alone.
    let r = recut_clips(&lib, &ff, Some(id), &library::AudioSettings::default(), &mut |_, _| {}).unwrap();
    assert_eq!((r.recut, r.no_recording), (0, 3));
}

fn audio_tracks_of(path: &Path) -> usize {
    let out = Command::new("ffprobe").args(["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0"]).arg(path).output().unwrap();
    String::from_utf8_lossy(&out.stdout).lines().filter(|l| !l.trim().is_empty()).count()
}

/// A recording with the default mix and three sources: clips keep every
/// track, change their sound from the clip alone, and shed sources in bulk.
#[test]
fn clips_keep_and_shed_source_tracks() {
    if !have_ffmpeg() {
        eprintln!("skipping: ffmpeg not installed");
        return;
    }
    use engine::manage::{remove_clip_tracks, set_clip_audio};
    let dir = tempfile::tempdir().unwrap();
    let (lib, id, rec) = setup(dir.path());
    // Replace the recording with a four-track one.
    let ok = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=60"])
        .args(["-f", "lavfi", "-i", "sine=f=440:sample_rate=48000", "-f", "lavfi", "-i", "sine=f=550:sample_rate=48000", "-f", "lavfi", "-i", "sine=f=660:sample_rate=48000", "-f", "lavfi", "-i", "sine=f=770:sample_rate=48000"])
        .args(["-map", "0:v", "-map", "1:a", "-map", "2:a", "-map", "3:a", "-map", "4:a", "-ac", "2"])
        .args(["-t", "20", "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-bf", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart"])
        .arg(&rec)
        .status()
        .unwrap();
    assert!(ok.success());
    let tracks: Vec<String> = ["mix:game,discord", "game", "discord", "mic"].iter().map(|s| s.to_string()).collect();
    lib.set_match_audio_tracks(id, &tracks).unwrap();
    let ff = Ffmpeg::locate(None);
    let v = library::AudioSettings::default();

    // Cut with the default sound: every track copied.
    let c = create_clip(&lib, &ff, dir.path(), id, 5.0, 11.0, "Fight", "", &v, 1).unwrap();
    assert_eq!(c.audio_tracks, tracks);
    assert_eq!(audio_tracks_of(Path::new(&c.path)), 4);
    // Another sound, with the recording gone: made from the clip's own tracks.
    delete_recording(&lib, id).unwrap();
    let c = set_clip_audio(&lib, &ff, c.id, "game_discord_mic", &v).unwrap();
    assert_eq!(c.audio_tracks[0], "mix:game,discord,mic");
    assert_eq!(audio_tracks_of(Path::new(&c.path)), 4);

    // Discord out of every clip: out of its sound too.
    let r = remove_clip_tracks(&lib, &ff, Some("discord"), &v, &mut |_, _| {}).unwrap();
    assert_eq!((r.changed, r.failed.len()), (1, 0), "{r:?}");
    let c = lib.get_clip(c.id).unwrap();
    assert_eq!(c.audio_tracks, vec!["mix:game,mic", "game", "mic"]);
    assert_eq!(audio_tracks_of(Path::new(&c.path)), 3);
    assert!((duration(Path::new(&c.path)) - 6.0).abs() < 1.2);

    // Every separate track out: the clip keeps its sound only.
    let r = remove_clip_tracks(&lib, &ff, None, &v, &mut |_, _| {}).unwrap();
    assert_eq!(r.changed, 1);
    let c = lib.get_clip(c.id).unwrap();
    assert!(c.audio_tracks.is_empty(), "one track: nothing to choose from any more");
    assert_eq!(audio_tracks_of(Path::new(&c.path)), 1);
    assert!(set_clip_audio(&lib, &ff, c.id, "game", &v).is_err());
}

/// A clip or match whose folder is gone (a removed drive, a folder deleted
/// by hand) is kept by a plain delete, and removed when asked to anyway.
#[test]
fn entries_whose_folder_is_gone_can_be_removed_anyway() {
    let dir = tempfile::tempdir().unwrap();
    let gone = dir.path().join("unplugged");
    let lib = Library::open_in_memory().unwrap();
    let id = lib
        .insert_match(&NewMatch { started_at: 1, recording_path: Some(gone.join("m.mp4").to_string_lossy().into()), ..Default::default() })
        .unwrap();
    let clip = lib
        .insert_clip(&library::NewClip {
            match_id: Some(id), start: 0.0, end: 5.0, path: gone.join("c.mp4").to_string_lossy().into(),
            thumbnail_path: None, title: "c".into(), auto: false, created_at: 1,
        })
        .unwrap();

    let err = delete_clip(&lib, clip).unwrap_err();
    assert!(err.starts_with(engine::manage::FOLDER_GONE), "{err}");
    assert_eq!(lib.clips(None).unwrap().len(), 1, "kept: the drive may come back");
    engine::manage::delete_clip_with(&lib, clip, true).unwrap();
    assert!(lib.clips(None).unwrap().is_empty());

    assert!(delete_match(&lib, id).unwrap_err().starts_with(engine::manage::FOLDER_GONE));
    engine::manage::delete_match_with(&lib, id, true).unwrap();
    assert!(lib.get_match(id).is_err());
}
