//! The instant-replay window: a borderless, always-on-top, click-through
//! window that shows a death replay over the game without taking focus.
//!
//! It is created hidden when a match starts (so it is ready the moment a
//! replay is) and destroyed when the match ends, so no webview exists outside
//! a match. It shows in a corner by default; a hotkey switches it to full
//! screen and another closes it. It also closes when the replay has played,
//! or when the player respawns.

use crate::{log, AppState};
use library::ReplaySettings;
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "replay";

/// What the replay page needs to start playing.
#[derive(Clone, Serialize)]
pub struct Play {
    pub url: String,
    pub fullscreen: bool,
    pub fullscreen_key: String,
    pub close_key: String,
}

/// Replay window state, kept in `AppState`.
#[derive(Default)]
pub struct ReplayState {
    pub showing: bool,
    pub fullscreen: bool,
    /// The replay to play once the page has loaded (it asks for it).
    pub pending: Option<Play>,
    /// The most recent replay of this match, to show again on request.
    pub last: Option<std::path::PathBuf>,
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

/// Create the (hidden) replay window if it does not exist yet.
pub fn prepare(app: &AppHandle) {
    if window(app).is_some() {
        return;
    }
    let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("replay.html".into()))
        .title("Riftclips Replay")
        .visible(false)
        .focused(false)
        .focusable(false)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .inner_size(640.0, 360.0)
        .build();
    match built {
        Ok(w) => {
            // Mouse input goes straight through to the game.
            let _ = w.set_ignore_cursor_events(true);
            log(&app.state::<AppState>().base_dir, "replay window created (hidden)");
        }
        Err(e) => log(&app.state::<AppState>().base_dir, &format!("could not create the replay window: {e}")),
    }
}

/// Close the replay window entirely (match over).
pub fn destroy(app: &AppHandle) {
    hide(app);
    app.state::<AppState>().replay.lock().unwrap().last = None;
    if let Some(w) = window(app) {
        let _ = w.destroy();
    }
}

/// How much of the screen the "full screen" replay covers, in percent.
const FULL_PCT: i32 = 95;

/// Position and size for the corner or full-screen layout, in physical pixels.
fn layout(app: &AppHandle, settings: &ReplaySettings, fullscreen: bool) -> Option<(PhysicalPosition<i32>, PhysicalSize<u32>)> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let (mw, mh) = (monitor.size().width as i32, monitor.size().height as i32);
    let (mx, my) = (monitor.position().x, monitor.position().y);
    if fullscreen {
        // Most of the screen, centred, with the live game showing around it,
        // so it is plain that this is a replay.
        let (w, h) = (mw * FULL_PCT / 100, mh * FULL_PCT / 100);
        return Some((PhysicalPosition::new(mx + (mw - w) / 2, my + (mh - h) / 2), PhysicalSize::new(w as u32, h as u32)));
    }
    let w = mw * settings.size_pct.clamp(15, 60) as i32 / 100;
    let h = w * 9 / 16;
    let margin = mh / 40;
    let x = if settings.corner.ends_with("right") { mx + mw - w - margin } else { mx + margin };
    // Keep clear of the very top edge (League's top bar) in the top corners.
    let y = if settings.corner.starts_with("bottom") { my + mh - h - margin } else { my + margin * 2 };
    Some((PhysicalPosition::new(x, y), PhysicalSize::new(w as u32, h as u32)))
}

fn place(app: &AppHandle, w: &WebviewWindow, settings: &ReplaySettings, fullscreen: bool) {
    if let Some((pos, size)) = layout(app, settings, fullscreen) {
        let _ = w.set_size(size);
        let _ = w.set_position(pos);
    }
}

/// Show a replay. The window appears without taking focus from the game.
pub fn play(app: &AppHandle, file: &Path, settings: &ReplaySettings, fullscreen_key: &str, close_key: &str) {
    prepare(app);
    let Some(w) = window(app) else { return };
    let state = app.state::<AppState>();
    let play = Play {
        url: file.to_string_lossy().into_owned(),
        fullscreen: false,
        fullscreen_key: fullscreen_key.to_string(),
        close_key: close_key.to_string(),
    };
    {
        let mut r = state.replay.lock().unwrap();
        r.showing = true;
        r.fullscreen = false;
        r.pending = Some(play.clone());
        r.last = Some(file.to_path_buf());
    }
    place(app, &w, settings, false);
    let _ = app.emit_to(LABEL, "replay-play", play);
    show_without_focus(&w);
    if let Err(e) = crate::register_hotkeys(app, &state) {
        log(&state.base_dir, &format!("replay hotkeys: {e}"));
    }
    log(&state.base_dir, &format!("replay window shown: {}", file.display()));
    // Record what Windows thinks of the window once it has had time to appear.
    let (app2, w2) = (app.clone(), w.clone());
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        log(&app2.state::<AppState>().base_dir, &format!("replay window after 1.5 s: {}", describe(&w2)));
    });
}

/// The full-screen key: switches a showing replay between corner and full
/// screen; with no replay showing, shows the last one of this match again.
pub fn fullscreen_or_replay_last(app: &AppHandle, settings: &library::AppSettings) {
    let (showing, last) = {
        let state = app.state::<AppState>();
        let r = state.replay.lock().unwrap();
        (r.showing, r.last.clone())
    };
    if showing {
        toggle_fullscreen(app, &settings.replay);
    } else if let Some(path) = last.filter(|p| p.is_file()) {
        play(app, &path, &settings.replay, &settings.hotkeys.replay_fullscreen, &settings.hotkeys.replay_close);
    } else {
        log(&app.state::<AppState>().base_dir, "replay key pressed, but there is no replay in this match yet");
    }
}

/// Switch a showing replay between corner and full screen.
pub fn toggle_fullscreen(app: &AppHandle, settings: &ReplaySettings) {
    let Some(w) = window(app) else { return };
    let fullscreen = {
        let state = app.state::<AppState>();
        let mut r = state.replay.lock().unwrap();
        if !r.showing {
            return;
        }
        r.fullscreen = !r.fullscreen;
        r.fullscreen
    };
    place(app, &w, settings, fullscreen);
    let _ = app.emit_to(LABEL, "replay-layout", fullscreen);
}

/// Hide the replay window (it stays loaded until the match ends).
pub fn hide(app: &AppHandle) {
    let state = app.state::<AppState>();
    let was_showing = {
        let mut r = state.replay.lock().unwrap();
        let was = r.showing;
        r.showing = false;
        r.fullscreen = false;
        r.pending = None;
        was
    };
    if let Some(w) = window(app) {
        let _ = app.emit_to(LABEL, "replay-stop", ());
        hide_native(&w);
        log(&state.base_dir, "replay window hidden");
    }
    if was_showing {
        let _ = crate::register_hotkeys(app, &state);
    }
}

/// Window facts for the log: visibility, place, styles, focus.
#[cfg(windows)]
fn describe(w: &WebviewWindow) -> String {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetLayeredWindowAttributes, GetWindowLongPtrW, GetWindowRect, GetWindowTextW, IsWindowVisible,
        GWL_EXSTYLE, LAYERED_WINDOW_ATTRIBUTES_FLAGS,
    };
    let Ok(raw) = w.hwnd() else { return "no native handle".into() };
    let hwnd = HWND(raw.0);
    unsafe {
        let mut r = RECT::default();
        let _ = GetWindowRect(hwnd, &mut r);
        let (mut alpha, mut flags) = (0u8, LAYERED_WINDOW_ATTRIBUTES_FLAGS(0));
        let layered = GetLayeredWindowAttributes(hwnd, None, Some(&mut alpha), Some(&mut flags)).is_ok();
        let fg = GetForegroundWindow();
        let mut title = [0u16; 128];
        let n = GetWindowTextW(fg, &mut title);
        format!(
            "visible {}, rect ({}, {})-({}, {}), ex-style {:#x}, layered attrs {} (alpha {alpha}, flags {:#x}), foreground window: {:?}{}",
            IsWindowVisible(hwnd).as_bool(),
            r.left,
            r.top,
            r.right,
            r.bottom,
            GetWindowLongPtrW(hwnd, GWL_EXSTYLE),
            if layered { "set" } else { "not set" },
            flags.0,
            String::from_utf16_lossy(&title[..n.max(0) as usize]),
            if fg == hwnd { " (the replay window!)" } else { "" }
        )
    }
}

#[cfg(not(windows))]
fn describe(_w: &WebviewWindow) -> String {
    "not on Windows".into()
}

#[cfg(windows)]
fn show_without_focus(w: &WebviewWindow) {
    use windows::Win32::Foundation::{COLORREF, HWND};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetLayeredWindowAttributes, GetWindowLongPtrW, SetLayeredWindowAttributes, SetWindowLongPtrW, SetWindowPos,
        ShowWindowAsync, GWL_EXSTYLE, HWND_TOPMOST, LAYERED_WINDOW_ATTRIBUTES_FLAGS, LWA_ALPHA, SWP_ASYNCWINDOWPOS,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNOACTIVATE, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };
    let Ok(raw) = w.hwnd() else {
        let _ = w.show();
        return;
    };
    let hwnd = HWND(raw.0);
    unsafe {
        // Never activate, stay out of Alt+Tab.
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as isize);
        // Click-through makes the window layered; a layered window whose
        // opacity was never set is not drawn, so make sure it is set.
        if GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & WS_EX_LAYERED.0 as isize != 0 {
            let mut flags = LAYERED_WINDOW_ATTRIBUTES_FLAGS(0);
            let set = GetLayeredWindowAttributes(hwnd, None, None, Some(&mut flags)).is_ok() && flags.0 != 0;
            if !set {
                let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA);
            }
        }
        let _ = ShowWindowAsync(hwnd, SW_SHOWNOACTIVATE);
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
    }
}

/// Hide the window. It is shown directly through Windows (to avoid taking
/// focus), so the window library does not know it is visible and would
/// ignore its own hide request; hide it directly too.
#[cfg(windows)]
fn hide_native(w: &WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindowAsync, SW_HIDE};
    match w.hwnd() {
        Ok(raw) => unsafe {
            let _ = ShowWindowAsync(HWND(raw.0), SW_HIDE);
        },
        Err(_) => {
            let _ = w.hide();
        }
    }
}

#[cfg(not(windows))]
fn hide_native(w: &WebviewWindow) {
    let _ = w.hide();
}

#[cfg(not(windows))]
fn show_without_focus(w: &WebviewWindow) {
    let _ = w.show();
}
