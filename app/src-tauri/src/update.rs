//! Updates: Riftclips is built from a copy of its repository on this PC, so
//! an update is "pull the new code and run install.ps1". The check fetches
//! from that repository's remote (with the user's own git login, so a private
//! repository works too) and compares with the commit this build came from.

use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;

/// The commit this program was built from (empty if built outside git).
pub const BUILT_COMMIT: &str = env!("RIFTCLIP_COMMIT");
pub const BUILT_DATE: &str = env!("RIFTCLIP_COMMIT_DATE");

#[derive(Serialize, Clone, Debug, Default)]
pub struct UpdateInfo {
    /// This build: short commit and its date.
    pub current: String,
    pub current_date: String,
    /// The branch compared against, e.g. "origin/main".
    pub upstream: String,
    /// Commits on it that this build does not have, newest first.
    pub behind: usize,
    pub changes: Vec<Change>,
    /// Unix time of this check.
    pub checked_at: i64,
}

#[derive(Serialize, Clone, Debug)]
pub struct Change {
    pub subject: String,
    /// e.g. "2 hours ago".
    pub when: String,
}

/// The repository this build came from: two folders up from the app's
/// source folder, as it was when built (this PC's copy).
pub fn source_dir() -> Option<PathBuf> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent()?.parent()?.to_path_buf();
    (dir.join(".git").exists() && dir.join("install.ps1").is_file()).then_some(dir)
}

fn git(dir: &std::path::Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(dir).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = cmd.output().map_err(|e| format!("could not run git ({e}); is Git installed?"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().lines().last().unwrap_or("git failed").to_string())
    }
}

/// Fetch and compare. Errors are plain words for the window.
pub fn check(now_unix: i64) -> Result<UpdateInfo, String> {
    let dir = source_dir().ok_or("The Riftclips source folder this was built from was not found, so updates can't be checked here.")?;
    if BUILT_COMMIT.is_empty() {
        return Err("This build does not know which version it is (built without git).".into());
    }
    let upstream = git(&dir, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).unwrap_or_else(|_| "origin/main".into());
    git(&dir, &["fetch", "--quiet", "origin"]).map_err(|e| format!("could not reach GitHub: {e}"))?;
    let range = format!("{BUILT_COMMIT}..{upstream}");
    let behind = git(&dir, &["rev-list", "--count", &range])?.parse().unwrap_or(0);
    let log = git(&dir, &["log", "--format=%s%x09%cr", "-n", "30", &range])?;
    let changes = log
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            let (subject, when) = l.split_once('\t').unwrap_or((l, ""));
            Change { subject: subject.to_string(), when: when.to_string() }
        })
        .collect();
    Ok(UpdateInfo {
        current: BUILT_COMMIT.chars().take(7).collect(),
        current_date: BUILT_DATE.to_string(),
        upstream,
        behind,
        changes,
        checked_at: now_unix,
    })
}

/// Open a PowerShell window that pulls the new code and runs install.ps1
/// (which quits Riftclips, builds, installs and starts it again).
pub fn install() -> Result<(), String> {
    let dir = source_dir().ok_or("The Riftclips source folder was not found.")?;
    let script = dir.join("install.ps1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new("powershell")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-File"])
            .arg(&script)
            .arg("-Pull")
            .current_dir(&dir)
            .creation_flags(0x0000_0010) // CREATE_NEW_CONSOLE: a window to watch the build in
            .spawn()
            .map_err(|e| format!("could not start PowerShell: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = script;
        Err("Updating from the app works on Windows only.".into())
    }
}
