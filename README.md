# Riftclips

A personal League of Legends companion for Windows, written in Rust: automatic
match recording with an event timeline and clips, plus an in-game rank viewer
and item-gold difference panel. Nothing is injected into the game; all data
comes from Riot's local APIs.

## Status

Personal-use and in daily use on Windows 11: recording (1440p60, optional separate game, Discord, system and microphone tracks), the library
window, automatic clips, champ select, the in-game rank and gold overlay and instant death replays
all work. The in-game overlay and replay need the game in Borderless mode and Smart App Control off.

## Requirements (Windows PC)

- Windows 10 2004 or later (Windows 11 recommended)
- [Rust](https://rustup.rs) with the MSVC toolchain and the Visual Studio C++ build tools
- `ffmpeg.exe` on PATH: `winget install Gyan.FFmpeg`, then open a new terminal
- The WebView2 runtime (already present on Windows 11)

## Install and update

From the repository (after `git pull` to update):

```
powershell -ExecutionPolicy Bypass -File install.ps1
```

It quits a running Riftclips (finishing any recording first; it refuses while a game is running),
builds everything, copies the programs to `%LOCALAPPDATA%\Programs\Riftclip`, adds a Start menu
shortcut and starts it. Riftclips then starts by itself when you sign in to Windows (Settings >
Recording turns this off). A scissors icon appears in the system tray (it may be under the ^
arrow). Matches are recorded automatically; "Open library" in the tray menu opens the library window.

**Updates from inside Riftclips:** it checks for new code a minute after starting and every six
hours (with `git fetch` in the repository it was built from, using your own git login). When there is
some, "Update available" shows in the sidebar; Settings > Updates lists what changed and **Update now**
opens a PowerShell window that runs `install.ps1 -Pull`: it quits Riftclips (finishing any recording),
pulls, builds, installs and starts it again. It refuses while a game is running.

To run a build without installing: quit Riftclips from its tray icon, then `cargo build --release`
and `target\release\riftclip-app.exe`. Use a full build, not `cargo run -p riftclip-app`: the in-game
overlay is a separate program, `riftclip-overlay.exe`, that only a full build updates. If it is out
of date the app says so in its status and in `riftclip.log`, and runs without it.

Everything is stored in `Videos\Riftclip`. If something misbehaves, `riftclip.log` in that folder
says what happened (it is kept under 5 MB; the previous part is `riftclip.old.log`).

## Using the library window

The match page opens on a large player with the result, KDA, CS per minute and gold lead over it
(they fade while the video plays). Below it: performance tiles compared with your earlier games,
the gold lead over the game (click it to jump there), the players with ranks and op.gg links,
Highlights (the match's clips; closed until you click it, and it remembers) and Moments (each with
the gold lead at that time and how it swung over the next 15 seconds). The gold lead is recorded for
matches played from this version on, in games with opponents.


- **Matches:** pick a match on the left. Click a marker or a timeline row to jump to 5 seconds before that moment.
- **Timeline filters:** the chips above the moment list (Kills, Deaths, Assists, Objectives, Marks, Others) choose which
  markers show, each with its own icon. Your choice is remembered.
- **Watching clips:** clicking a clip plays it on the full match timeline, with its range highlighted; it stops at the
  clip end. For older matches whose full recording was deleted, the clip plays in the same viewer on its own.
- **Clips** opens a searchable grid. Filter by champion, match date, involvement or Favorites. Ctrl+K focuses search. Open a clip in its match to see it in Watch, then use the Clips breadcrumb to return.
- **Online history** can sync match data and copies of clips with their first audio track. Full recordings stay local. Preview upload selection and size in Settings before signing in. Favorites, recent clips and individual Always overrides can each qualify.
- **Cutting a clip** uses **Make a clip**, **Set start** / **Set end** (keys **I** / **O**), and **Save clip**. Drag the handles to adjust the selection.
- **Bigger player:** **Larger** (key **L**) hides the side list and panels; **Full screen** (key **F**, or double-click the video) fills the screen. **Esc** returns.
- **Keys:** Space plays and pauses, Left/Right skip 5 seconds (with Shift: 1 second).
- **Matches** supports queue, champion and account filters. Jump to a date to load games from that point.
- **Lane vs par:** for matches played from this version on, your lane gold lead (item gold, you
  against your lane opponent) is plotted against your champion's **par** for your role from
  [Summoner Select](https://summonerselect.com/par): the lane lead at which it wins half its games.
  It shows your win chance (rest of the team even) at 10, 15 and 20 minutes, and at any minute on
  hover. In game, the Tab scoreboard shows par and that win chance under your lane's gold number.
  Par data is downloaded at most once a day and cached in the data folder (`par`).
- **Clips:** every clip, automatic or saved by you; click one to play it, rename, delete or show its file.
- **Settings:** the heading font (Inter by default, 15 others bundled under the SIL Open Font License), recording quality, which moments become automatic clips and their padding, how many full recordings are kept, and the hotkeys.
- **Storage:** full recordings of only the **3 most recent matches** are kept (changeable in Settings). Clips are never deleted, and older matches keep their timeline and players.

## Importing from Outplayed

Settings > Import from Outplayed finds every League clip Outplayed saved through Outplayed's own
records (its library backups in `%APPDATA%\Overwolf\<Outplayed>\media-db-backup`), on any drive,
plus any clips in Outplayed's usual folder (or the "Also look in" folder) its records miss. They are
moved into one **archive folder** (setting, e.g. `E:\RiftclipArchive`; empty means the data folder's
`clips`), a folder per game, as one match per game with Outplayed's own timing. Clips imported
earlier move there too. "Look for clips" only counts them (and says on which drives they are, and
how many recorded clips were not found); nothing moves until you press the Move button. Moving
within a drive is an instant rename (put the archive on the drive the clips are on for big imports);
between drives it copies, then deletes the original once the copy is complete. Clips are in the
library as soon as they are moved; thumbnails are made afterwards, several at a time. If it is interrupted,
run it again: clips already moved are not planned again. Other games' clips stay where they are.

**Champions:** "Fill in champions" (also run right after an import) reads Outplayed's own records
(its library backups in `%APPDATA%\Overwolf\<Outplayed>\media-db-backup`) and fills in each imported
match's champion and K/D/A (not win/loss: Outplayed's is not reliable), and puts the kills, deaths and assists from each clip on the
timeline. Keep Outplayed installed until this has run. Anything Outplayed has no record of is looked
up in your League match history when the League client is open.

**Recognise from video:** for imported matches that still have no champion (older clips Outplayed
kept no record of), "Recognise from video" looks at a few frames from each match's clips and
recognises the champion from the four ability icons in the HUD (they look the same in almost every
skin). The first run searches a sample of frames for where your HUD shows the abilities (about a
minute) and saves it in `champion-layouts.json`; after that each match takes a moment. A match is
only filled in when its frames agree, so a match with only death or spectator footage stays empty.
It uses every core and stops by itself if a game starts; "Stop" keeps what it found so far.

To check one clip or screenshot by hand (and see where it looked), run
`cargo run --release -p engine --example champ_detect -- <clip.mp4|screenshot.png> [seconds]`;
it saves `<input>.detect.png` with the matched icons boxed.

## Champ select

When a champ select starts, Riftclips opens its library window on the **Champ select** page (turn this off in Settings). The page shows:

- **Your pick** with links to its **op.gg build** for your role and its **onetricks.gg** page.
- **Both teams:** champion (dimmed while only hovered), role, Riot ID linked to op.gg, and solo rank. **Your team on op.gg** / **Enemy team on op.gg** open a multisearch.
- **Enemy picks** each get an **op.gg matchup** link (counters page for your champion against theirs) and an **onetricks matchup** link (your champion's build against theirs, in your role, e.g. `onetricks.gg/champions/builds/Viktor?matchup=Jinx&role=bot`). The enemy in your lane is marked **Lane opponent**.
- **Hidden names:** when Riot hides players' names (usually allies and enemies in ranked solo/duo), Riftclips shows "Hidden by Riot" and never tries to look them up. Picks still appear.

To check what the League client reports, run `cargo run -p league --example lcu_probe` during a champ select and paste the output.

## In-game overlay

Needs **Smart App Control off** (Windows Security > App & browser control >
Smart App Control settings); it blocks the overlay program because it is not
signed. The game must be in **Borderless** mode.

- **Ranks:** on the loading screen and for 10 seconds into the game, then while **F7** is held.
  Each row also shows the player's mastery of the champion they are on (crest, level, points), from
  the League client; a match's Players table keeps it too.
- **op.gg:** the overlay cannot be clicked, so the links are in the tray menu ("Enemy team on op.gg")
  and in the library window's Players panel (each name, plus team buttons), also during a match.
- **Gold difference:** while **Tab** is held (the scoreboard), between each pair of lane
  opponents, plus the team total. Green means your side has more item gold.
- Settings > In-game overlay turns each part on or off, sets the ranks key and panel size,
  and moves the gold numbers if they do not line up with the scoreboard.

To check the panels without the app:

```
target\release\riftclip-overlay.exe --demo
target\release\riftclip-overlay.exe --demo-gold
```

Close a demo with `taskkill /IM riftclip-overlay.exe /F`.

## Instant replay

When you die, the last 8 seconds (ending 2 seconds after the death) play muted
in a corner window over the game, about 3 seconds after the death. It closes
when it has played or when you respawn.

- **F10** switches it between the corner and a large view (95% of the screen, centred, with a red
  border so the live game shows around it), or with no replay showing, plays the
  last one again; **F11** closes it. Riftclips reads these keys without taking them, so the game
  still receives them.
- Length, corner, size, keys and on/off are in Settings > Instant replay.
- The game must be in **Borderless** mode; nothing can show over exclusive Fullscreen.

## Command-line tool (same engine, no tray or window)

```
cargo run -p engine --release --bin riftclip-cli
```

## Tests

```
cargo test --workspace
```

To capture real API data for the tests, run during a match:

```
cargo run -p league --example dump_live -- crates/league/tests/fixtures/allgamedata_real.json
```
