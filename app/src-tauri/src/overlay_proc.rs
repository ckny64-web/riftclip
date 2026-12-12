//! Starts the overlay program and writes messages to it.

use std::io::Write;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};

pub struct OverlayProcess {
    child: Child,
    stdin: OverlaySender,
}

/// Writes messages to the overlay; can be handed to other threads.
#[derive(Clone)]
pub struct OverlaySender(Arc<Mutex<Option<ChildStdin>>>);

impl OverlaySender {
    /// Returns false if the overlay is no longer there.
    pub fn send(&self, message: &proto::Message) -> bool {
        let mut guard = self.0.lock().unwrap();
        let Some(stdin) = guard.as_mut() else { return false };
        writeln!(stdin, "{}", message.to_line()).and_then(|_| stdin.flush()).is_ok()
    }
}

impl OverlayProcess {
    /// The overlay executable is expected next to this app's executable.
    pub fn spawn(log_file: &std::path::Path, transparency: &str) -> Result<Self, String> {
        let name = if cfg!(windows) { "riftclip-overlay.exe" } else { "riftclip-overlay" };
        let exe = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join(name)))
            .filter(|p| p.is_file())
            .ok_or_else(|| format!("{name} was not found next to the app"))?;
        check_protocol(&exe)?;
        let mut cmd = Command::new(exe);
        cmd.arg("--log").arg(log_file).arg("--transparency").arg(transparency).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd.spawn().map_err(|e| e.to_string())?;
        let stdin = child.stdin.take();
        Ok(OverlayProcess { child, stdin: OverlaySender(Arc::new(Mutex::new(stdin))) })
    }

    /// Returns false if the overlay is no longer there.
    pub fn send(&mut self, message: &proto::Message) -> bool {
        self.stdin.send(message)
    }

    pub fn sender(&self) -> OverlaySender {
        self.stdin.clone()
    }
}

impl Drop for OverlayProcess {
    fn drop(&mut self) {
        // Closing its input makes the overlay exit on its own; kill is the backstop.
        self.stdin.0.lock().unwrap().take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The overlay is a separate program; `cargo run -p riftclip-app` does not
/// rebuild it, and an old one misreads (or ignores) what the app sends.
fn check_protocol(exe: &std::path::Path) -> Result<(), String> {
    use std::io::Read;
    let stale = || {
        format!(
            "{} is out of date (built from older code than the app). Quit Riftclips and build everything with: cargo build --release",
            exe.display()
        )
    };
    let mut cmd = Command::new(exe);
    cmd.arg("--protocol").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    // An old overlay does not know the flag; it starts, sees its input
    // closed and exits, printing nothing.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while child.try_wait().map_err(|e| e.to_string())?.is_none() {
        if std::time::Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(stale());
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let mut out = String::new();
    if let Some(mut o) = child.stdout.take() {
        let _ = o.read_to_string(&mut out);
    }
    if out.trim() == proto::PROTOCOL.to_string() {
        Ok(())
    } else {
        Err(stale())
    }
}
