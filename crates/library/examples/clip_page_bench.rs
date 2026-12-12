//! Run with cargo run -p library --example clip_page_bench.
//! Synthetic SQL timings only. Does not read or write the user's library.
use library::{db::ClipQuery, Library, NewClip, NewMatch};
use std::time::Instant;

fn main() -> library::Result<()> {
    let mut db = Library::open_in_memory()?;
    let mut ids = Vec::new();
    for i in 0..3633 {
        ids.push(db.insert_match(&NewMatch {
            started_at: i * 1800,
            champion: if i % 3 == 0 { "Ahri" } else { "Gwen" }.into(),
            ..Default::default()
        })?);
    }
    let mut start = 0;
    for total in [55_743, 100_000] {
        let clips: Vec<_> = (start..total).map(|i| NewClip {
            match_id: Some(ids[i % ids.len()]), start: 100.0, end: 120.0,
            path: format!("recordings/match-{i}/play.mp4"), thumbnail_path: None,
            title: format!("Play {i}"), auto: true, created_at: (i / 12) as i64,
        }).collect();
        db.insert_clips(&clips)?;
        start = total;
        let t = Instant::now();
        assert_eq!(db.clip_counts()?.0, total as i64);
        let counts = t.elapsed();
        let t = Instant::now();
        assert_eq!(db.clip_page(&ClipQuery::default())?.len(), 121);
        let first = t.elapsed();
        let t = Instant::now();
        let q = ClipQuery { search: "no such highlight".into(), ..Default::default() };
        assert!(db.clip_page(&q)?.is_empty());
        println!("{total} clips: counts {counts:?}, page {first:?}, no-match search {:?}", t.elapsed());
    }
    Ok(())
}
