// No console window when started by the app.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

//! The in-game overlay: a transparent, click-through, always-on-top window
//! that draws the rank and gold panels. It is told what to show through JSON
//! lines on standard input (see the `proto` crate) and exits when that closes.
//!
//!   riftclip-overlay          normal mode, driven by the app
//!   riftclip-overlay --demo        show the rank panel with sample data
//!   riftclip-overlay --demo-gold   show sample gold numbers where the scoreboard rows are
//!   riftclip-overlay --demo-page   show the in-game page (Ctrl+X in a game) with sample data
//!   --transparency colorkey|alpha|none   how the see-through background is made
//!   --log FILE                           write a diagnostic log
//!   --protocol                           print the message version and exit
//!   --emblems FOLDER                     images for the demo: emblem-<tier>.png, mastery-<n>.png, champ-<Name>.png

mod emblem;
mod format;
mod page;
mod panels;
mod platform;

use eframe::egui;
use proto::Message;
use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex, OnceLock};

static LOG: OnceLock<Mutex<std::fs::File>> = OnceLock::new();
/// Where the page's dragged position is kept between games (next to the log).
static PAGE_POS_FILE: OnceLock<std::path::PathBuf> = OnceLock::new();

/// "x y" of the page's top-left corner, as saved after the last drag.
fn load_page_pos() -> Option<egui::Pos2> {
    let text = std::fs::read_to_string(PAGE_POS_FILE.get()?).ok()?;
    let mut it = text.split_whitespace().map(|v| v.parse::<f32>().ok());
    let (x, y) = (it.next()??, it.next()??);
    (x.is_finite() && y.is_finite()).then(|| egui::pos2(x, y))
}

fn save_page_pos(pos: egui::Pos2) {
    if let Some(path) = PAGE_POS_FILE.get() {
        let _ = std::fs::write(path, format!("{} {}", pos.x.round(), pos.y.round()));
    }
}

/// Appends a line to the file given with `--log`, if any. Used to diagnose
/// why panels do not appear, since the overlay has no console.
pub fn log(line: &str) {
    if let Some(file) = LOG.get() {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = writeln!(file.lock().unwrap(), "[{secs}] {line}");
    }
}

/// Everything the panels draw from; written by the input thread.
#[derive(Default)]
pub struct State {
    pub rows: Vec<proto::RankRow>,
    pub gold: proto::Gold,
    pub show_ranks: bool,
    pub show_gold: bool,
    pub ranks_pos: (f32, f32),
    pub gold_pos: (f32, f32),
    pub scale: f32,
    pub scoreboard: proto::Scoreboard,
    /// Tab is held while League is the active window (the scoreboard is up).
    pub tab_held: bool,
    /// Demo mode: gold numbers show without Tab.
    pub demo: bool,
    /// Ranked emblem files by tier, and whether they changed since loaded.
    pub emblem_files: Vec<(String, String)>,
    pub emblems_changed: bool,
    /// Live numbers for the in-game page.
    pub live: proto::Live,
    /// The in-game page is open (it takes the mouse while it is).
    pub page_open: bool,
    /// Whether the window is showing now (it is shown and hidden from three
    /// places: incoming messages, the scoreboard key and the page closing).
    pub window_shown: bool,
}

impl State {
    fn new() -> Self {
        State { ranks_pos: (0.35, 0.2), gold_pos: (0.01, 0.3), scale: 1.0, scoreboard: proto::Scoreboard::default(), ..Default::default() }
    }

    pub(crate) fn apply(&mut self, msg: Message) {
        match msg {
            Message::Ranks { rows } => self.rows = rows,
            Message::Emblems { files } => {
                // Added to what came before: champion portraits arrive in
                // batches, possibly before the last batch was loaded.
                self.emblem_files.extend(files);
                self.emblems_changed = true;
            }
            Message::Gold(gold) => self.gold = gold,
            Message::Show { ranks, gold } => {
                self.show_ranks = ranks;
                self.show_gold = gold;
            }
            Message::Config { ranks_pos, gold_pos, scale, scoreboard } => {
                self.ranks_pos = ranks_pos;
                self.gold_pos = gold_pos;
                self.scoreboard = scoreboard;
                self.scale = scale.clamp(0.5, 3.0);
            }
            Message::Live(live) => self.live = live,
            Message::TogglePage => self.page_open = !self.page_open,
        }
    }

    /// Gold numbers are drawn only while the scoreboard is up.
    pub fn gold_visible(&self) -> bool {
        self.show_gold && (self.tab_held || self.demo)
    }

    fn anything_visible(&self) -> bool {
        self.show_ranks || self.gold_visible() || self.page_open
    }
}

struct Overlay {
    state: Arc<Mutex<State>>,
    placed: bool,
    frames: u64,
    last_shown: (bool, bool),
    /// Whether the page was open last frame, to hand the mouse over on change.
    page_was_open: bool,
    /// Player cards opened on the page.
    open_cards: std::collections::HashSet<String>,
    window: platform::Window,
    /// Ranked emblems by tier, loaded on the drawing thread.
    emblems: std::collections::HashMap<String, egui::TextureHandle>,
    /// Where the page was dragged to (from the last game, or this one).
    page_pos: Option<egui::Pos2>,
}

impl eframe::App for Overlay {
    fn clear_color(&self, _visuals: &egui::Visuals) -> [f32; 4] {
        [0.0, 0.0, 0.0, 0.0] // fully transparent background
    }

    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        let ctx = &ctx;
        // Cover the monitor once its size is known.
        if !self.placed {
            if let Some(size) = ctx.input(|i| i.viewport().monitor_size) {
                ctx.send_viewport_cmd(egui::ViewportCommand::OuterPosition(egui::pos2(0.0, 0.0)));
                ctx.send_viewport_cmd(egui::ViewportCommand::InnerSize(size));
                self.placed = true;
                log(&format!("monitor size {size:?}, window resized to cover it"));
            }
        }
        let mut state = self.state.lock().unwrap();
        if std::mem::take(&mut state.emblems_changed) {
            for (key, path) in std::mem::take(&mut state.emblem_files) {
                match emblem::load(std::path::Path::new(&path)) {
                    Some(img) => {
                        let tex = ctx.load_texture(format!("emblem-{key}"), img, egui::TextureOptions::LINEAR);
                        self.emblems.insert(key, tex);
                    }
                    None => log(&format!("could not load the image {path}")),
                }
            }
            log(&format!("{} emblems and portraits loaded", self.emblems.len()));
        }
        self.frames += 1;
        let shown = (state.show_ranks, state.gold_visible());
        if self.frames <= 3 || shown != self.last_shown {
            self.last_shown = shown;
            log(&format!(
                "frame {}: drawing area {:?}, ranks shown {} ({} rows), gold shown {}",
                self.frames,
                ctx.viewport_rect(),
                shown.0,
                state.rows.len(),
                shown.1
            ));
            // The windowing library may have changed styles since creation.
            if self.frames == 2 {
                self.window.make_overlay();
            }
            log(&format!("window: {}", self.window.describe()));
        }
        if (ctx.zoom_factor() - state.scale).abs() > 0.001 {
            ctx.set_zoom_factor(state.scale);
        }
        // Keep the background see-through whatever changed the window.
        if state.anything_visible() && self.window.keep_overlay() {
            log("window styles were changed; transparency restored");
            ctx.request_repaint();
        }
        if state.page_open != self.page_was_open {
            self.page_was_open = state.page_open;
            // The page takes the mouse; the panels never do.
            ctx.send_viewport_cmd(egui::ViewportCommand::MousePassthrough(!state.page_open));
            self.window.make_overlay();
            // That change happens after this frame; the next frame's check
            // (keep_overlay) repairs the styles it rewrites.
            ctx.request_repaint();
            log(&format!(
                "page {}",
                if state.page_open { "opened" } else { "closed" }
            ));
        }
        if state.page_open {
            let outcome = page::draw(ctx, &state, &self.emblems, &mut self.open_cards, self.page_pos);
            // Saved once a drag ends, so the page opens there next time.
            if let Some(pos) = outcome.pos {
                let dragging = ctx.input(|i| i.pointer.any_down());
                if !dragging && self.page_pos.is_none_or(|p| (p - pos).length() > 0.5) {
                    if self.page_pos.is_some() || pos != page::centred_pos(ctx) {
                        save_page_pos(pos);
                    }
                    self.page_pos = Some(pos);
                }
            }
            if let Some(url) = &outcome.open_url {
                log(&format!("opening {url}"));
                page::open_url(url);
            }
            // The page closes when a link opens, so the browser is not
            // hidden behind it.
            if outcome.close || outcome.open_url.is_some() {
                state.page_open = false;
                if !state.anything_visible() {
                    state.window_shown = false;
                    self.window.set_visible(false);
                    ctx.send_viewport_cmd(egui::ViewportCommand::Visible(false));
                }
                ctx.request_repaint();
            }
        } else {
            panels::draw(ctx, &state, &self.emblems);
        }
    }
}

/// `emblem-<tier>.png`, `mastery-<level>.png` and `champ-<Name>.png` files in a folder, as
/// ("GOLD" / "MASTERY7" / "CHAMP:Ahri", path).
fn emblem_files(dir: &std::path::Path) -> Vec<(String, String)> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let stem = name.strip_suffix(".png")?;
            let key = if let Some(tier) = stem.strip_prefix("emblem-") {
                tier.to_ascii_uppercase()
            } else if let Some(champ) = stem.strip_prefix("champ-") {
                format!("CHAMP:{champ}")
            } else if let Some(icon) = stem.strip_prefix("icon-") {
                format!("ICON:{icon}")
            } else {
                format!("MASTERY{}", stem.strip_prefix("mastery-")?.parse::<u32>().ok()?)
            };
            Some((key, e.path().to_string_lossy().into_owned()))
        })
        .collect()
}

fn main() -> eframe::Result {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--protocol") {
        println!("{}", proto::PROTOCOL);
        return Ok(());
    }
    // --demo shows the rank panel; --demo-gold shows the scoreboard gold
    // numbers (always, so they can be lined up with the real scoreboard).
    let demo_gold = args.iter().any(|a| a == "--demo-gold");
    let demo_page = args.iter().any(|a| a == "--demo-page");
    let demo = demo_gold || demo_page || args.iter().any(|a| a == "--demo");
    if let Some(path) = args.iter().position(|a| a == "--log").and_then(|i| args.get(i + 1)) {
        if let Ok(file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = LOG.set(Mutex::new(file));
        }
        if let Some(dir) = std::path::Path::new(path).parent() {
            let _ = PAGE_POS_FILE.set(dir.join("overlay-page-position.txt"));
        }
    }
    let transparency = args
        .iter()
        .position(|a| a == "--transparency")
        .and_then(|i| args.get(i + 1))
        .and_then(|m| platform::Transparency::parse(m))
        .unwrap_or(platform::Transparency::ColorKey);
    platform::set_mode(transparency);
    log(&format!("overlay starting (demo: {demo}, transparency: {transparency:?})"));
    let state = Arc::new(Mutex::new(State::new()));
    if demo {
        let mut s = state.lock().unwrap();
        s.demo = true;
        s.window_shown = true; // the demo window starts visible
        for m in panels::demo_messages() {
            s.apply(m);
        }
        if let Some(dir) = args.iter().position(|a| a == "--emblems").and_then(|i| args.get(i + 1)) {
            s.apply(Message::Emblems { files: emblem_files(std::path::Path::new(dir)) });
        }
        s.show_ranks = !demo_gold && !demo_page;
        s.show_gold = demo_gold;
        if demo_page {
            s.live = page::demo_live();
            s.page_open = true;
        }
        println!("Showing demo panels. Press Ctrl+C in this window to close the overlay.");
    }

    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("Riftclips Overlay")
            .with_decorations(false)
            .with_transparent(true)
            .with_always_on_top()
            .with_mouse_passthrough(true)
            .with_taskbar(false)
            .with_resizable(false)
            .with_active(false)
            .with_visible(demo)
            .with_position([0.0, 0.0])
            .with_inner_size([1280.0, 720.0]),
        ..Default::default()
    };

    let thread_state = state.clone();
    eframe::run_native(
        "Riftclips Overlay",
        options,
        Box::new(move |cc| {
            let window = platform::Window::from_creation(cc);
            // Panels grow to fit their text; nothing on the overlay wraps.
            cc.egui_ctx.all_styles_mut(|s| {
                s.wrap_mode = Some(egui::TextWrapMode::Extend);
                // Text is not selectable, so dragging over it moves the page.
                s.interaction.selectable_labels = false;
            });
            panels::install_fonts(&cc.egui_ctx);
            log(&format!("window created, native handle found: {}", window.is_valid()));
            window.make_overlay();
            log(&format!("window after setup: {}", window.describe()));
            // Watch the scoreboard key: the game keeps it (nothing is claimed),
            // the overlay only reads whether it is held.
            {
                let (ctx, state) = (cc.egui_ctx.clone(), thread_state.clone());
                std::thread::spawn(move || loop {
                    let held = platform::scoreboard_key_held();
                    let changed = {
                        let mut s = state.lock().unwrap();
                        let changed = s.tab_held != held;
                        s.tab_held = held;
                        let visible = s.anything_visible();
                        if changed {
                            s.window_shown = visible;
                        }
                        changed.then_some(visible)
                    };
                    if let Some(visible) = changed {
                        window.set_visible(visible);
                        ctx.send_viewport_cmd(egui::ViewportCommand::Visible(visible));
                        ctx.request_repaint();
                    }
                    std::thread::sleep(std::time::Duration::from_millis(30));
                });
            }
            if !demo {
                let ctx = cc.egui_ctx.clone();
                std::thread::spawn(move || {
                    for line in std::io::stdin().lock().lines() {
                        let Ok(line) = line else { break };
                        let Some(msg) = Message::from_line(&line) else {
                            log("ignored a line that is not a known message");
                            continue;
                        };
                        match &msg {
                            Message::Ranks { rows } => log(&format!("received ranks: {} rows", rows.len())),
                            Message::Emblems { files } => log(&format!("received {} emblem files", files.len())),
                            Message::Gold(g) => log(&format!("received gold: {} lanes, team {}", g.lanes.len(), g.team_diff)),
                            Message::Show { ranks, gold } => log(&format!("received show: ranks {ranks}, gold {gold}")),
                            Message::Config { .. } => log("received config"),
                            // Arrives several times a second: not logged.
                            Message::Live(_) => {}
                            Message::TogglePage => log("received page toggle"),
                        }
                        let (visible, changed) = {
                            let mut s = thread_state.lock().unwrap();
                            s.apply(msg);
                            let visible = s.anything_visible();
                            let changed = s.window_shown != visible;
                            s.window_shown = visible;
                            (visible, changed)
                        };
                        // Hidden entirely when there is nothing to draw, so the
                        // overlay costs nothing most of the time.
                        // Shown without activating so the game keeps focus; the
                        // UI library is told as well so it paints the window.
                        // Only told when it changes, and only repainted when
                        // something shows: a hidden full-screen window drawn
                        // several times a second would cost the game frames.
                        if changed {
                            window.set_visible(visible);
                            ctx.send_viewport_cmd(egui::ViewportCommand::Visible(visible));
                            ctx.request_repaint();
                        } else if visible {
                            ctx.request_repaint();
                        }
                    }
                    // The app closed our input: it is gone or the game ended.
                    log("input closed, exiting");
                    std::process::exit(0);
                });
            }
            Ok(Box::new(Overlay {
                state,
                placed: false,
                frames: 0,
                last_shown: (false, false),
                page_was_open: false,
                open_cards: Default::default(),
                window,
                emblems: Default::default(),
                page_pos: load_page_pos(),
            }))
        }),
    )
}
