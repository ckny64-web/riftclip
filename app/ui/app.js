"use strict";
// Riftclips library window. Plain JavaScript, no build step.

const tauri = window.__TAURI__;
const invoke = (cmd, args) => tauri.core.invoke(cmd, args);
/** Files rewritten in place (audio sync) get a new address, so the window's
 * media cache cannot mix the old and new file. */
const fileVersions = new Map();
const fileUrl = (path) => {
  if (!path) return "";
  const url = tauri.core.convertFileSrc(path);
  const v = fileVersions.get(path);
  return v ? `${url}${url.includes("?") ? "&" : "?"}v=${v}` : url;
};
const $ = (id) => document.getElementById(id);

// ================================================================ helpers

/** Build an element: h("div", {class: "x", onclick: f}, child, "text", ...) */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

function clock(secs) {
  secs = Math.max(0, Math.floor(secs || 0));
  const hrs = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = String(secs % 60).padStart(2, "0");
  return hrs ? `${hrs}:${String(m).padStart(2, "0")}:${s}` : `${String(m).padStart(2, "0")}:${s}`;
}
const dateText = (unix) => new Date(unix * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
function shortDate(unix) {
  const d = new Date(unix * 1000), today = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today " + time;
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday " + time;
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** "+2,412" / "−350" */
const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(Math.round(n)).toLocaleString("en-US");
/** "+2.4k" / "−350" */
const signedShort = (n) => Math.abs(n) >= 1000 ? (n > 0 ? "+" : "−") + (Math.abs(n) / 1000).toFixed(1) + "k" : signed(n);
const sideClass = (n) => (n > 0 ? "up" : n < 0 ? "down" : "dim");

function toast(message, isError) {
  const el = h("div", { class: "toast" + (isError ? " error" : "") }, String(message));
  $("toasts").append(el);
  setTimeout(() => el.remove(), isError ? 8000 : 3500);
}
const fail = (e) => toast(e && e.message ? e.message : e, true);

let returnFocus;
function closeModal() {
  $("modal-box").querySelectorAll("video").forEach((v) => { v.pause(); v.removeAttribute("src"); v.load(); });
  $("modal").hidden = true;
  $("modal-box").replaceChildren();
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  returnFocus = null;
}
function openModal(wide, ...content) {
  if ($("modal").hidden) returnFocus = document.activeElement;
  const box = $("modal-box");
  box.className = "modal-box" + (wide ? " wide" : "");
  box.replaceChildren(...content);
  $("modal").hidden = false;
  box.querySelector("input, button")?.focus({ preventScroll: true });
}
let modalLocked = false; // a job is running in the modal: clicking outside does not close it
$("modal").addEventListener("mousedown", (e) => { if (e.target === $("modal") && !modalLocked) closeModal(); });

/** Delete with `cmd`; when the file's folder can't be reached (a removed
 *  drive, a folder deleted by hand), offer to remove the library entry
 *  anyway. Resolves false when that offer is declined. */
async function deleteEntry(cmd, args, what) {
  try { await invoke(cmd, args); return true; }
  catch (e) {
    const msg = String(e && e.message ? e.message : e);
    if (!msg.startsWith("Its folder can't be reached")) throw e;
    if (!(await confirmBox(`Remove the ${what} from the library anyway?`, `${msg} Removing it only takes it out of the library; nothing on that drive is touched.`, "Remove anyway"))) return false;
    await invoke(cmd, { ...args, force: true });
    return true;
  }
}

function confirmBox(title, text, actionLabel) {
  return new Promise((resolve) => {
    const done = (v) => { closeModal(); resolve(v); };
    openModal(false,
      h("h3", {}, title), h("div", { class: "sub" }, text),
      h("div", { class: "btns" },
        h("button", { onclick: () => done(false) }, "Cancel"),
        h("button", { class: "danger", onclick: () => done(true) }, actionLabel)));
  });
}

function promptBox(title, initial, actionLabel) {
  return new Promise((resolve) => {
    const input = h("input", { type: "text", value: initial || "", maxLength: 80 });
    const done = (v) => { closeModal(); resolve(v); };
    const ok = () => done(input.value.trim() || null);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); if (e.key === "Escape") done(null); });
    openModal(false, h("h3", {}, title), input,
      h("div", { class: "btns" },
        h("button", { onclick: () => done(null) }, "Cancel"),
        h("button", { class: "primary", onclick: ok }, actionLabel)));
    input.focus();
    input.select();
  });
}

// ---------------------------------------------------------------- clip sound
// A match recorded with Discord or the microphone has the default mix on its
// first audio track, then each source on its own ("mix:game,discord", "game",
// "discord", "mic", "system"). Clips can be cut with any of these presets.
// Mirrors library::audiomix.

const AUDIO_PRESETS = [["game", "Game"], ["game_discord", "Game + Discord"], ["game_discord_mic", "Game + Discord + my voice"], ["everything", "Everything"]];
const audioLabel = (k) => (AUDIO_PRESETS.find(([key]) => key === k) || [, ""])[1];
function presetSources(key, sources) {
  const has = (s) => sources.includes(s);
  const want = key === "game_discord" ? ["game", "discord"] : key === "game_discord_mic" ? ["game", "discord", "mic"]
    : key === "everything" ? (has("system") ? ["system", "mic"] : ["game", "discord", "mic"]) : ["game"];
  return want.filter(has);
}
const trackSources = (tracks) => (tracks || []).filter((t) => !t.startsWith("mix:"));
/** The sound choices a match offers (none when it has one sound). */
function audioPresets(tracks) {
  const src = trackSources(tracks);
  if (src.length < 2) return [];
  const seen = [];
  return AUDIO_PRESETS.map(([k]) => k).filter((k) => {
    const set = presetSources(k, src).join(",");
    if (!set || seen.includes(set)) return false;
    seen.push(set);
    return true;
  });
}
/** The preset the recording's own first track is. */
function defaultPreset(tracks) {
  const first = (tracks || [])[0] || "";
  if (!first.startsWith("mix:")) return "";
  const mix = first.slice(4).split(",").sort().join(",");
  const src = trackSources(tracks);
  return (AUDIO_PRESETS.find(([k]) => presetSources(k, src).slice().sort().join(",") === mix) || [""])[0];
}
/** The tracks a clip's sound can be chosen from: its own, else (while the
 *  full recording is kept) the recording's. */
const clipTracks = (c, matchTracks, recording) => (audioPresets(c.audio_tracks).length ? c.audio_tracks : recording && audioPresets(matchTracks).length ? matchTracks : null);
const SOURCE_NAMES = { game: "Game", discord: "Discord", mic: "my voice", system: "everything" };
/** A clip's sound, by name. */
function clipAudioLabel(c, tracks) {
  if (c.audio_tracks && c.audio_tracks.length) {
    const p = defaultPreset(c.audio_tracks);
    if (p) return audioLabel(p);
    const first = c.audio_tracks[0];
    return first.startsWith("mix:") ? first.slice(4).split(",").map((s) => SOURCE_NAMES[s] || s).join(" + ") : "";
  }
  return audioLabel(c.audio || defaultPreset(tracks));
}

/** The sound new clips get, on the player of a match recorded with more
 *  than one sound. It is the default for automatic clips too, so changing
 *  it here saves it at once. */
function currentClipSound(tracks) {
  const presets = audioPresets(tracks);
  if (!presets.length) return null;
  const want = state.settings && state.settings.audio && state.settings.audio.clip_default;
  return presets.includes(want) ? want : presets.includes("game_discord") ? "game_discord" : presets[0];
}
/** The one sound control, on the player's control bar: with a clip
 *  playing, that clip's sound; otherwise the sound new clips get. Hidden
 *  only for matches recorded with one sound. */
function renderSoundControl() {
  const box = $("sound-ctl");
  if (!box) return;
  const m = state.details && state.details.match;
  const c = state.activeClip;
  const tracks = !m ? null : c ? clipTracks(c, m.audio_tracks, !!m.recording_path) : audioPresets(m.audio_tracks).length ? m.audio_tracks : null;
  const presets = tracks ? audioPresets(tracks) : [];
  if (!presets.length) { box.replaceChildren(); box.hidden = true; return; }
  box.hidden = false;
  const current = c
    ? (c.audio_tracks && c.audio_tracks.length ? defaultPreset(c.audio_tracks) : "") || c.audio || defaultPreset(m.audio_tracks)
    : currentClipSound(m.audio_tracks);
  const choose = async (k) => {
    if (k === current) return;
    if (soundBusy) return;
    if (c) { await changeClipSound(c, k, refreshAfterClipChange, true); return; }
    try {
      const settings = state.settings || await invoke("get_settings");
      const next = { ...settings, audio: { ...(settings.audio || {}), clip_default: k } };
      await invoke("save_settings", { settings: next });
      state.settings = next;
      toast(`New clips: ${audioLabel(k)}`);
      renderSoundControl();
    } catch (e) { fail(e); }
  };
  box.replaceChildren(
    h("span", { class: "dim sound-lbl", title: c ? "This clip's sound. Changing it makes the clip's sound again from its tracks." : "The sound new clips get, and automatic clips after future games." }, icon("sound"), c ? "Clip sound" : "New clips"),
    ...presets.map((k) => {
      const working = soundBusy && c && soundBusy.clipId === c.id && soundBusy.preset === k;
      return h("button", { class: (k === current && !soundBusy ? "on" : "") + (working ? " working" : ""), disabled: !!soundBusy, "aria-pressed": String(k === current), "aria-busy": working ? "true" : null, onclick: () => choose(k) },
        working ? [h("span", { class: "spinner", "aria-hidden": "true" }), `Making ${audioLabel(k)} …`] : audioLabel(k));
    }));
}

/** Pick another sound for a clip; it is cut again from the full recording. */
async function clipAudioDialog(c, tracks, after) {
  const presets = audioPresets(tracks);
  const current = (c.audio_tracks && c.audio_tracks.length ? defaultPreset(c.audio_tracks) : "") || c.audio || defaultPreset(tracks);
  const fromClip = tracks === c.audio_tracks;
  const pick = await new Promise((resolve) => {
    const done = (v) => { closeModal(); resolve(v); };
    let chosen = current;
    const opts = presets.map((k) => h("label", { class: "radio-row" },
      h("input", { type: "radio", name: "clip-audio", value: k, checked: k === current, onchange: () => { chosen = k; } }),
      h("span", {}, audioLabel(k))));
    openModal(false, h("h3", {}, "Clip sound"),
      h("div", { class: "sub" }, fromClip ? "The clip carries each sound on its own track, so its sound is made again from those, with or without the full recording. Volumes come from Settings › Audio." : "The clip is cut again from the match's full recording with the sound you pick. Volumes come from Settings › Audio."),
      h("div", { class: "radio-list" }, ...opts),
      h("div", { class: "btns" },
        h("button", { onclick: () => done(null) }, "Cancel"),
        h("button", { class: "primary", onclick: () => done(chosen) }, "Use this sound")));
  });
  if (!pick || pick === current) return;
  await changeClipSound(c, pick, after);
}

/** Whether a clip goes on the website: by the rules, always, or never. */
async function clipWebDialog(c, after) {
  const cloud = (state.settings && state.settings.cloud) || {};
  const rules = [cloud.clips_favorites ? "favorites" : "", cloud.clips_recent_days ? `clips from the last ${cloud.clips_recent_days} days` : ""].filter(Boolean).join(" and ") || "none";
  const choices = [[0, `By the rules (${rules})`], [1, "Always online"], [-1, "Never online"]];
  const pick = await new Promise((resolve) => {
    const done = (v) => { closeModal(); resolve(v); };
    let chosen = c.web || 0;
    openModal(false, h("h3", {}, "On the website"),
      h("div", { class: "sub" }, "Where this clip's web copy goes. Takes effect with the next upload, a few seconds after saving."),
      h("div", { class: "radio-list" }, ...choices.map(([v, label]) => h("label", { class: "radio-row" },
        h("input", { type: "radio", name: "clip-web", checked: v === chosen, onchange: () => { chosen = v; } }), h("span", {}, label)))),
      h("div", { class: "btns" }, h("button", { onclick: () => done(null) }, "Cancel"), h("button", { class: "primary", onclick: () => done(chosen) }, "Save")));
  });
  if (pick === null || pick === (c.web || 0)) return;
  try { await invoke("set_clip_web", { id: c.id, web: pick }); toast(pick === 1 ? "Goes online with the next upload" : pick === -1 ? "Kept off the website" : "Back to the rules"); await after(); } catch (e) { fail(e); }
}

/** A dialog that stays up while slow work runs (it can't be clicked away).
 *  `update(text, done, total)` shows progress; `close()` ends it. */
function busyBox(title, text) {
  const line = h("div", { class: "sub num" }, text);
  const bar = h("div", { class: "busy-bar indeterminate" }, h("i"));
  const secs = h("div", { class: "dim num busy-secs" }, "This can take a little while; it keeps going until it's done.");
  const started = Date.now();
  const tick = setInterval(() => { secs.textContent = `${Math.round((Date.now() - started) / 1000)} s so far · keeps going until it's done`; }, 1000);
  modalLocked = true;
  openModal(false, h("h3", {}, title), line, bar, secs);
  return {
    update(t, done, total) {
      if (t) line.textContent = t;
      if (total) {
        bar.dataset.total = total;
        bar.classList.remove("indeterminate");
        bar.firstChild.style.width = `${Math.round((100 * done) / total)}%`;
      }
    },
    close() { clearInterval(tick); modalLocked = false; closeModal(); },
  };
}

/** Give a clip another sound, with the work shown until it is done; then
 *  play it again if it is the one playing. */
/** The clip sound change under way ({ clipId, preset }), if any. Only one
 *  at a time: the others wait (their buttons are off) until it's done. */
let soundBusy = null;

/** Dim the player with a "working" note while a clip's sound is made. */
function setPlayerBusy(text) {
  const hero = $("hero");
  if (!hero) return;
  let veil = hero.querySelector(".sound-veil");
  if (!text) { if (veil) veil.remove(); hero.classList.remove("sound-busy"); return; }
  if (!veil) { veil = h("div", { class: "sound-veil", role: "status", "aria-live": "polite" }); hero.append(veil); }
  veil.replaceChildren(h("span", { class: "spinner", "aria-hidden": "true" }), h("b", {}, text), h("span", { class: "dim" }, "The clip plays again when it's ready."));
  hero.classList.add("sound-busy");
}

async function changeClipSound(c, pick, after, fromPlayer) {
  if (soundBusy) { toast("Still changing a clip's sound: one moment"); return; }
  soundBusy = { clipId: c.id, preset: pick };
  // Where the clip is at, to carry on from there; and if it plays from its
  // own file, let go of it first (Windows can't replace a file in use).
  const active = video && state.activeClip && state.activeClip.id === c.id;
  const resume = active ? { at: now(), playing: !video.paused } : null;
  const holding = active && state.clipFile;
  if (active) video.pause();
  if (holding) { video.removeAttribute("src"); video.load(); }
  renderSoundControl();
  if (active) setPlayerBusy(`Changing the clip's sound to ${audioLabel(pick)} …`);
  const busy = fromPlayer && active ? null : busyBox("Changing the clip's sound", `${c.title || "Clip"}: making it "${audioLabel(pick)}" …`);
  // Give the player a moment to let go of the file.
  if (holding) await new Promise((r) => setTimeout(r, 300));
  try {
    const updated = await invoke("set_clip_audio", { clipId: c.id, audio: pick });
    // The file is new: make the player fetch it afresh.
    fileVersions.set(c.path, Date.now());
    if (busy) busy.close();
    soundBusy = null;
    setPlayerBusy(null);
    toast(`Clip sound: ${audioLabel(pick)}`);
    await after();
    if (active && state.details && video) {
      const fresh = state.details.clips.find((x) => x.id === c.id) || updated;
      if (fresh) playClip(fresh, resume);
    }
  } catch (e) {
    if (busy) busy.close();
    fail(e);
    if (holding && video && state.activeClip) loadClipFile(state.activeClip, resume.at, resume.playing);
  } finally {
    soundBusy = null;
    setPlayerBusy(null);
    renderSoundControl();
  }
}

/** Move a match's sound earlier or later (recording and clips), and use the
 * same amount for new recordings. */
async function audioSyncDialog(matchId) {
  const sync = await invoke("audio_sync", { matchId });
  const start = sync.current || sync.default || 0;
  const input = h("input", { type: "number", value: Math.round(start), step: 10, min: -1000, max: 1000, style: "width:110px" });
  const apply = async () => {
    const ms = Number(input.value);
    if (!isFinite(ms)) return;
    // Let go of the files so they can be rewritten, then come back to the same moment.
    const at = video ? video.currentTime : 0;
    if (video) { video.dataset.released = "1"; video.pause(); video.removeAttribute("src"); video.load(); }

    const bar = h("div", { class: "progress-fill" });
    const step = h("div", { class: "dim progress-step" }, "Starting …");
    const pct = h("span", { class: "num" }, "0%");
    const title = h("h3", {}, "Moving the sound", h("span", { class: "r" }, pct));
    const footer = h("div", { class: "btns" });
    modalLocked = true;
    openModal(false, title, h("div", { class: "progress" }, bar), step, footer);
    const show = (p) => {
      const v = Math.round(clamp(p.fraction, 0, 1) * 100);
      bar.style.width = v + "%";
      pct.textContent = v + "%";
      step.textContent = p.files > 1 ? `${p.label} (${p.file} of ${p.files})` : p.label;
    };
    const unlisten = tauri.event ? await tauri.event.listen("audio-sync-progress", (e) => show(e.payload)).catch(() => null) : null;
    let ok = true;
    try {
      await invoke("set_audio_sync", { matchId, totalMs: ms });
      show({ fraction: 1, file: 0, files: 0, label: ms === 0 ? "Sound is back as recorded." : `Done: sound ${ms > 0 ? "earlier" : "later"} by ${Math.abs(ms)} ms. New recordings will use the same.` });
      title.firstChild.textContent = "Sound moved";
      bar.classList.add("done");
    } catch (e) {
      ok = false;
      title.firstChild.textContent = "Could not move the sound";
      step.textContent = String(e && e.message ? e.message : e);
      step.classList.add("down");
    }
    if (unlisten) unlisten();
    modalLocked = false;
    // The recording and clips were rewritten: load them fresh.
    const d = state.details;
    for (const p of [d && d.match.recording_path, ...((d && d.clips) || []).map((c) => c.path)]) {
      if (p) fileVersions.set(p, Date.now());
    }
    footer.replaceChildren(h("button", { class: "primary", onclick: closeModal }, "OK"));
    if (ok) setTimeout(() => { if (footer.isConnected) closeModal(); }, 2500);
    await loadDetails(matchId);
    renderMatchView();
    if (video) video.addEventListener("loadedmetadata", () => { video.currentTime = at; }, { once: true });
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") apply(); if (e.key === "Escape") closeModal(); });
  openModal(false,
    h("h3", {}, "Audio sync"),
    h("p", { class: "dim" }, "If the sound comes after the picture, move it earlier: try 40 to 80 ms, apply, and watch a fight. Applies to this match's recording and clips, and to new recordings."),
    h("label", { class: "sync-row" }, "Move sound earlier by", input, "ms"),
    h("div", { class: "btns" },
      h("button", { onclick: closeModal }, "Cancel"),
      h("button", { class: "primary", onclick: apply }, "Apply")));
  input.focus();
  input.select();
}

function showTip(text, x, y) {
  const tip = $("tip");
  tip.textContent = text;
  tip.hidden = false;
  const w = tip.offsetWidth, ht = tip.offsetHeight;
  tip.style.left = clamp(x - w / 2, 6, window.innerWidth - w - 6) + "px";
  // Above the point by the tip's own height (it can be several lines); below
  // it when there is no room above.
  const above = y - ht - 8;
  tip.style.top = (above >= 6 ? above : y + 28) + "px";
}
const hideTip = () => { $("tip").hidden = true; };

// ================================================================ icons

const ICONS = {
  chev: "M9.3 6.7l1.4-1.4L17.4 12l-6.7 6.7-1.4-1.4 5.3-5.3z",
  sword: "M6.2 3l7.6 7.6-2.2 2.2L4 5.2V3zm11.6 0H20v2.2l-7.6 7.6-2.2-2.2zM3.5 16.9l3.6-3.6 3.6 3.6-1.4 1.4-.7-.7-2.2 2.2.7.7L5.7 22l-3.6-3.6 1.4-1.4.7.7 2.2-2.2zm17 0-1.4 1.4-.7-.7-2.2 2.2.7.7-1.4 1.4-3.6-3.6 1.4-1.4.7.7 2.2-2.2-.7-.7 1.4-1.4z",
  skull: "M12 2C7 2 3.5 5.6 3.5 10.3c0 2.7 1.2 4.9 3.3 6.3V20a1 1 0 0 0 1 1h1.7v-2h1.5v2h2v-2h1.5v2h1.7a1 1 0 0 0 1-1v-3.4c2.1-1.4 3.3-3.6 3.3-6.3C20.5 5.6 17 2 12 2zm-3.3 7.3a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm6.6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM12 14.2l1.3 2.3h-2.6z",
  assist: "M12 3.5l2.4 5 5.4.6-4 3.7 1.1 5.3L12 15.4l-4.9 2.7 1.1-5.3-4-3.7 5.4-.6z",
  dragon: "M12 2c1 3.2 4.6 4.7 4.6 9.1A4.6 4.6 0 0 1 12 15.7a4.6 4.6 0 0 1-4.6-4.6c0-2.1 1.1-3.3 2-4.2.1 1.5.8 2.6 2 3 .3-3.3-.3-5.6.6-7.9zM6 17h12v2H6zm2 3h8v2H8z",
  baron: "M4 7l4 3.5L12 4l4 6.5L20 7l-1.6 11H5.6zm1.6 12.5h12.8V21H5.6z",
  eye: "M12 5C6.5 5 2.7 9.3 2 12c.7 2.7 4.5 7 10 7s9.3-4.3 10-7c-.7-2.7-4.5-7-10-7zm0 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zm0-6.8a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6z",
  tower: "M7 2h2v2h2V2h2v2h2V2h2v5l-2 2v9l2 2v2H5v-2l2-2V9L5 7V2h2zm3 9v4h4v-4z",
  crystal: "M12 2l6 7-6 13L6 9zm0 4.2L9.2 9 12 15.3 14.8 9z",
  flag: "M5 2h2v20H5zm3 1h10.5l-2.3 4 2.3 4H8z",
  dot: "M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10z",
  play: "M8 5v14l11-7z",
  pause: "M7 5h4v14H7zm6 0h4v14h-4z",
  star: "M12 2.5l2.9 6 6.6.7-4.9 4.5 1.4 6.5L12 17l-5.9 3.2 1.4-6.5L2.6 9.2l6.6-.7z",
  film: "M4 4h16v16H4zm2 2v2h2V6zm10 0v2h2V6zM6 10v4h12v-4zm0 6v2h2v-2zm10 0v2h2v-2z",
  grid: "M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z",
  chart: "M3 20h18v2H3zM5 11h3v8H5zm5.5-6h3v14h-3zM16 13h3v6h-3z",
  sound: "M4 9h4l5-4v14l-5-4H4zm12.5-1.8a6 6 0 0 1 0 9.6l-1.2-1.6a4 4 0 0 0 0-6.4zM15 10.2a2.2 2.2 0 0 1 0 3.6z",
  drive: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1 2v6h14V7zm0 8v2h14v-2zm10 .3h2v1.4h-2z",
  home: "M12 3l9 7.5V21h-6.5v-6h-5v6H3V10.5zm0 2.6l-7 5.8V19h3.5v-6h7v6H19v-7.6z",
  chevr: "M8.6 17.3L13.9 12 8.6 6.7 10 5.3l6.7 6.7-6.7 6.7z",
  cog: "M12 8.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM10.3 2h3.4l.5 2.6 1.6.9 2.5-.9 1.7 2.9-2 1.8v1.8l2 1.8-1.7 2.9-2.5-.9-1.6.9-.5 2.6h-3.4l-.5-2.6-1.6-.9-2.5.9-1.7-2.9 2-1.8v-1.8l-2-1.8 1.7-2.9 2.5.9 1.6-.9z",
  full: "M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z",
  larger: "M3 5h18v14H3zm2 2v10h14V7z",
  users: "M9 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm8 1.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM2 20c0-3.3 3.1-6 7-6s7 2.7 7 6zm15.5-6c2.8.2 4.5 2.3 4.5 6h-4.3c0-2.3-.7-4.4-2.2-5.9z",
  link: "M14 3h7v7h-2V6.4l-8.3 8.3-1.4-1.4L17.6 5H14zM5 5h6v2H7v10h10v-4h2v6H5z",
  calendar: "M7 2h2v2h6V2h2v2h3v18H4V4h3zm-1 8v10h12V10zm0-4v2h12V6z",
  chevl: "M15 5l-7 7 7 7-1.4 1.4L5.2 12l8.4-8.4z",
  chevr: "M9 5l7 7-7 7 1.4 1.4 8.4-8.4-8.4-8.4z",
  more: "M5 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4z",
  scissors: "M6 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm0 12a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm2.2-6.3L20 18v2h-2l-9.3-8.3zM20 4v2l-6.3 5.6-1.4-1.3L18 4z",
};

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ico");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name] || ICONS.dot);
  svg.append(path);
  return svg;
}

// ================================================================ events

const OBJECTIVES = ["dragon", "baron", "herald", "voidgrubs", "atakhan", "turret", "inhibitor"];
const hiddenTypes = ["game_start", "game_end"];
const CATEGORY_NAMES = { kills: "Kill", deaths: "Death", assists: "Assist", objectives: "Objective", marks: "Marker", others: "Other" };

/** Which filter an event belongs to. */
function category(e) {
  if (e.type === "manual") return "marks";
  const mine = ["killer", "assist", "team"].includes(e.involvement);
  if (OBJECTIVES.includes(e.type)) return mine ? "objectives" : "others";
  if (e.involvement === "killer") return "kills";
  if (e.involvement === "victim") return "deaths";
  if (e.involvement === "assist") return "assists";
  return "others";
}

const FILTERS = [
  ["kills", "Kills"], ["deaths", "Deaths"], ["assists", "Assists"],
  ["objectives", "Objectives"], ["marks", "Marks"], ["others", "Others"],
];

function loadFilters() {
  try {
    const saved = JSON.parse(localStorage.getItem("riftclip.filters") || "null");
    if (Array.isArray(saved)) return new Set(saved);
  } catch (_) { /* storage unavailable */ }
  return new Set(["kills", "deaths", "assists", "objectives", "marks"]);
}
function saveFilters() {
  try { localStorage.setItem("riftclip.filters", JSON.stringify([...state.filters])); } catch (_) { /* fine */ }
}

function visibleEvents(events) {
  return events.filter((e) => !hiddenTypes.includes(e.type) && state.filters.has(category(e)));
}

function eventKind(e) {
  const c = category(e);
  if (c === "others") return OBJECTIVES.includes(e.type) || e.type === "ace" ? "k-enemy" : "k-other";
  return { kills: "k-kill", deaths: "k-death", assists: "k-assist", objectives: "k-obj", marks: "k-mark" }[c];
}

function iconName(e) {
  switch (e.type) {
    case "manual": return "flag";
    case "dragon": return "dragon";
    case "baron": case "atakhan": return "baron";
    case "herald": case "voidgrubs": return "eye";
    case "turret": return "tower";
    case "inhibitor": return "crystal";
  }
  if (e.involvement === "victim") return "skull";
  if (e.involvement === "assist") return "assist";
  if (e.involvement === "killer") return "sword";
  if (e.type === "champion_kill" || e.type === "ace" || e.type === "multikill") return e.involvement === "enemy" ? "skull" : "sword";
  return "dot";
}

function eventBadge(e, extraClass) {
  const big = e.type === "multikill" || e.type === "baron" || e.type === "atakhan";
  return h("span", { class: `badge-ev ${eventKind(e)}${big ? " big" : ""} ${extraClass || ""}` }, icon(iconName(e)));
}

/** The most notable moment inside a clip, to label its card. */
function clipEvent(c, events) {
  const rank = (e) => (e.type === "multikill" ? 6 : e.type === "baron" || e.type === "atakhan" ? 5 : category(e) === "kills" ? 4
    : category(e) === "objectives" ? 3 : category(e) === "deaths" ? 2 : category(e) === "assists" ? 1 : 0);
  return (events || []).filter((e) => !hiddenTypes.includes(e.type) && e.rec_time >= c.start - 0.5 && e.rec_time <= c.end + 0.5)
    .sort((a, b) => rank(b) - rank(a))[0] || null;
}

function rankText(p) {
  if (!p.rank_tier) return "";
  const tier = p.rank_tier[0] + p.rank_tier.slice(1).toLowerCase();
  return tier + (p.rank_division ? " " + p.rank_division : "") + " · " + p.rank_lp + " LP";
}

// ================================================================ champion icons

const champIcons = new Map(); // champion name -> image URL, or null when there is none

/** Make sure icons for these champions are known; re-render when new ones arrive. */
const iconMissAt = new Map(); // name -> when the app last found no icon for it

function wantIcons(names) {
  const now = Date.now();
  // Names asked for before and not found (e.g. a failed download) are asked
  // for again after a minute.
  const missing = [...new Set(names.filter((n) => n && (!champIcons.has(n) || (champIcons.get(n) === null && now - (iconMissAt.get(n) || now) > 60000))))];
  if (!missing.length) return;
  for (const n of missing) { champIcons.set(n, null); iconMissAt.delete(n); } // asked for; don't ask again meanwhile
  // The app looks up at most 64 names per call.
  for (let i = 0; i < missing.length; i += 60) {
    const batch = missing.slice(i, i + 60);
    invoke("champion_icons", { names: batch }).then((found) => {
      found = found || {};
      for (const n of batch) if (!found[n]) iconMissAt.set(n, Date.now());
      const names = Object.keys(found);
      if (!names.length) return;
      for (const name of names) champIcons.set(name, fileUrl(found[name]));
      // Fill in portraits already on screen, wherever they are.
      for (const el of document.querySelectorAll("span.champ")) {
        const url = champIcons.get(el.title);
        if (url && !el.style.backgroundImage) { el.style.backgroundImage = `url("${url}")`; el.textContent = ""; }
      }
      renderMatchList();
      if (state.tab === "champselect") renderChampSelect();
      const pc = $("players-card");
      if (pc) pc.replaceWith(playersCard());
      if ($("hero-info")) renderHeroInfo();
    }).catch(() => { for (const n of batch) iconMissAt.set(n, Date.now()); });
  }
}

/** A round champion portrait, falling back to the first letter. */
function champIcon(name, cls) {
  const url = champIcons.get(name);
  const el = h("span", { class: "champ " + (cls || ""), title: name || "" });
  if (url) el.style.backgroundImage = `url("${url}")`;
  else el.textContent = (name || "?").slice(0, 1);
  return el;
}

// ================================================================ items, spells, runes
//
// Names and pictures from Riot's Data Dragon, by id. The data is kept in
// local storage per patch; pictures load straight from Data Dragon.

const gameData = { v: null, items: new Map(), spells: new Map(), runes: new Map() };
const DD = "https://ddragon.leagueoflegends.com";
async function loadGameData() {
  try {
    const v = (await (await fetch(`${DD}/api/versions.json`)).json())[0];
    let d = null;
    try { const c = JSON.parse(localStorage.getItem("riftclip.gamedata") || "null"); if (c && c.v === v) d = c; } catch (_) { /* none */ }
    if (!d) {
      const base = `${DD}/cdn/${v}/data/en_US`;
      const [items, spells, runes] = await Promise.all(["item.json", "summoner.json", "runesReforged.json"].map((f) => fetch(`${base}/${f}`).then((r) => r.json())));
      d = {
        v,
        items: Object.entries(items.data).map(([id, it]) => [Number(id), it.name]),
        spells: Object.values(spells.data).map((sp) => [Number(sp.key), sp.id, sp.name]),
        runes: runes.flatMap((st) => [[st.id, st.icon, st.name], ...st.slots.flatMap((sl) => sl.runes.map((r) => [r.id, r.icon, r.name]))]),
      };
      try { localStorage.setItem("riftclip.gamedata", JSON.stringify(d)); } catch (_) { /* full */ }
    }
    gameData.v = v;
    for (const [id, name] of d.items) gameData.items.set(id, name);
    for (const [id, key, name] of d.spells) gameData.spells.set(id, { key, name });
    for (const [id, icon, name] of d.runes) gameData.runes.set(id, { icon, name });
    for (const el of document.querySelectorAll("span.gi[data-id]")) paintGI(el);
    for (const el of document.querySelectorAll("[data-gname]")) el.textContent = giName(el.dataset.k, Number(el.dataset.gname)) || el.textContent;
  } catch (_) { /* offline: empty squares */ }
}
function giName(kind, id) {
  if (kind === "item") return gameData.items.get(id) || "";
  if (kind === "spell") return (gameData.spells.get(id) || {}).name || "";
  return (gameData.runes.get(id) || {}).name || "";
}
function paintGI(el) {
  const id = Number(el.dataset.id), kind = el.dataset.k, v = gameData.v;
  if (!id || !v) return;
  let url = null;
  if (kind === "item") url = `${DD}/cdn/${v}/img/item/${id}.png`;
  else if (kind === "spell") { const sp = gameData.spells.get(id); if (sp) url = `${DD}/cdn/${v}/img/spell/${sp.key}.png`; }
  else { const r = gameData.runes.get(id); if (r) url = `${DD}/cdn/img/${r.icon}`; }
  if (url) el.style.backgroundImage = `url("${url}")`;
  const name = giName(kind, id);
  if (name) { el.title = name; el.setAttribute("aria-label", name); el.setAttribute("role", "img"); }
}
/** An item, summoner spell or rune; an empty square for an empty slot. */
function gi(kind, id, cls) {
  const el = h("span", { class: `gi ${kind}${cls ? " " + cls : ""}${id ? "" : " gi-empty"}`, "data-k": kind, "data-id": String(id || 0) });
  paintGI(el);
  return el;
}
function giText(kind, id) { return h("span", { "data-k": kind, "data-gname": String(id) }, giName(kind, id) || "…"); }
/** Summoner spells and runes (keystone, secondary tree), 2×2. */
function loadout(b, cls) {
  if (!b) return null;
  return h("span", { class: "loadout" + (cls ? " " + cls : "") }, gi("spell", (b.spells || [])[0]), gi("rune", b.keystone, "key"), gi("spell", (b.spells || [])[1]), gi("rune", b.secondary, "tree"));
}
/** Six items and the trinket. */
function itemsRow(b, cls) {
  if (!b) return null;
  const it = b.items || [];
  return h("span", { class: "items" + (cls ? " " + cls : "") }, ...[0, 1, 2, 3, 4, 5].map((i) => gi("item", it[i])), gi("item", it[6], "trinket"));
}
/** A champion portrait with the level reached on its corner. */
function champLevel(name, level, cls) {
  return h("span", { class: "lvl-pic" }, champIcon(name, cls), level ? h("b", { class: "lvl num" }, String(level)) : null);
}
const MULTI_NAMES = { 2: "Double kill", 3: "Triple kill", 4: "Quadra kill", 5: "Penta kill" };
const multiBadge = (b) => { const n = MULTI_NAMES[Math.min(5, (b && b.multikill) || 0)]; return n ? h("span", { class: "multi-badge" }, n) : null; };
const shortNum = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n || 0));
loadGameData();

// ================================================================ profile icons

const profileIcons = new Map(); // icon id -> image URL, or null when there is none

function wantProfileIcons(ids) {
  const missing = [...new Set(ids.filter((i) => i > 0 && !profileIcons.has(i)))];
  if (!missing.length) return;
  for (const i of missing) profileIcons.set(i, null);
  invoke("profile_icons", { ids: missing }).then((found) => {
    let any = false;
    for (const [id, path] of Object.entries(found || {})) { profileIcons.set(Number(id), fileUrl(path)); any = true; }
    const pc = any && $("players-card");
    if (pc) pc.replaceWith(playersCard());
  }).catch(() => {});
}

/** A player's profile icon; an empty round placeholder when unknown. */
function profileIcon(id) {
  const url = profileIcons.get(id);
  const el = h("span", { class: "picon" });
  if (url) el.style.backgroundImage = `url("${url}")`;
  return el;
}

// ================================================================ rank emblems

const rankIcons = new Map(); // tier ("GOLD") -> image URL, or null when there is none

function wantRanks(tiers) {
  const missing = [...new Set(tiers.filter((t) => t && !rankIcons.has(t)))];
  if (!missing.length) return;
  for (const t of missing) rankIcons.set(t, null);
  invoke("rank_icons", { tiers: missing }).then((found) => {
    let any = false;
    for (const [tier, path] of Object.entries(found || {})) { rankIcons.set(tier, fileUrl(path)); any = true; }
    if (any) {
      if (state.tab === "champselect") renderChampSelect();
      const pc = $("players-card");
      if (pc) pc.replaceWith(playersCard());
      if ($("hero-info")) renderHeroInfo();
    }
  }).catch(() => {});
}

/** The client's ranked emblem for a tier, or nothing until it has loaded. */
function rankEmblem(tier) {
  const url = rankIcons.get(tier);
  if (!url) return null;
  const el = h("span", { class: "emblem", title: tier[0] + tier.slice(1).toLowerCase() });
  el.style.backgroundImage = `url("${url}")`;
  return el;
}

/** "245k" / "1.3M" for mastery points. */
const shortPoints = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1000 ? Math.floor(n / 1000) + "k" : String(n);

/** Mastery crest and "M7 · 245k" for a player's champion; a dash when unknown. */
function masteryCell(level, points) {
  if (!level && !points) return h("span", { class: "dim" }, "—");
  const url = level ? rankIcons.get("MASTERY" + Math.min(level, 10)) : null;
  const crest = url ? h("span", { class: "crest", title: `Mastery level ${level}` }) : null;
  if (crest) crest.style.backgroundImage = `url("${url}")`;
  return h("span", { class: "rank-cell", title: `Mastery level ${level}, ${points.toLocaleString()} points` }, crest, h("span", { class: level >= 7 ? "" : "dim" }, `M${level} · ${shortPoints(points)}`));
}

/** Emblem and rank text together. */
function rankCell(tier, text) {
  return h("span", { class: "rank-cell" }, rankEmblem(tier), h("span", { class: "tier", "data-tier": tier }, text));
}

// ================================================================ state

function loadPref(key, fallback) {
  try { const v = localStorage.getItem("riftclip." + key); return v === null ? fallback : JSON.parse(v); } catch (_) { return fallback; }
}
function savePref(key, value) {
  try { localStorage.setItem("riftclip." + key, JSON.stringify(value)); } catch (_) { /* not kept */ }
}

const state = {
  tab: "home",
  matchMode: loadPref("matchMode", "watch"), // the match page shows "watch" or "review"
  matches: [],
  selectedId: null,
  details: null,       // match_details of the selected match
  stats: null,         // match_stats of the selected match
  links: null,         // op.gg links of the selected match
  filters: loadFilters(),
  activeClip: null,    // the clip being watched: a highlighted range of the match
  clipFile: false,     // true when that clip plays from its own file (full recording deleted)
  sel: null,           // {start, end} selection for a new clip, in match seconds
  editing: false,      // the clip-making bar is open
  clipFilter: "all",
  belowTab: loadPref("belowTab", "overview"),
  clipCounts: [0, 0],
  gridDirty: true,
  settings: null,
  status: { text: "", match_id: null, recording: false, since: null },
  padBefore: 12,
  padAfter: 6,
};
let video = null;      // the match player's <video>
let tl = null;         // timeline element refs
let view = "normal";   // "normal", "large" or "full"

// ================================================================ tabs & status

function showTab(tab) {
  if (state.tab === "settings" && settingsDirty) {
    if (tab !== "settings") confirmBox("Discard unsaved settings?", "Your saved settings will stay in use.", "Discard").then((yes) => {
      if (yes) { settingsDirty = false; showTab(tab); }
    });
    return;
  }
  if (view !== "normal") setView("normal");
  // Settings is a page of its own, without the sidebar; Back returns to where you were.
  if (tab === "settings" && state.tab !== "settings") { state.backTab = state.tab || "matches"; $("view-settings").scrollTop = 0; }
  document.body.classList.toggle("settings-open", tab === "settings");
  if (state.tab === "clips") state.gridScroll = $("view-clips").scrollTop;
  if (state.tab === "matches" && tab !== "matches") { navigation++; state.opening = false; }
  if (tab === "favorites") { state.clipFilter = "fav"; state.gridDirty = true; tab = "clips"; }
  state.tab = tab;
  // Keep the originating tab highlighted while watching a match.
  for (const b of $("tabs").children) b.classList.toggle("active", b.dataset.tab === tab || (tab === "matches" && b.dataset.tab === (state.matchFrom || "history")));
  $("tab-champselect").hidden = !champSelect && tab !== "champselect";
  const shown = tab;
  for (const t of ["home", "history", "matches", "champselect", "clips", "insights", "storage", "settings"]) $("view-" + t).hidden = t !== shown;
  if (tab === "champselect") renderChampSelect();
  // A font picked in Settings but not saved is only a preview.
  if (tab !== "settings" && state.settings) { applyHeadingFont(state.settings.heading_font); applyTheme(state.settings.theme); }
  for (const x of $("clip-filter").children) x.classList.toggle("active", x.dataset.filter === state.clipFilter);
  if (tab !== "matches" && video) video.pause();
  if (tab === "clips") {
    if (state.gridDirty) loadClips().catch(fail);
    else {
      $("view-clips").scrollTop = state.gridScroll || 0;
      state.gridFocus?.focus({ preventScroll: true });
    }
  }
  if (tab === "history") loadMatches().then(renderHistory).catch(fail);
  if (tab === "settings") loadSettings().catch(fail);
  if (tab === "insights") loadInsights().catch(fail);
  if (tab === "storage") renderStorage().catch(fail);
  if (tab === "home") renderHome().catch(fail);
}

// ================================================================ storage
//
// What Riftclips keeps on this PC and what it has put online, with ways to
// free space on either.

/** Sizes as Windows shows them (1 GB = 1024 MB). */
const bytesText = (n) => {
  n = Number(n) || 0;
  const K = 1024, M = K * K, G = M * K, T = G * K;
  const trim = (x) => (x >= 100 || Number.isInteger(x) ? Math.round(x) : x.toFixed(1));
  if (n >= T) return (n / T).toFixed(2) + " TB";
  if (n >= G) return trim(n / G) + " GB";
  if (n >= M) return Math.round(n / M) + " MB";
  if (n >= K) return Math.round(n / K) + " KB";
  return n + " B";
};
const storageSel = new Set();
let storageAll = false;

function openSettingsSection(name) {
  savePref("settingsSection", name);
  showTab("settings");
}

let storageVersion = 0;
async function renderStorage(snapshot) {
  const version = ++storageVersion;
  const root = $("storage-root");
  let st;
  root.setAttribute("aria-busy", "true");
  if (!root.childElementCount) root.replaceChildren(h("div", { class: "empty" }, "Checking storage…"));
  try { st = snapshot || await invoke("storage_overview"); }
  catch (e) { if (version === storageVersion) root.replaceChildren(h("div", { class: "empty" }, String(e))); return; }
  finally { if (version === storageVersion) root.removeAttribute("aria-busy"); }
  if (version !== storageVersion) return;
  const ours = st.recordings_bytes + st.clips_bytes + st.cache_bytes + st.data_bytes;

  // ---- on this PC
  const seg = (cls, n, total) => { const el = h("i", { class: cls }); el.style.width = `${Math.max(n > 0 ? 0.4 : 0, (100 * n) / total)}%`; return el; };
  const bars = st.drives.map(({ root, recordings, clips, other, total, free, unavailable }) => {
    const files = recordings + clips + other;
    const label = total && free != null ? bytesText(free) + " free of " + bytesText(total) : "Capacity unavailable";
    const missing = unavailable ? " · " + unavailable.toLocaleString() + " files unavailable" : "";
    return h("section", { class: "drive-summary" },
      h("div", { class: "st-legend" }, h("b", {}, root), bytesText(files) + " in Riftclips · " + label + missing),
      total && free != null && files <= total - free ? h("div", { class: "st-bar", role: "img", "aria-label": root + " " + label },
        seg("rec", recordings, total), seg("clips", clips, total), seg("misc", other, total), seg("other", total - free - files, total)) : null);
  });
  const tile = (label, value, sub, action) => h("div", { class: "st-tile" }, h("span", { class: "dim" }, label), h("b", { class: "num" }, value), h("span", { class: "dim num" }, sub || ""), action || null);
  const rules = [st.keep_recent ? `the ${st.keep_recent} newest` : "", st.retention_days ? `up to ${st.retention_days} days old` : "", st.max_gb ? `at most ${st.max_gb} GB in all` : ""].filter(Boolean);
  const device = h("div", { class: "card st-card" },
    h("h3", {}, "On this PC", h("span", { class: "r dim num" }, `Riftclips uses ${bytesText(ours)}`)),
    ...bars,
    h("div", { class: "st-legend" }, h("span", {}, h("i", { class: "rec" }), "Full recordings"), h("span", {}, h("i", { class: "clips" }), "Clips"), h("span", {}, h("i", { class: "misc" }), "Cache and app data"), h("span", {}, h("i", { class: "other" }), "Other files")),
    h("div", { class: "st-tiles" },
      tile("Full recordings", bytesText(st.recordings_bytes), `${st.recordings.length} match${st.recordings.length === 1 ? "" : "es"}`),
      tile("Clips", bytesText(st.clips_bytes), `${st.clips} clip${st.clips === 1 ? "" : "s"}, kept until you delete them`),
      tile("Web copy cache", bytesText(st.cache_bytes), "Left over from uploads",
        st.cache_bytes > 0 ? h("button", { class: "ghost", onclick: async () => { const n = await invoke("clear_web_cache").catch(fail); if (n !== undefined) { toast(`Freed ${bytesText(n)}`); renderStorage(); } } }, "Clear") : null),
      tile("App data", bytesText(st.data_bytes), "Library and game icons")),
    h("p", { class: "dim st-rule" }, rules.length ? `Full recordings are kept: ${rules.join(", ")}; older ones are deleted by themselves. Clips always stay.` : "Full recordings are kept until you delete them.",
      " ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); openSettingsSection("Storage"); } }, "Change")));

  // ---- full recordings
  const recs = st.recordings;
  for (const id of [...storageSel]) if (!recs.some((r) => r.match_id === id)) storageSel.delete(id);
  const biggest = Math.max(1, ...recs.map((r) => r.bytes));
  const shown = storageAll ? recs : recs.slice(0, 25);
  const selBytes = recs.filter((r) => storageSel.has(r.match_id)).reduce((n, r) => n + r.bytes, 0);
  async function removeRecordings(ids) {
    const { count, bytes, failed } = await invoke("delete_recordings", { ids });
    toast(`Deleted ${count} recording${count === 1 ? "" : "s"} · ${bytesText(bytes)} removed`);
    if (failed.length) fail(failed.length + " could not be deleted. " + failed.slice(0, 3).join(" "));
    storageSel.clear();
    state.matches = await invoke("list_matches");
    await renderStorage();
  }
  const delSelected = h("button", { class: "danger", disabled: !storageSel.size, onclick: async () => {
    const ids = [...storageSel];
    if (!(await confirmBox(`Delete ${ids.length} full recording${ids.length === 1 ? "" : "s"}?`, `Frees ${bytesText(selBytes)}. The matches, their timelines and their clips stay; you can no longer cut new clips from them or watch them in full.`, "Delete recordings"))) return;
    await removeRecordings(ids).catch(fail);
  } }, storageSel.size ? `Delete ${storageSel.size} (${bytesText(selBytes)})` : "Delete selected");
  const allBox = h("input", { type: "checkbox", title: "Select all shown", checked: shown.length > 0 && shown.every((r) => r.live || storageSel.has(r.match_id)),
    onchange: (e) => { for (const r of shown) if (!r.live) (e.target.checked ? storageSel.add(r.match_id) : storageSel.delete(r.match_id)); renderStorage(st); } });
  const rows = shown.map((r) => {
    const box = h("input", { type: "checkbox", checked: storageSel.has(r.match_id), disabled: r.live, "aria-label": `Select ${r.champion || "match"}`,
      onchange: (e) => { e.target.checked ? storageSel.add(r.match_id) : storageSel.delete(r.match_id); renderStorage(st); } });
    const size = h("span", { class: "st-size" }, h("span", { class: "st-mini" }, h("i", { style: `width:${Math.round((100 * r.bytes) / biggest)}%` })), h("b", { class: "num" }, bytesText(r.bytes)));
    return h("div", { class: "st-row" + (storageSel.has(r.match_id) ? " on" : "") },
      box,
      h("span", { class: "st-what", onclick: () => openMatch(r.match_id) }, champIcon(r.champion), h("span", {}, h("b", {}, r.champion || "Unknown champion"),
        h("span", { class: "dim num" }, [r.result === "win" ? "Victory" : r.result === "loss" ? "Defeat" : "", r.queue, shortDate(r.started_at)].filter(Boolean).join(" · ")))),
      h("span", { class: "dim num" }, r.live ? "Recording now" : `${r.clips} clip${r.clips === 1 ? "" : "s"}`),
      size,
      h("button", { class: "ghost", disabled: r.live, onclick: async () => {
        if (!(await confirmBox("Delete this full recording?", `Frees ${bytesText(r.bytes)}. The match, its timeline and its clips stay.`, "Delete recording"))) return;
        await removeRecordings([r.match_id]).catch(fail);
      } }, "Delete"));
  });
  wantIcons(shown.map((r) => r.champion));
  const recCard = h("div", { class: "card st-card" },
    h("h3", {}, "Full recordings", h("span", { class: "r dim" }, "Largest first")),
    recs.length ? h("div", { class: "st-tools" }, h("label", { class: "st-all" }, allBox, "Select all"), delSelected) : null,
    recs.length ? h("div", { class: "st-list" }, ...rows) : h("div", { class: "empty" }, "No full recordings on this PC."),
    recs.length > 25 ? h("button", { class: "ghost st-more", onclick: () => { storageAll = !storageAll; renderStorage(st); } }, storageAll ? "Show the 25 largest" : `Show all ${recs.length}`) : null);

  // ---- online
  const o = st.online;
  let online;
  if (!o.signed_in) {
    online = h("div", { class: "card st-card" }, h("h3", {}, "Online"),
      h("p", { class: "dim st-rule" }, "Nothing is online: Riftclips isn't signed in to an online history. ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); openSettingsSection("Online history"); } }, "Set it up")));
  } else {
    const pct = Math.min(100, (100 * o.clips_bytes) / o.quota_bytes);
    const reason = (c) => (c.web === 1 ? "Kept online by you" : c.favorite && o.favorites ? "Favorite" : "Recent");
    const setWeb = async (c, web, msg) => { try { await invoke("set_clip_web", { id: c.clip_id, web }); toast(msg); setTimeout(() => { if (state.tab === "storage") renderStorage(); }, 9000); renderStorage(); } catch (e) { fail(e); } };
    const clipRow = (c) => h("div", { class: "st-row" },
      h("span", { class: "st-what" }, champIcon(c.champion), h("span", {}, h("b", {}, c.title || "Clip"), h("span", { class: "dim num" }, [c.champion, shortDate(c.created_at)].filter(Boolean).join(" · ")))),
      h("span", { class: "st-chip" + (c.web === 1 ? " pin" : "") }, reason(c)),
      h("b", { class: "num st-size" }, bytesText(c.bytes)),
      h("button", { class: "ghost", onclick: () => setWeb(c, -1, "Removed from the web with the next upload (in a few seconds)") }, "Remove from web"));
    wantIcons([...o.clips, ...o.kept_off].map((c) => c.champion));
    online = h("div", { class: "card st-card" },
      h("h3", {}, "Online", h("span", { class: "r dim num" }, `${o.matches.toLocaleString()} matches · ${o.clips.length} clips`)),
      h("div", { class: "st-bar online" + (o.clips_bytes > o.quota_bytes ? " over" : ""), role: "img", "aria-label": `${bytesText(o.clips_bytes)} of ${bytesText(o.quota_bytes)} used` }, (() => { const i = h("i", { class: "clips" }); i.style.width = `${pct}%`; return i; })()),
      o.clips_bytes > o.quota_bytes ? h("p", { class: "st-warn" }, `Over the free ${bytesText(o.quota_bytes)} by ${bytesText(o.clips_bytes - o.quota_bytes)}. ${o.budget_bytes ? `The next upload brings it down to ${bytesText(o.budget_bytes)}: clips you keep online first, then favorites, then the newest.` : "Set a space limit in Settings › Online history, or remove clips below."}`) : null,
      h("div", { class: "st-legend" }, h("span", {}, h("i", { class: "clips" }), `Clips' web copies ${bytesText(o.clips_bytes)}`), h("span", {}, h("i", { class: "free" }), `${bytesText(Math.max(0, o.quota_bytes - o.clips_bytes))} left of the free ${bytesText(o.quota_bytes)}`)),
      h("p", { class: "dim st-rule" },
        o.auto_upload ? `Matches upload after each game. Clips go online when they are ${[o.favorites ? "favorites" : "", o.recent_days ? `made in the last ${o.recent_days} days` : ""].filter(Boolean).join(" or ") || "kept online by you"}${o.budget_bytes ? `, up to ${bytesText(o.budget_bytes)} in all` : ""}, and leave when they no longer are.` : "Automatic uploads are off: nothing new goes online.",
        " ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); openSettingsSection("Online history"); } }, "Change")),
      o.clips.length ? h("div", { class: "st-list" }, ...o.clips.map(clipRow)) : h("div", { class: "empty" }, "No clips online."),
      o.kept_off.length ? h("div", { class: "st-sub" }, h("h4", {}, "Kept off the web by you"),
        h("div", { class: "st-list" }, ...o.kept_off.map((c) => h("div", { class: "st-row" },
          h("span", { class: "st-what" }, champIcon(c.champion), h("span", {}, h("b", {}, c.title || "Clip"), h("span", { class: "dim num" }, [c.champion, shortDate(c.created_at)].filter(Boolean).join(" · ")))),
          h("span", {}), h("span", {}),
          h("button", { class: "ghost", onclick: () => setWeb(c, 0, "Back to the rules") }, "Allow again"))))) : null,
      h("div", { class: "st-danger" },
        h("div", {}, h("b", {}, "Remove everything online"), h("span", { class: "dim" }, "Deletes every match and clip this PC uploaded, and turns automatic uploads off. Nothing on this PC changes; Upload everything in Settings puts it back.")),
        h("button", { class: "danger", onclick: async () => {
          if (!(await confirmBox("Remove everything online?", `${o.matches.toLocaleString()} matches and ${o.clips.length} clips will be deleted from your online history. Automatic uploads are turned off. Nothing on this PC is deleted.`, "Remove everything"))) return;
          try { const r = await invoke("cloud_wipe"); toast(`Removed ${r.matches} matches and ${r.clips} clips online`); renderStorage(); } catch (e) { fail(e); }
        } }, "Remove everything")));
  }
  // ---- the sources' own tracks in clips
  const srcName = { game: "Game", discord: "Discord", mic: "Your microphone", system: "Everything the computer played" };
  const runTracks = async (source, title, text) => {
    if (!(await confirmBox(title, text, "Remove"))) return;
    const busy = busyBox("Changing the clips' sound tracks", "Looking for clips …");
    let unlisten = null;
    if (tauri.event) unlisten = await tauri.event.listen("tracks-progress", (e) => {
      const [done, total] = e.payload;
      busy.update(total ? `${done.toLocaleString()} of ${total.toLocaleString()} clips` : "", done, total);
    }).catch(() => null);
    try {
      const r = await invoke("remove_clip_tracks", { source });
      busy.close();
      toast(`${r.changed} clip${r.changed === 1 ? "" : "s"} changed${r.failed.length ? `, ${r.failed.length} could not be (see riftclip.log)` : ""}`);
      renderStorage();
    } catch (e) { busy.close(); fail(e); } finally { if (unlisten) unlisten(); }
  };
  const tracksCard = st.clips_with_tracks ? h("div", { class: "card st-card" },
    h("h3", {}, "Sound tracks in clips", h("span", { class: "r dim num" }, `${st.clips_with_tracks} clip${st.clips_with_tracks === 1 ? "" : "s"} · ${bytesText(st.clip_tracks.reduce((n, t) => n + t.bytes, 0))}`)),
    h("p", { class: "dim st-rule" }, "Clips keep each sound on its own track, so their sound can be changed any time (Sound, on a clip). Take a sound out of every clip, or drop the separate tracks once you're happy with how the clips sound."),
    h("div", { class: "st-list" }, ...st.clip_tracks.map((t) => h("div", { class: "st-row" },
      h("span", { class: "st-what" }, h("span", {}, h("b", {}, srcName[t.source] || t.source), h("span", { class: "dim num" }, `In ${t.clips} clip${t.clips === 1 ? "" : "s"}`))),
      h("span", {}),
      h("b", { class: "num st-size" }, bytesText(t.bytes)),
      t.source === "game" ? h("span", { class: "dim st-keep" }, "Kept") : h("button", { class: "ghost", onclick: () => runTracks(t.source, `Take ${(srcName[t.source] || t.source).toLowerCase()} out of every clip?`,
        `Its track is removed from ${t.clips} clip${t.clips === 1 ? "" : "s"}, and clips whose sound included it get their sound made again without it. This can't be undone.`) }, "Remove from all clips")))),
    h("div", { class: "st-danger" },
      h("div", {}, h("b", {}, "Keep each clip's sound only"), h("span", { class: "dim" }, "Removes every separate track and frees their space. Each clip keeps the sound it has now, but its sound can no longer be changed.")),
      h("button", { class: "danger", onclick: () => runTracks("", "Drop every clip's separate tracks?", `${st.clips_with_tracks} clip${st.clips_with_tracks === 1 ? "" : "s"} keep their sound as it is now; it can no longer be changed. This can't be undone.`) }, "Drop separate tracks"))) : null;
  root.replaceChildren(h("div", { class: "st-grid" }, device, recCard, tracksCard, online));
}

// ================================================================ home
//
// What you open Riftclips for after a game: the game you just played (its
// moments to rewatch, how it went against your usual), the session so far,
// your form, and the latest matches.

/** Matches played less than 45 minutes apart from the newest one back. */
function latestSession(matches) {
  const out = [];
  for (const m of matches) {
    const prev = out[out.length - 1];
    if (prev && prev.started_at - (m.started_at + (m.duration || 1800)) > 45 * 60) break;
    out.push(m);
  }
  return out;
}

/** My kills, multikills and deaths in a match, as moments to jump to. */
function keyMoments(events) {
  const mine = events.filter((e) => (e.type === "champion_kill" && ["killer", "victim"].includes(e.involvement)) || (e.type === "multikill" && e.involvement === "killer"));
  const { groups, merged } = multikillGroups(mine);
  const out = groups.map((g) => ({ at: g.kills[0], label: g.multi.detail.split(" by ")[0], ev: g.multi, n: g.kills.length }));
  for (const e of mine) {
    if (merged.has(e) || e.type !== "champion_kill") continue;
    const other = e.involvement === "killer" ? e.detail.split(" killed ")[1] : e.detail.split(" killed ")[0];
    out.push({ at: e, label: e.involvement === "killer" ? `Killed ${other || "a champion"}` : `Died to ${other || "an enemy"}`, ev: e, n: 0 });
  }
  return out.sort((a, b) => a.at.rec_time - b.at.rec_time);
}

let homeInsights = null; // { count, notes } for the matches the notes were worked out from

/** A Practice Tool game: in the lists, but left out of summaries and stats. */
const isPractice = (m) => m.game_mode === "PRACTICETOOL" || /practice/i.test(m.queue || "");

async function renderHome() {
  const box = $("home");
  const ms = state.matches;
  const real = ms.filter((m) => !isPractice(m));
  const st = state.status;
  const statusLine = st.recording
    ? h("div", { class: "home-live" }, h("span", { class: "dot live" }), h("b", {}, "Recording"), h("span", { class: "dim" }, st.text || ""))
    : null;
  if (!ms.length) {
    box.replaceChildren(...[h("div", { class: "page-head" }, h("h1", {}, "Home")), statusLine,
      h("div", { class: "card home-empty" }, h("h2", {}, "Your games will show up here."),
        h("p", { class: "dim" }, "Riftclips records each League match by itself, marks your kills, deaths and objectives, and makes clips of them. Play a game with Riftclips running in the tray, and it opens here afterwards with the moments to rewatch and how it went."),
        h("p", { class: "dim" }, "Have old Outplayed clips? Import them in Settings › Import from Outplayed."))].filter(Boolean));
    return;
  }
  const last = ms[0];
  const [details, stats] = await Promise.all([
    invoke("match_details", { id: last.id }),
    invoke("match_stats", { matchId: last.id }).catch(() => null),
  ]);
  wantIcons([last.champion, ...ms.slice(0, 8).map((m) => m.champion)]);

  // ---- the last game
  const win = last.result === "win", loss = last.result === "loss";
  const result = win ? "Victory" : loss ? "Defeat" : state.status.match_id === last.id ? "Playing now" : "Game";
  const ago = (() => {
    const sec = Date.now() / 1000 - (last.started_at + (last.duration || 0));
    if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} minutes ago`;
    if (sec < 86400) return `${Math.round(sec / 3600)} hours ago`;
    return shortDate(last.started_at);
  })();
  const s = stats && stats.stats, hist = (stats && stats.history) || [];
  const pct = (v) => (v === null || v === undefined ? "—" : Math.round(v * 100) + "%");
  const kpis = s ? h("div", { class: "kpis" },
    kpi("K / D / A", `${s.kills} / ${s.deaths} / ${s.assists}`, s.kda_ratio, hist.map((x) => x.kda_ratio), true, (d) => d.toFixed(2) + " KDA"),
    kpi("CS / min", s.cs_per_min === null ? "—" : s.cs_per_min.toFixed(1), s.cs_per_min, hist.map((x) => x.cs_per_min), true, (d) => d.toFixed(1)),
    kpi("Kill share", pct(s.kill_share), s.kill_share, hist.map((x) => x.kill_share), true, (d) => Math.round(d * 100) + " pts"),
    s.gold_final !== null && s.gold_final !== undefined
      ? h("div", { class: "kpi" }, h("div", { class: "l" }, "Gold lead at the end"), h("div", { class: "v num " + sideClass(s.gold_final) }, signed(s.gold_final)), h("div", { class: "d dim" }, s.gold_peak > 0 ? `peak ${signed(s.gold_peak)}` : ""))
      : null) : null;
  const moments = keyMoments(details.events);
  const canWatch = last.id !== st.match_id && !!(details.match.recording_path || details.clips.length);
  const covered = (x) => canWatch && Footage.available(details, x.at.rec_time);
  const momentRow = moments.length
    ? h("div", { class: "home-moments" }, ...moments.slice(0, 12).map((x) => h("button", { class: "moment", disabled: !covered(x), title: momentTitle(x.at, covered(x)),
        onclick: () => openMatch(last.id, { mode: "watch", event: x.at }) },
        h("span", { class: "badge-wrap" }, eventBadge(x.ev), x.n ? h("b", { class: "mk-n" }, String(x.n)) : null),
        h("span", { class: "t num" }, clock(x.at.rec_time)), h("span", {}, x.label))))
    : h("p", { class: "dim" }, "No kills or deaths recorded in this game.");
  const clips = details.clips.slice(0, 4);
  const lastCard = h("section", { class: "card home-last" },
    h("div", { class: "hl-head" },
      champIcon(last.champion, "portrait"),
      h("h2", {}, h("span", { class: win ? "up" : loss ? "down" : "" }, result), ` with ${matchName(last)}. `,
        h("span", { class: "dim" }, `${last.queue || last.game_mode || "Game"}, ${ago}, ${Math.max(1, Math.round((last.duration || 0) / 60))} minutes.`)),
      h("div", { class: "hl-btns" },
        h("button", { class: "primary", disabled: !canWatch, onclick: () => openMatch(last.id, { mode: "watch" }) }, icon("play"), "Watch"),
        h("button", { onclick: () => openMatch(last.id, { mode: "review" }) }, "Review"))),
    isPractice(last) && real.length ? h("button", { class: "ghost", onclick: () => openMatch(real[0].id) }, "Last non-practice game · " + matchName(real[0])) : null,
    kpis,
    h("div", { class: "hl-sec" }, h("h3", {}, "Your moments", h("span", { class: "dim" }, moments.length > 12 ? "  First 12 of " + moments.length : canWatch ? "  Pick one to watch it." : "")), momentRow),
    clips.length ? h("div", { class: "hl-sec" }, h("h3", {}, "Clips from this game"),
      h("div", { class: "cards" }, ...clips.map((c) => clipCard(c, {
        events: details.events, open: () => openMatch(last.id, { mode: "watch", clip: c }), after: () => { state.gridDirty = true; return renderHome(); }, onStar: () => {},
        sub: clock(c.start), champion: last.champion, active: false })))) : null);

  // ---- the session
  const session = latestSession(real.length ? real : ms);
  const sw = session.filter((m) => m.result === "win").length, sl = session.filter((m) => m.result === "loss").length;
  const fresh = Date.now() / 1000 - last.started_at < 12 * 3600;
  const sessionCard = h("section", { class: "card home-session" },
    h("h3", {}, fresh ? "This session" : "Last session", h("span", { class: "r dim" }, fresh ? "" : shortDate(last.started_at))),
    h("div", { class: "big num" }, h("span", { class: "up" }, `${sw}W`), " ", h("span", { class: "down" }, `${sl}L`)),
    h("p", { class: "dim" }, `${session.length} game${session.length === 1 ? "" : "s"}, ${Math.max(1, Math.round(session.reduce((a, m) => a + (m.duration || 0), 0) / 60))} minutes played`),
    h("div", { class: "rank-move", id: "home-rank" }));

  // ---- form: the last 20 results
  const recent = real.slice(0, 20);
  const fw = recent.filter((m) => m.result === "win").length, fl = recent.filter((m) => m.result === "loss").length;
  let streak = 0;
  for (const m of ms) { if (!m.result || m.result !== ms[0].result) break; streak++; }
  const formCard = h("section", { class: "card home-form" },
    h("h3", {}, "Form", h("span", { class: "r dim" }, "last 20 games")),
    h("div", { class: "big num" }, fw + fl ? Math.round(100 * fw / (fw + fl)) + "%" : "—", h("span", { class: "dim small" }, " win rate")),
    h("div", { class: "form-strip", role: "img", "aria-label": recent.map((m) => m.result || "no result").join(", ") },
      ...[...recent].reverse().map((m) => h("span", { class: m.result === "win" ? "w" : m.result === "loss" ? "l" : "", title: `${matchName(m)} · ${shortDate(m.started_at)}` }))),
    h("p", { class: "dim" }, streak >= 2 && ms[0].result ? `${streak}-game ${ms[0].result === "win" ? "win" : "losing"} streak` : ""));

  // ---- what stands out (from Insights), filled in when worked out
  const notesCard = h("section", { class: "card home-notes", id: "home-notes" },
    h("h3", {}, "What stands out", h("button", { class: "ghost link", onclick: () => showTab("insights") }, "All insights", icon("chevr"))),
    h("p", { class: "dim" }, "Working it out …"));

  // ---- latest matches
  const more = ms.slice(1, 7);
  const moreRows = more.map(historyRow);
  const recentList = h("section", { class: "home-recent" },
    h("div", { class: "sec-title" }, h("h2", {}, "Earlier games"), h("button", { class: "ghost link", onclick: () => showTab("history") }, "All matches", icon("chevr"))),
    h("div", { class: "hist-list" }, ...moreRows));

  box.replaceChildren(...[
    h("div", { class: "page-head" }, h("h1", {}, "Home")),
    statusLine, lastCard,
    h("div", { class: "home-row" }, sessionCard, formCard, notesCard),
    more.length ? recentList : null].filter(Boolean));
  fillPlayers(more, moreRows);

  // Rank over the session, from the ranks recorded at the start of each game.
  invoke("match_players", { ids: session.map((m) => m.id) }).then((rows) => {
    const rankOf = new Map(rows.map(([id, ps]) => [id, (ps.find((p) => p.is_me) || {})]));
    const asc = [...session].reverse().map((m) => rankOf.get(m.id)).filter((p) => p && RiftInsights.ladder([p.rank_tier, p.rank_division, p.rank_lp]) !== null);
    const el = $("home-rank");
    if (!el || asc.length < 1) return;
    const first = RiftInsights.ladder([asc[0].rank_tier, asc[0].rank_division, asc[0].rank_lp]);
    const lastR = RiftInsights.ladder([asc[asc.length - 1].rank_tier, asc[asc.length - 1].rank_division, asc[asc.length - 1].rank_lp]);
    el.replaceChildren(...[h("span", {}, RiftInsights.rankName(lastR)),
      asc.length > 1 ? h("span", { class: "num " + (lastR > first ? "up" : lastR < first ? "down" : "dim") }, ` ${signed(lastR - first)} LP this session`) : null].filter(Boolean));
  }).catch(() => {});
  // Findings need every match's facts: worked out once per library size.
  const fill = (notes) => {
    const el = $("home-notes");
    if (!el) return;
    el.replaceChildren(el.firstChild, notes.length
      ? h("ul", { class: "ins-notes" }, ...notes.slice(0, 3).map((n) => h("li", { class: n.tone ? "tone-" + n.tone : "" }, n.text)))
      : h("p", { class: "dim" }, "Nothing clear yet. Findings appear once there are enough games behind them."));
  };
  if (homeInsights && homeInsights.count === ms.length) fill(homeInsights.notes);
  else invoke("insight_matches").then((all) => { homeInsights = { count: ms.length, notes: RiftInsights.highlights(all) }; fill(homeInsights.notes); }).catch(() => fill([]));
}

// Only fetch details when requested, with a bounded number of recent games.
function reviewQueue(games) {
  const recent = games.slice(0, 20);
  const label = h("span", { class: "dim", role: "status" }, "Checking up to " + recent.length + " recent games on request");
  const button = h("button", { type: "button", onclick: async () => {
    button.disabled = true;
    const items = [];
    let errors = 0;
    for (const { id } of recent) {
      if (!button.isConnected || state.tab !== "insights") { button.disabled = false; return; }
      label.textContent = "Finding available footage…";
      try {
        const [details, info] = await Promise.all([invoke("match_details", { id }), invoke("match_deaths", { matchId: id })]);
        for (const death of info.report?.deaths || []) {
          if (!death.overstayed) continue;
          const rec_time = Footage.recordingTime(details.events, death.t);
          if (id !== state.status.match_id && Footage.available(details, rec_time)) items.push({ id, event: { rec_time, game_time: death.t } });
        }
      } catch { errors++; }
    }
    button.disabled = false;
    if (!button.isConnected || state.tab !== "insights") return;
    label.textContent = items.length + " playable examples in " + recent.length + " games" + (errors ? " · " + errors + " could not be checked" : "");
    if (!items.length) return;
    state.reviewItems = items;
    reviewStep(0);
  } }, "Review examples");
  return h("div", { class: "card review-queue" }, h("b", {}, "Deaths within 20 seconds of a kill"), label, button);
}

function reviewStep(index) {
  const item = state.reviewItems[index];
  if (item) openMatch(item.id, { event: item.event, reviewIndex: index });
}

function reviewControls() {
  const i = state.reviewIndex;
  if (i == null) return null;
  const items = state.reviewItems;
  return h("div", { class: "review-queue" },
    h("b", {}, "After a kill · " + (i + 1) + " of " + items.length + " · " + clock(items[i].event.game_time)),
    h("button", { disabled: i === 0, onclick: () => reviewStep(i - 1) }, "Previous"),
    h("button", { disabled: i + 1 >= items.length, onclick: () => reviewStep(i + 1) }, "Next example"));
}

/** The analytics page: the same script as the website, fed from the local library. */
async function loadInsights() {
  const root = $("insights-root");
  const matches = await invoke("insight_matches");
  if (!matches.length) {
    root.replaceChildren(h("div", { class: "empty" }, "No matches yet. Play a game and its stats show up here."));
    return;
  }
  RiftInsights.render(root, matches, { reviewQueue, champIcon: (name, cls) => { wantIcons([name]); return champIcon(name, cls); } });
}
for (const b of $("tabs").children) {
  b.addEventListener("click", () => showTab(b.dataset.tab));
  const ti = b.querySelector(".ti");
  if (ti) ti.append(icon(ti.dataset.icon));
}
$("logo-mark").append(h("img", { src: "img/icon-64.png", alt: "" }));
$("open-settings").querySelector(".ti").append(icon("cog"));
$("open-settings").addEventListener("click", () => showTab("settings"));
$("settings-back").querySelector(".ti").append(icon("chevl"));

// Window controls: the window has no system frame, so the title bar is ours.
(function titleBar() {
  const win = tauri.window && tauri.window.getCurrentWindow && tauri.window.getCurrentWindow();
  if (!win) { $("titlebar").hidden = true; document.documentElement.style.setProperty("--tb", "0px"); return; }
  const sync = () => win.isMaximized().then((m) => {
    $("titlebar").classList.toggle("maxed", m);
    $("wc-max").title = m ? "Restore" : "Maximise";
  }).catch(() => {});
  $("wc-min").onclick = () => win.minimize();
  $("wc-max").onclick = () => win.toggleMaximize().then(sync);
  $("wc-close").onclick = () => win.close();
  win.onResized(sync);
  sync();
})();
$("settings-back").addEventListener("click", closeSettings);
function closeSettings() { showTab(state.backTab && state.backTab !== "settings" ? state.backTab : "home"); }

/** Settings show one section at a time, chosen from the list beside them. */
function buildSettingsNav() {
  const cards = [...$("settings-form").querySelectorAll(".settings-grid > .card")];
  const names = cards.map((c) => (c.querySelector("h3") ? c.querySelector("h3").firstChild.textContent : "Section"));
  let on = Math.max(0, names.indexOf(loadPref("settingsSection", names[0])));
  const links = names.map((name, i) => h("button", { type: "button", onclick: () => show(i) }, name));
  function show(i) {
    on = i;
    savePref("settingsSection", names[i]);
    cards.forEach((c, j) => { c.hidden = j !== i; });
    links.forEach((l, j) => { l.classList.toggle("active", j === i); l.setAttribute("aria-current", j === i ? "page" : "false"); });
    $("view-settings").scrollTop = 0;
  }
  $("settings-sections").replaceChildren(...links);
  show(on);
}

function renderCounts() {
  $("count-matches").textContent = state.matches.length || "";
  const [clips, favs] = state.clipCounts;
  $("count-clips").textContent = clips ? clips.toLocaleString() : "";
  $("count-favorites").textContent = favs ? favs.toLocaleString() : "";
}

function renderStatus() {
  const s = state.status;
  const el = $("status");
  el.classList.toggle("recording", !!s.recording);
  el.classList.toggle("ingame", !!s.match_id && !s.recording);
  let text = s.text || "";
  if (text.startsWith("Idle")) text = text.replace(/^Idle/, "Ready for the next game");
  if (s.since) text += "  ·  " + clock(Date.now() / 1000 - s.since);
  el.title = text;
  const since = s.since ? "  ·  " + clock(Date.now() / 1000 - s.since) : "";
  $("status-text").textContent = s.recording ? "Recording" + since : text.startsWith("Ready") ? "Ready" : /^Finishing/.test(text) ? "Finishing clips" : text;
}
async function pollStatus() {
  try {
    const before = state.status;
    state.status = await invoke("get_status");
    renderStatus();
    if (before.match_id !== state.status.match_id || before.text !== state.status.text) {
      if (state.tab === "matches") await loadMatches();
      else if (state.tab === "history") { await loadMatches(); renderHistory(); }
    }
  } catch (_) { /* the app is shutting down */ }
}
setInterval(() => { if (!document.hidden) pollStatus(); }, 2000);
setInterval(renderStatus, 1000);

// ================================================================ match list (sidebar)

async function loadLibrary() {
  const [matches, counts] = await Promise.all([invoke("list_matches"), invoke("clip_counts")]);
  if (counts.some((n, i) => n !== state.clipCounts[i])) state.gridDirty = true;
  state.matches = matches;
  state.clipCounts = counts;
  renderMatchList();
  renderCounts();
}

async function loadMatches() {
  await loadLibrary();
  if (state.tab !== "matches" || state.opening) return;
  if (state.selectedId === null && state.matches.length) {
    await selectMatch(state.matches[0].id);
  } else if (state.selectedId !== null && !state.matches.some((m) => m.id === state.selectedId)) {
    state.selectedId = null;
    state.details = null;
    renderMatchView();
  } else if (state.selectedId !== null) {
    await refreshDetails();
  } else {
    renderMatchView();
  }
}

/** A match's title: its champion, or what it is when that is unknown. */
const matchName = (m) => m.champion || (m.game_mode === "OUTPLAYED" ? "Outplayed" : "Unknown");

/** Which account a match was played on: the Riot ID's name part (older
 * matches may only have the in-game name), case-insensitive. */
const accountKey = (m) => (m.account || "").split("#")[0].trim().toLowerCase();

/** "Today", "Yesterday", a weekday within the last week, else a date. */
function dayLabel(unix) {
  const d = new Date(unix * 1000), today = new Date();
  const days = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

/** Totals for a set of matches: games, wins, losses, KDA ratio. */
function totals(matches) {
  const t = matches.reduce((a, m) => ({ k: a.k + m.kills, d: a.d + m.deaths, a: a.a + m.assists, w: a.w + (m.result === "win"), l: a.l + (m.result === "loss") }), { k: 0, d: 0, a: 0, w: 0, l: 0 });
  return { ...t, n: matches.length, kda: (t.k + t.a) / Math.max(1, t.d) };
}

/** Called wherever the match list changed: makes sure portraits are on their way. */
function renderMatchList() {
  wantIcons(state.matches.slice(0, 30).map((m) => m.champion));
}

let detailVersion = 0;
async function loadDetails(id) {
  const ticket = ++detailVersion;
  const [details, stats, links, par] = await Promise.all([
    invoke("match_details", { id }),
    invoke("match_stats", { matchId: id }).catch(() => null),
    invoke("opgg_links", { matchId: id }).catch(() => null),
    invoke("match_par", { matchId: id }).catch(() => null),
  ]);
  if (id !== state.selectedId || ticket !== detailVersion) return false;
  state.details = details;
  state.stats = stats;
  state.links = links;
  state.par = par;
  return true;
}

async function selectMatch(id) {
  state.selectedId = id;
  state.closedSelected = null;
  state.activeClip = null;
  state.clipFile = false;
  state.ownFile = false;
  state.sel = null;
  state.editing = false;
  if (!await loadDetails(id)) return;
  renderMatchList();
  renderMatchView();
}

/** Re-read the selected match without rebuilding the player (keeps playback going). */
async function refreshDetails() {
  if (state.selectedId === null) return;
  const before = state.details;
  if (!await loadDetails(state.selectedId)) return;
  if (state.activeClip) {
    state.activeClip = state.details.clips.find((c) => c.id === state.activeClip.id) || null;
    if (!state.activeClip) state.clipFile = false;
  }
  const sameVideo = before && video && before.match.recording_path === state.details.match.recording_path && (state.activeClip || !state.clipFile)
    && state.status.match_id !== state.details.match.id;
  if (sameVideo) {
    renderHeroInfo();
    renderClipBanner();
    renderTimeline();
    renderBelow();
  } else {
    renderMatchView();
  }
}

// ================================================================ time base
//
// Everything on the timeline is in match time (seconds into the full
// recording). Normally the player shows the full recording, so a clip is just
// a highlighted range. When the full recording has been deleted, the timeline
// still covers the whole match, but only the clips can be played: each plays
// from its own file, one after another, and the gaps between them are skipped.

function domain() {
  if (state.clipFile) {
    const lastEnd = Math.max(0, ...state.details.clips.map((c) => c.end));
    return [0, Math.max(state.details.match.duration || 0, lastEnd)];
  }
  const len = video && isFinite(video.duration) && video.duration > 0 ? video.duration : state.details ? state.details.match.duration : 0;
  return [0, len];
}
function duration() { const [a, b] = domain(); return b - a; }

/** Match time at the start of the clip file now loaded (cuts land on a keyframe a little early). */
function clipBase() {
  const c = state.activeClip;
  if (!c) return 0;
  const len = video && isFinite(video.duration) && video.duration > 0 ? video.duration : c.end - c.start;
  return Math.max(0, c.end - len);
}
function now() {
  if (!video) return 0;
  return state.clipFile ? clipBase() + video.currentTime : video.currentTime;
}

/** Clips in time order. */
function clipsInOrder() { return [...state.details.clips].sort((a, b) => a.start - b.start || a.end - b.end); }
/** The clip that shows match time `t`, preferring the one playing now. */
function clipAt(t) {
  const a = state.activeClip;
  if (a && Footage.covers(a, t)) return a;
  return clipsInOrder().find((c) => Footage.covers(c, t)) || null;
}

/** Can match time `t` be shown? Always with the full recording; only inside a clip without it. */
function playable(t) { return !!video && Footage.available(state.details, t); }

function seek(t, play, clip) {
  play = play && state.tab === "matches" && state.matchMode === "watch";
  if (!video) return;
  if (state.clipFile) {
    const c = clip || clipAt(t);
    if (!c) return;
    const at = Math.max(t, c.start);
    if (state.activeClip && state.activeClip.id === c.id) {
      video.currentTime = clamp(at - clipBase(), 0, Math.max(0, video.duration - 0.05));
      if (play) video.play().catch(() => {});
    } else {
      loadClipFile(c, at, play);
    }
    return;
  }
  const [a, b] = domain();
  video.currentTime = clamp(t - a, 0, Math.max(0, b - a - 0.05));
  if (play) video.play().catch(() => {});
}

/** Jump to a few seconds before a moment (without the full recording, not before its clip starts). */
function seekToEvent(e) {
  if (!playable(e.rec_time)) return toast("Footage unavailable at this moment.");
  goTo(e.rec_time, 5);
}

/**
 * The timeline is for watching clips first: a moment or a spot inside a
 * clip opens that clip (with its sound choice), `lead` seconds before it;
 * anywhere else plays the full recording there.
 */
function goTo(t, lead = 0) {
  if (!video) return;
  const c = clipAt(t);
  const at = t - lead;
  if (c) {
    const same = state.activeClip && state.activeClip.id === c.id;
    if (same) seek(Math.max(at, c.start), true, c);
    else playClip(c, { at: Math.max(at, c.start), playing: true });
    return;
  }
  if (!state.details.match.recording_path) return toast("Footage unavailable at this moment.");
  leaveClipTo(at);
}

/** A previous source can finish loading after another clip has been selected. */
function whenReady(callback) {
  const player = video;
  const src = player.src;
  player.addEventListener("loadedmetadata", () => {
    if (video === player && player.src === src) callback();
  }, { once: true });
}

function leaveClipTo(t) {
  if (state.ownFile) {
    state.ownFile = false;
    state.clipFile = false;
    state.activeClip = null;
    video.src = fileUrl(state.details.match.recording_path);
    whenReady(() => { seek(t, true); updatePlayhead(); });
  } else {
    state.activeClip = null;
    seek(t, true);
  }
  renderClipBanner();
  renderTimeline();
  renderBelow();
}

/** Without the full recording: switch the player to clip `c`, at match time `at`. */
function loadClipFile(c, at, play) {
  state.activeClip = c;
  const wasPlaying = !video.paused;
  video.src = fileUrl(c.path);
  whenReady(() => {
    video.currentTime = clamp(at - clipBase(), 0, Math.max(0, video.duration - 0.05));
    if ((play || wasPlaying) && state.tab === "matches" && state.matchMode === "watch") video.play().catch(() => {});
    updatePlayhead();
  });
  renderClipBanner();
  renderTimeline();
  markActiveCard();
}

/** Without the full recording: when a clip ends, the next one starts. */
function playNextClip() {
  if (!state.clipFile || !state.activeClip || state.ownFile) return;
  const cur = state.activeClip;
  const next = clipsInOrder().find((c) => c.id !== cur.id && (c.start > cur.start || (c.start === cur.start && c.end > cur.end)));
  if (next) loadClipFile(next, next.start, true);
}

function markActiveCard() {
  document.querySelectorAll("#below .cc[data-clip]").forEach((el) => el.classList.toggle("on", !!state.activeClip && Number(el.dataset.clip) === state.activeClip.id));
}

// ================================================================ match view

function myPlayer() {
  return state.details ? state.details.players.find((p) => p.is_me) : null;
}

function renderMatchView() {
  state.watchObserver?.disconnect();
  const box = $("match-view");
  const d = state.details;
  video?.pause();
  video = null;
  tl = null;
  if (!d) {
    box.replaceChildren(h("div", { class: "empty" }, state.matches.length ? "Select a match." : "No matches yet. Play a game with Riftclips running and it will show up here."));
    return;
  }
  const m = d.match;
  const live = state.status.match_id === m.id;

  const player = h("div", { class: "player", id: "player" });
  const hero = h("div", { class: "hero", id: "hero" }, player, h("div", { id: "clip-banner" }));
  const origins = { clips: "Clips", home: "Home", insights: "Insights", storage: "Storage" };
  const from = origins[state.matchFrom] ? [state.matchFrom, origins[state.matchFrom]] : ["history", "Matches"];
  const at = state.matches.findIndex((x) => x.id === m.id);
  const older = state.matches[at + 1], newer = at > 0 ? state.matches[at - 1] : null;
  const step = (target, label, ic, after) => h("button", { class: "ghost crumb", disabled: !target, title: target ? `${matchName(target)} · ${shortDate(target.started_at)}` : "",
    onclick: () => target && openMatch(target.id) }, after ? null : icon(ic), label, after ? icon(ic) : null);
  const crumbs = h("div", { class: "crumbs" },
    h("button", { class: "ghost crumb", onclick: () => showTab(from[0]) }, icon("chevl"), from[1]),
    h("span", { class: "grow" }),
    step(older, "Older", "chevl", false), step(newer, "Newer", "chevr", true));
  const modeTabs = h("div", { class: "mode-tabs", id: "mode-tabs", role: "tablist", "aria-label": "Match view" },
    ...[["watch", "Watch"], ["review", "Review"]].map(([k, label]) => h("button", { role: "tab", "data-mode": k, onclick: () => setMatchMode(k) }, label)));
  const watchMain = h("div", { class: "watch-main" }, hero);
  const side = h("aside", { class: "side", id: "side" });
  const watch = h("div", { class: "watch", id: "watch" }, watchMain, side);
  const parts = [crumbs, reviewControls(), h("header", { class: "mhead hero-info", id: "hero-info" }), modeTabs, watch];

  setGround(m.thumbnail_path);
  const firstClip = !m.recording_path && !live ? d.clips[0] : null;
  if (live) {
    player.append(h("div", { class: "poster", style: m.thumbnail_path ? `background-image:url("${fileUrl(m.thumbnail_path)}")` : "" }),
      h("div", { class: "notice" }, "This match is being played right now. The recording will be here when it ends."));
  } else if (m.recording_path || firstClip) {
    if (firstClip) { state.activeClip = firstClip; state.clipFile = true; }
    video = h("video", { src: fileUrl(m.recording_path || firstClip.path), preload: "metadata", controls: false });
    if (m.thumbnail_path) video.poster = fileUrl(m.thumbnail_path);
    video.addEventListener("click", togglePlay);
    video.addEventListener("dblclick", () => setView(view === "full" ? "normal" : "full"));
    video.addEventListener("timeupdate", (e) => { if (e.target === video) { updatePlayhead(); stopAtClipEnd(); } });
    video.addEventListener("loadedmetadata", (e) => {
      if (video !== e.target) return;
      renderTimeline();
      updatePlayhead();
    });
    video.addEventListener("play", (e) => { if (e.target === video) updatePlaying(); });
    video.addEventListener("ended", (e) => { if (e.target === video && state.tab === 'matches' && state.matchMode === 'watch') playNextClip(); });
    video.addEventListener("pause", (e) => { if (e.target === video) updatePlaying(); });
    video.addEventListener("error", (e) => {
      // Emptied on purpose (audio sync lets go of the file): not a problem.
      if (e.target.dataset.released || !e.target.getAttribute("src")) return;
      if (!player.querySelector(".notice")) player.append(h("div", { class: "notice" }, "This video could not be loaded. The file may have been moved or deleted."));
    });
    player.append(video);
    if (firstClip) watchMain.append(h("div", { class: "notice-line" }, "The full recording of this match is no longer kept. Its clips play here in order; the time between them is skipped."));
    watchMain.append(h("div", { class: "scrub" },
      h("div", { class: "timeline", id: "timeline" }),
      h("div", { class: "transport", id: "transport" }),
      h("div", { class: "clipbar", id: "clipbar", hidden: true })));
  } else {
    player.append(h("div", { class: "poster" }), h("div", { class: "notice" }, "The full recording of this match is no longer kept. Its moments and players are below."));
  }
  parts.push(h("div", { class: "below", id: "below" }));
  box.replaceChildren(h("div", { class: "match" }, ...parts));
  box.parentElement.scrollTop = 0;
  applyMatchMode();
  // The moments list beside the player is as tall as the player and its controls.
  state.watchObserver = new ResizeObserver(() => { side.style.maxHeight = watchMain.offsetHeight + "px"; });
  state.watchObserver.observe(watchMain);
  renderHeroInfo();
  if (video) {
    renderTransport();
    renderTimeline();
    renderClipBar();
  }
  renderClipBanner();
  renderBelow();
}

function renderHeroInfo() {
  const box = $("hero-info");
  if (!box || !state.details) return;
  const d = state.details, m = d.match;
  const me = myPlayer();
  const s = state.stats && state.stats.stats;
  const live = state.status.match_id === m.id;
  const result = m.result === "win" ? "Victory" : m.result === "loss" ? "Defeat" : live ? "Playing now" : "";
  const gold = s && s.gold_final !== null && s.gold_final !== undefined ? s.gold_final : null;
  const stat = (value, label, cls) => h("div", {}, h("span", { class: "v num " + (cls || "") }, value), h("small", {}, label));
  const clipCount = d.clips.length;
  wantIcons([m.champion]);
  const portrait = h("span", { class: "lvl-pic portrait-wrap" }, champIcon(m.champion, "portrait"), me && me.build && me.build.level ? h("b", { class: "lvl num" }, String(me.build.level)) : null);
  const meta = [m.queue || m.game_mode, shortDate(m.started_at), clock(m.duration), `${clipCount} clip${clipCount === 1 ? "" : "s"}`].filter(Boolean);
  box.replaceChildren(
    portrait,
    h("div", { class: "title" },
      h("h1", {}, matchName(m)),
      h("div", { class: "meta" },
        result && h("span", { class: "result " + (m.result === "win" ? "up" : m.result === "loss" ? "down" : live ? "live" : "") }, result),
        ...meta.map((t, i) => h("span", { class: "mi" + (i ? " num" : "") }, i ? h("span", { class: "sep" }, "·") : null, t)),
        me && multiBadge(me.build)),
      me && me.build ? h("div", { class: "hbuild" }, loadout(me.build, "sm"), itemsRow(me.build)) : null),
    h("div", { class: "hstats" },
      me && stat(`${me.kills}/${me.deaths}/${me.assists}`, "K/D/A"),
      s && s.cs_per_min !== null && s.cs_per_min !== undefined && stat(s.cs_per_min.toFixed(1), "CS / min"),
      gold !== null && stat(signed(gold), "Gold lead", sideClass(gold))),
    h("div", { class: "hbtns" },
      video && h("button", { class: "primary", id: "hero-play", onclick: () => { setMatchMode("watch"); clearClipIfFull(); video.play().catch(() => {}); } }, icon("play"), state.clipFile ? "Play clips" : "Play match"),
      video && !state.clipFile && h("button", { id: "make-clip", onclick: () => { setMatchMode("watch"); startEditing(); } }, icon("scissors"), "Make a clip"),
      matchMenu(m, d, live)));
}

/** The blurred backdrop behind the glass panels: the open match's own thumbnail. */
function setGround(path) {
  const g = document.getElementById("ground");
  // Without a thumbnail, a stock shot of the Rift stands in.
  if (g) g.style.backgroundImage = path ? `url("${fileUrl(path)}")` : "";
}

/** The "More" menu beside the match's buttons: the file actions. */
function matchMenu(m, d, live) {
  const items = [
    !live && (m.recording_path || d.clips.length) && h("button", { onclick: () => audioSyncDialog(m.id).catch(fail) }, "Audio sync …"),
    m.recording_path && h("button", { onclick: () => invoke("show_in_folder", { path: m.recording_path }).catch(fail) }, "Show file in Explorer"),
    !live && h("hr"),
    m.recording_path && !live && h("button", { class: "danger", onclick: deleteRecording }, "Delete recording …"),
    !live && h("button", { class: "danger", onclick: deleteMatch }, "Delete match …"),
  ].filter(Boolean);
  if (!items.some((x) => x.tagName === "BUTTON")) return null;
  return popMenu(items, { id: "match-more", menuClass: "hero-acts" });
}

/** A "more" button with a menu of `items` (buttons; <hr> between groups). */
function popMenu(items, o = {}) {
  const menu = h("div", { class: "menu " + (o.menuClass || ""), role: "menu", hidden: true }, ...items);
  const btn = h("button", { class: "icon-only " + (o.btnClass || ""), id: o.id || null, title: o.title || "More", "aria-label": o.title || "More actions", "aria-haspopup": "menu", "aria-expanded": "false" }, icon("more"));
  const close = (e) => {
    // Presses inside the menu or on its button are handled by their clicks.
    if (e && e.target && (menu.contains(e.target) || btn.contains(e.target))) return;
    menu.hidden = true; btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", close, true);
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); btn.focus(); } };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!menu.hidden) { close(); return; }
    menu.hidden = false; btn.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", onKey, true);
  });
  // Choosing an item closes the menu.
  menu.addEventListener("click", (e) => { if (e.target.closest("button")) close(null); });
  menu.addEventListener("click", (e) => e.stopPropagation());
  return h("div", { class: "menu-wrap" + (o.wrapClass ? " " + o.wrapClass : "") }, btn, menu);
}

function clearClipIfFull() {
  if (state.activeClip && !state.clipFile) clearClip();
}

// ================================================================ player size

function setView(next) {
  const wasFull = view === "full";
  view = next;
  document.body.classList.toggle("large", next !== "normal");
  document.body.classList.toggle("full", next === "full");
  if (wasFull !== (next === "full")) invoke("set_fullscreen", { fullscreen: next === "full" }).catch(() => {});
  const large = $("large-btn"), full = $("full-btn");
  if (large) large.lastChild.textContent = next === "large" ? "Smaller" : "Larger";
  if (full) full.lastChild.textContent = next === "full" ? "Exit full screen" : "Full screen";
}

function togglePlay() {
  if (!video) return;
  if (video.paused) video.play().catch(() => {}); else video.pause();
}
function updatePlaying() {
  const playing = video && !video.paused;
  const hero = $("hero");
  if (hero) hero.classList.toggle("playing", !!playing);
  const b = $("play-btn");
  if (b) b.replaceChildren(icon(playing ? "pause" : "play"), playing ? "Pause" : "Play");
}

function renderTransport() {
  const box = $("transport");
  if (!box || !video) return;
  const volume = h("input", { type: "range", min: 0, max: 1, step: 0.05, value: video.volume, title: "Volume" });
  volume.addEventListener("input", () => { video.volume = Number(volume.value); video.muted = false; });
  const speed = h("select", { title: "Playback speed" }, ...[0.25, 0.5, 1, 1.5, 2].map((s) => h("option", { value: s, selected: s === 1 }, s + "x")));
  speed.addEventListener("change", () => { video.playbackRate = Number(speed.value); });

  const counts = {};
  for (const e of state.details.events) if (!hiddenTypes.includes(e.type)) counts[category(e)] = (counts[category(e)] || 0) + 1;
  const chips = h("div", { class: "chips" }, ...FILTERS.map(([id, label]) =>
    h("button", { class: "chip " + (state.filters.has(id) ? "on" : ""), "data-filter": id, onclick: () => {
      if (state.filters.has(id)) state.filters.delete(id); else state.filters.add(id);
      saveFilters(); renderTransport(); renderTimeline(); renderBelow();
    } }, label, h("span", { class: "n" }, String(counts[id] || 0)))));

  box.replaceChildren(
    h("button", { id: "play-btn", onclick: togglePlay }, icon("play"), "Play"),
    h("span", { class: "time num", id: "time-label" }, "00:00 / 00:00"),
    volume, speed,
    h("button", { id: "large-btn", class: "ghost", onclick: () => setView(view === "large" ? "normal" : "large"), title: "Larger player (L)" }, icon("larger"), view === "large" ? "Smaller" : "Larger"),
    h("button", { id: "full-btn", class: "ghost", onclick: () => setView(view === "full" ? "normal" : "full"), title: "Full screen (F, Esc to leave)" }, icon("full"), view === "full" ? "Exit full screen" : "Full screen"),
    h("span", { class: "gap" }),
    chips,
    h("div", { class: "sound-switch", id: "sound-ctl", role: "group", "aria-label": "Sound" }));
  renderSoundControl();
  updatePlaying();
  updatePlayhead();
}

// ================================================================ timeline

const MULTI_COUNT = { "Double kill": 2, "Triple kill": 3, "Quadra kill": 4, "Penta kill": 5 };

/**
 * Multikills as single moments. League reports each step ("Double kill" at
 * the second kill, "Triple kill" at the third, ...) after the kills
 * themselves; each group takes the killer's latest kills up to that event,
 * and a later step replaces the group it grew from. Returns the groups and
 * every event they replace on the timeline.
 */
function multikillGroups(events) {
  const groups = [];
  const kills = events.filter((e) => e.type === "champion_kill");
  for (const m of events.filter((e) => e.type === "multikill").sort((a, b) => a.rec_time - b.rec_time)) {
    const [word, killer] = m.detail.split(" by ");
    const n = MULTI_COUNT[word];
    if (!n || !killer) continue;
    const mine = kills.filter((k) => k.detail.startsWith(killer + " killed ") && k.rec_time <= m.rec_time + 1 && k.rec_time >= m.rec_time - 40)
      .sort((a, b) => a.rec_time - b.rec_time).slice(-n);
    if (mine.length < 2) continue;
    const grewFrom = groups.findIndex((g) => g.kills.some((k) => mine.includes(k)));
    const group = { multi: m, kills: mine, steps: [m] };
    if (grewFrom >= 0) { group.steps = [...groups[grewFrom].steps, m]; groups.splice(grewFrom, 1); }
    groups.push(group);
  }
  const merged = new Set(groups.flatMap((g) => [...g.kills, ...g.steps]));
  return { groups, merged };
}

function renderTimeline() {
  const box = $("timeline");
  if (!box || !state.details) return;
  const total = duration();
  const track = h("div", { class: "tl-track" + (state.clipFile ? " gaps" : "") });
  const progress = h("div", { class: "tl-progress" });
  const sel = h("div", { class: "tl-sel", hidden: true });
  track.append(progress, sel);

  const [lo, hi] = domain();
  const pct = (t) => (total > 0 ? clamp((t - lo) / total, 0, 1) * 100 : 0) + "%";
  const stars = [];
  for (const c of state.details.clips) {
    if (c.end < lo || c.start > hi) continue;
    const active = state.activeClip && state.activeClip.id === c.id;
    const band = h("div", { class: "tl-clip" + (active ? " active" : "") });
    band.style.left = pct(Math.max(c.start, lo));
    band.style.width = (total > 0 ? clamp((Math.min(c.end, hi) - Math.max(c.start, lo)) / total, 0, 1) * 100 : 0) + "%";
    track.append(band);
    // A star under each clip: favorite it right from the timeline.
    const star = h("button", { class: "tl-star" + (c.favorite ? " on" : ""), "aria-label": (c.favorite ? "Remove from favorites: " : "Add to favorites: ") + (c.title || "Clip"),
      onclick: (ev) => { ev.stopPropagation(); hideTip(); toggleFavorite(c, refreshAfterClipChange); } }, icon("star"));
    star.style.left = pct((Math.max(c.start, lo) + Math.min(c.end, hi)) / 2);
    star.addEventListener("mouseenter", () => {
      const r = star.getBoundingClientRect();
      showTip(`${c.title || "Clip"}  ${clock(c.start)}–${clock(c.end)}  ·  ${c.favorite ? "click to remove from favorites" : "click to add to favorites"}`, r.left + r.width / 2, r.top);
    });
    star.addEventListener("mouseleave", hideTip);
    stars.push(star);
  }

  const shown = visibleEvents(state.details.events).filter((e) => e.rec_time >= lo - 0.5 && e.rec_time <= hi + 0.5);
  const { groups, merged } = multikillGroups(shown);
  const multiMarkers = groups.map((g) => {
    const first = g.kills[0];
    const mk = eventBadge(g.multi, "tl-marker multi" + (playable(first.rec_time) ? "" : " off"));
    mk.append(h("b", { class: "mk-n" }, String(g.kills.length)));
    mk.style.left = pct(first.rec_time);
    const victims = g.kills.map((k) => `${clock(k.rec_time)} ${k.detail}`).join("\n");
    mk.addEventListener("mouseenter", () => { const r = mk.getBoundingClientRect(); showTip(`${g.multi.detail}\n${victims}`, r.left + r.width / 2, r.top); });
    mk.addEventListener("mouseleave", hideTip);
    mk.addEventListener("click", (ev) => { ev.stopPropagation(); seekToEvent(first); });
    return mk;
  });
  const markers = shown.filter((e) => !merged.has(e)).map((e) => {
    const mk = eventBadge(e, "tl-marker" + (playable(e.rec_time) ? "" : " off"));
    mk.style.left = pct(e.rec_time);
    const note = playable(e.rec_time) ? "" : "  (not in a clip)";
    mk.addEventListener("mouseenter", () => { const r = mk.getBoundingClientRect(); showTip(`${clock(e.rec_time)}  ${e.detail}${note}`, r.left + r.width / 2, r.top); });
    mk.addEventListener("mouseleave", hideTip);
    mk.addEventListener("click", (ev) => { ev.stopPropagation(); seekToEvent(e); });
    return mk;
  });

  const playhead = h("div", { class: "tl-playhead" });
  const hStart = h("div", { class: "tl-handle", hidden: true, title: "Drag to move the clip start" });
  const hEnd = h("div", { class: "tl-handle", hidden: true, title: "Drag to move the clip end" });
  box.replaceChildren(track, ...markers, ...multiMarkers, ...stars, playhead, hStart, hEnd);
  tl = { box, track, progress, sel, playhead, hStart, hEnd };

  const timeAt = (clientX) => {
    const r = track.getBoundingClientRect();
    return lo + clamp((clientX - r.left) / r.width, 0, 1) * duration();
  };
  track.addEventListener("pointerdown", (e) => {
    const t0 = timeAt(e.clientX);
    // A clip there: open it (its sound and all). Otherwise scrub the recording.
    if (clipAt(t0) || !state.details.match.recording_path) { goTo(t0); return; }
    // Leaving a clip redraws the timeline: just jump there.
    if (state.activeClip) { leaveClipTo(t0); return; }
    track.setPointerCapture(e.pointerId);
    const move = (ev) => seek(timeAt(ev.clientX), false);
    move(e);
    const up = () => { track.removeEventListener("pointermove", move); track.removeEventListener("pointerup", up); };
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", up);
  });
  for (const [handle, edge] of [[hStart, "start"], [hEnd, "end"]]) {
    handle.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      const move = (ev) => {
        if (!state.sel) return;
        const t = timeAt(ev.clientX);
        if (edge === "start") state.sel.start = clamp(t, 0, state.sel.end - 1);
        else state.sel.end = clamp(t, state.sel.start + 1, duration());
        seek(edge === "start" ? state.sel.start : state.sel.end, false);
        renderSelection();
      };
      const up = () => { handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", up); };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
    });
  }
  renderSelection();
  updatePlayhead();
}

function updatePlayhead() {
  if (!video) return;
  const [lo, hi] = domain();
  const total = hi - lo;
  const label = $("time-label");
  if (label) label.replaceChildren(h("b", {}, clock(now())), ` / ${clock(total)}`);
  const cursor = $("chart-cursor");
  if (cursor && state.details) {
    const len = state.details.match.duration || total;
    const x = clamp(now() / (len || 1), 0, 1) * 400;
    cursor.setAttribute("x1", x);
    cursor.setAttribute("x2", x);
  }
  if (!tl) return;
  const p = (total > 0 ? clamp((now() - lo) / total, 0, 1) * 100 : 0) + "%";
  tl.playhead.style.left = p;
  tl.progress.style.width = p;
}

// ================================================================ making a clip

function startEditing() {
  if (!video || state.clipFile) return;
  clearClipIfFull();
  state.editing = true;
  if (!state.sel) {
    const t = now();
    state.sel = { start: Math.max(0, t - state.padBefore), end: Math.min(duration() || Infinity, t + state.padAfter) };
  }
  renderClipBar();
  renderSelection();
  const title = $("clip-title");
  if (title) title.focus();
}

function stopEditing() {
  state.editing = false;
  state.sel = null;
  renderClipBar();
  renderSelection();
}

function renderClipBar() {
  const bar = $("clipbar");
  if (!bar) return;
  const open = state.editing || !!state.sel;
  bar.hidden = !open || state.clipFile;
  if (bar.hidden) return;
  const previous = bar.querySelector("#clip-title");
  const titleInput = h("input", { type: "text", id: "clip-title", placeholder: "Clip name", maxLength: 80, value: previous ? previous.value : "" });
  titleInput.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") saveClip(); if (e.key === "Escape") stopEditing(); });
  bar.replaceChildren(
    h("span", { class: "lbl" }, "New clip"),
    h("button", { onclick: () => setSel("start"), title: "Start the clip at the current time (I)" }, "Set start"),
    h("button", { onclick: () => setSel("end"), title: "End the clip at the current time (O)" }, "Set end"),
    h("span", { class: "sel num", id: "sel-label" }),
    titleInput,
    h("button", { class: "primary", id: "save-clip", onclick: saveClip, disabled: true }, icon("scissors"), "Save clip"),
    h("button", { class: "ghost", id: "clear-sel", onclick: stopEditing }, "Cancel"),
    h("span", { class: "hint" }, "Drag the green handles on the timeline to adjust."));
  renderSelection();
}

function setSel(edge) {
  if (!video || state.clipFile) return;
  const t = now();
  const total = duration();
  if (!state.sel) {
    state.sel = edge === "start" ? { start: t, end: Math.min(total, t + state.padBefore + state.padAfter) } : { start: Math.max(0, t - state.padBefore - state.padAfter), end: t };
  } else if (edge === "start") {
    state.sel.start = t;
    if (state.sel.end < t + 1) state.sel.end = Math.min(total, t + 10);
  } else {
    state.sel.end = t;
    if (state.sel.start > t - 1) state.sel.start = Math.max(0, t - 10);
  }
  const wasOpen = state.editing;
  state.editing = true;
  if (!wasOpen) renderClipBar();
  renderSelection();
}

function renderSelection() {
  const s = state.sel;
  const total = duration();
  const valid = !!s && !state.clipFile && s.end - s.start >= 1;
  const save = $("save-clip");
  if (save) save.disabled = !valid;
  const label = $("sel-label");
  if (label) label.textContent = s ? `${clock(s.start)} – ${clock(s.end)}  (${Math.round(s.end - s.start)} s)` : "";
  if (!tl) return;
  const show = !!s && !state.clipFile && total > 0;
  tl.sel.hidden = tl.hStart.hidden = tl.hEnd.hidden = !show;
  if (show) {
    const a = clamp(s.start / total, 0, 1) * 100, b = clamp(s.end / total, 0, 1) * 100;
    tl.sel.style.left = a + "%";
    tl.sel.style.width = b - a + "%";
    tl.hStart.style.left = a + "%";
    tl.hEnd.style.left = b + "%";
  }
}

function selectAround(e) {
  if (!video || state.clipFile) return;
  clearClipIfFull();
  const total = duration();
  state.sel = { start: Math.max(0, e.rec_time - state.padBefore), end: Math.min(total || Infinity, e.rec_time + state.padAfter) };
  state.editing = true;
  renderClipBar();
  const title = $("clip-title");
  if (title) title.value = e.detail;
  renderSelection();
  seek(state.sel.start, true);
}

async function saveClip() {
  const s = state.sel;
  if (!s || !state.details) return;
  const save = $("save-clip");
  const title = ($("clip-title").value || "").trim() || "Clip";
  save.disabled = true;
  save.lastChild.textContent = "Saving …";
  try {
    const audio = currentClipSound(state.details.match.audio_tracks);
    await invoke("create_clip", { matchId: state.details.match.id, start: s.start, end: s.end, title, audio });
    toast(`Saved clip "${title}"`);
    state.sel = null;
    state.editing = false;
    $("clip-title").value = "";
    await refreshAfterClipChange();
    renderClipBar();
    renderSelection();
  } catch (e) {
    fail(e);
    save.lastChild.textContent = "Save clip";
    renderSelection();
  }
}

// ================================================================ watching a clip

/** Whether a clip sounds different from the full recording (so playing the
 *  recording's stretch would not be what the clip sounds like). */
function clipSoundDiffers(c) {
  const mt = state.details && state.details.match.audio_tracks;
  if (!mt || mt.length < 2) return false;
  const norm = (t) => (t || "").replace(/^mix:/, "").split(",").sort().join(",");
  if (c.audio_tracks && c.audio_tracks.length) return norm(c.audio_tracks[0]) !== norm(mt[0]);
  return !!c.audio && c.audio !== defaultPreset(mt);
}

/** Play a clip: from its start, or (`resume`) from a moment inside it,
 *  playing or paused as it was. */
function playClip(clip, resume) {
  if (!video) return;
  const at = resume ? clamp(resume.at, clip.start, clip.end) : clip.start;
  const play = resume ? resume.playing : true;
  const hasRecording = !!state.details.match.recording_path;
  // A clip with its own sound plays from its file, even with the recording here.
  const own = hasRecording && clipSoundDiffers(clip);
  const fromFile = !hasRecording || own;
  const wasOwn = state.ownFile;
  state.ownFile = own;
  state.clipFile = fromFile;
  if (fromFile) {
    loadClipFile(clip, at, play);
  } else {
    state.activeClip = clip;
    if (wasOwn || !video.getAttribute("src")) {
      // Back to the full recording: seek once it has loaded.
      video.src = fileUrl(state.details.match.recording_path);
      whenReady(() => seek(at, play));
    } else {
      seek(at, play);
    }
  }
  renderClipBanner();
  renderTimeline();
  renderBelow();
  if (!resume) $("match-view").parentElement.scrollTo({ top: 0, behavior: "smooth" });
}

function clearClip() {
  if (state.clipFile && !state.ownFile) return;
  if (state.ownFile) {
    // Back from the clip's own file to the full recording, at the same moment.
    const at = now();
    state.ownFile = false;
    state.clipFile = false;
    video.src = fileUrl(state.details.match.recording_path);
    whenReady(() => { video.currentTime = at; updatePlayhead(); });
  }
  state.activeClip = null;
  renderClipBanner();
  renderTimeline();
  renderBelow();
}

function stopAtClipEnd() {
  const c = state.activeClip;
  if (!c || state.clipFile || video.paused) return;
  const t = now();
  if (t >= c.end) video.pause();
  else if (t < c.start - 2) clearClip();
}

function renderClipBanner() {
  renderSoundControl();
  const box = $("clip-banner");
  if (!box) return;
  const c = state.activeClip;
  if (!c) { box.replaceChildren(); return; }
  box.replaceChildren(h("div", { class: "clip-banner clip-pill" },
    starButton(c, refreshAfterClipChange, true),
    h("span", {}, "Clip: ", h("b", {}, c.title || "Clip"), h("span", { class: "dim num" }, `  ${clock(c.start)} – ${clock(c.end)}`)),
    h("button", { onclick: () => playClip(c) }, "Replay clip"),
    (!state.clipFile || state.ownFile) && h("button", { class: "ghost", onclick: clearClip }, "Back to full match")));
}

function starButton(c, after, inline) {
  return h("button", { "data-star": c.id, "aria-pressed": String(c.favorite), class: "star" + (inline ? " inline" : "") + (c.favorite ? " on" : ""), title: c.favorite ? "Remove from favorites" : "Add to favorites",
    onclick: async (ev) => { ev.stopPropagation(); const btn = ev.currentTarget; btn.disabled = true; try { await toggleFavorite(c, after); } finally { btn.disabled = false; } } }, icon("star"));
}

async function toggleFavorite(c, after) {
  try {
    await invoke("set_favorite", { id: c.id, favorite: !c.favorite });
    c.favorite = !c.favorite;
    if (state.activeClip && state.activeClip.id === c.id) state.activeClip.favorite = c.favorite;
    state.clipCounts[1] += c.favorite ? 1 : -1;
    const shared = state.gridItems?.get(c.id);
    if (shared) shared.favorite = c.favorite;
    if (state.clipFilter === "fav") state.gridDirty = true;
    for (const btn of document.querySelectorAll(`[data-star="${c.id}"]`)) {
      btn.classList.toggle("on", c.favorite);
      btn.title = c.favorite ? "Remove from favorites" : "Add to favorites";
      btn.setAttribute("aria-pressed", String(c.favorite));
    }
    renderCounts();
    if (after === refreshAfterClipChange) renderTimeline();
    else await after();
  } catch (e) { fail(e); }
}

// ================================================================ below the hero

/** Gold lead at a moment, from the samples (linear between them). */
function leadAt(t) {
  const g = state.stats && state.stats.stats.gold;
  if (!g || !g.length || t < g[0].t - 10) return null;
  if (t >= g[g.length - 1].t) return g[g.length - 1].diff;
  if (t <= g[0].t) return g[0].diff;
  for (let i = 1; i < g.length; i++) {
    if (g[i].t >= t) {
      const a = g[i - 1], b = g[i];
      return a.diff + (b.diff - a.diff) * ((t - a.t) / Math.max(0.001, b.t - a.t));
    }
  }
  return null;
}

/** Under the player: Overview, Moments, Players and Clips as tabs, so each is one click away. */
/** Watch (rewatch: player, moments beside it, clips under it) or Review (how it went). */
function setMatchMode(mode) {
  state.matchMode = mode;
  savePref("matchMode", mode);
  if (mode === "review" && video) video.pause();
  applyMatchMode();
  renderBelow();
}

function applyMatchMode() {
  const watch = $("watch");
  if (!watch) return;
  watch.hidden = state.matchMode !== "watch";
  for (const b of $("mode-tabs").children) {
    const on = b.dataset.mode === state.matchMode;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  }
}

function renderBelow() {
  const box = $("below");
  if (!box || !state.details) return;
  const d = state.details;
  const side = $("side");
  if (side) side.replaceChildren(moments(true));
  if (state.matchMode === "review") {
    box.replaceChildren(...[performanceRow(), parCard(), deathsReview(), playersCard(), teamCompareCard(), buildCard()].filter(Boolean));
  } else {
    box.replaceChildren(h("div", { class: "sec-title" }, h("h2", {}, "Clips"), h("span", { class: "dim" }, d.clips.length ? `${d.clips.length} from this game` : "")), highlights());
  }
}

function sparkline(values, current, goodWhenHigher) {
  const pts = [...values, current].filter((v) => v !== null && v !== undefined && isFinite(v));
  if (pts.length < 3) return null;
  const lo = Math.min(...pts), hi = Math.max(...pts);
  const span = hi - lo || 1;
  const xy = pts.map((v, i) => [i * 100 / (pts.length - 1), 22 - ((v - lo) / span) * 20]);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const good = goodWhenHigher ? current >= avg : current <= avg;
  const color = good ? "var(--up)" : "var(--down)";
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 100 24");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "spark");
  const line = document.createElementNS(ns, "polyline");
  line.setAttribute("points", xy.map((p) => p.join(",")).join(" "));
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", color);
  line.setAttribute("stroke-width", "1.6");
  line.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(line);
  return svg;
}

function kpi(label, valueText, current, history, goodWhenHigher, fmtDelta) {
  const vals = history.filter((v) => v !== null && v !== undefined && isFinite(v));
  let delta = null;
  if (vals.length && current !== null && current !== undefined) {
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const diff = current - avg;
    const good = goodWhenHigher ? diff >= 0 : diff <= 0;
    delta = h("div", { class: "d num " + (Math.abs(diff) < 1e-9 ? "dim" : good ? "up" : "down") }, (diff >= 0 ? "▲ " : "▼ ") + fmtDelta(Math.abs(diff)) + " vs avg");
  }
  return h("div", { class: "kpi" },
    h("div", { class: "l" }, label),
    h("div", { class: "v num" }, valueText),
    delta || h("div", { class: "d dim" }, vals.length ? "" : "no earlier games yet"),
    current !== null && current !== undefined && sparkline(vals, current, goodWhenHigher));
}

function performanceRow() {
  const st = state.stats;
  if (!st) return null;
  const s = st.stats, hist = st.history || [];
  const pct = (v) => (v === null || v === undefined ? "—" : Math.round(v * 100) + "%");
  const perf = h("div", { class: "card" },
    h("h3", {}, "Performance", h("span", { class: "r" }, hist.length ? `vs your last ${hist.length} game${hist.length === 1 ? "" : "s"}` : "first tracked game")),
    h("div", { class: "kpis" },
      kpi("KDA ratio", s.kda_ratio.toFixed(2), s.kda_ratio, hist.map((x) => x.kda_ratio), true, (d) => d.toFixed(2)),
      kpi("CS / min", s.cs_per_min === null ? "—" : s.cs_per_min.toFixed(1), s.cs_per_min, hist.map((x) => x.cs_per_min), true, (d) => d.toFixed(1)),
      kpi("Kill share", pct(s.kill_share), s.kill_share, hist.map((x) => x.kill_share), true, (d) => Math.round(d * 100) + " pts"),
      kpi("Deaths", String(s.deaths), s.deaths, hist.map((x) => x.deaths), false, (d) => d.toFixed(1))));
  return h("div", { class: "row2" }, perf, goldChart());
}

function goldChart() {
  const s = state.stats.stats;
  const g = s.gold || [];
  const head = h("h3", {}, "Gold lead over the game",
    g.length ? h("span", { class: "r num " + sideClass(s.gold_final) }, `peak ${signedShort(s.gold_peak)} · end ${signedShort(s.gold_final)}`) : null);
  if (g.length < 2) {
    return h("div", { class: "card" }, head, h("div", { class: "chart-empty" },
      "The gold lead is recorded during games with opponents. It will show here for matches played from now on."));
  }
  const W = 400, H = 112;
  const len = state.details.match.duration || g[g.length - 1].t || 1;
  const lo = Math.min(0, ...g.map((p) => p.diff)), hi = Math.max(0, ...g.map((p) => p.diff));
  const pad = (hi - lo) * 0.12 || 500;
  const Y = (v) => H - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * H;
  const X = (t) => clamp(t / len, 0, 1) * W;
  const zero = Y(0);
  const line = g.map((p) => `${X(p.t).toFixed(1)},${Y(p.diff).toFixed(1)}`).join(" ");
  const area = `${X(g[0].t).toFixed(1)},${zero.toFixed(1)} ${line} ${X(g[g.length - 1].t).toFixed(1)},${zero.toFixed(1)}`;
  const box = h("div", { class: "chartbox", title: "Click to jump to that moment" });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="chart">
    <defs><clipPath id="ab"><rect x="0" y="0" width="${W}" height="${zero}"/></clipPath><clipPath id="be"><rect x="0" y="${zero}" width="${W}" height="${H}"/></clipPath>
    <linearGradient id="gp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--up)" stop-opacity=".45"/><stop offset="1" style="stop-color:var(--up)" stop-opacity="0"/></linearGradient>
    <linearGradient id="gn" x1="0" y1="1" x2="0" y2="0"><stop offset="0" style="stop-color:var(--down)" stop-opacity=".45"/><stop offset="1" style="stop-color:var(--down)" stop-opacity="0"/></linearGradient></defs>
    ${[1, 2, 3].map((k) => `<line x1="0" x2="${W}" y1="${H * k / 4}" y2="${H * k / 4}" stroke="rgba(255,255,255,.05)" vector-effect="non-scaling-stroke"/>`).join("")}
    <line x1="0" x2="${W}" y1="${zero}" y2="${zero}" stroke="rgba(255,255,255,.25)" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
    <polygon points="${area}" fill="url(#gp)" clip-path="url(#ab)"/><polygon points="${area}" fill="url(#gn)" clip-path="url(#be)"/>
    <polyline points="${line}" fill="none" style="stroke:var(--up)" stroke-width="2" clip-path="url(#ab)" vector-effect="non-scaling-stroke"/>
    <polyline points="${line}" fill="none" style="stroke:var(--down)" stroke-width="2" clip-path="url(#be)" vector-effect="non-scaling-stroke"/>
    <line id="chart-cursor" x1="0" x2="0" y1="0" y2="${H}" stroke="rgba(255,255,255,.55)" vector-effect="non-scaling-stroke"/></svg>`;
  box.addEventListener("click", (e) => {
    if (!video) return;
    const r = box.getBoundingClientRect();
    const t = clamp((e.clientX - r.left) / r.width, 0, 1) * len;
    if (!playable(t)) return toast("Footage unavailable at this moment.");
    setMatchMode("watch");
    goTo(t);
  });
  box.addEventListener("mousemove", (e) => {
    const r = box.getBoundingClientRect();
    const t = clamp((e.clientX - r.left) / r.width, 0, 1) * len;
    const v = leadAt(t);
    if (v !== null) showTip(`${clock(t)}  lead ${signed(v)}`, e.clientX, r.top + 6);
  });
  box.addEventListener("mouseleave", hideTip);
  const q = (f) => clock(len * f);
  return h("div", { class: "card" }, head, box, h("div", { class: "axis num" }, h("span", {}, "00:00"), h("span", {}, q(1 / 3)), h("span", {}, q(2 / 3)), h("span", {}, clock(len))));
}

function highlights() {
  const clips = state.details.clips;
  const cards = clips.length
    ? h("div", { class: "cards" }, ...clips.map((c) => clipCard(c, {
        events: state.details.events,
        active: state.activeClip && state.activeClip.id === c.id,
        open: () => playClip(c),
        after: refreshAfterClipChange,
        sub: [clock(c.start), state.details.match.champion, audioPresets(state.details.match.audio_tracks).length ? clipAudioLabel(c, state.details.match.audio_tracks) : ""].filter(Boolean).join(" · "),
        champion: state.details.match.champion,
        tracks: state.details.match.audio_tracks,
        recording: !!state.details.match.recording_path,
      })))
    : h("div", { class: "empty", style: "padding:20px" }, video && !state.clipFile ? "No clips yet. Press Make a clip, or Clip on a row in Moments." : "No clips for this match.");
  return h("div", { class: "highlights" }, cards);
}

/** A clip card for Highlights, Clips and Favorites. */
function activateRow(e) {
  if (e.target !== e.currentTarget || !["Enter", " "].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  e.currentTarget.click();
}

function clipCard(c, o) {
  const ev = clipEvent(c, o.events);
  const th = h("div", { class: "th" },
    ev ? h("span", { class: "ty" }, eventBadge(ev)) : null,
    starButton(c, o.onStar || o.after),
    c.auto && h("span", { class: "auto" }, "auto"),
    audioPresets(c.audio_tracks).length ? h("span", { class: "sounds", title: `Carries ${trackSources(c.audio_tracks).length} sounds: change them with Sound` }, icon("sound"), String(trackSources(c.audio_tracks).length)) : null,
    h("span", { class: "len num" }, clock(c.end - c.start)));
  if (c.thumbnail_path) th.style.backgroundImage = `url("${fileUrl(c.thumbnail_path)}")`;
  else { th.classList.add("empty"); const ch = o.champion; if (ch) th.prepend(champIcon(ch, "ph")); }
  return h("div", { class: "cc" + (o.active ? " on" : ""), "data-clip": c.id, onclick: o.open, tabIndex: 0, onkeydown: activateRow, "aria-label": "Play " + (c.title || "clip") },
    th,
    h("div", { class: "m" }, h("div", { class: "nm" }, c.title || "Clip"), h("div", { class: "d num" }, o.sub)),
    popMenu([
      h("button", { onclick: async () => {
        const name = await promptBox("Rename clip", c.title, "Rename");
        if (name) { try { await invoke("rename_clip", { id: c.id, title: name }); await o.after(); } catch (e) { fail(e); } }
      } }, "Rename …"),
      clipTracks(c, o.tracks, o.recording) ? h("button", { onclick: () => clipAudioDialog(c, clipTracks(c, o.tracks, o.recording), o.after) }, `Sound: ${clipAudioLabel(c, o.tracks) || "as recorded"} …`) : null,
      h("button", { onclick: () => clipWebDialog(c, o.after) }, c.web === 1 ? "On the website: always …" : c.web === -1 ? "On the website: never …" : "On the website …"),
      h("button", { onclick: () => invoke("show_in_folder", { path: c.path }).catch(fail) }, "Show file in Explorer"),
      h("hr"),
      h("button", { class: "danger", onclick: async () => {
        if (await confirmBox("Delete this clip?", `"${c.title || "Clip"}" and its file will be deleted. This cannot be undone.`, "Delete clip")) {
          try {
            if (!(await deleteEntry("delete_clip", { id: c.id }, "clip"))) return;
            if (state.activeClip?.id === c.id) { state.clipFile = false; state.activeClip = null; }
            state.gridDirty = true;
            state.clipCounts = await invoke("clip_counts");
            renderCounts();
            await o.after();
          } catch (e) { fail(e); }
        }
      } }, "Delete …"),
    ].filter(Boolean), { title: "Clip actions", wrapClass: "acts", menuClass: "clip-menu" }));
}

function momentTitle(e, available) {
  const game = e.game_time == null ? "" : "Game " + clock(e.game_time) + " · ";
  return (available ? "" : "Footage unavailable · ") + game + "Recording " + clock(e.rec_time) + " · " + e.detail;
}

function moments(side) {
  const d = state.details;
  const canSeek = !!video;
  const reachable = (e) => canSeek && playable(e.rec_time);
  const hasGold = state.stats && state.stats.stats.gold.length > 1;
  const events = visibleEvents(d.events);
  const rows = events.map((e) => {
    const lead = hasGold ? leadAt(e.rec_time) : null;
    const before = hasGold ? leadAt(e.rec_time - 5) : null, after = hasGold ? leadAt(e.rec_time + 15) : null;
    const swing = before !== null && after !== null ? after - before : null;
    return h("div", { class: "tx" + (reachable(e) ? " click" : " dim"), title: momentTitle(e, reachable(e)),
      tabIndex: reachable(e) ? 0 : -1, role: "button", "aria-disabled": String(!reachable(e)), onkeydown: activateRow, onclick: reachable(e) ? () => { seekToEvent(e); $("match-view").parentElement.scrollTo({ top: 0, behavior: "smooth" }); } : null },
      h("span", { class: "t num" }, clock(e.rec_time)),
      eventBadge(e),
      h("div", { style: "min-width:0" }, h("div", { class: "nm" }, e.detail), h("div", { class: "sub" }, CATEGORY_NAMES[category(e)])),
      h("span", { class: "lead num " + (lead === null ? "dim" : sideClass(lead)) }, lead === null ? "" : "lead " + signed(lead)),
      swing === null || Math.abs(swing) < 50
        ? h("span", { class: "pill" }, CATEGORY_NAMES[category(e)])
        : h("span", { class: "pill num " + sideClass(swing), title: "Change in the gold lead over the next 15 seconds" }, signed(swing) + " g"),
      h("span", { class: "acts" }, canSeek && !state.clipFile && h("button", { class: "ghost", title: "Make a clip of this moment", onclick: (ev) => { ev.stopPropagation(); selectAround(e); } }, "Clip")));
  });
  return h("div", { class: "card moments" + (side ? " side-moments" : "") },
    h("div", { class: "ledger-head" }, h("h3", {}, "Moments", h("span", { class: "n num" }, rows.length || "")), side ? null : h("span", { class: "r" }, hasGold ? "gold lead at each moment · swing over the next 15 s" : "choose what shows with the filters under the timeline")),
    ...(rows.length ? rows : [h("div", { class: "empty", style: "padding:16px" }, "Nothing to show. Turn on more categories with the filters.")]));
}

// ---------------------------------------------------------------- par

/** A per-minute list at `m` (from minute `first`), straight between minutes. */
function perMinute(list, first, m) {
  if (!list || !list.length) return 0;
  const x = clamp(m, first, first + list.length - 1) - first, i = Math.floor(x), f = x - i;
  return list[i] + ((list[Math.min(i + 1, list.length - 1)]) - list[i]) * f;
}
function parWin(p, m, lead) {
  const worth = perMinute(p.worth, p.first_minute, m) / 1e6;
  return 1 / (1 + Math.exp(-worth * (lead - perMinute(p.par, p.first_minute, m))));
}

/** My lane lead against my champion's par, minute by minute (Summoner Select). */
function parCard() {
  const p = state.par;
  if (!p || p.reason || !p.lane.length) return null;
  const first = p.first_minute, last = first + p.par.length - 1;
  const lane = p.lane.filter(([m]) => m >= first - 0.5 && m <= last + 0.5);
  const W = 400, H = 120;
  const values = [...p.low, ...p.high, ...p.par, ...lane.map(([, d]) => d), 0];
  const lo = Math.min(...values), hi = Math.max(...values), pad = (hi - lo) * 0.08 || 300;
  const Y = (v) => H - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * H;
  const X = (m) => ((clamp(m, first, last) - first) / (last - first)) * W;
  const line = (list) => list.map((v, i) => `${X(first + i).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
  const band = [...p.high.map((v, i) => `${X(first + i).toFixed(1)},${Y(v).toFixed(1)}`), ...p.low.map((v, i) => `${X(first + i).toFixed(1)},${Y(v).toFixed(1)}`).reverse()].join(" ");
  const mine = lane.map(([m, d]) => `${X(m).toFixed(1)},${Y(d).toFixed(1)}`).join(" ");
  const box = h("div", { class: "chartbox par-chart" });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="chart">
    <polygon points="${band}" fill="rgba(255,255,255,.06)"/>
    <line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" stroke="rgba(255,255,255,.18)" stroke-dasharray="2 4" vector-effect="non-scaling-stroke"/>
    <polyline points="${line(p.par)}" fill="none" stroke="rgba(255,255,255,.75)" stroke-width="1.5" stroke-dasharray="6 4" vector-effect="non-scaling-stroke"/>
    <polyline points="${mine}" fill="none" style="stroke:var(--up)" stroke-width="2" vector-effect="non-scaling-stroke"/>
    ${p.points.map((q) => `<line x1="${X(q.minute)}" x2="${X(q.minute)}" y1="${Y(q.lead)}" y2="${Y(q.lead) + 0.01}" style="stroke:var(${q.win_pct >= 50 ? "--up" : "--down"})" stroke-width="8" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`).join("")}</svg>`;
  box.addEventListener("mousemove", (e) => {
    const r = box.getBoundingClientRect();
    const m = first + clamp((e.clientX - r.left) / r.width, 0, 1) * (last - first);
    const near = lane.reduce((a, b) => (Math.abs(b[0] - m) < Math.abs(a[0] - m) ? b : a), lane[0]);
    const lead = near[1], par = perMinute(p.par, first, m);
    showTip(`${clock(m * 60)}  lane ${signed(lead)} · par ${signed(par)} · ${Math.round(parWin(p, m, lead) * 100)}% win chance`, e.clientX, r.top + 6);
  });
  box.addEventListener("mouseleave", hideTip);
  const chips = p.points.map((q) => h("div", { class: "par-pt" },
    h("div", { class: "l" }, `At ${q.minute}:00`),
    h("div", { class: "v num " + (q.lead >= q.par ? "up" : "down") }, `${q.win_pct.toFixed(0)}%`),
    h("div", { class: "d num" }, `lane ${signed(q.lead)} · par ${signed(q.par)}`)));
  return h("div", { class: "card" },
    h("h3", {}, "Lane vs par", h("span", { class: "r" }, `${p.champion} ${p.role}`)),
    chips.length ? h("div", { class: "par-pts" }, ...chips) : null,
    box,
    h("div", { class: "axis num" }, ...[first, (first + last) / 2, last].map((m) => h("span", {}, clock(m * 60)))),
    h("p", { class: "dim par-note" },
      "Par is the lane gold lead at which ", p.champion, " wins half its games (dashed line; the shaded band is where half its games stand). Percentages are the win chance for your lane lead with the rest of the team even. Lane lead here is item gold. Data: ",
      h("a", { href: "#", onclick: (e) => { e.preventDefault(); invoke("open_opgg", { url: p.source }).catch(fail); } }, "Summoner Select"),
      `, patch ${p.patch}, ${p.games.toLocaleString()} games.`));
}

function playersCard() {
  const d = state.details;
  wantIcons(d.players.map((p) => p.champion));
  wantProfileIcons(d.players.map((p) => p.profile_icon || 0));
  wantRanks([...d.players.map((p) => p.rank_tier), ...d.players.filter((p) => p.mastery_level > 0).map((p) => "MASTERY" + Math.min(p.mastery_level, 10))]);
  if (!d.players.length) return h("div", { class: "card", id: "players-card" }, h("h3", {}, "Players"), h("div", { class: "empty" }, "No player information for this match."));
  const myTeam = (d.players.find((p) => p.is_me) || d.players[0]).team;
  const links = (state.links && state.links.players) || [];
  d.players.forEach((p, i) => { p.opgg = links[i] || null; });
  const ordered = [...d.players.filter((p) => p.team === myTeam), ...d.players.filter((p) => p.team !== myTeam)];
  const firstEnemy = ordered.findIndex((p) => p.team !== myTeam);
  const mins = (d.match.duration || 0) / 60;
  const anyIcon = d.players.some((p) => p.profile_icon > 0);
  const anyBuild = d.players.some((p) => p.build);
  const maxDmg = Math.max(1, ...d.players.map((p) => (p.build && p.build.damage) || 0));
  const rows = ordered.map((p, i) => h("tr", { class: [i === firstEnemy && i > 0 ? "sep" : "", p.is_me ? "me-row" : ""].filter(Boolean).join(" ") },
    h("td", { class: p.is_me ? "me" : "" }, h("span", { class: "champ-cell" }, champLevel(p.champion, p.build && p.build.level), loadout(p.build, "sm"), p.champion || "?")),
    h("td", {}, h("span", { class: "player-cell" }, anyIcon ? profileIcon(p.profile_icon || 0) : null, p.opgg
      ? h("a", { href: "#", class: "opgg", title: "Open on op.gg", onclick: (e) => { e.preventDefault(); invoke("open_opgg", { url: p.opgg }).catch(fail); } }, p.name)
      : p.name)),
    h("td", {}, p.rank_tier ? rankCell(p.rank_tier, rankText(p)) : h("span", { class: "dim" }, "—")),
    h("td", {}, masteryCell(p.mastery_level || 0, p.mastery_points || 0)),
    h("td", { class: "numc" }, `${p.kills}/${p.deaths}/${p.assists}`),
    anyBuild ? h("td", { class: "numc dmgc" }, ((p.build && p.build.damage) || 0).toLocaleString(), h("span", { class: "dmg-bar" + (p.team === myTeam ? " us" : "") }, h("i", { style: `width:${Math.round(100 * ((p.build && p.build.damage) || 0) / maxDmg)}%` }))) : null,
    h("td", { class: "numc" }, String(p.cs), mins > 0 ? h("span", { class: "dim cspm" }, (p.cs / mins).toFixed(1)) : null),
    anyBuild ? h("td", {}, itemsRow(p.build)) : null));
  const team = (url, label) => url && h("button", { class: "ghost", onclick: () => invoke("open_opgg", { url }).catch(fail) }, label);
  return h("div", { class: "card", id: "players-card" },
    h("h3", {}, "Players", h("span", { class: "r", style: "display:flex;gap:4px" },
      team(state.links && state.links.allies, "Your team on op.gg"),
      team(state.links && state.links.enemies, "Enemy team on op.gg"))),
    h("div", { class: "table-scroll", tabIndex: 0, "aria-label": "Player statistics" }, h("table", { class: "players" },
      h("tr", {}, h("th", {}, "Champion"), h("th", {}, "Player"), h("th", {}, "Rank"), h("th", {}, "Mastery"), h("th", { style: "text-align:right" }, "K/D/A"), anyBuild ? h("th", { style: "text-align:right" }, "Damage") : null, h("th", { style: "text-align:right" }, "CS", h("span", { class: "dim cspm" }, "/min")), anyBuild ? h("th", {}, "Items") : null),
      ...rows)));
}

/** How each death happened (from the game's timeline), loaded on demand.
 *  Until the timeline is read, says where reading it stands, and refreshes
 *  itself when the background reader reports progress. */
const deathReports = new Map(); // match id -> report (only once there is one)
const DETAILS_TEXT = {
  reading: ["Reading this game from the League client …", true],
  waiting: ["Waiting for the League client to list this game. It usually takes a minute or two after the game ends; Riftclips keeps checking.", true],
  client_closed: ["Open the League client and Riftclips will read this game's timeline by itself.", false],
  unavailable: ["Not available for this game: the League client doesn't keep a timeline for it (Practice Tool, custom games, or older than its recent history).", false],
};
function deathsReview() {
  const d = state.details;
  if (!d || !window.RiftInsights) return null;
  const id = d.match.id;
  const holder = h("div", { id: "deaths-card" });
  const draw = (report) => {
    const toRec = (t) => Footage.recordingTime(d.events, t);
    holder.replaceChildren(RiftInsights.deathsCard(report, {
      available: (death) => !!video && Footage.available(d, toRec(death.t)),
      onWatch: (death) => {
        const t = toRec(death.t);
        if (!playable(t)) return toast("Footage unavailable at this moment.");
        setMatchMode("watch");
        goTo(t, 6);
      },
    }));
  };
  const drawPending = (info) => {
    const [text, working] = DETAILS_TEXT[info.state] || DETAILS_TEXT.waiting;
    const retry = info.state !== "unavailable" && info.state !== "reading"
      ? h("button", { class: "ghost", type: "button", onclick: (e) => { e.currentTarget.disabled = true; invoke("fetch_details").catch(() => {}); } }, "Check now")
      : null;
    holder.replaceChildren(RiftInsights.deathsCard(null, {
      pending: h("div", { class: "details-wait" },
        working ? h("span", { class: "spinner", "aria-hidden": "true" }) : null,
        h("p", { class: "dim note" }, text,
          info.error ? h("span", {}, ` (${info.error})`) : null),
        retry),
    }));
  };
  const load = () => invoke("match_deaths", { matchId: id }).then((info) => {
    if (info && info.report) { deathReports.set(id, info.report); holder._reload = null; draw(info.report); }
    else drawPending(info || { state: "waiting" });
  }).catch(() => drawPending({ state: "waiting" }));
  if (deathReports.has(id)) draw(deathReports.get(id));
  else {
    holder.append(h("div", { class: "card" }, h("h3", {}, "Deaths"), h("p", { class: "dim" }, "Looking at your deaths …")));
    holder._reload = load;
    load();
  }
  return holder;
}
// The background reader reports progress: refresh a waiting deaths card.
if (tauri.event) tauri.event.listen("details-changed", () => {
  const card = document.getElementById("deaths-card");
  if (card && card._reload) card._reload();
}).catch(() => {});

let compareStat = loadPref("compareStat", "damage");

/** Your team against the enemy for kills, gold, damage, damage taken, wards
 *  and CS; pick one to see all ten players for it. */
function teamCompareCard() {
  const d = state.details;
  const players = d.players;
  const me = players.find((p) => p.is_me);
  const sides = [...new Set(players.map((p) => p.team))];
  if (sides.length !== 2) return null;
  if (me) sides.sort((x, y) => (y === me.team) - (x === me.team));
  const hasBuild = players.some((p) => p.build);
  const b = (p) => p.build || {};
  const STATS = [
    ["kills", "Kills", (p) => p.kills || 0],
    ["gold", "Gold earned", (p) => b(p).gold || 0, true],
    ["damage", "Damage to champions", (p) => b(p).damage || 0, true],
    ["taken", "Damage taken", (p) => b(p).taken || 0, true],
    ["wards", "Wards placed", (p) => b(p).wards || 0, true],
    ["cs", "CS", (p) => p.cs || 0],
  ].filter((x) => !x[3] || hasBuild);
  const pick = STATS.find((x) => x[0] === compareStat) || STATS[0];
  const card = h("div", { class: "card", id: "compare-card" });
  const splits = STATS.map(([key, name, f]) => {
    const [x, y] = sides.map((t) => players.filter((p) => p.team === t).reduce((n, p) => n + f(p), 0));
    const share = x + y ? (100 * x) / (x + y) : 50;
    return h("button", { class: "split" + (key === pick[0] ? " on" : ""), "aria-pressed": String(key === pick[0]),
      onclick: () => { compareStat = key; savePref("compareStat", key); card.replaceWith(teamCompareCard()); } },
      h("span", { class: "split-h" }, h("b", { class: "num us" }, x.toLocaleString()), h("span", {}, name), h("b", { class: "num them" }, y.toLocaleString())),
      h("span", { class: "split-bar" }, h("i", { class: "us", style: `width:${share}%` }), h("i", { class: "them", style: `width:${100 - share}%` })));
  });
  const f = pick[2];
  const peak = Math.max(1, ...players.map(f));
  const list = sides.flatMap((t) => players.filter((p) => p.team === t)).map((p) => h("div", { class: "pbar" + (p.is_me ? " me" : "") },
    champIcon(p.champion),
    h("span", { class: "pbar-n" }, (p.riot_id || p.name || p.champion || "").split("#")[0]),
    h("span", { class: "pbar-bar " + (me && p.team === me.team ? "us" : "them") }, h("i", { style: `width:${Math.round(100 * f(p) / peak)}%` })),
    h("b", { class: "num" }, f(p).toLocaleString())));
  card.append(...[
    h("h3", {}, "Team comparison", h("span", { class: "r legend" }, h("i", { class: "us" }), "Your team", h("i", { class: "them" }), "Enemy team")),
    h("div", { class: "compare" }, h("div", { class: "splits" }, ...splits), h("div", { class: "pbars" }, h("div", { class: "pbars-h dim" }, pick[1]), ...list)),
    hasBuild ? null : h("p", { class: "dim note" }, "Gold, damage and wards appear once Riftclips has read this game from the League client's match history (it does so by itself while the client is open)."),
  ].filter(Boolean));
  return card;
}

/** My rune page, summoner spells and items, by name. */
function buildCard() {
  const me = myPlayer();
  const b = me && me.build;
  if (!b) return null;
  const perks = b.perks || [];
  const rune = (id, cls) => h("div", { class: "rune-row " + (cls || "") }, gi("rune", id), giText("rune", id));
  return h("div", { class: "card", id: "build-card" },
    h("h3", {}, "Build", h("span", { class: "r dim num" }, `${(b.gold || 0).toLocaleString()} gold earned`)),
    h("div", { class: "build-grid" },
      h("div", { class: "rune-col" }, h("div", { class: "rune-tree" }, gi("rune", b.primary), giText("rune", b.primary)), rune(perks[0], "key"), rune(perks[1]), rune(perks[2]), rune(perks[3])),
      h("div", { class: "rune-col" }, h("div", { class: "rune-tree" }, gi("rune", b.secondary), giText("rune", b.secondary)), rune(perks[4]), rune(perks[5]),
        h("div", { class: "rune-tree spells-h" }, "Summoner spells"), ...(b.spells || []).map((id) => h("div", { class: "rune-row" }, gi("spell", id), giText("spell", id)))),
      h("div", { class: "named-items" }, ...(b.items || []).map((id, i) => id ? h("div", {}, gi("item", id, i === 6 ? "trinket" : ""), giText("item", id)) : null))));
}

async function refreshAfterClipChange() {
  await refreshDetails();
  state.gridDirty = true;
  await loadLibrary();
}

async function deleteRecording() {
  const m = state.details.match;
  if (!(await confirmBox("Delete the full recording?", "The match, its moments and its clips stay. You will no longer be able to cut new clips from it.", "Delete recording"))) return;
  try {
    if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
    if (!(await deleteEntry("delete_recording", { matchId: m.id }, "recording"))) { await selectMatch(m.id); return; }
    await selectMatch(m.id);
    state.matches = await invoke("list_matches");
    renderMatchList();
  } catch (e) { fail(e); if (state.selectedId === m.id) await selectMatch(m.id).catch(fail); }
}

async function deleteMatch() {
  const m = state.details.match;
  if (!(await confirmBox("Delete this match?", "Its recording and moments will be deleted. Clips you already have are kept in the Clips tab.", "Delete match"))) return;
  try {
    if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
    if (!(await deleteEntry("delete_match", { matchId: m.id }, "match"))) return;
    state.selectedId = null;
    state.details = null;
    state.gridDirty = true;
    showTab("history");
  } catch (e) { fail(e); if (state.selectedId === m.id) await selectMatch(m.id).catch(fail); }
}

// ================================================================ keyboard

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("modal").hidden) { if (!modalLocked) closeModal(); return; }
  if (e.key === "Escape" && state.tab === "settings") { closeSettings(); return; }
  if (e.key === "Escape" && view !== "normal") { setView("normal"); return; }
  if (state.tab === "clips" && $("modal").hidden && e.ctrlKey && ["k", "f"].includes(e.key.toLowerCase())) {
    e.preventDefault(); $("clip-search").focus(); $("clip-search").select(); return;
  }
  // A button reached with Tab keeps its own Space/Enter; one just clicked
  // with the mouse (no focus ring) leaves the player's keys working.
  const focusedButton = e.target.closest?.("button, [role=button]");
  if (state.tab !== "matches" || state.matchMode !== "watch" || !video || !$("modal").hidden || (focusedButton && focusedButton.matches(":focus-visible"))) return;
  if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
  const k = e.key.toLowerCase();
  if (k === " ") { e.preventDefault(); togglePlay(); }
  else if (k === "arrowleft") { e.preventDefault(); video.currentTime = Math.max(0, video.currentTime - (e.shiftKey ? 1 : 5)); }
  else if (k === "arrowright") { e.preventDefault(); video.currentTime = Math.min(video.duration || 0, video.currentTime + (e.shiftKey ? 1 : 5)); }
  else if (k === "f") setView(view === "full" ? "normal" : "full");
  else if (k === "l") setView(view === "large" ? "normal" : "large");
  else if (k === "i") setSel("start");
  else if (k === "o") setSel("end");
});

// ================================================================ match history

const hist = { queue: loadPref("histQueue", "all"), champ: "", acct: "", shown: 0, players: new Map() };
const HIST_BATCH = 30;
const queueKey = (m) => m.queue || (m.game_mode === "ARAM" ? "ARAM" : m.game_mode === "OUTPLAYED" ? "Imported" : "Other");

function histMatches() {
  return state.matches.filter((m) =>
    (hist.queue === "all" || queueKey(m) === hist.queue) &&
    (!hist.champ || m.champion === hist.champ) &&
    (!hist.acct || accountKey(m) === hist.acct));
}

/** The filters above the list: queues by how often they were played, champions by name. */
function renderHistoryFilters() {
  const count = (key) => state.matches.reduce((n, m) => (n.set(key(m), (n.get(key(m)) || 0) + 1), n), new Map());
  const allQueues = [...count(queueKey)].sort((x, y) => y[1] - x[1]).map(([q]) => q);
  const queues = allQueues.slice(0, 3);
  if (hist.queue !== "all" && !queues.includes(hist.queue)) queues.push(hist.queue);
  $("hist-queue").replaceChildren(...["all", ...queues].map((q) => h("button", { class: q === hist.queue ? "active" : "", onclick: () => {
    hist.queue = q; savePref("histQueue", q); renderHistory();
  } }, q === "all" ? "All queues" : q)));
  if (allQueues.length > 3) $("hist-queue").append(h("select", { "aria-label": "More queues", onchange: (e) => {
    if (e.target.value) { hist.queue = e.target.value; savePref("histQueue", hist.queue); renderHistory(); }
  } }, h("option", { value: "" }, "More queues"), ...allQueues.slice(3).map((q) => h("option", { value: q }, q))));
  const champs = [...count((m) => m.champion || "")].filter(([c]) => c).sort((x, y) => x[0].localeCompare(y[0]));
  $("hist-champ").replaceChildren(h("option", { value: "" }, "All champions"),
    ...champs.map(([c, n]) => h("option", { value: c, selected: c === hist.champ }, `${c} (${n})`)));
  const accts = [...count(accountKey)].filter(([k]) => k);
  $("hist-acct").hidden = accts.length < 2;
  $("hist-acct").replaceChildren(h("option", { value: "" }, "All accounts"),
    ...accts.map(([k, n]) => h("option", { value: k, selected: k === hist.acct }, `${state.matches.find((m) => accountKey(m) === k).account.split("#")[0]} (${n})`)));
}
$("hist-champ").addEventListener("change", (e) => { hist.champ = e.target.value; renderHistory(); });
// Go to a day: show the list down to it and bring its first match into view.
$("hist-date").addEventListener("change", (e) => {
  const v = e.target.value;
  if (!v) return;
  const end = new Date(v + "T23:59:59").getTime() / 1000;
  const list = histMatches();
  const i = list.findIndex((m) => m.started_at <= end);
  if (i < 0) { toast("No matches on or before that day."); return; }
  renderHistory(i);
  const row = document.querySelector(`#hist-list [data-match="${list[i].id}"]`);
  if (row) { row.scrollIntoView({ block: "center" }); row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 1500); }
});

$("hist-acct").addEventListener("change", (e) => { hist.acct = e.target.value; renderHistory(); });

/** Win/loss, KDA and the most played champions of the last 20 matches shown. */
function historySummary(list) {
  const recent = list.filter((m) => !isPractice(m)).slice(0, 20);
  if (!recent.length) return null;
  const t = totals(recent);
  const decided = t.w + t.l;
  const pct = decided ? Math.round(100 * t.w / decided) : null;
  const n = recent.length;
  const ring = (() => {
    const r = 26, c = 2 * Math.PI * r, f = decided ? t.w / decided : 0;
    return `<svg viewBox="0 0 64 64" class="ring" aria-hidden="true"><circle cx="32" cy="32" r="${r}" class="ring-track"/>` +
      (decided ? `<circle cx="32" cy="32" r="${r}" class="ring-loss" /><circle cx="32" cy="32" r="${r}" class="ring-win" stroke-dasharray="${(f * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 32 32)"/>` : "") + `</svg>`;
  })();
  const byChamp = new Map();
  for (const m of recent) {
    if (!m.champion) continue;
    const e = byChamp.get(m.champion) || { n: 0, w: 0, l: 0, k: 0, d: 0, a: 0 };
    e.n++; e.w += m.result === "win"; e.l += m.result === "loss"; e.k += m.kills; e.d += m.deaths; e.a += m.assists;
    byChamp.set(m.champion, e);
  }
  const top = [...byChamp].sort((x, y) => y[1].n - x[1].n).slice(0, 3);
  wantIcons(top.map(([c]) => c));
  const kda = (k, d, a) => ((k + a) / Math.max(1, d)).toFixed(2);
  const ringBox = h("div", { class: "hs-ring" });
  ringBox.innerHTML = ring;
  ringBox.append(h("b", { class: "num" }, pct === null ? "–" : pct + "%"));
  return h("div", { class: "card hist-summary" },
    h("div", { class: "hs-block" },
      ringBox,
      h("div", {},
        h("div", { class: "hs-l" }, `Last ${n} game${n === 1 ? "" : "s"}`),
        h("div", { class: "hs-v num" }, h("span", { class: "up" }, t.w + "W"), " ", h("span", { class: "down" }, t.l + "L")),
        h("div", { class: "hs-s num" }, pct === null ? "Results unavailable" : decided < n ? `${pct}% · ${decided} of ${n} results known` : `${pct}% win rate`))),
    h("div", { class: "hs-block hs-kda" },
      h("div", { class: "hs-l" }, "Average K / D / A"),
      h("div", { class: "hs-v num" }, `${(t.k / n).toFixed(1)} / `, h("span", { class: "down" }, (t.d / n).toFixed(1)), ` / ${(t.a / n).toFixed(1)}`),
      h("div", { class: "hs-s num" }, `${kda(t.k, t.d, t.a)} KDA`)),
    h("div", { class: "hs-block hs-champs" },
      h("div", { class: "hs-l" }, "Most played"),
      top.length ? h("div", { class: "hs-top" }, ...top.map(([c, e]) => h("div", { class: "hs-champ" },
        champIcon(c, "big"),
        h("div", {}, h("b", {}, c),
          h("span", { class: "num" }, h("span", { class: e.w >= e.l ? "up" : "down" }, `${Math.round(100 * e.w / Math.max(1, e.w + e.l))}%`), ` · ${e.n} game${e.n === 1 ? "" : "s"} · ${kda(e.k, e.d, e.a)} KDA`)))))
        : h("div", { class: "hs-s" }, "No champions recorded yet")));
}

function renderHistory(startAt = 0) {
  renderHistoryFilters();
  const list = histMatches();
  $("hist-summary").replaceChildren(...[historySummary(list)].filter(Boolean));
  const box = $("hist-list");
  hist.shown = startAt;
  if (!list.length) {
    box.replaceChildren(h("div", { class: "empty" }, state.matches.length ? "No matches with these filters." : "No matches yet. Play a game and it shows up here."));
    return;
  }
  const more = h("button", { class: "more-clips", onclick: () => addBatch() });
  // Wins and losses per day over the whole filtered list, for the day headers.
  const dayOf = (m) => new Date(m.started_at * 1000).toDateString();
  const days = new Map();
  for (const m of list) { const e = days.get(dayOf(m)) || { w: 0, l: 0 }; e.w += m.result === "win"; e.l += m.result === "loss"; days.set(dayOf(m), e); }
  let lastDay = null;
  const addBatch = () => {
    const next = list.slice(hist.shown, hist.shown + HIST_BATCH);
    hist.shown += next.length;
    const rows = next.map(historyRow);
    const els = [];
    next.forEach((m, i) => {
      if (dayOf(m) !== lastDay) {
        lastDay = dayOf(m);
        const e = days.get(lastDay);
        els.push(h("h3", { class: "hist-day" }, h("span", {}, dayLabel(m.started_at)), h("span", { class: "num" }, h("span", { class: "up" }, `${e.w}W`), " ", h("span", { class: "down" }, `${e.l}L`))));
      }
      els.push(rows[i]);
    });
    more.before(...els);
    more.hidden = hist.shown >= list.length;
    more.textContent = `Show more (${(list.length - hist.shown).toLocaleString()} left)`;
    fillPlayers(next, rows);
  };
  box.replaceChildren(more);
  if (startAt) more.before(h("button", { class: "ghost", onclick: () => renderHistory(Math.max(0, startAt - HIST_BATCH)) }, "Show newer games"));
  addBatch();
}

/** Ask for the players of the rows just drawn, then add teams, CS and kill share to them. */
async function fillPlayers(matches, rows) {
  const want = matches.filter((m) => !hist.players.has(m.id)).map((m) => m.id);
  if (want.length) {
    for (const id of want) hist.players.set(id, []);
    try { for (const [id, players] of await invoke("match_players", { ids: want })) hist.players.set(id, players); } catch (e) { fail(e); }
  }
  wantIcons(matches.flatMap((m) => hist.players.get(m.id).map((p) => p.champion)));
  matches.forEach((m, i) => { const r = historyRow(m); rows[i].replaceWith(r); rows[i] = r; });
}

function historyRow(m) {
  const players = hist.players.get(m.id) || [];
  const me = players.find((p) => p.is_me);
  const win = m.result === "win", loss = m.result === "loss";
  const mins = m.duration / 60;
  const kda = ((m.kills + m.assists) / Math.max(1, m.deaths)).toFixed(2);
  const teamKills = me ? players.filter((p) => p.team === me.team).reduce((a, p) => a + p.kills, 0) : 0;
  const kp = me && teamKills ? Math.round(100 * (m.kills + m.assists) / teamKills) : null;
  const ago = (() => {
    const s = Date.now() / 1000 - m.started_at;
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    return dayLabel(m.started_at);
  })();
  const team = (side) => h("div", { class: "hr-team" }, ...players.filter((p) => p.team === side).map((p) =>
    h("div", { class: "hr-p" + (p.is_me ? " me" : "") }, champIcon(p.champion), h("span", {}, (p.riot_id || p.name || p.champion || "").split("#")[0]))));
  const sides = [...new Set(players.map((p) => p.team))];
  const live = state.status.match_id === m.id;
  return h("div", { class: "hrow" + (win ? " win" : loss ? " loss" : ""), role: "button", tabindex: 0, "data-match": m.id,
    onclick: () => openMatch(m.id), onkeydown: (e) => { if (e.key === "Enter") openMatch(m.id); } },
    h("div", { class: "hr-res" },
      h("b", { class: win ? "up" : loss ? "down" : "" }, live ? "Playing" : win ? "Victory" : loss ? "Defeat" : "No result"),
      h("span", {}, queueKey(m)),
      h("span", { class: "num" }, ago),
      h("span", { class: "num" }, clock(m.duration))),
    h("div", { class: "hr-champ" + (me && me.build ? " built" : "") },
      champLevel(m.champion, me && me.build && me.build.level, "hr"),
      me && me.build ? loadout(me.build, "sm") : h("b", {}, matchName(m)),
      me && me.build ? itemsRow(me.build, "hr-items") : null),
    h("div", { class: "hr-kda" },
      h("div", { class: "num hr-k" }, `${m.kills} / `, h("span", { class: "down" }, String(m.deaths)), ` / ${m.assists}`),
      h("span", { class: "num" }, kda + " KDA"),
      me && multiBadge(me.build)),
    h("div", { class: "hr-stats" },
      me && me.cs ? h("span", { class: "num" }, `${me.cs} CS (${(me.cs / Math.max(1, mins)).toFixed(1)})`) : null,
      kp !== null ? h("span", { class: "num" }, `${kp}% kill share`) : null,
      me && me.build && me.build.damage ? h("span", { class: "num" }, `${shortNum(me.build.damage)} damage`) : null,
      m.clip_count ? h("span", { class: "num" }, `${m.clip_count} clip${m.clip_count === 1 ? "" : "s"}`) : null),
    h("div", { class: "hr-teams" }, ...(sides.length === 2 ? sides.map(team) : [])));
}

/** Open a match, from Home or Matches: in a mode, optionally at a moment or playing a clip. */
let navigation = 0;
async function openMatch(id, opts = {}) {
  const request = ++navigation;
  const dest = Footage.destination(state.tab, state.matchFrom, opts, loadPref("matchMode", "watch"));
  state.matchFrom = dest.from;
  state.reviewIndex = opts.reviewIndex;
  state.matchMode = dest.mode;
  state.opening = true;
  video?.pause();
  showTab("matches");
  try {
    await selectMatch(id);
    if (request !== navigation || state.tab !== "matches" || state.details?.match.id !== id) return;
    if (!opts.clip && !opts.event) return;
    const player = video;
    if (!player) return toast("Footage unavailable for this match.");
    const start = () => {
      if (request !== navigation || player !== video || state.tab !== "matches" || state.matchMode !== "watch") return;
      if (opts.clip) {
        const c = state.details.clips.find((row) => row.id === opts.clip.id);
        if (c) playClip(c);
        else toast("This clip is no longer available.");
      } else seekToEvent(opts.event);
    };
    if (player.readyState >= 1) start();
    else player.addEventListener("loadedmetadata", start, { once: true });
  } catch (e) { if (request === navigation) fail(e); }
  finally { if (request === navigation) state.opening = false; }
}

// ================================================================ clips & favorites tabs

let gridVersion = 0;
async function loadClips() {
  const version = ++gridVersion;
  const grid = $("clip-grid");
  const champs = new Map(state.matches.map((m) => [m.id, m.champion]));
  const choice = $("clip-champ");
  const current = choice.value;
  choice.replaceChildren(h("option", { value: "" }, "All champions"),
    ...[...new Set(champs.values())].filter(Boolean).sort().map((name) => h("option", { value: name, selected: current === name }, name)));
  const day = $("clip-date").value;
  const start = day ? new Date(day + "T00:00:00") : null;
  const since = start ? start.getTime() / 1000 : 0;
  const until = start ? start.setDate(start.getDate() + 1) / 1000 : 0;
  const query = { filter: state.clipFilter, search: $("clip-search").value.trim(),
    champion: choice.value, involvement: $("clip-event").value, since, until, offset: 0 };
  state.gridItems = new Map();
  state.gridDirty = false;
  state.gridScroll = 0;
  $("view-clips").scrollTop = 0;
  const more = h("button", { class: "more-clips", onclick: () => addBatch() });
  grid.replaceChildren(more);
  async function addBatch() {
    more.disabled = true;
    more.textContent = "Loading clips…";
    try {
      const rows = await invoke("clip_page", { query });
      if (version !== gridVersion) return;
      if (!query.offset && !rows.length) {
        const message = !state.clipCounts[0] ? "Your clips will appear here after a match." :
          query.filter === "fav" && !state.clipCounts[1] ? "Star a clip to keep it here." : "No clips match these filters.";
        grid.replaceChildren(h("div", { class: "empty", style: "grid-column:1/-1" }, message));
        return;
      }
      const page = rows.slice(0, 120);
      query.offset += page.length;
      for (const c of page) {
        if (state.gridItems.has(c.id)) continue;
        state.gridItems.set(c.id, c);
        const champion = champs.get(c.match_id);
        const card = clipCard(c, {
          events: null, champion,
          open: () => { state.gridFocus = card; openClipPlayer(c); },
          after: loadClips, onStar: () => gridStar(c),
          sub: [champion, shortDate(c.created_at), "Rec " + clock(c.start)].filter(Boolean).join(" · "),
        });
        more.before(card);
      }
      more.hidden = rows.length <= 120;
      more.textContent = "Show more clips";
    } catch (e) {
      if (version === gridVersion) { more.textContent = "Retry loading clips"; fail(e); }
    } finally { more.disabled = false; }
  }
  await addBatch();
}
/** A star changed in the Clips grid (or its player): under Favorites, an
 *  un-starred clip leaves the grid where it is, without reloading it. */
function gridStar(c) {
  if (state.clipFilter !== "fav" || !c || c.favorite) return;
  const grid = $("clip-grid");
  grid.querySelector(`[data-clip="${c.id}"]`)?.remove();
  state.gridItems?.delete(c.id);
  if (!grid.querySelector(".cc")) grid.replaceChildren(h("div", { class: "empty", style: "grid-column:1/-1" }, "Star a clip to keep it here."));
}
for (const b of $("clip-filter").children) {
  b.addEventListener("click", () => {
    state.clipFilter = b.dataset.filter;
    for (const x of $("clip-filter").children) x.classList.toggle("active", x === b);
    loadClips();
  });
}
for (const id of ["clip-champ", "clip-date", "clip-event"]) $(id).addEventListener("change", loadClips);
let searchTimer = 0;
$("clip-search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadClips, 150);
});

function openInMatch(c) {
  return openMatch(c.match_id, { clip: c, mode: "watch" });
}

function openClipPlayer(c) {
  const v = h("video", { src: fileUrl(c.path), controls: true, autoplay: true });
  openModal(true, v,
    h("div", { style: "display:flex;align-items:center;gap:10px;padding:0 4px" },
      starButton(c, () => gridStar(c), true),
      h("div", { style: "flex:1;min-width:0" }, h("div", { style: "font-weight:650" }, c.title || "Clip"), h("div", { class: "sub" }, dateText(c.created_at))),
      c.match_id !== null && state.matches.some((m) => m.id === c.match_id) && h("button", { title: "Watch it on the match's timeline", onclick: async () => { closeModal(); await openInMatch(c); } }, "Open in match"),
      h("button", { onclick: () => invoke("show_in_folder", { path: c.path }).catch(fail) }, "File"),
      h("button", { onclick: closeModal }, "Close")));
}

// ================================================================ champ select

const POSITION_NAMES = { top: "Top", jungle: "Jungle", middle: "Mid", bottom: "Bot", utility: "Support" };
var champSelect = null; // var: showTab reads it before this line runs

async function pollChampSelect() {
  try {
    const next = await invoke("get_champ_select");
    const changed = JSON.stringify(next) !== JSON.stringify(champSelect);
    champSelect = next;
    $("cs-live").hidden = !champSelect;
    $("tab-champselect").hidden = !champSelect && state.tab !== "champselect";
    if (changed && state.tab === "champselect") renderChampSelect();
  } catch (_) { /* shutting down */ }
}
setInterval(() => { if (!document.hidden) pollChampSelect(); }, 1500);

function linkButton(url, label, cls) {
  return url && h("button", { class: cls || "ghost", onclick: () => invoke("open_opgg", { url }).catch(fail) }, icon("link"), label);
}

function seatRow(seat, enemy) {
  const pos = POSITION_NAMES[seat.position] || "";
  const who = seat.hidden
    ? h("span", { class: "dim" }, "Hidden by Riot")
    : seat.opgg
      ? h("a", { href: "#", class: "opgg", onclick: (e) => { e.preventDefault(); invoke("open_opgg", { url: seat.opgg }).catch(fail); } }, seat.name)
      : h("span", { class: "dim" }, seat.name || "—");
  const portrait = champIcon(seat.champion, "cs");
  if (!seat.locked) portrait.classList.add("hover");
  return h("div", { class: "seat" + (seat.is_me ? " me" : "") + (seat.lane_opponent ? " lane" : "") },
    portrait,
    h("div", { class: "who" },
      h("div", { class: "champ-name" }, seat.champion || (enemy ? "Not picked yet" : "Picking …"), !seat.locked && seat.champion ? h("span", { class: "dim" }, " · hovering") : null),
      h("div", { class: "sub" }, [pos, seat.is_me ? "You" : null].filter(Boolean).join(" · "), pos || seat.is_me ? " · " : "", who)),
    h("div", { class: "rank" }, seat.rank ? rankCell(seat.tier, seat.rank) : h("span", { class: "dim" }, seat.hidden ? "" : "Unranked"),
      seat.rank && seat.wins ? h("div", { class: "sub num" }, seat.losses ? `${seat.wins}W ${seat.losses}L` : `${seat.wins} wins`) : null),
    h("div", { class: "links" },
      seat.lane_opponent ? h("span", { class: "pill" }, "Lane opponent") : null,
      enemy ? linkButton(seat.matchup, "op.gg matchup") : linkButton(seat.build, "Build"),
      linkButton(seat.onetricks, enemy ? "onetricks matchup" : "onetricks")));
}

function renderChampSelect() {
  const box = $("champselect");
  const cs = champSelect;
  if (!cs) {
    box.replaceChildren(
      h("div", { class: "page-head" }, h("h1", {}, "Champ select")),
      h("div", { class: "cs-empty" },
        h("h3", {}, "Not in champ select right now"),
        h("p", { class: "dim" }, "When a champ select starts, this page fills in with both teams' picks, the ranks and op.gg profiles of every player the League client shows, and build and matchup links for your champion against each enemy pick."),
        h("p", { class: "dim" }, "Riftclips can open on this page automatically when champ select starts (Settings > Champ select).")));
    return;
  }
  wantIcons([...cs.allies, ...cs.enemies].map((s) => s.champion));
  wantRanks([...cs.allies, ...cs.enemies].map((s) => s.tier));
  const phase = { PLANNING: "Declaring picks", BAN_PICK: "Bans and picks", FINALIZATION: "Final moments" }[cs.phase] || cs.phase;
  const mine = h("div", { class: "card cs-mine" },
    champIcon(cs.my_champion, "xl"),
    h("div", { class: "who" },
      h("h2", {}, cs.my_champion || "Pick a champion"),
      h("div", { class: "sub dim" }, [POSITION_NAMES[cs.my_position], "You"].filter(Boolean).join(" · "))),
    h("div", { class: "links" },
      linkButton(cs.my_build, "Build on op.gg", "primary"),
      linkButton(cs.my_onetricks, "onetricks.gg")));
  const team = (title, seats, enemy, multi) => h("div", { class: "card cs-team" + (enemy ? " enemy" : "") },
    h("h3", {}, title, h("span", { class: "r" }, linkButton(multi, enemy ? "Enemy team on op.gg" : "Your team on op.gg"))),
    ...seats.map((s) => seatRow(s, enemy)));
  const anyHidden = [...cs.allies, ...cs.enemies].some((s) => s.hidden);
  box.replaceChildren(
    h("div", { class: "page-head" }, h("h1", {}, "Champ select"), h("span", { class: "pill" }, phase)),
    mine,
    h("div", { class: "row2 cs-teams" },
      team("Your team", cs.allies, false, cs.allies_opgg),
      team("Enemy team", cs.enemies, true, cs.enemies_opgg)),
    anyHidden ? h("p", { class: "dim cs-note" }, "Riot hides some players' names in this champ select, so their profiles can't be shown. Enemy picks still appear as they're made, with matchup links.") : null);
}

// ================================================================ settings

/** Heading fonts offered in Settings > Appearance; their faces are in style.css. */
const HEADING_FONTS = [
  ["inter", "The theme's own (default)"],
  ["barlow", "Barlow Semi Condensed"],
  ["oswald", "Oswald"],
  ["saira", "Saira Semi Condensed"],
  ["rajdhani", "Rajdhani"],
  ["chakra", "Chakra Petch"],
  ["archivo", "Archivo Narrow"],
  ["manrope", "Manrope"],
  ["exo", "Exo 2"],
  ["titillium", "Titillium Web"],
  ["kanit", "Kanit"],
  ["bricolage", "Bricolage Grotesque"],
  ["schibsted", "Schibsted Grotesk"],
  ["redhat", "Red Hat Display"],
  ["plex", "IBM Plex Sans Condensed"],
  ["fraunces", "Fraunces"],
];

/** Looks for the library window; their stylesheets are linked in index.html. */
const THEMES = [
  ["linen", "Linen & Ink", "Warm paper and ink, flat and quiet. Light or dark follows Windows."],
  ["frost", "Frost Glass", "Dark frosted glass over the match's own picture, with an ice-blue accent."],
  ["night", "Night Relay", "Pure black and hairlines, white text, colour only for results. Like a well-made terminal."],
  ["original", "Original", "The first look: a dark, neutral console with a blue accent."],
];

/** Switch to a look right away (Save keeps it). */
function applyTheme(id) {
  const t = THEMES.some(([k]) => k === id) ? id : "linen";
  document.documentElement.dataset.theme = t;
  for (const l of document.querySelectorAll("link[data-theme]")) l.disabled = l.dataset.theme !== t;
  try { localStorage.setItem("riftclip.theme", t); } catch (_) { /* fine */ }
}

function applyHeadingFont(id) {
  const known = HEADING_FONTS.some(([f]) => f === id);
  if (!known || id === "inter") delete document.documentElement.dataset.font;
  else document.documentElement.dataset.font = id;
}

async function loadSettings() {
  const [settings, info] = await Promise.all([invoke("get_settings"), invoke("app_info")]);
  state.settings = settings;
  applyHeadingFont(settings.heading_font);
  applyTheme(settings.theme);
  state.padBefore = settings.auto_clips.pad_before;
  state.padAfter = settings.auto_clips.pad_after;
  renderSettings(info);
  showUpdate(lastUpdate);
}

/** Settings › Audio: which sounds are recorded (each on its own track, so
 *  every clip can pick its sound), their volumes, and the default sound. */
function audioCard(s, field, check, card) {
  const a = { whole_computer: false, discord: false, mic: false, game_volume: 100, discord_volume: 100, mic_volume: 100, system_volume: 100, clip_default: "game_discord", ...(s.audio || {}) };
  const vol = (id, value) => {
    const out = h("output", { class: "num vol-out", htmlFor: id }, `${value}%`);
    const input = h("input", { type: "range", id, min: 0, max: 200, step: 5, value, oninput: (e) => { out.textContent = `${e.target.value}%`; } });
    return h("span", { class: "vol" }, input, out);
  };
  const discord = check("s-audio-discord", !!a.discord);
  const mic = check("s-audio-mic", !!a.mic);
  const whole = check("s-audio-whole", !!a.whole_computer);
  const discordVol = field("Discord volume", null, vol("s-audio-discord-vol", a.discord_volume ?? 100), true);
  const micVol = field("Microphone volume", null, vol("s-audio-mic-vol", a.mic_volume ?? 100), true);
  const wholeVol = field("Whole computer volume", null, vol("s-audio-whole-vol", a.system_volume ?? 100), true);
  const micDev = h("select", { id: "s-audio-mic-dev" }, h("option", { value: "" }, "Default microphone (Windows)"));
  const micDevField = field("Microphone", "The one to record. Riftclips uses the Windows default if this one isn't plugged in.", micDev, true);
  if (a.mic_device) micDev.append(h("option", { value: a.mic_device, selected: true }, "Checking selected microphone…"));
  invoke("list_microphones").then((mics) => {
    const known = (mics || []).some(([id]) => id === a.mic_device);
    micDev.replaceChildren(h("option", { value: "", selected: !a.mic_device }, "Default microphone (Windows)"),
      ...(mics || []).map(([id, name]) => h("option", { value: id, selected: id === a.mic_device }, name)),
      a.mic_device && !known ? h("option", { value: a.mic_device, selected: true }, "Disconnected · Windows default will be used") : null);
    if (micDev.isConnected) savedForm.set(micDev.id, micDev.value);
  }).catch(() => {});
  const sync = () => {
    discordVol.hidden = !discord.checked;
    micVol.hidden = !mic.checked;
    micDevField.hidden = !mic.checked;
    wholeVol.hidden = !whole.checked;
  };
  for (const c of [discord, mic, whole]) c.addEventListener("change", sync);
  const c = card("Audio",
    h("p", { class: "dim" }, "The game is always recorded. Each sound switched on here is kept on its own track too, so each clip can use the game only, add Discord, add your voice, or everything: choose on the match player (Clips: …), or later with Sound on a clip."),
    field("Game volume", null, vol("s-audio-game-vol", a.game_volume ?? 100)),
    field("Discord voice chat", "What Discord plays: your friends' voices, not yours. Discord must be open when the match starts.", discord),
    discordVol,
    field("My microphone", "Your own voice, straight from your default microphone: it records whenever the mic hears you, even with push-to-talk or Discord mute, and without Discord's noise suppression. It is kept in the full recording even when a clip leaves it out.", mic),
    micDevField,
    micVol,
    field("Everything the computer plays", "Includes Discord, music and notifications too.", whole),
    wholeVol);
  sync();
  return c;
}

function renderSettings(info) {
  const s = state.settings;
  const a = s.auto_clips;
  const check = (id, checked) => h("input", { type: "checkbox", id, checked });
  const num = (id, value, min, max, step) => h("input", { type: "number", id, value, min, max, step: step || 1 });
  const field = (label, hint, control, indent) => h("div", { class: "field" + (indent ? " indent" : "") },
    h("label", { class: "name", htmlFor: control.id }, label, hint && h("span", { class: "hint" }, hint)), control);
  const card = (title, ...fields) => h("div", { class: "card" }, h("h3", {}, title), ...fields);

  const fps = h("select", { id: "s-fps" }, h("option", { value: 60, selected: s.fps === 60 }, "60 fps"), h("option", { value: 30, selected: s.fps === 30 }, "30 fps"));
  $("settings-form").replaceChildren(h("div", { class: "settings-grid" },
    card("Recording",
      field("Start Riftclips when I sign in to Windows", "It waits in the tray, so games are recorded without opening it.", check("s-autostart", s.start_with_windows)),
      field("Record matches automatically", "Starts when the game has loaded and stops when it ends.", check("s-record", s.record_enabled)),
      field("Frame rate", null, fps),
      field("Video quality (Mbps)", "Higher looks better and uses more disk. 20 Mbps is about 9 GB per hour.", num("s-bitrate", s.bitrate_kbps / 1000, 1, 100, 1))),
    audioCard(s, field, check, card),
    card("Appearance",
      field("Theme", "How the window looks. Shown right away; Save keeps it.",
        h("select", { id: "s-theme", onchange: (e) => applyTheme(e.target.value) },
          ...THEMES.map(([v, l]) => h("option", { value: v, selected: (s.theme || "linen") === v }, l)))),
      h("div", { class: "theme-cards" }, ...THEMES.map(([v, l, d]) => h("button", { type: "button", class: "theme-card" + ((s.theme || "linen") === v ? " on" : ""), "data-theme-pick": v,
        onclick: () => {
          $("s-theme").value = v;
          applyTheme(v);
          for (const b of document.querySelectorAll(".theme-card")) b.classList.toggle("on", b.dataset.themePick === v);
        } }, h("span", { class: "swatch sw-" + v }, h("i"), h("i"), h("i")), h("b", {}, l), h("span", { class: "dim" }, d)))),
      field("Heading font", "Used for the champion name, page titles and section headings. Shown right away; Save keeps it.",
        h("select", { id: "s-font", onchange: (e) => applyHeadingFont(e.target.value) },
          ...HEADING_FONTS.map(([v, l]) => h("option", { value: v, selected: (s.heading_font || "inter") === v }, l))))),
    card("Champ select",
      field("Open Riftclips on the champ select page when champ select starts", "Shows both teams, ranks and op.gg profiles the client reveals, and build and matchup links.", check("s-cs-open", s.open_on_champ_select))),
    card("Automatic clips",
      field("Make clips automatically after each match", null, check("s-auto", a.enabled)),
      field("My kills", "Multikills become one clip.", check("s-kills", a.kills), true),
      field("My deaths", null, check("s-deaths", a.deaths), true),
      field("My assists", null, check("s-assists", a.assists), true),
      field("Objectives my team takes", "Dragon, Baron, Herald, turrets, inhibitors.", check("s-objectives", a.objectives), true),
      field("Seconds before the moment", null, num("s-before", a.pad_before, 0, 120)),
      field("Seconds after the moment", null, num("s-after", a.pad_after, 0, 120))),
    card("Instant replay",
      field("Show a replay when I die", "Plays muted over the game, without taking focus. The game must be in Borderless mode.", check("s-replay", s.replay.enabled)),
      field("Replay length (seconds)", "Ends 2 seconds after the death. 3 to 30.", num("s-replay-len", s.replay.length_secs, 3, 30)),
      field("Corner", null, h("select", { id: "s-replay-corner" }, ...[["top-left", "Top left"], ["top-right", "Top right"], ["bottom-left", "Bottom left"], ["bottom-right", "Bottom right"]].map(([v, l]) =>
        h("option", { value: v, selected: s.replay.corner === v }, l)))),
      field("Size", null, h("select", { id: "s-replay-size" }, ...[[22, "Small"], [30, "Medium"], [40, "Large"]].map(([v, l]) =>
        h("option", { value: v, selected: s.replay.size_pct === v }, l)))),
      field("Full screen / corner hotkey", "During a match; with no replay showing it plays the last one again.", h("input", { type: "text", id: "s-replay-full", value: s.hotkeys.replay_fullscreen })),
      field("Close replay hotkey", null, h("input", { type: "text", id: "s-replay-close", value: s.hotkeys.replay_close }))),
    card("In-game overlay",
      field("Rank panel", "Everyone's rank and wins, on the loading screen and while the key below is held.", check("s-ov-ranks", s.overlay.ranks_enabled)),
      field("Hold to show ranks", null, h("input", { type: "text", id: "s-ov-ranks-key", value: s.hotkeys.show_ranks }), true),
      field("Gold difference on the scoreboard", "While you hold Tab: item gold difference between each pair of lane opponents, and the team total.", check("s-ov-gold", s.overlay.gold_enabled)),
      field("Full in-game page", "A bigger view of both teams with rank, mastery, scores and items. Opens and closes with the key below during a match; you can click around it while it's open.", check("s-ov-page", s.overlay.page_enabled !== false)),
      field("Open or close the page", null, h("input", { type: "text", id: "s-ov-page-key", value: s.hotkeys.toggle_page || "Ctrl+X" }), true),
      field("Panel size", null, h("select", { id: "s-ov-scale" }, ...[[0.85, "Small"], [1, "Normal"], [1.25, "Large"], [1.5, "Extra large"]].map(([v, l]) =>
        h("option", { value: v, selected: Math.abs(s.overlay.scale - v) < 0.01 }, l)))),
      h("details", { class: "more" }, h("summary", {}, "Gold number positions"),
        field("Across (%)", "Horizontal centre between the two teams.", num("s-sb-x", +(s.overlay.scoreboard.x * 100).toFixed(1), 0, 100, 0.1)),
        field("First row (%)", "Height of the top-lane row, from the top of the screen.", num("s-sb-first", +(s.overlay.scoreboard.first_row * 100).toFixed(1), 0, 100, 0.1)),
        field("Row spacing (%)", null, num("s-sb-step", +(s.overlay.scoreboard.row_step * 100).toFixed(2), 0, 30, 0.01)),
        field("Team total (%)", "Height of the team total.", num("s-sb-total", +(s.overlay.scoreboard.total_y * 100).toFixed(1), 0, 100, 0.1)))),
    card("Import from Outplayed",
      h("p", { class: "dim card-note" }, "Finds every League clip Outplayed saved, on any drive, through Outplayed's own records, and moves them all into one archive folder, one match per game, so you can uninstall Outplayed. Clips imported earlier are moved there too. Other games' clips are left where they are."),
      field("Archive folder", "Where imported clips are kept, e.g. E:\\RiftclipArchive. Leave empty to keep them in the Riftclips data folder.",
        h("input", { type: "text", id: "s-archive", value: s.archive_dir || "", placeholder: (info.data_folder || "") + "\\clips", style: "width:260px" })),
      field("Also look in", "Optional: a folder with Outplayed clips its records may not know about (Outplayed's usual folder is always searched).", h("input", { type: "text", id: "s-op-folder", placeholder: "e.g. D:\\Old clips", style: "width:260px" })),
      h("div", { class: "import-row" }, h("button", { type: "button", id: "op-scan", onclick: () => outplayedScan().catch(fail) }, "Look for clips"), h("span", { id: "op-summary", class: "dim" })),
      field("Champions for imported matches", "Fills in the champion, K/D/A and the kills, deaths and assists on each timeline from Outplayed's own records (keep Outplayed installed until this is done). Anything Outplayed has no record of is looked up in your League match history if the client is open.",
        h("button", { type: "button", id: "op-fill", onclick: () => fillChampions().catch(fail) }, "Fill in champions")),
      h("div", { class: "card-note", id: "op-fill-result" }),
      field("Recognise champions from video", "For imported matches still without a champion: looks at a few frames of each match's clips and recognises the champion from its ability icons. The first run spends a minute finding where your HUD shows them. Uses the whole processor, so run it when you are not playing.",
        h("button", { type: "button", id: "op-detect", onclick: () => detectChampions().catch(fail) }, "Recognise from video"))),
    card("Online history",
      h("p", { class: "dim card-note" }, "Full match videos stay on this PC. Signing in can upload your match history and selected clips to your Supabase project. Clips include their saved audio, which can contain voice chat or microphone audio. Review and save the rules below before signing in."),
      field("Project URL", "From Supabase: Project Settings > API.", h("input", { type: "text", id: "s-cloud-url", value: s.cloud?.url || "", placeholder: "https://abcd.supabase.co", style: "width:260px" })),
      field("Public key", "The anon or publishable key from Project Settings > API Keys (never the service role or secret key).", h("input", { type: "text", id: "s-cloud-key", value: s.cloud?.anon_key || "", style: "width:260px" })),
      field("Upload new matches automatically", "After each match, and every 15 minutes if anything changed. Never during a game.", check("s-cloud-auto", s.cloud?.auto_upload !== false)),
      field("Put favorite clips online", "As 720p60 copies (about 7 MB for 15 seconds) that play on your phone. A clip can stay online after you unstar it if it is recent or set to Always.", check("s-cloud-favs", s.cloud?.clips_favorites !== false)),
      field("Days of recent clips to upload", "Every clip made in these days, whether starred or not; older ones come down by themselves. 0 turns this off.", num("s-cloud-days", s.cloud?.clips_recent_days ?? 7, 0, 365)),
      field("Space for clips online (MB)", "Supabase's free plan holds 1 GB; going over is billed or blocked. Clips you keep online come first, then favorites, then the newest, until this is full; the rest stay off. 0 means no limit.", num("s-cloud-budget", s.cloud?.clips_budget_mb ?? 900, 0, 100000, 50)),
      h("div", { class: "upload-preview" },
        h("button", { type: "button", onclick: previewUpload }, "Preview clip uploads"),
        h("button", { type: "button", onclick: () => {
          $("s-cloud-favs").checked = false;
          $("s-cloud-days").value = 0;
          checkSettings();
          $("upload-estimate").textContent = "Only clips individually set to Always can upload. Saving may remove other clips from the website.";
        } }, "Turn off automatic clip selection"),
        h("p", { id: "upload-estimate", class: "card-note", role: "status" })),
      h("div", { id: "cloud-box", class: "cloud-box" })),
    card("Updates",
      field("Version", info.version ? `${info.version}${info.version_date ? " · " + new Date(info.version_date).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) : ""}` : "Unknown (built without git)",
        h("button", { type: "button", id: "upd-check", disabled: !info.can_update, onclick: () => checkUpdates(true).catch(fail) }, "Check for updates")),
      h("div", { class: "card-note", id: "upd-result" }, info.can_update ? "" : "Updating from here needs the Riftclips source folder this was built from.")),
    card("Storage",
      field("Recordings folder", info.data_folder, h("button", { type: "button", id: "s-folder", onclick: () => invoke("open_data_folder").catch(fail) }, "Open folder")),
      field("Keep full recordings of the last … matches", "Older full recordings are deleted; their clips, moments and players stay. 0 keeps every recording.", num("s-keep", s.keep_recent_recordings, 0, 1000)),
      field("Also delete full recordings after (days)", "0 turns this off.", num("s-days", s.retention_days, 0, 3650)),
      field("Also keep at most (GB) of full recordings", "0 means no limit. The oldest go first.", num("s-gb", s.max_recordings_gb, 0, 100000)),
      field("Re-cut clips in sync", "Clips made before the December 2026 update can have their sound up to a second ahead of the picture. This cuts them again from their match's full recording; clips whose recording is no longer kept can't be fixed.",
        h("button", { type: "button", id: "recut", onclick: () => recutClips().catch(fail) }, "Re-cut clips")),
      h("div", { class: "card-note", id: "recut-result" })),
    card("Hotkey and tools",
      field("Mark a moment while playing", "Adds a marker to the timeline. Examples: F9, Ctrl+F8, Alt+M.", h("input", { type: "text", id: "s-mark", value: s.hotkeys.mark })),
      field("ffmpeg location", info.ffmpeg_found ? "ffmpeg was found. Leave empty to find it automatically." : "ffmpeg was NOT found: recordings cannot be finalized or cut. Install it or enter the path to ffmpeg.exe.",
        h("input", { type: "text", id: "s-ffmpeg", value: s.ffmpeg_path || "", placeholder: "automatic" }))),
    h("div", { class: "save-bar" }, h("span", { class: "dim" }, "Recording settings apply from the next match."), h("button", { class: "primary", id: "save-settings", type: "submit", disabled: true }, "Save settings"))));
  savedForm = settingsValues();
  settingsDirty = false;
  buildSettingsNav();
  cloudRefresh();
}

let previewVersion = 0;
async function previewUpload(e) {
  const button = e.currentTarget, out = $("upload-estimate");
  const version = ++previewVersion;
  button.disabled = true;
  out.textContent = "Checking local files…";
  try {
    const [n, bytes, skipped, tracks] = await invoke("preview_upload", {
      favorites: $("s-cloud-favs").checked, days: Number($("s-cloud-days").value), mb: Number($("s-cloud-budget").value),
    });
    if (version !== previewVersion) return;
    const sound = tracks.map((t) => t.replace(/^mix:/, "").split(",").map((s) => SOURCE_NAMES[s] || s).join(" + "));
    out.textContent = n ? `${n} clips eligible · about ${bytesText(bytes)} · audio mixes include ${sound.join(" / ")}.` : "No clips eligible. Only match history will upload.";
    if (skipped) out.textContent += " " + skipped + " over budget.";
  } catch (err) { out.textContent = String(err); }
  finally { button.disabled = false; }
}

let savedForm = new Map(), settingsDirty = false;
function settingsValues() {
  return new Map([...$("settings-form").querySelectorAll("[id^='s-']")]
    .filter((el) => el.matches("input,select,textarea"))
    .map((el) => [el.id, el.type === "checkbox" ? el.checked : el.value]));
}
function checkSettings() {
  previewVersion++;
  $("upload-estimate").textContent = "";
  settingsDirty = [...settingsValues()].some(([key, value]) => savedForm.get(key) !== value);
  $("save-settings").disabled = !settingsDirty;
}
for (const event of ["change", "input"]) $("settings-form").addEventListener(event, checkSettings);

$("settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const s = structuredClone(state.settings); // keeps fields this screen does not show
  const n = (id) => Number($(id).value);
  s.record_enabled = $("s-record").checked;
  s.start_with_windows = $("s-autostart").checked;
  s.open_on_champ_select = $("s-cs-open").checked;
  s.heading_font = $("s-font").value;
  s.theme = $("s-theme").value;
  s.archive_dir = $("s-archive").value.trim().replace(/^"|"$/g, "") || null;
  s.fps = n("s-fps");
  s.audio = { ...(s.audio || {}), whole_computer: $("s-audio-whole").checked, discord: $("s-audio-discord").checked, mic: $("s-audio-mic").checked,
    game_volume: Math.round(n("s-audio-game-vol")), discord_volume: Math.round(n("s-audio-discord-vol")), mic_volume: Math.round(n("s-audio-mic-vol")),
    system_volume: Math.round(n("s-audio-whole-vol")), mic_device: $("s-audio-mic-dev").value };
  s.bitrate_kbps = Math.round(n("s-bitrate") * 1000);
  s.auto_clips = { ...s.auto_clips, enabled: $("s-auto").checked, kills: $("s-kills").checked, deaths: $("s-deaths").checked, assists: $("s-assists").checked, objectives: $("s-objectives").checked, pad_before: n("s-before"), pad_after: n("s-after") };
  s.keep_recent_recordings = Math.round(n("s-keep"));
  s.retention_days = Math.round(n("s-days"));
  s.max_recordings_gb = Math.round(n("s-gb"));
  s.hotkeys = { ...s.hotkeys, mark: $("s-mark").value.trim() || "F9",
    replay_fullscreen: $("s-replay-full").value.trim() || "F10", replay_close: $("s-replay-close").value.trim() || "F11" };
  s.hotkeys.show_ranks = $("s-ov-ranks-key").value.trim() || "F7";
  s.hotkeys.toggle_page = $("s-ov-page-key").value.trim() || "Ctrl+X";
  s.overlay = { ...s.overlay, ranks_enabled: $("s-ov-ranks").checked, gold_enabled: $("s-ov-gold").checked, page_enabled: $("s-ov-page").checked, scale: n("s-ov-scale"),
    scoreboard: { x: n("s-sb-x") / 100, first_row: n("s-sb-first") / 100, row_step: n("s-sb-step") / 100, total_y: n("s-sb-total") / 100 } };
  s.replay = { ...s.replay, enabled: $("s-replay").checked, length_secs: n("s-replay-len"), corner: $("s-replay-corner").value, size_pct: n("s-replay-size") };
  s.ffmpeg_path = $("s-ffmpeg").value.trim() || null;
  s.cloud = { ...s.cloud, url: $("s-cloud-url").value.trim(), anon_key: $("s-cloud-key").value.trim(), auto_upload: $("s-cloud-auto").checked,
    clips_favorites: $("s-cloud-favs").checked, clips_recent_days: Math.max(0, Math.round(n("s-cloud-days"))), clips_budget_mb: Math.max(0, Math.round(n("s-cloud-budget"))) };
  try {
    const warning = await invoke("save_settings", { settings: s });
    if (warning) toast(warning, true); else toast("Settings saved");
    await loadSettings();
  } catch (err) { fail(err); }
});

// ================================================================ online history

/** The sign-in step shown while signed out: "email" or "code". */
let cloudStep = "email";
let cloudEmail = "";
let cloudTimer = null;

async function cloudRefresh() {
  const box = $("cloud-box");
  clearTimeout(cloudTimer);
  if (!box || !document.contains(box)) return;
  let st;
  try { st = await invoke("cloud_status"); } catch (e) { box.textContent = String(e); return; }
  // Signed out, nothing changed: keep what is being typed.
  const key = st.signed_in ? null : `${cloudStep}|${st.last_error || ""}`;
  if (!key || box.dataset.state !== key) {
    box.dataset.state = key || "";
    renderCloud(box, st);
  }
  // Follow an upload closely; otherwise look again now and then.
  cloudTimer = setTimeout(cloudRefresh, st.busy ? 1000 : 10000);
}

function renderCloud(box, st) {
  const n = (x) => x.toLocaleString();
  const act = (label, fn, cls) => h("button", { type: "button", class: cls || "", onclick: () => fn().catch(fail) }, label);
  if (!st.signed_in) {
    const err = st.last_error ? [h("div", { class: "card-note" }, st.last_error)] : [];
    if (cloudStep === "code") {
      box.replaceChildren(
        h("div", { class: "card-note" }, `A sign-in email went to ${cloudEmail}. Enter the code from it here (the link in it signs you in on the website instead).`),
        h("div", { class: "import-row" },
          h("input", { type: "text", id: "cloud-code", inputmode: "numeric", autocomplete: "one-time-code", placeholder: "Code", style: "width:120px" }),
          act("Sign in", async () => {
            await invoke("cloud_verify", { email: cloudEmail, code: $("cloud-code").value });
            cloudStep = "email";
            toast("Signed in. Uploading your matches …");
            cloudRefresh();
          }, "primary"),
          act("Use another email", async () => { cloudStep = "email"; cloudRefresh(); })),
        ...err);
      return;
    }
    const signIn = async () => {
      if (settingsDirty) return toast("Save your upload settings before signing in.", true);
      const email = $("cloud-email").value.trim();
      cloudEmail = email;
      await invoke("cloud_sign_in", { url: $("s-cloud-url").value, anonKey: $("s-cloud-key").value, email, password: $("cloud-password").value });
      toast("Signed in. Uploading your matches …");
      cloudRefresh();
    };
    box.replaceChildren(
      h("div", { class: "card-note" }, "Sign in with your email and the password you set on the Riftclips website (Me > App password). The password is not kept on this PC."),
      h("div", { class: "import-row" },
        h("input", { type: "email", id: "cloud-email", value: cloudEmail, placeholder: "Your email", autocomplete: "username", style: "width:220px" }),
        h("input", { type: "password", id: "cloud-password", placeholder: "Password", autocomplete: "current-password", style: "width:160px",
          onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); signIn().catch(fail); } } }),
        act("Sign in", signIn, "primary")),
      h("div", { class: "import-row" },
        act("Email me a code instead", async () => {
          const email = $("cloud-email").value.trim();
          await invoke("cloud_send_code", { url: $("s-cloud-url").value, anonKey: $("s-cloud-key").value, email });
          cloudEmail = email;
          cloudStep = "code";
          cloudRefresh();
        }, "ghost"),
        h("span", { class: "dim" }, "Only if your Supabase email shows a code.")),
      ...err);
    return;
  }
  let line;
  if (st.busy) line = st.total ? `Uploading ${st.stage === "clips" ? "clips" : "matches"} … ${n(st.done)} of ${n(st.total)}` : "Looking for changes …";
  else if (st.last_error) line = st.last_error;
  else if (st.last_sync) line = `${st.last_result}, ${new Date(st.last_sync * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;
  else line = "";
  box.replaceChildren(
    h("div", { class: "card-note" }, `Signed in as ${st.email}. ${n(st.uploaded)} match${st.uploaded === 1 ? "" : "es"} online` +
      (st.clips_online ? `, and ${n(st.clips_online)} clip${st.clips_online === 1 ? "" : "s"} (${(st.clips_bytes / 1048576).toFixed(0)} MB).` : ".")),
    ...(line ? [h("div", { class: "card-note dim" }, line)] : []),
    h("div", { class: "import-row" },
      ...(st.busy
        ? [act("Stop", async () => { await invoke("cloud_stop"); cloudRefresh(); })]
        : [act("Upload now", async () => { await invoke("cloud_upload", { full: false }); setTimeout(cloudRefresh, 1500); }, "primary"),
          act("Upload everything again", async () => { await invoke("cloud_upload", { full: true }); setTimeout(cloudRefresh, 1500); })]),
      act("Sign out", async () => {
        await invoke("cloud_sign_out");
        toast("Signed out. Your matches stay online.");
        cloudRefresh();
      })));
}

// ================================================================ re-cut clips

async function recutClips() {
  const btn = $("recut"), out = $("recut-result");
  btn.disabled = true;
  out.textContent = "Looking for clips to cut again …";
  let unlisten = null;
  if (tauri.event) unlisten = await tauri.event.listen("recut-progress", (e) => {
    const [done, total] = e.payload;
    out.textContent = total ? `Cutting clips again … ${done.toLocaleString()} of ${total.toLocaleString()}` : "";
  }).catch(() => null);
  try {
    const r = await invoke("recut_clips");
    const n = (x, one, many) => `${x.toLocaleString()} ${x === 1 ? one : many}`;
    const parts = [];
    parts.push(r.recut ? `${n(r.recut, "clip", "clips")} cut again, now in sync.` : "No clips could be cut again.");
    if (r.no_recording) parts.push(`${n(r.no_recording, "clip has", "clips have")} no full recording left to cut from and stay as they are.`);
    if (r.failed.length) parts.push(`${n(r.failed.length, "clip", "clips")} could not be replaced (if one is playing, close it and try again): ${r.failed.slice(0, 3).join("; ")}`);
    out.textContent = parts.join(" ");
    toast(parts[0]);
    state.gridDirty = true;
    if (state.selectedId !== null) await refreshDetails();
  } catch (e) {
    out.textContent = "";
    throw e;
  } finally {
    btn.disabled = false;
    if (unlisten) unlisten();
  }
}

// ================================================================ Outplayed import

async function outplayedScan() {
  const box = $("op-summary");
  box.textContent = "Looking …";
  let sum;
  try {
    sum = await invoke("outplayed_scan", { folder: $("s-op-folder").value || null, archive: $("s-archive").value || null });
    if (state.settings) state.settings.archive_dir = $("s-archive").value.trim() || state.settings.archive_dir;
  } catch (e) { box.textContent = ""; throw e; }
  const n = (x) => x.toLocaleString();
  const total = sum.clips + sum.relocate;
  if (!total) {
    box.textContent = sum.records ? "Nothing left to import: every clip in Outplayed's records is already in the archive." : "No League clips found (and no Outplayed records).";
    return;
  }
  const day = (u) => new Date(u * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  const lines = [];
  if (sum.clips) lines.push(`${n(sum.clips)} clips in ${n(sum.games)} games, ${day(sum.first)} – ${day(sum.last)}, ${sum.gigabytes.toFixed(1)} GB` + (sum.drives.length ? ` on ${sum.drives.join(", ")}` : "") + (sum.records ? ", found through Outplayed's records." : "."));
  if (sum.relocate) lines.push(`${n(sum.relocate)} clips imported earlier (${sum.relocate_gigabytes.toFixed(1)} GB) will move there too.`);
  if (sum.missing) lines.push(`${n(sum.missing)} clips in Outplayed's records were not found anywhere (deleted, or on a drive that is not connected; "Also look in" can point at them).`);
  if (sum.skipped) lines.push(`${n(sum.skipped)} files could not be read and will stay.`);
  box.replaceChildren(...lines.map((l) => h("div", {}, l)),
    h("button", { type: "button", class: "primary", onclick: () => outplayedImport({ clips: total }).catch(fail) }, `Move ${n(total)} clips to ${sum.archive}`));
}

async function fillChampions() {
  const btn = $("op-fill"), out = $("op-fill-result");
  if (btn) btn.disabled = true;
  if (out) out.textContent = "Reading your match history from the League client …";
  try {
    const r = await invoke("fill_champions");
    const n = (x, one, many) => `${x.toLocaleString()} ${x === 1 ? one : many}`;
    const parts = [];
    if (r.from_outplayed) parts.push(`Filled in ${n(r.from_outplayed, "match", "matches")} from Outplayed's records (${n(r.moments, "moment", "moments")} added to timelines).`);
    if (r.filled) parts.push(`Filled in ${n(r.filled, "more match", "more matches")} from your League match history.`);
    if (r.remaining) {
      const since = r.oldest ? ` (it goes back to ${new Date(r.oldest * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" })})` : "";
      parts.push(r.client
        ? `${n(r.remaining, "match still has", "matches still have")} no champion: Outplayed has no record of them and they are older than your match history${since} or were played on another account.`
        : `${n(r.remaining, "match still has", "matches still have")} no champion. Outplayed has no record of them; open the League client and press Fill in champions to look them up in your match history.`);
    }
    const text = parts.length ? parts.join(" ") : "Every match already has its champion.";
    if (out) out.textContent = text;
    toast(text);
    await loadMatches().catch(() => {});
  } catch (e) {
    if (out) out.textContent = "";
    throw e;
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function detectChampions() {
  const bar = h("div", { class: "progress-fill" });
  const step = h("div", { class: "dim progress-step" }, "Starting …");
  const pct = h("span", { class: "num" }, "");
  const title = h("h3", {}, "Recognising champions", h("span", { class: "r" }, pct));
  const stop = h("button", { onclick: () => { stop.disabled = true; stop.textContent = "Stopping …"; invoke("stop_detect").catch(() => {}); } }, "Stop");
  const footer = h("div", { class: "btns" }, stop);
  modalLocked = true;
  openModal(false, title, h("div", { class: "progress" }, bar), step, footer);
  const show = (p) => {
    const v = p.total ? Math.round(100 * p.done / p.total) : 0;
    bar.style.width = v + "%";
    pct.textContent = p.total > 1 ? v + "%" : "";
    const what = {
      "Getting the ability icons": "Getting the ability icons from Riot (first time only) …",
      "Finding the ability bar": `Finding where your HUD shows the abilities: ${p.done} of ${p.total} frames`,
    }[p.stage] || `Checking matches: ${p.done.toLocaleString()} of ${p.total.toLocaleString()}` +
      (p.game_start ? ` · game of ${new Date(p.game_start * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}` : "");
    step.textContent = what;
  };
  const unlisten = tauri.event ? await tauri.event.listen("detect-progress", (e) => show(e.payload)).catch(() => null) : null;
  try {
    const r = await invoke("detect_champions");
    title.firstChild.textContent = r.stopped ? "Stopped" : "Done";
    const left = r.needed - r.filled;
    step.textContent = r.needed === 0
      ? "Every imported match already has its champion."
      : `Recognised the champion in ${r.filled.toLocaleString()} of ${r.needed.toLocaleString()} matches.` +
        (r.reason ? ` ${r.reason} Run it again after the game to continue.` : r.stopped ? " Run it again to continue." :
          left ? ` ${left.toLocaleString()} could not be told for sure (for example clips where you were dead or spectating) and were left empty.` : "");
    bar.style.width = "100%";
    pct.textContent = "";
  } catch (e) {
    title.firstChild.textContent = "Could not recognise champions";
    step.textContent = String(e && e.message ? e.message : e);
    step.classList.add("down");
  }
  if (unlisten) unlisten();
  modalLocked = false;
  footer.replaceChildren(h("button", { class: "primary", onclick: closeModal }, "OK"));
  await loadMatches().catch(() => {});
}

async function outplayedImport(sum) {
  const bar = h("div", { class: "progress-fill" });
  const step = h("div", { class: "dim progress-step" }, "Starting …");
  const pct = h("span", { class: "num" }, "0%");
  const title = h("h3", {}, "Importing from Outplayed", h("span", { class: "r" }, pct));
  const footer = h("div", { class: "btns" });
  modalLocked = true;
  openModal(false, title, h("div", { class: "progress" }, bar), step, footer);
  const show = (p) => {
    const v = p.total ? Math.round(100 * p.done / p.total) : 100;
    bar.style.width = v + "%";
    pct.textContent = v + "%";
    const stage = p.stage === "Making thumbnails" ? "Making thumbnails (clips are already in the library)" : "Moving clips";
    step.textContent = `${stage}: ${p.done.toLocaleString()} of ${p.total.toLocaleString()}` + (p.game_start ? ` · game of ${new Date(p.game_start * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}` : "");
  };
  const unlisten = tauri.event ? await tauri.event.listen("import-progress", (e) => show(e.payload)).catch(() => null) : null;
  try {
    const r = await invoke("outplayed_import");
    show({ done: sum.clips, total: sum.clips, game_start: 0 });
    title.firstChild.textContent = "Import finished";
    step.textContent = `Done: ${r.clips.toLocaleString()} clips imported into ${r.matches.toLocaleString()} new matches, and everything is in the archive folder.` +
      (r.failed.length ? ` Some could not be moved and were left where they were (see riftclip.log).` : "");
  } catch (e) {
    title.firstChild.textContent = "Import stopped";
    step.textContent = String(e && e.message ? e.message : e) + " Run it again to continue; finished clips are not moved twice.";
    step.classList.add("down");
  }
  if (unlisten) unlisten();
  modalLocked = false;
  footer.replaceChildren(h("button", { class: "primary", onclick: closeModal }, "OK"));
  $("op-summary").textContent = "";
  await loadMatches().catch(() => {});
  state.gridDirty = true;
  // Fill in champions straight away if the League client is open.
  fillChampions().catch(() => { const out = $("op-fill-result"); if (out) out.textContent = "Open the League client and press Fill in champions to add the champion to each imported match."; });
}

// ================================================================ updates

let lastUpdate = null;

function showUpdate(r) {
  lastUpdate = r;
  const pill = $("update-pill");
  const ok = r && r.Ok;
  pill.hidden = !(ok && ok.behind > 0);
  if (ok && ok.behind > 0) pill.textContent = `Update available (${ok.behind})`;
  const box = $("upd-result");
  if (!box) return;
  if (!r) { box.textContent = ""; return; }
  if (r.Err) { box.replaceChildren(h("span", { class: "down" }, r.Err)); return; }
  if (!ok.behind) { box.textContent = `Up to date (checked ${new Date(ok.checked_at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}).`; return; }
  const shown = ok.changes.slice(0, 10);
  box.replaceChildren(
    h("div", { class: "upd-head" }, `${ok.behind} update${ok.behind === 1 ? "" : "s"} on ${ok.upstream}:`),
    h("ul", { class: "upd-list" }, ...shown.map((c) => h("li", {}, c.subject, h("span", { class: "dim" }, `  ${c.when}`))),
      ok.behind > shown.length ? h("li", { class: "dim" }, `and ${ok.behind - shown.length} more`) : null),
    h("button", { type: "button", class: "primary", onclick: () => installUpdate().catch(fail) }, "Update now"));
}

async function checkUpdates(now) {
  const box = $("upd-result");
  if (now && box) box.textContent = "Checking …";
  try {
    const r = now ? { Ok: await invoke("update_check") } : await invoke("update_status");
    showUpdate(r);
  } catch (e) {
    if (now) showUpdate({ Err: String(e && e.message ? e.message : e) });
  }
}

async function installUpdate() {
  const go = await confirmBox("Install the update?",
    "Riftclips closes, the new version is downloaded and built in a PowerShell window (a few minutes; you can watch it), and Riftclips starts again on its own. Recordings and settings are kept.",
    "Update now");
  if (!go) return;
  await invoke("update_install");
  toast("Updating: a PowerShell window shows the progress.");
}

$("update-pill").addEventListener("click", () => {
  showTab("settings");
  setTimeout(() => { const el = $("upd-result"); if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); showUpdate(lastUpdate); } }, 300);
});
// The app checks in the background; pick up its result now and then.
setInterval(() => { if (!document.hidden) checkUpdates(false); }, 10 * 60 * 1000);

// ================================================================ start

window.addEventListener("focus", () => {
  if (state.tab === "home") loadMatches().then(renderHome).catch(fail);
  if (state.tab === "matches") loadMatches().catch(fail);
  if (state.tab === "clips") loadLibrary().then(() => state.gridDirty && loadClips()).catch(fail);
});

(async () => {
  try {
    const settings = await invoke("get_settings");
    applyHeadingFont(settings.heading_font);
    applyTheme(settings.theme);
    state.settings = settings;
    state.padBefore = settings.auto_clips.pad_before;
    state.padAfter = settings.auto_clips.pad_after;
  } catch (_) { /* defaults are fine */ }
  await pollStatus();
  await loadMatches().catch(fail);
  showTab("home");
  await pollChampSelect();
  checkUpdates(false);
  // Opened for champ select, or switched to it while open.
  try {
    const tab = await invoke("take_start_tab");
    if (tab) showTab(tab);
  } catch (_) { /* fine */ }
  if (tauri.event) tauri.event.listen("show-tab", (e) => showTab(e.payload)).catch(() => {});
})();
