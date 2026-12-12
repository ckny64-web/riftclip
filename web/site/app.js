// Riftclips online: match history uploaded by the Riftclips app, read from the
// user's own Supabase project. Row level security keeps every row to the
// signed-in user; this page only reads.
"use strict";

const cfg = window.RIFTCLIP || {};
const sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { flowType: "implicit", detectSessionInUrl: true, persistSession: true } });
const $ = (id) => document.getElementById(id);

// The app's real height. A home-screen app on iPhone fills the whole screen,
// but its CSS layout height comes up short by the status bar's height, so
// the bottom bar would float above a black strip. Measure and size by it.
function measureHeight() {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const portrait = matchMedia("(orientation: portrait)").matches;
  let h = window.innerHeight;
  if (standalone) h = Math.max(h, portrait ? screen.height : screen.width);
  document.documentElement.style.setProperty("--app-h", `${h}px`);
}
measureHeight();
addEventListener("resize", measureHeight);
addEventListener("orientationchange", () => setTimeout(measureHeight, 200));

// ================================================================ helpers

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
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
  const hrs = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = String(secs % 60).padStart(2, "0");
  return hrs ? `${hrs}:${String(m).padStart(2, "0")}:${s}` : `${String(m).padStart(2, "0")}:${s}`;
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(Math.round(n)).toLocaleString("en-US");
const signedShort = (n) => Math.abs(n) >= 1000 ? (n > 0 ? "+" : "−") + (Math.abs(n) / 1000).toFixed(1) + "k" : signed(n);
const side = (n) => (n > 0 ? "up" : n < 0 ? "down" : "dim");
const kdaText = (k, d, a) => ((k + a) / Math.max(1, d)).toFixed(2);
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || one + "s"}`;
/** Local calendar day of a time, for grouping ("2026-12-03"). */
const dayKey = (unix) => { const d = new Date(unix * 1000); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
/** "Today", "Yesterday", "Monday" within a week, else "Mon, Dec 1" (with the year when it is not this year). */
function dayLabel(unix) {
  const d = new Date(unix * 1000), today = new Date();
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  if ((today - d) / 86400000 < 6) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
const timeOfDay = (unix) => new Date(unix * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const minutes = (secs) => `${Math.max(1, Math.round(secs / 60))} min`;
const dateText = (unix) => new Date(unix * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
/** A Practice Tool game: in the lists, but left out of summaries and stats. */
const isPractice = (m) => m.gm === "PRACTICETOOL" || /practice/i.test(m.q || "");
const queueKey = (m) => m.q || (m.gm === "ARAM" ? "ARAM" : m.gm === "OUTPLAYED" ? "Imported" : "Other");
/** Queue names short enough for a phone row or chip. */
const SHORT_QUEUES = { "Ranked Solo/Duo": "Solo/Duo", "Ranked Flex": "Flex", "Normal Draft": "Draft", "Normal Blind": "Blind" };
const shortQueue = (q) => SHORT_QUEUES[q] || q;
const ICONS = {
  back: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chev: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  tabMatches: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  tabChamps: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M12 3l7 3v5c0 4.4-3 8.2-7 10-4-1.8-7-5.6-7-10V6z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  tabClips: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 9.2v5.6l4.6-2.8z" fill="currentColor"/></svg>',
  playBig: '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/></svg>',
  star: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z" fill="currentColor"/></svg>',
  tabInsights: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  tabMe: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  out: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
function icon(name) { const s = h("span", { class: "ic" }); s.innerHTML = ICONS[name]; return s; }
const POSITIONS = { TOP: "Top", JUNGLE: "Jungle", MIDDLE: "Mid", MID: "Mid", BOTTOM: "Bot", ADC: "Bot", UTILITY: "Support", SUPPORT: "Support" };
const TIERS = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND", "MASTER", "GRANDMASTER", "CHALLENGER"];
const pref = (k, d) => { try { return localStorage.getItem("rc." + k) ?? d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem("rc." + k, v); } catch { /* private mode */ } };

// Two looks: "classic" (cards) and "scoreboard" (dense rows tinted by
// result, a rank header and full scoreboards). Chosen on the Me tab.
let look = pref("look", "classic") === "scoreboard" ? "scoreboard" : "classic";
document.documentElement.dataset.look = look;
const scoreboard = () => look === "scoreboard";

// Two colour themes, over either look: "night" (Night Relay, the default:
// black and hairlines) and "linen" (Linen & Ink: paper and ink, following
// the phone's light or dark). index.html sets it before the first paint.
const theme = pref("theme", "night") === "linen" ? "linen" : "night";
document.documentElement.dataset.theme = theme;

// Stealth mode: no pictures at all (none are even downloaded), grey icons,
// clips that show nothing until played, and a plain tab title. For looking
// at your games somewhere you'd rather they didn't stand out.
let stealth = pref("stealth", "0") === "1";
document.documentElement.dataset.stealth = stealth ? "1" : "";
const plainTitle = "Stats";
if (stealth) document.title = plainTitle;
/** Show a picture on an element, unless in stealth mode. */
function setPicture(el, url) {
  if (!stealth && url) el.style.backgroundImage = `url("${url}")`;
}
/** "2 hours ago", "3 days ago". */
function ago(unix) {
  const s = Date.now() / 1000 - unix;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return plural(Math.round(s / 3600), "hour") + " ago";
  if (s < 30 * 86400) return plural(Math.round(s / 86400), "day") + " ago";
  return new Date(unix * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}
/** "50m ago", "23h ago", "2d ago": for narrow rows. */
function shortAgo(unix) {
  const s = Date.now() / 1000 - unix;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 30 * 86400) return `${Math.round(s / 86400)}d ago`;
  return new Date(unix * 1000).toLocaleDateString([], { month: "short", day: "numeric" });
}
const durText = (secs) => `${Math.floor((secs || 0) / 60)}m ${String(Math.floor((secs || 0) % 60)).padStart(2, "0")}s`;
const tierName = (t) => { t = (t || "").toUpperCase(); return TIERS.includes(t) ? t[0] + t.slice(1).toLowerCase() : ""; };

// ================================================================ icons (Riot's Data Dragon, CommunityDragon)

const icons = { version: null, ids: new Map() };
async function loadIcons() {
  try {
    const versions = await (await fetch("https://ddragon.leagueoflegends.com/api/versions.json")).json();
    const v = versions[0];
    let data = null;
    try { const c = JSON.parse(localStorage.getItem("rc.champs") || "null"); if (c && c.v === v) data = c.ids; } catch { /* none */ }
    if (!data) {
      const json = await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${v}/data/en_US/champion.json`)).json();
      data = Object.values(json.data).map((c) => [c.name, c.id]);
      try { localStorage.setItem("rc.champs", JSON.stringify({ v, ids: data })); } catch { /* full */ }
    }
    icons.version = v;
    for (const [name, id] of data) { icons.ids.set(name.toLowerCase(), id); icons.ids.set(id.toLowerCase(), id); }
    for (const el of document.querySelectorAll("span.champ[data-name]")) paintChamp(el);
    for (const el of document.querySelectorAll("span.picon[data-icon]")) paintProfile(el);
    loadGameData(v);
  } catch { /* letters instead of portraits */ }
}

// Items, summoner spells and runes by id, for the scoreboard: names and icons.
const gameData = { items: new Map(), spells: new Map(), runes: new Map() };
async function loadGameData(v) {
  try {
    let d = null;
    try { const c = JSON.parse(localStorage.getItem("rc.gamedata") || "null"); if (c && c.v === v) d = c; } catch { /* none */ }
    if (!d) {
      const base = `https://ddragon.leagueoflegends.com/cdn/${v}/data/en_US`;
      const [items, spells, runes] = await Promise.all(["item.json", "summoner.json", "runesReforged.json"].map((f) => fetch(`${base}/${f}`).then((r) => r.json())));
      d = {
        v,
        items: Object.entries(items.data).map(([id, it]) => [Number(id), it.name]),
        spells: Object.values(spells.data).map((sp) => [Number(sp.key), sp.id, sp.name]),
        runes: runes.flatMap((st) => [[st.id, st.icon, st.name, 0], ...st.slots.flatMap((sl, i) => sl.runes.map((r) => [r.id, r.icon, r.name, st.id, i]))]),
      };
      try { localStorage.setItem("rc.gamedata", JSON.stringify(d)); } catch { /* full */ }
    }
    for (const [id, name] of d.items) gameData.items.set(id, name);
    for (const [id, key, name] of d.spells) gameData.spells.set(id, { key, name });
    for (const [id, icon, name, style, slot] of d.runes) gameData.runes.set(id, { icon, name, style, slot });
    for (const el of document.querySelectorAll("span.gi[data-id]")) paintGI(el);
    for (const el of document.querySelectorAll("[data-gname]")) el.textContent = giName(el.dataset.k, Number(el.dataset.gname)) || el.textContent;
  } catch { /* squares without pictures */ }
}
function giName(kind, id) {
  if (kind === "item") return gameData.items.get(id) || "";
  if (kind === "spell") return gameData.spells.get(id)?.name || "";
  return gameData.runes.get(id)?.name || "";
}
function paintGI(el) {
  const id = Number(el.dataset.id), kind = el.dataset.k, v = icons.version;
  if (!id || !v) return;
  let url = null;
  if (kind === "item") url = `https://ddragon.leagueoflegends.com/cdn/${v}/img/item/${id}.png`;
  else if (kind === "spell") { const sp = gameData.spells.get(id); if (sp) url = `https://ddragon.leagueoflegends.com/cdn/${v}/img/spell/${sp.key}.png`; }
  else { const r = gameData.runes.get(id); if (r) url = `https://ddragon.leagueoflegends.com/cdn/img/${r.icon}`; }
  setPicture(el, url);
  const name = giName(kind, id);
  if (name) { el.title = name; el.setAttribute("aria-label", name); el.setAttribute("role", "img"); }
}
/** An item, summoner spell or rune icon; an empty square for an empty slot. */
function gi(kind, id, cls) {
  const el = h("span", { class: `gi ${kind}${cls ? " " + cls : ""}${id ? "" : " empty"}`, "data-k": kind, "data-id": String(id || 0) });
  paintGI(el);
  return el;
}
/** A name that fills in once the game data has loaded. */
function giText(kind, id) { return h("span", { "data-k": kind, "data-gname": String(id) }, giName(kind, id) || "…"); }
function champUrl(name) {
  if (!icons.version || !name) return null;
  const id = icons.ids.get(name.toLowerCase()) || icons.ids.get(name.replace(/[^A-Za-z]/g, "").toLowerCase());
  return id ? `https://ddragon.leagueoflegends.com/cdn/${icons.version}/img/champion/${id}.png` : null;
}
function paintChamp(el) {
  const url = champUrl(el.dataset.name);
  if (url && !stealth) { setPicture(el, url); el.textContent = ""; }
}
function champ(name, cls) {
  const el = h("span", { class: "champ " + (cls || ""), title: name || "", "data-name": name || "" }, (name || "?").slice(0, 1));
  paintChamp(el);
  return el;
}
function paintProfile(el) {
  if (icons.version && el.dataset.icon > 0) setPicture(el, `https://ddragon.leagueoflegends.com/cdn/${icons.version}/img/profileicon/${el.dataset.icon}.png`);
}
function profileIcon(id) {
  const el = h("span", { class: "picon", "aria-hidden": "true", "data-icon": String(id || 0) });
  paintProfile(el);
  return el;
}
function emblem(tier) {
  const t = (tier || "").toUpperCase();
  if (!TIERS.includes(t)) return null;
  if (stealth) return null;
  const el = h("span", { class: "emblem", title: t[0] + t.slice(1).toLowerCase() });
  setPicture(el, `https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-static-assets/global/default/images/ranked-emblem/emblem-${t.toLowerCase()}.png`);
  return el;
}
function rankText(p) {
  const t = (p.rank_tier || "").toUpperCase();
  if (!TIERS.includes(t)) return "Unranked";
  const name = t[0] + t.slice(1).toLowerCase();
  const apex = ["MASTER", "GRANDMASTER", "CHALLENGER"].includes(t);
  return `${name}${apex ? "" : " " + (p.rank_division || "")} · ${p.rank_lp} LP`;
}

// ================================================================ app shell
//
// Three tabs, each with its own stack of screens, like a phone app. Each
// screen is its own scroll container, so going back reveals the screen
// below exactly as it was left. Pushes slide in from the right; a swipe from
// the left edge or the back button slides the top screen away.

const TABS = {
  matches: { title: "Matches", root: "#/matches", icon: "tabMatches" },
  clips: { title: "Clips", root: "#/clips", icon: "tabClips" },
  champions: { title: "Champions", root: "#/champions", icon: "tabChamps" },
  insights: { title: "Insights", root: "#/insights", icon: "tabInsights" },
  me: { title: "Me", root: "#/me", icon: "tabMe" },
};
const shell = { top: $("top"), views: $("views"), tabbar: $("tabbar"), ptr: $("ptr") };
const stacks = { matches: [], clips: [], champions: [], insights: [], me: [] };
let curTab = TABS[pref("tab", "")] ? pref("tab", "") : "matches";
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What a hash shows: a tab root, a champion or a match. */
function parse(hash) {
  let m;
  if ((m = hash.match(/^#\/m\/(\d+)(?:\?clip=(\d+))?$/))) return { kind: "match", id: Number(m[1]), clip: m[2] ? Number(m[2]) : null };
  if ((m = hash.match(/^#\/c\/(.+)$/))) return { kind: "champion", name: decodeURIComponent(m[1]) };
  if ((m = hash.match(/^#\/clip\/(\d+)$/))) return { kind: "clip", id: Number(m[1]) };
  const tab = (hash.match(/^#\/(matches|clips|champions|insights|me)$/) || [])[1];
  return { kind: "root", tab: tab || "matches" };
}

const curScreen = () => stacks[curTab][stacks[curTab].length - 1];

/** Build a screen for a hash: { hash, el, title, large } with `el` the scroll container. */
function makeScreen(hash) {
  const r = parse(hash);
  const el = h("section", { class: "screen" });
  const body = h("div", { class: "screen-body" });
  el.append(body);
  const scr = { hash, el, body, title: "", large: false, refreshable: true, compact: false, build: null };
  if (r.kind === "root") {
    scr.title = TABS[r.tab].title; scr.large = true;
    scr.build = { matches: buildMatches, clips: buildClips, champions: buildChampions, insights: buildInsights, me: buildMe }[r.tab];
  } else if (r.kind === "clip") {
    scr.title = "Clip";
    scr.build = (s) => buildClip(s, r.id);
  } else if (r.kind === "champion") {
    scr.title = r.name;
    scr.build = (s) => buildChampion(s, r.name);
  } else {
    scr.title = "Match";
    scr.build = (s) => buildMatch(s, r.id, r.clip);
  }
  return scr;
}

async function fill(scr) {
  scr.stale = false;
  try {
    await scr.build(scr);
  } catch (e) {
    if (e && (e.status === 401 || /JWT/i.test(e.message || ""))) return showSignIn("You were signed out. Sign in again.");
    const offline = !navigator.onLine || /fetch|network/i.test(e.message || "");
    put(scr.body, h("div", { class: "card empty" },
      h("h2", {}, offline ? "No connection" : "Couldn't load your matches"),
      h("p", {}, offline ? "Check your signal and try again." : String(e.message || e)),
      h("button", { type: "button", class: "primary", onclick: () => fill(scr) }, "Try again")));
  }
  if (scr === curScreen()) drawTop();
}

/** The large title of a root screen; the top bar takes the title over once it scrolls away. */
function largeTitle(scr, text, extra) {
  const h1 = h("h1", { class: "large" }, text, extra || null);
  const io = new IntersectionObserver(([e]) => {
    scr.compact = !e.isIntersecting;
    if (scr === curScreen()) shell.top.classList.toggle("titled", scr.compact);
  }, { root: scr.el, rootMargin: "-56px 0px 0px 0px" });
  io.observe(h1);
  return h1;
}

function drawTop() {
  const stack = stacks[curTab], scr = curScreen();
  const prev = stack[stack.length - 2];
  shell.top.classList.toggle("titled", !scr.large || scr.compact);
  shell.top.replaceChildren(
    h("div", { class: "tb-l" }, prev
      ? h("button", { class: "ghost tb-back", type: "button", "aria-label": `Back to ${prev.title}`, onclick: back }, icon("back"), h("span", {}, prev.title))
      : null),
    h("div", { class: "tb-title" }, scr.title),
    h("div", { class: "tb-r" }));
  document.title = stealth ? plainTitle : stack.length > 1 ? `${scr.title} · Riftclips` : "Riftclips";
  for (const b of shell.tabbar.querySelectorAll("button")) {
    const on = b.dataset.tab === curTab;
    b.classList.toggle("on", on);
    b.setAttribute("aria-current", on ? "page" : "false");
  }
}

function drawTabbar() {
  shell.tabbar.replaceChildren(...Object.entries(TABS).map(([key, t]) =>
    h("button", { type: "button", "data-tab": key, onclick: () => switchTab(key) }, icon(t.icon), h("span", {}, t.title))));
}

/** Slide a screen in or out. `dir` is "push", "pop" or "none". */
function animate(enter, leave, dir) {
  if (reduceMotion || dir === "none") return Promise.resolve();
  const o = { duration: 320, easing: "cubic-bezier(.2,.8,.2,1)" };
  const done = [];
  if (dir === "push") {
    done.push(enter.animate([{ transform: "translateX(100%)" }, { transform: "none" }], o).finished);
    if (leave) done.push(leave.animate([{ transform: "none", filter: "brightness(1)" }, { transform: "translateX(-28%)", filter: "brightness(.7)" }], o).finished);
  } else {
    done.push(leave.animate([{ transform: getComputedStyle(leave).transform === "none" ? "none" : getComputedStyle(leave).transform }, { transform: "translateX(100%)" }], o).finished);
    if (enter) done.push(enter.animate([{ transform: "translateX(-28%)", filter: "brightness(.7)" }, { transform: "none", filter: "brightness(1)" }], o).finished);
  }
  return Promise.all(done).catch(() => {});
}

function showOnly(stack) {
  for (const t of Object.keys(stacks)) for (const s of stacks[t]) s.el.hidden = !(t === curTab && s === stack[stack.length - 1]);
}

/** Open a screen on top of the current tab. */
async function go(hash) {
  const stack = stacks[curTab], below = curScreen();
  if (below && below.hash === hash) return;
  const scr = makeScreen(hash);
  stack.push(scr);
  shell.views.append(scr.el);
  history.pushState({ tab: curTab, depth: stack.length }, "", hash);
  drawTop();
  fill(scr);
  scr.el.hidden = false;
  await animate(scr.el, below && below.el, "push");
  if (below && curScreen() === scr) below.el.hidden = true;
}

/** Back one screen (the browser's own back, or ours). */
function back() {
  if (stacks[curTab].length < 2) return;
  if (history.state && history.state.depth > 1 && history.state.tab === curTab) history.back();
  else popScreen("pop");
}
async function popScreen(dir) {
  const stack = stacks[curTab];
  if (stack.length < 2) return;
  const leaving = stack.pop(), revealed = curScreen();
  revealed.el.hidden = false;
  if (revealed.stale) fill(revealed);
  drawTop();
  if (history.state && history.state.tab === curTab && history.state.depth > stack.length) history.replaceState({ tab: curTab, depth: stack.length }, "", revealed.hash);
  await animate(revealed.el, leaving.el, dir);
  leaving.el.remove();
}
window.addEventListener("popstate", () => {
  const stack = stacks[curTab];
  if (stack.length > 1 && location.hash !== curScreen().hash) popScreen("pop");
});

/** Tabs keep their screens. Tapping the open tab goes back to its first screen, then to the top. */
function switchTab(tab) {
  if (tab === curTab) {
    const stack = stacks[tab];
    if (stack.length > 1) {
      while (stack.length > 2) stack.splice(1, 1)[0].el.remove();
      popScreen("pop");
    } else curScreen().el.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
    return;
  }
  curTab = tab;
  setPref("tab", tab);
  if (!stacks[tab].length) {
    const scr = makeScreen(TABS[tab].root);
    stacks[tab].push(scr);
    shell.views.append(scr.el);
    fill(scr);
  } else if (curScreen().stale) fill(curScreen());
  showOnly(stacks[tab]);
  history.replaceState({ tab, depth: stacks[tab].length }, "", curScreen().hash);
  drawTop();
}

/** Fetch everything again: the visible screen now, the others when next shown. */
async function refreshAll() {
  data.index = null;
  data.facts = null;
  data.clips = null;
  data.details.clear();
  data.players.clear();
  for (const t of Object.keys(stacks)) for (const s of stacks[t]) s.stale = true;
  await fill(curScreen());
}

// Pull down at the top of a screen to refresh.
(() => {
  let startY = null, pull = 0;
  const max = 96, trigger = 64;
  shell.views.addEventListener("touchstart", (e) => {
    const scr = curScreen();
    startY = scr && scr.el.scrollTop <= 0 && !swipe.active ? e.touches[0].clientY : null;
    pull = 0;
  }, { passive: true });
  shell.views.addEventListener("touchmove", (e) => {
    if (startY === null) return;
    pull = Math.min(max, Math.max(0, (e.touches[0].clientY - startY) * 0.55));
    shell.ptr.style.transform = `translateY(${pull - 40}px) rotate(${pull * 4}deg)`;
    shell.ptr.style.opacity = String(Math.min(1, pull / trigger));
    shell.ptr.classList.toggle("ready", pull >= trigger);
  }, { passive: true });
  shell.views.addEventListener("touchend", async () => {
    if (startY === null) return;
    startY = null;
    if (pull >= trigger) {
      shell.ptr.classList.add("spinning");
      shell.ptr.style.transform = `translateY(${trigger - 40}px)`;
      await refreshAll();
      shell.ptr.classList.remove("spinning");
    }
    shell.ptr.style.transform = ""; shell.ptr.style.opacity = "0"; shell.ptr.classList.remove("ready");
  });
})();

// Swipe from the left edge to go back, with the screen following the finger.
const swipe = { active: false };
(() => {
  let x0 = 0, y0 = 0, dx = 0, scr = null, under = null, decided = false;
  shell.views.addEventListener("touchstart", (e) => {
    const t = e.touches[0];
    if (stacks[curTab].length < 2 || t.clientX > 24) return;
    x0 = t.clientX; y0 = t.clientY; dx = 0; decided = false;
    scr = curScreen(); under = stacks[curTab][stacks[curTab].length - 2];
    swipe.active = true;
  }, { passive: true });
  shell.views.addEventListener("touchmove", (e) => {
    if (!swipe.active) return;
    const t = e.touches[0];
    if (!decided) {
      if (Math.abs(t.clientY - y0) > Math.abs(t.clientX - x0) + 6) { swipe.active = false; return; }
      decided = Math.abs(t.clientX - x0) > 6;
      if (decided) under.el.hidden = false;
    }
    if (!decided) return;
    dx = Math.max(0, t.clientX - x0);
    const f = dx / innerWidth;
    scr.el.style.transform = `translateX(${dx}px)`;
    under.el.style.transform = `translateX(${-28 + 28 * f}%)`;
    under.el.style.filter = `brightness(${0.7 + 0.3 * f})`;
  }, { passive: true });
  shell.views.addEventListener("touchend", async () => {
    if (!swipe.active) return;
    swipe.active = false;
    const done = dx > innerWidth * 0.3;
    const o = { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" };
    const settle = (el, to) => el.animate([{ transform: el.style.transform, filter: el.style.filter || "none" }, to], o).finished.catch(() => {});
    await Promise.all([
      settle(scr.el, { transform: done ? "translateX(100%)" : "none" }),
      settle(under.el, { transform: done ? "none" : "translateX(-28%)", filter: done ? "brightness(1)" : "brightness(.7)" }),
    ]);
    scr.el.style.transform = ""; under.el.style.transform = ""; under.el.style.filter = "";
    if (done) {
      if (history.state && history.state.depth > 1) history.back();
      popScreen("none");
    } else under.el.hidden = true;
  });
})();

// Back on the phone after a while (a game played since): look again.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && data.index && Date.now() - data.loadedAt > 120000) refreshAll();
});

/** Open the app at a hash: its tab's first screen, plus the screen asked for on top. */
function start(hash) {
  shell.top.hidden = false; shell.tabbar.hidden = false;
  for (const t of Object.keys(stacks)) { for (const s of stacks[t]) s.el.remove(); stacks[t] = []; }
  shell.views.replaceChildren();
  drawTabbar();
  const r = parse(hash);
  curTab = r.kind === "root" ? r.tab : r.kind === "champion" ? "champions" : r.kind === "clip" ? "clips" : (hash ? "matches" : curTab);
  const root = makeScreen(TABS[curTab].root);
  stacks[curTab].push(root);
  shell.views.append(root.el);
  fill(root);
  history.replaceState({ tab: curTab, depth: 1 }, "", root.hash);
  if (r.kind !== "root") {
    const scr = makeScreen(hash);
    stacks[curTab].push(scr);
    shell.views.append(scr.el);
    fill(scr);
    history.pushState({ tab: curTab, depth: 2 }, "", hash);
  }
  showOnly(stacks[curTab]);
  drawTop();
}

// ================================================================ sign-in

const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function showSignIn(message) {
  shell.tabbar.hidden = true;
  shell.top.hidden = true;
  let email = pref("email", "");
  const err = h("div", { class: "err", role: "alert", hidden: !message }, message || "");
  const box = h("div", { class: "card signin" });
  const fail = (e) => {
    const text = e.message || String(e);
    err.textContent = /invalid login/i.test(text) ? "Wrong email or password." : text;
    err.hidden = false;
  };
  const askEmail = () => {
    const input = h("input", { type: "email", required: true, value: email, placeholder: "you@example.com", autocomplete: "email", "aria-label": "Email" });
    const send = h("button", { class: "primary", type: "submit" }, "Email me a sign-in link");
    box.replaceChildren(h("h1", {}, "Your match history"), h("p", {}, "Sign in with the email you use in Riftclips."),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        send.disabled = true; send.textContent = "Sending …"; err.hidden = true;
        email = input.value.trim(); setPref("email", email);
        const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } });
        send.disabled = false; send.textContent = "Email me a sign-in link";
        if (error) fail(error); else askCode();
      } }, input, send),
      h("button", { class: "ghost alt", type: "button", onclick: () => { email = input.value.trim() || email; askPassword(); } }, "Sign in with a password instead"), err);
  };
  const askPassword = () => {
    const user = h("input", { type: "email", required: true, value: email, placeholder: "you@example.com", autocomplete: "username", "aria-label": "Email" });
    const pw = h("input", { type: "password", required: true, placeholder: "Password", autocomplete: "current-password", "aria-label": "Password" });
    const go = h("button", { class: "primary", type: "submit" }, "Sign in");
    box.replaceChildren(h("h1", {}, "Sign in"), h("p", {}, standalone
        ? "With your email and password. No password yet? Open this site in your browser, sign in with the emailed link, and set one under Me › App password."
        : "With the password you set under Me › App password."),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true; go.textContent = "Signing in …"; err.hidden = true;
        email = user.value.trim(); setPref("email", email);
        const { error } = await sb.auth.signInWithPassword({ email, password: pw.value });
        go.disabled = false; go.textContent = "Sign in";
        if (error) fail(error); else start("");
      } }, user, pw, go),
      h("button", { class: "ghost alt", type: "button", onclick: askEmail }, "Email me a link instead"), err);
    pw.focus();
  };
  const askCode = () => {
    box.replaceChildren(h("h1", {}, "Check your email"),
      h("p", {}, "We sent a sign-in link to ", h("b", {}, email), ". Open it on this device and you're in."),
      h("button", { class: "ghost alt", type: "button", onclick: askEmail }, "Use another email"),
      h("button", { class: "ghost alt", type: "button", onclick: askPassword }, "Sign in with a password instead"), err);
  };
  // browser and signs in there, not here. So the app asks for the password.
  if (standalone) askPassword(); else askEmail();
  shell.views.replaceChildren(h("section", { class: "screen signin-screen" }, h("div", { class: "screen-body" }, h("div", { class: "brand" }, h("img", { src: "icon-256.png", alt: "", width: 56, height: 56 }), h("span", {}, "Riftclips")), box)));
}

async function signOut() {
  await sb.auth.signOut();
  data.index = null; data.facts = null; data.details.clear(); data.players.clear();
  for (const t of Object.keys(stacks)) stacks[t] = [];
  showSignIn();
}

// ================================================================ data

const data = { index: null, facts: null, clips: null, loadedAt: 0, players: new Map(), details: new Map() };
const COLS = "id,started_at,c:summary->>champion,q:summary->>queue,gm:summary->>game_mode,r:summary->>result,k:summary->kills,d:summary->deaths,a:summary->assists,dur:summary->duration,acct:summary->>account";
let indexLoading = null;

/** Every match, a few fields each, newest first (1,000 per request). Shared by all screens. */
async function loadIndex() {
  if (data.index) return data.index;
  if (indexLoading) return indexLoading;
  indexLoading = (async () => {
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data: rows, error } = await sb.from("matches").select(COLS).order("started_at", { ascending: false }).order("id", { ascending: false }).range(from, from + 999);
      if (error) throw error;
      all.push(...rows);
      if (rows.length < 1000) break;
    }
    data.index = all;
    data.loadedAt = Date.now();
    return all;
  })();
  try { return await indexLoading; } finally { indexLoading = null; }
}

async function loadPlayers(ids) {
  const want = ids.filter((id) => !data.players.has(id));
  if (!want.length) return;
  const { data: rows, error } = await sb.from("matches").select("id,players").in("id", want);
  if (error) throw error;
  for (const id of want) data.players.set(id, []);
  for (const r of rows) data.players.set(r.id, r.players || []);
}

async function loadDetails(id) {
  if (data.details.has(id)) return data.details.get(id);
  const { data: row, error } = await sb.from("match_details").select("details").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!row) return null;
  data.details.set(id, row.details);
  return row.details;
}

// ================================================================ shared pieces

/** Replace an element's children, skipping the empty ones (null, false). */
function put(el, ...children) { el.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false)); }

function skeletonRows(n) {
  const row = () => h("div", { class: "mrow sk" }, h("span", { class: "champ md" }), h("div", {}, h("i", { style: "width:55%" }), h("i", { style: "width:80%" })), h("div", {}, h("i", { style: "width:56px" })));
  return h("div", { class: "rows", "aria-busy": "true", "aria-label": "Loading" }, ...Array.from({ length: n }, row));
}

const winPct = (w, l) => (w + l ? Math.round(100 * w / (w + l)) : null);

/** A list of matches grouped by day, loading more as it scrolls. */
function matchList(scr, list) {
  const days = new Map();
  for (const m of list) {
    const k = dayKey(m.started_at), e = days.get(k) || { w: 0, l: 0 };
    e.w += m.r === "win"; e.l += m.r === "loss";
    days.set(k, e);
  }
  const rows = h("div", { class: "rows" });
  const more = h("button", { class: "more", type: "button", onclick: () => add() });
  const box = h("div", {}, rows, more);
  let shown = 0, lastDay = null, busy = false;
  const add = async () => {
    if (busy || shown >= list.length) return;
    busy = true;
    const next = list.slice(shown, shown + BATCH);
    shown += next.length;
    const els = [];
    for (const m of next) {
      const k = dayKey(m.started_at);
      if (k !== lastDay) {
        lastDay = k;
        const e = days.get(k);
        rows.append(h("h3", { class: "day" }, h("span", {}, dayLabel(m.started_at)), h("span", { class: "num" }, h("span", { class: "up" }, `${e.w}W`), " ", h("span", { class: "down" }, `${e.l}L`))));
      }
      const el = matchRow(m);
      els.push(el); rows.append(el);
    }
    more.hidden = shown >= list.length;
    more.textContent = `Show more (${(list.length - shown).toLocaleString()} left)`;
    try {
      await loadPlayers(next.map((m) => m.id));
      next.forEach((m, i) => els[i].replaceWith(matchRow(m)));
    } catch { /* rows stay without teams */ }
    busy = false;
  };
  add();
  new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) add(); }, { root: scr.el, rootMargin: "800px 0px" }).observe(more);
  return box;
}

// ================================================================ Matches tab

const BATCH = 30;
let queueFilter = pref("queue", "all");

async function buildMatches(scr) {
  const title = largeTitle(scr, "Matches");
  if (!data.index) put(scr.body, title, h("div", { class: "card sk-card" }), skeletonRows(6));
  const index = await loadIndex();
  if (!index.length) {
    put(scr.body, title, h("div", { class: "card empty" }, h("h2", {}, "No matches online yet"),
      h("p", {}, "In Riftclips on your PC, open Settings › Online history and sign in with this email. Your library uploads by itself, then every new game shows up here.")));
    return;
  }
  const count = index.reduce((n, m) => n.set(queueKey(m), (n.get(queueKey(m)) || 0) + 1), new Map());
  const queues = [...count].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([q]) => q);
  if (queueFilter !== "all" && !queues.includes(queueFilter)) queues.push(queueFilter);
  const list = index.filter((m) => queueFilter === "all" || queueKey(m) === queueFilter);
  const chips = h("div", { class: "chips", role: "tablist", "aria-label": "Queue" }, ...["all", ...queues].map((q) =>
    h("button", { class: q === queueFilter ? "on" : "", role: "tab", "aria-selected": String(q === queueFilter), type: "button", onclick: () => {
      queueFilter = q; setPref("queue", q); scr.el.scrollTop = 0; buildMatches(scr);
    } }, q === "all" ? "All" : shortQueue(q))));
  put(scr.body, title, scoreboard() ? sbProfile(index) : null, h("div", { class: "sticky-chips" }, chips), scoreboard() ? sbSummary(list.filter((m) => !isPractice(m))) : summary(list.filter((m) => !isPractice(m))),
    list.length ? matchList(scr, list) : h("div", { class: "empty" }, "No matches in this queue."));
}

// ================================================================ Champions tab

let champSort = pref("champSort", "games");
let champQuery = "";

function champStats(list) {
  const by = new Map();
  for (const m of list) {
    if (!m.c) continue;
    const e = by.get(m.c) || { name: m.c, n: 0, w: 0, l: 0, k: 0, d: 0, a: 0, last: 0 };
    e.n++; e.w += m.r === "win"; e.l += m.r === "loss"; e.k += m.k || 0; e.d += m.d || 0; e.a += m.a || 0;
    e.last = Math.max(e.last, m.started_at);
    by.set(m.c, e);
  }
  return [...by.values()];
}

async function buildChampions(scr) {
  const title = largeTitle(scr, "Champions");
  if (!data.index) put(scr.body, title, skeletonRows(8));
  const index = await loadIndex();
  const all = champStats(index.filter((m) => !isPractice(m)));
  const sorts = { games: ["Games", (a, b) => b.n - a.n], winrate: ["Win rate", (a, b) => ((winPct(b.w, b.l) ?? -1) - (winPct(a.w, a.l) ?? -1)) || b.n - a.n], kda: ["KDA", (a, b) => (b.k + b.a) / Math.max(1, b.d) - (a.k + a.a) / Math.max(1, a.d)], recent: ["Recent", (a, b) => b.last - a.last] };
  const list = h("div", { class: "clist" });
  const draw = () => {
    const q = champQuery.trim().toLowerCase();
    const shown = all.filter((c) => !q || c.name.toLowerCase().includes(q)).sort(sorts[champSort][1]);
    list.replaceChildren(...(shown.length ? shown.map(champRow) : [h("div", { class: "empty" }, all.length ? `No champion matches "${champQuery}".` : "No champions yet.")]));
  };
  const search = h("input", { type: "search", placeholder: "Search champions", value: champQuery, "aria-label": "Search champions", enterkeyhint: "search",
    oninput: (e) => { champQuery = e.target.value; draw(); } });
  const chips = h("div", { class: "chips", role: "tablist", "aria-label": "Sort by" }, ...Object.entries(sorts).map(([key, [label]]) =>
    h("button", { class: key === champSort ? "on" : "", role: "tab", "aria-selected": String(key === champSort), type: "button", onclick: (e) => {
      champSort = key; setPref("champSort", key);
      for (const b of chips.children) { b.classList.toggle("on", b === e.currentTarget); b.setAttribute("aria-selected", String(b === e.currentTarget)); }
      draw();
    } }, label)));
  put(scr.body, title, h("div", { class: "sticky-chips" }, search, chips),
    h("p", { class: "count dim" }, `${plural(all.length, "champion")} · ${plural(index.length, "match", "matches")}`), list);
  draw();
}

function champRow(c) {
  const pct = winPct(c.w, c.l);
  return h("a", { class: "crow", href: `#/c/${encodeURIComponent(c.name)}`, onclick: (e) => { e.preventDefault(); go(`#/c/${encodeURIComponent(c.name)}`); } },
    champ(c.name, "md"),
    h("div", { class: "who" }, h("b", {}, c.name), h("div", { class: "meta num" }, `${plural(c.n, "game")} · ${kdaText(c.k, c.d, c.a)} KDA`)),
    h("div", { class: "wr num" }, h("b", { class: pct === null ? "dim" : pct >= 50 ? "up" : "down" }, pct === null ? "—" : pct + "%"), h("div", {}, `${c.w}W ${c.l}L`)),
    icon("chev"));
}

async function buildChampion(scr, name) {
  if (!data.index) put(scr.body, h("div", { class: "card sk-card" }), skeletonRows(4));
  const index = await loadIndex();
  const games = index.filter((m) => m.c === name);
  const [c] = champStats(games.filter((m) => !isPractice(m)).length ? games.filter((m) => !isPractice(m)) : games);
  if (!c) { put(scr.body, h("div", { class: "card empty" }, h("h2", {}, "No games"), h("p", {}, `No matches on ${name} online.`))); return; }
  const pct = winPct(c.w, c.l);
  const queues = [...games.reduce((n, m) => n.set(queueKey(m), (n.get(queueKey(m)) || { w: 0, l: 0, n: 0 })), new Map())];
  for (const m of games) { const e = queues.find(([q]) => q === queueKey(m))[1]; e.n++; e.w += m.r === "win"; e.l += m.r === "loss"; }
  queues.sort((a, b) => b[1].n - a[1].n);
  const form = games.slice(0, 10);
  const head = h("div", { class: "card" },
    h("div", { class: "mhead" }, champ(name, "lg"),
      h("div", {}, h("h1", {}, name), h("div", { class: "meta" }, `${plural(c.n, "game")} · last played ${dayLabel(c.last).toLowerCase().replace(/^(mon|tue|wed|thu|fri|sat|sun)/, (d) => d[0].toUpperCase() + d.slice(1))}`))),
    h("div", { class: "tiles" },
      h("div", { class: "tile" }, h("b", { class: "num " + (pct === null ? "" : pct >= 50 ? "up" : "down") }, pct === null ? "—" : pct + "%"), h("span", {}, `Win rate · ${c.w}W ${c.l}L`)),
      h("div", { class: "tile" }, h("b", { class: "num" }, `${(c.k / c.n).toFixed(1)} / `, h("span", { class: "down" }, (c.d / c.n).toFixed(1)), ` / ${(c.a / c.n).toFixed(1)}`), h("span", {}, `${kdaText(c.k, c.d, c.a)} KDA average`))),
    h("div", { class: "form" }, h("span", { class: "dim" }, "Last " + form.length),
      h("div", { class: "form-row", role: "img", "aria-label": form.map((m) => (m.r === "win" ? "win" : m.r === "loss" ? "loss" : "no result")).join(", ") },
        ...form.map((m) => h("span", { class: m.r === "win" ? "w" : m.r === "loss" ? "l" : "" }, m.r === "win" ? "W" : m.r === "loss" ? "L" : "–")))),
    queues.length > 1 ? h("div", { class: "qlist" }, ...queues.map(([q, e]) => h("div", {}, h("span", {}, q), h("span", { class: "num dim" }, `${e.n} · `, h("span", { class: (winPct(e.w, e.l) ?? 0) >= 50 ? "up" : "down" }, `${winPct(e.w, e.l) ?? "—"}%`))))) : null);
  put(scr.body, head, matchList(scr, games));
}

// ================================================================ clips
//
// Web copies (720p60) of favorite and recent clips, uploaded by Riftclips on
// the PC to the private "clips" bucket. Files are reached through links that
// expire after an hour.

/** Every clip online, newest first. */
async function loadClips() {
  if (data.clips) return data.clips;
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data: rows, error } = await sb.from("clips").select("id,match_id,created_at,info").order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, from + 999);
    if (error) {
      // No clips table yet (web/supabase/clips.sql not run): no clips.
      if (/clips|relation|schema cache/i.test(error.message || "")) { data.clips = []; return []; }
      throw error;
    }
    all.push(...rows.map((r) => ({ id: r.id, match_id: r.match_id, created_at: r.created_at, ...r.info })));
    if (rows.length < 1000) break;
  }
  data.clips = all;
  return all;
}

const signedUrls = new Map(); // storage path -> { url, until }
/** Links to files in the bucket, made in batches and kept until shortly before they expire. */
async function fileUrls(paths) {
  const now = Date.now();
  const want = [...new Set(paths.filter((p) => p && !(signedUrls.get(p)?.until > now)))];
  for (let i = 0; i < want.length; i += 100) {
    const { data: rows, error } = await sb.storage.from("clips").createSignedUrls(want.slice(i, i + 100), 3600);
    if (error) throw error;
    for (const r of rows || []) if (r.signedUrl) signedUrls.set(r.path, { url: r.signedUrl, until: now + 50 * 60 * 1000 });
  }
  return new Map(paths.map((p) => [p, signedUrls.get(p)?.url || null]));
}

const clipLength = (c) => clock(Math.max(1, Math.round((c.end || 0) - (c.start || 0))));
function clipChampion(c) {
  const m = data.index && data.index.find((x) => x.id === c.match_id);
  return m ? m.c : "";
}

/** A clip's card: thumbnail with its length, then its title and when. */
function clipCard(c, thumbs) {
  const th = h("span", { class: "cl-th" }, h("span", { class: "cl-len num" }, clipLength(c)), c.favorite ? h("span", { class: "cl-star", "aria-label": "Favorite" }, icon("star")) : null);
  const url = thumbs.get(c.thumb);
  setPicture(th, url);
  const champ = clipChampion(c);
  return h("a", { class: "cl-card", href: `#/clip/${c.id}`, onclick: (e) => { e.preventDefault(); go(`#/clip/${c.id}`); } },
    th, h("b", {}, c.title || "Clip"), h("span", { class: "dim num" }, [champ, "Rec " + clock(c.start), dayLabel(c.created_at)].filter(Boolean).join(" · ")));
}

/** The clips of one match, on its page. */
function clipStrip(list) {
  const row = h("div", { class: "cl-strip" });
  const card = h("div", { class: "card" }, h("h3", {}, "Clips", h("span", { class: "r dim" }, `${list.length}`)), row);
  fileUrls(list.map((c) => c.thumb)).then((thumbs) => row.replaceChildren(...list.map((c) => clipCard(c, thumbs)))).catch(() => {});
  row.replaceChildren(...list.map((c) => clipCard(c, new Map())));
  return card;
}

let clipFilter = pref("clipFilter", "all");

async function buildClips(scr) {
  const title = largeTitle(scr, "Clips");
  if (!data.clips) put(scr.body, title, h("div", { class: "cl-grid" }, ...Array.from({ length: 6 }, () => h("div", { class: "cl-card sk" }, h("span", { class: "cl-th" })))));
  const [all] = await Promise.all([loadClips(), loadIndex().catch(() => [])]);
  if (!all.length) {
    put(scr.body, title, h("div", { class: "card empty" }, h("h2", {}, "No clips online yet"),
      h("p", {}, "Riftclips on your PC puts your favorite clips, and every clip from the last few days, online after each upload. Settings › Online history chooses which.")));
    return;
  }
  const champions = new Map((data.index || []).map((m) => [m.id, m.c]));
  const search = h("input", { type: "search", value: scr.search || "", placeholder: "Champion or clip title", "aria-label": "Search clips",
    style: "width:100%;min-height:42px;font-size:16px;margin:6px 0 10px" });
  const chips = h("div", { class: "chips", role: "tablist", "aria-label": "Which clips" }, ...[["all", "All"], ["fav", "Favorites"]].map(([k, label]) =>
    h("button", { type: "button", role: "tab", class: k === clipFilter ? "on" : "", "aria-selected": String(k === clipFilter), onclick: () => { clipFilter = k; setPref("clipFilter", k); buildClips(scr); } }, label)));
  const grid = h("div", { class: "cl-grid" });
  const more = h("button", { type: "button", style: "width:100%;margin:12px 0" }, "Show more clips");
  put(scr.body, title, h("div", { class: "sticky-chips" }, chips, search), grid, more);
  function draw() {
    scr.clipObserver?.disconnect();
    const version = scr.clipVersion = (scr.clipVersion || 0) + 1;
    const q = (scr.search = search.value).trim().toLowerCase();
    const list = all.filter((c) => (clipFilter === "all" || c.favorite) &&
      (!q || ((c.title || "") + " " + (champions.get(c.match_id) || "")).toLowerCase().includes(q)));
    grid.replaceChildren();
    more.hidden = !list.length;
    if (!list.length) { grid.append(h("p", { class: "empty" }, "No clips match these filters.")); return; }
    let offset = 0, lastDay;
    const add = async () => {
      if (version !== scr.clipVersion || offset >= list.length) return;
      scr.clipObserver?.disconnect();
      more.disabled = true;
      const part = list.slice(offset, offset + 40);
      offset += part.length;
      const thumbs = await fileUrls(part.map((c) => c.thumb)).catch(() => new Map());
      if (version !== scr.clipVersion) return;
      for (const c of part) {
        const day = dayLabel(c.created_at);
        if (day !== lastDay) grid.append(h("h3", { style: "grid-column:1/-1" }, day));
        lastDay = day;
        grid.append(clipCard(c, thumbs));
      }
      more.disabled = false;
      more.hidden = offset >= list.length;
      if (!more.hidden) scr.clipObserver?.observe(more);
    };
    more.onclick = add;
    if (typeof IntersectionObserver !== "undefined") scr.clipObserver = new IntersectionObserver((entries) => {
      if (!more.disabled && entries.some((e) => e.isIntersecting)) add();
    }, { root: scr.el, rootMargin: "480px 0px" });
    add();
  }
  search.addEventListener("input", draw);
  draw();
}

async function buildClip(scr, id) {
  const all = await loadClips();
  await loadIndex().catch(() => []);
  const c = all.find((x) => x.id === id);
  if (!c) {
    put(scr.body, h("div", { class: "card empty" }, h("h2", {}, "Clip not online"), h("p", {}, "It may have been un-starred, or be older than the days Riftclips keeps online.")));
    return;
  }
  scr.title = c.title || "Clip";
  const urls = await fileUrls([c.video, c.thumb]);
  const video = h("video", { class: "cl-video", controls: true, playsInline: true, preload: stealth ? "none" : "auto", src: urls.get(c.video) || "", poster: stealth ? "" : urls.get(c.thumb) || "" });
  video.setAttribute("playsinline", "");
  const m = data.index && data.index.find((x) => x.id === c.match_id);
  put(scr.body,
    h("div", { class: "cl-stage" }, video),
    h("div", { class: "card cl-info" },
      h("h2", {}, c.title || "Clip", c.favorite ? h("span", { class: "cl-fav" }, icon("star")) : null),
      h("p", { class: "dim num" }, [clipChampion(c), dateText(c.created_at), clipLength(c)].filter(Boolean).join(" · ")),
      m ? h("button", { type: "button", onclick: () => go(`#/m/${m.id}?clip=${c.id}`) }, `Open the match: ${m.c || "match"}, ${m.r === "win" ? "Victory" : m.r === "loss" ? "Defeat" : "no result"}`) : null));
  // Starts at once when the browser allows it (it usually does after a tap).
  video.play().catch(() => {});
}

// ================================================================ Insights tab

/** Each match's analytics facts (uploaded inside its summary), by id. */
async function loadFacts() {
  if (data.facts) return data.facts;
  const facts = new Map();
  for (let from = 0; ; from += 1000) {
    const { data: rows, error } = await sb.from("matches").select("id,f:summary->facts").order("started_at", { ascending: false }).order("id", { ascending: false }).range(from, from + 999);
    if (error) throw error;
    for (const r of rows) facts.set(r.id, r.f || null);
    if (rows.length < 1000) break;
  }
  data.facts = facts;
  return facts;
}

async function buildInsights(scr) {
  const title = largeTitle(scr, "Insights");
  if (!data.facts) put(scr.body, title, h("div", { class: "card sk-card" }), h("div", { class: "card sk-card tall" }));
  const [index, facts] = await Promise.all([loadIndex(), loadFacts()]);
  if (!index.length) {
    put(scr.body, title, h("div", { class: "card empty" }, h("h2", {}, "No matches online yet"), h("p", {}, "Insights appear once Riftclips on your PC has uploaded your library.")));
    return;
  }
  const matches = index.map((m) => ({ ...m, f: facts.get(m.id) || null }));
  const box = h("div", { class: "ins-host" });
  put(scr.body, title, box,
    matches.some((m) => !m.f) ? h("p", { class: "dim note" }, "Some matches have no matchup or teammate details yet. Riftclips on your PC adds them with its next upload.") : null);
  RiftInsights.render(box, matches, { champIcon: champ });
}

// ================================================================ Me tab

async function buildMe(scr) {
  const title = largeTitle(scr, "Me");
  if (!data.index) put(scr.body, title, h("div", { class: "card sk-card" }), h("div", { class: "card sk-card" }));
  const index = await loadIndex();
  const accounts = [...index.reduce((n, m) => (m.acct ? n.set(m.acct, (n.get(m.acct) || 0) + 1) : n), new Map())].sort((a, b) => b[1] - a[1]);
  const record = (list) => { let w = 0, l = 0; for (const m of list) { w += m.r === "win"; l += m.r === "loss"; } return { w, l, n: list.length, pct: winPct(w, l) }; };
  const now = Date.now() / 1000;
  const all = record(index), month = record(index.filter((m) => now - m.started_at < 30 * 86400)), week = record(index.filter((m) => now - m.started_at < 7 * 86400));
  const stat = (label, r) => h("div", { class: "tile" }, h("span", {}, label), h("b", { class: "num " + (r.pct === null ? "" : r.pct >= 50 ? "up" : "down") }, r.pct === null ? "—" : r.pct + "%"), h("span", { class: "num" }, `${r.w}W ${r.l}L`));

  // Games per week for the last 12 weeks, wins stacked on losses.
  const weekStart = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime() / 1000; })();
  const weeks = Array.from({ length: 12 }, (_, i) => ({ from: weekStart - (11 - i) * 7 * 86400, w: 0, l: 0 }));
  for (const m of index) { const i = Math.floor((m.started_at - weeks[0].from) / (7 * 86400)); if (i >= 0 && i < 12) { weeks[i].w += m.r === "win"; weeks[i].l += m.r === "loss"; } }
  const peak = Math.max(1, ...weeks.map((x) => x.w + x.l));
  const bars = h("div", { class: "bars", role: "img", "aria-label": "Wins and losses per week, last 12 weeks: " + weeks.map((x) => `${x.w} wins ${x.l} losses`).join("; ") },
    ...weeks.map((x) => h("div", { class: "bar", title: `Week of ${new Date(x.from * 1000).toLocaleDateString([], { month: "short", day: "numeric" })}: ${x.w}W ${x.l}L` },
      h("span", { class: "l", style: `height:${(x.l / peak) * 100}%` }), h("span", { class: "w", style: `height:${(x.w / peak) * 100}%` }))));
  const axis = h("div", { class: "axis num" }, h("span", {}, new Date(weeks[0].from * 1000).toLocaleDateString([], { month: "short", day: "numeric" })), h("span", {}, "This week"));

  const queues = [...index.reduce((n, m) => { const e = n.get(queueKey(m)) || { w: 0, l: 0, n: 0 }; e.n++; e.w += m.r === "win"; e.l += m.r === "loss"; return n.set(queueKey(m), e); }, new Map())].sort((a, b) => b[1].n - a[1].n);
  const newest = index[0];

  put(scr.body, title,
    h("div", { class: "card profile" },
      h("div", { class: "avatar" }, (accounts[0]?.[0] || sessionEmail || "?").slice(0, 1).toUpperCase()),
      h("div", {}, h("h2", {}, (accounts[0]?.[0] || "").split("#")[0] || "Your games"), h("div", { class: "meta dim" }, sessionEmail))),
    h("div", { class: "card" }, h("h3", {}, "Record"),
      h("div", { class: "tiles three" }, stat("7 days", week), stat("30 days", month), stat("All time", all))),
    h("div", { class: "card" }, h("h3", {}, "Last 12 weeks", h("span", { class: "r dim legend" }, h("i", { class: "w" }), "Wins", h("i", { class: "l" }), "Losses")), bars, axis),
    h("div", { class: "card" }, h("h3", {}, "Queues"),
      h("div", { class: "qlist" }, ...queues.map(([q, e]) => h("div", {}, h("span", {}, q), h("span", { class: "num dim" }, `${plural(e.n, "game")} · `, h("span", { class: (e.pct = winPct(e.w, e.l)) === null ? "dim" : e.pct >= 50 ? "up" : "down" }, e.pct === null ? "—" : `${e.pct}%`)))))),
    accounts.length > 1 ? h("div", { class: "card" }, h("h3", {}, "Accounts"),
      h("div", { class: "qlist" }, ...accounts.map(([a, n]) => h("div", {}, h("span", {}, a), h("span", { class: "num dim" }, plural(n, "game")))))) : null,
    h("div", { class: "card" }, h("h3", {}, "Stealth mode"),
      h("div", { class: "chips", role: "tablist", "aria-label": "Stealth mode" }, ...[[false, "Off"], [true, "On"]].map(([on, label]) =>
        h("button", { class: on === stealth ? "on" : "", role: "tab", "aria-selected": String(on === stealth), type: "button", onclick: () => { if (on !== stealth) { setPref("stealth", on ? "1" : "0"); location.reload(); } } }, label))),
      h("p", { class: "dim note" }, "No pictures: champions, icons, ranks, items and clip thumbnails are left out (and not even downloaded), clips stay blank until you press play, icons turn grey and the tab is titled \"Stats\". Just on this device.")),
    h("div", { class: "card" }, h("h3", {}, "Theme"),
      h("div", { class: "chips", role: "tablist", "aria-label": "Theme" }, ...[["night", "Night Relay"], ["linen", "Linen & Ink"]].map(([k, label]) =>
        h("button", { class: k === theme ? "on" : "", role: "tab", "aria-selected": String(k === theme), type: "button", onclick: () => { if (k !== theme) { setPref("theme", k); location.reload(); } } }, label))),
      h("p", { class: "dim note" }, "Night Relay: black, hairlines and white text, colour only for results. Linen & Ink: warm paper and ink, light or dark with your phone. Just on this device.")),
    h("div", { class: "card" }, h("h3", {}, "Look"),
      h("div", { class: "chips", role: "tablist", "aria-label": "Look" }, ...[["classic", "Classic"], ["scoreboard", "Scoreboard"]].map(([k, label]) =>
        h("button", { class: k === look ? "on" : "", role: "tab", "aria-selected": String(k === look), type: "button", onclick: () => { if (k !== look) { setPref("look", k); location.reload(); } } }, label))),
      h("p", { class: "dim note" }, "Scoreboard: dense match rows tinted by result, your rank on top, and full scoreboards on each match.")),
    storageCard(index),
    passwordCard(),
    h("div", { class: "card" }, h("h3", {}, "Online history"),
      h("p", { class: "dim note" }, `${plural(index.length, "match", "matches")} online. Newest: ${newest ? `${newest.c || "a match"}, ${/^(today|yesterday)$/i.test(dayLabel(newest.started_at)) ? dayLabel(newest.started_at).toLowerCase() : dayLabel(newest.started_at)} at ${timeOfDay(newest.started_at)}` : "none"}. Riftclips on your PC uploads after each game; pull down on any page to refresh.`),
      h("div", { class: "actions" },
        h("button", { type: "button", onclick: () => refreshAll() }, icon("refresh"), "Refresh now"),
        h("button", { type: "button", class: "danger", onclick: signOut }, "Sign out"))));
}

/** What is stored online: matches, and the clips' web copies against the free 1 GB. */
function storageCard(index) {
  const card = h("div", { class: "card" }, h("h3", {}, "Storage"), h("div", { class: "dim" }, "Adding up …"));
  loadClips().then((clips) => {
    const QUOTA = 1024 ** 3;
    const used = clips.reduce((n, c) => n + (c.bytes || 0), 0);
    const size = (n) => (n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(1) + " GB" : Math.round(n / 1024 ** 2) + " MB");
    const fill = h("i", {});
    fill.style.width = Math.min(100, (100 * used) / QUOTA) + "%";
    const big = clips.slice().sort((a, b) => (b.bytes || 0) - (a.bytes || 0)).slice(0, 3);
    put(card,
      h("h3", {}, "Storage", h("span", { class: "r dim num" }, `${size(used)} of 1 GB`)),
      h("div", { class: "st-bar" + (used > QUOTA ? " over" : ""), role: "img", "aria-label": `${size(used)} of 1 GB used` }, fill),
      used > QUOTA ? h("p", { class: "st-warn" }, `Over the free 1 GB by ${size(used - QUOTA)}. Riftclips on your PC brings it back within its space limit (Settings › Online history) at the next upload.`) : null,
      h("div", { class: "qlist" },
        h("div", {}, h("span", {}, "Matches"), h("span", { class: "num dim" }, index.length.toLocaleString())),
        h("div", {}, h("span", {}, "Clips"), h("span", { class: "num dim" }, `${clips.length} · ${size(used)}`)),
        ...big.map((c) => h("div", {}, h("span", { class: "st-name" }, c.title || "Clip"), h("span", { class: "num dim" }, size(c.bytes || 0))))),
      h("p", { class: "dim note" }, "Matches take almost no space; the clips' 720p copies use the free 1 GB. To remove clips or everything online, use Storage in Riftclips on your PC."));
  }).catch(() => put(card, h("h3", {}, "Storage"), h("div", { class: "dim" }, "Couldn't load your clips.")));
  return card;
}

/** Riftclips on the PC signs in with email and password; this is where the password is set. */
function passwordCard() {
  const msg = h("p", { class: "note", role: "status" });
  const pw = h("input", { type: "password", autocomplete: "new-password", placeholder: "New password", "aria-label": "New password", minLength: 8 });
  const again = h("input", { type: "password", autocomplete: "new-password", placeholder: "Same again", "aria-label": "Repeat the new password" });
  const save = h("button", { type: "submit", class: "primary" }, "Set password");
  const say = (text, cls) => { msg.className = "note " + (cls || "dim"); msg.textContent = text; };
  say("Riftclips on your PC and the home-screen app sign in with your email and this password.");
  return h("div", { class: "card" }, h("h3", {}, "App password"), msg,
    h("form", { class: "pwform", onsubmit: async (e) => {
      e.preventDefault();
      if (pw.value.length < 8) return say("Use at least 8 characters.", "down");
      if (pw.value !== again.value) return say("The two passwords are different.", "down");
      save.disabled = true; save.textContent = "Saving …";
      const { error } = await sb.auth.updateUser({ password: pw.value });
      save.disabled = false; save.textContent = "Set password";
      if (error) return say(error.message, "down");
      pw.value = again.value = "";
      say(`Password set. In Riftclips on your PC: Settings › Online history, then sign in with ${sessionEmail} and this password.`, "up");
    } }, h("input", { type: "email", autocomplete: "username", value: sessionEmail, hidden: true, readOnly: true }), pw, again, save));
}

// ================================================================ one match

async function buildMatch(scr, id, selectedClip) {
  scr.body.classList.add("wide");
  if (!data.details.has(id)) put(scr.body, h("div", { class: "card sk-card tall", "aria-busy": "true", "aria-label": "Loading match" }));
  const d = await loadDetails(id);
  if (!d) {
    put(scr.body, h("div", { class: "card empty" }, h("h2", {}, "Match not found"), h("p", {}, "It may have been deleted in Riftclips.")));
    return;
  }
  const m = d.match, s = d.stats || {}, players = d.players || [], opgg = d.opgg || {};
  scr.title = m.champion || "Match";
  const me = players.find((p) => p.is_me);
  const win = m.result === "win", loss = m.result === "loss";
  const queue = m.queue || (m.game_mode === "ARAM" ? "ARAM" : m.game_mode === "OUTPLAYED" ? "Imported" : "");
  const tile = (value, label, cls) => h("div", { class: "tile" }, h("b", { class: "num " + (cls || "") }, value), h("span", {}, label));
  const k = s.kills ?? me?.kills ?? 0, de = s.deaths ?? me?.deaths ?? 0, a = s.assists ?? me?.assists ?? 0;
  const ext = (href, label) => h("a", { href, target: "_blank", rel: "noopener", "aria-label": `${label} on op.gg` }, label, h("span", { class: "dim" }, "op.gg"), icon("out"));

  const head = h("div", { class: "card" },
    h("div", { class: "mhead" },
      champ(m.champion, "lg"),
      h("div", {},
        h("h1", {}, m.champion || "Unknown champion"),
        h("div", { class: "mh-res" }, h("span", { class: "res " + (win ? "up" : loss ? "down" : "dim") }, win ? "Victory" : loss ? "Defeat" : "No result"),
          queue ? h("span", { class: "dim" }, " · " + queue) : null),
        h("div", { class: "meta num" }, [dateText(m.started_at), m.duration ? clock(m.duration) : ""].filter(Boolean).join(" · ")))),
    h("div", { class: "tiles" },
      h("div", { class: "tile" }, h("b", { class: "num" }, `${k} / `, h("span", { class: "down" }, String(de)), ` / ${a}`), h("span", {}, kdaText(k, de, a) + " KDA")),
      tile(s.cs_per_min != null ? s.cs_per_min.toFixed(1) : me?.cs ? String(me.cs) : "—", s.cs_per_min != null ? `CS / min · ${me?.cs ?? s.cs}` : "CS"),
      tile(s.kill_share != null ? Math.round(s.kill_share * 100) + "%" : "—", "Kill share"),
      tile(s.gold_final != null ? signedShort(s.gold_final) : "—", "Gold lead at end", s.gold_final != null ? side(s.gold_final) : "")),
    (opgg.allies || opgg.enemies) ? h("div", { class: "links" },
      opgg.allies ? ext(opgg.allies, "Your team") : null,
      opgg.enemies ? ext(opgg.enemies, "Enemy team") : null) : null);

  const clipsHere = (await loadClips().catch(() => [])).filter((c) => c.match_id === id);
  if (scoreboard()) {
    const tabsBox = h("div", {});
    const TABS_SB = [["overview", "Overview"], ["analysis", "Team analysis"], ["build", "Build"]];
    let tab = pref("matchTab", "overview");
    if (!TABS_SB.some(([k]) => k === tab)) tab = "overview";
    const drawTab = () => {
      const seg = h("div", { class: "chips sb-tabs", role: "tablist", "aria-label": "Match view" }, ...TABS_SB.map(([key, label]) =>
        h("button", { type: "button", role: "tab", class: key === tab ? "on" : "", "aria-selected": String(key === tab), onclick: () => { tab = key; setPref("matchTab", key); drawTab(); } }, label)));
      put(tabsBox, seg,
        tab === "overview" ? sbScoreboard(players, opgg.players || [], m)
          : tab === "analysis" ? [deathsOnline(d), sbAnalysis(players, m, s), goldCard(s, m)]
            : sbBuild(me));
    };
    drawTab();
    put(scr.body, sbMatchHead(m, s, me, players, opgg), timelineCard(d.events || [], clipsHere, m, selectedClip), tabsBox);
    return;
  }
  put(scr.body, head, timelineCard(d.events || [], clipsHere, m, selectedClip), deathsOnline(d), h("div", { class: "mw-below" }, teamsCard(players, opgg.players || []), goldCard(s, m)));
}

/** How each death happened, when Riftclips has read the game's timeline. */
function deathsOnline(d) {
  if (!window.RiftInsights || !RiftInsights.deathsCard) return null;
  return RiftInsights.deathsCard(d.deaths || null, { pending: "Appears once Riftclips on your PC has read this game's timeline from the League client and uploaded it." });
}

/** Win rate, average K/D/A and most played champions of the last 20 shown. */
function summary(list) {
  const recent = list.slice(0, 20);
  if (!recent.length) return null;
  let w = 0, l = 0, k = 0, d = 0, a = 0;
  const by = new Map();
  for (const m of recent) {
    w += m.r === "win"; l += m.r === "loss"; k += m.k || 0; d += m.d || 0; a += m.a || 0;
    if (!m.c) continue;
    const e = by.get(m.c) || { n: 0, w: 0, l: 0, k: 0, d: 0, a: 0 };
    e.n++; e.w += m.r === "win"; e.l += m.r === "loss"; e.k += m.k || 0; e.d += m.d || 0; e.a += m.a || 0;
    by.set(m.c, e);
  }
  const n = recent.length, decided = w + l;
  const pct = decided ? Math.round(100 * w / decided) : null;
  const r = 26, c = 2 * Math.PI * r;
  const ring = h("div", { class: "ring", role: "img", "aria-label": pct === null ? "No results" : `${pct}% win rate` });
  ring.innerHTML = `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="${r}" class="track"/>` +
    (decided ? `<circle cx="32" cy="32" r="${r}" class="loss"/><circle cx="32" cy="32" r="${r}" class="win" stroke-dasharray="${(w / decided * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 32 32)"/>` : "") + "</svg>";
  ring.append(h("b", { class: "num", "aria-hidden": "true" }, pct === null ? "–" : pct + "%"));
  const top = [...by].sort((x, y) => y[1].n - x[1].n).slice(0, 3);
  return h("div", { class: "card summary" },
    ring,
    h("div", { class: "s-row" },
      h("div", {}, h("div", { class: "s-l" }, `Last ${n}`),
        h("div", { class: "s-v num" }, h("span", { class: "up" }, w + "W"), " ", h("span", { class: "down" }, l + "L"))),
      h("div", {}, h("div", { class: "s-l" }, "Avg K / D / A"),
        h("div", { class: "s-v num" }, `${(k / n).toFixed(1)} / `, h("span", { class: "down" }, (d / n).toFixed(1)), ` / ${(a / n).toFixed(1)}`))),
    top.length ? h("div", { class: "top3" }, ...top.map(([name, e]) => h("div", { class: "t3" },
      champ(name, "xs"),
      h("b", {}, name),
      h("span", { class: "num" }, h("span", { class: e.w >= e.l ? "up" : "down" }, `${Math.round(100 * e.w / Math.max(1, e.w + e.l))}%`), ` · ${plural(e.n, "game")}`, h("span", { class: "t3-kda" }, ` · ${kdaText(e.k, e.d, e.a)} KDA`))))) : null);
}

function matchRow(m) {
  if (scoreboard()) return sbRow(m);
  const players = data.players.get(m.id) || [];
  const win = m.r === "win", loss = m.r === "loss";
  const me = players.find((p) => p.is_me);
  const teams = [...new Set(players.map((p) => p.team))];
  if (me) teams.sort((x, y) => (y === me.team) - (x === me.team));
  const team = (t) => h("div", {}, ...players.filter((p) => p.team === t).map((p) =>
    h("div", { class: p.is_me ? "me" : "" }, champ(p.champion), (p.riot_id || p.name || p.champion || "").split("#")[0])));
  const result = win ? "Victory" : loss ? "Defeat" : "";
  return h("a", { class: "mrow" + (win ? " win" : loss ? " loss" : ""), href: `#/m/${m.id}`,
    "aria-label": `${m.c || "Unknown champion"}, ${result || "no result"}, ${m.k ?? 0} kills ${m.d ?? 0} deaths ${m.a ?? 0} assists, ${queueKey(m)}, ${timeOfDay(m.started_at)}`,
    onclick: (e) => { e.preventDefault(); go(`#/m/${m.id}`); } },
    champ(m.c, "md"),
    h("div", { class: "who" },
      h("div", { class: "l1" }, h("b", {}, m.c || "Unknown"), result ? h("span", { class: "res " + (win ? "up" : "down") }, result) : null),
      h("div", { class: "meta num" }, [shortQueue(queueKey(m)), timeOfDay(m.started_at), m.dur ? minutes(m.dur) : ""].filter(Boolean).join(" · "))),
    h("div", { class: "kda num" },
      h("b", {}, `${m.k ?? 0} / `, h("span", { class: "down" }, String(m.d ?? 0)), ` / ${m.a ?? 0}`),
      h("div", {}, kdaText(m.k || 0, m.d || 0, m.a || 0) + " KDA")),
    h("div", { class: "teams", "aria-hidden": "true" }, ...(teams.length === 2 ? teams.map(team) : [])));
}

// ================================================================ the scoreboard look

const MULTI_NAMES = { 2: "Double Kill", 3: "Triple Kill", 4: "Quadra Kill", 5: "Penta Kill" };
const APEX = ["MASTER", "GRANDMASTER", "CHALLENGER"];
const shortRank = (p) => { const t = (p.rank_tier || "").toUpperCase(); return TIERS.includes(t) ? t[0] + (APEX.includes(t) ? "" : ({ I: 1, II: 2, III: 3, IV: 4 })[p.rank_division] || "") : ""; };
const shortNum = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n || 0));

/** My row in a match's players, and the numbers worked out from it. */
function myNumbers(m, players) {
  const me = players.find((p) => p.is_me);
  if (!me) return null;
  const teamKills = players.filter((p) => p.team === me.team).reduce((n, p) => n + (p.kills || 0), 0);
  const mins = (m.dur ?? m.duration ?? 0) / 60;
  return {
    me,
    kp: teamKills ? Math.round(100 * ((me.kills || 0) + (me.assists || 0)) / teamKills) : null,
    csm: mins > 1 && me.cs ? (me.cs / mins).toFixed(1) : null,
  };
}

/** Champion portrait with the level reached on its corner. */
function champLevel(name, level, cls) {
  return h("span", { class: "sb-pic" }, champ(name, cls), level ? h("b", { class: "sb-lvl num" }, String(level)) : null);
}
/** Summoner spells and runes (keystone, secondary tree) as a 2×2 block. */
function loadout(b, cls) {
  if (!b) return null;
  return h("span", { class: "sb-load" + (cls ? " " + cls : "") }, gi("spell", b.spells?.[0]), gi("rune", b.keystone, "key"), gi("spell", b.spells?.[1]), gi("rune", b.secondary, "tree"));
}
/** Six items and the trinket. */
function itemsRow(b, cls) {
  if (!b) return null;
  const it = b.items || [];
  return h("span", { class: "sb-items" + (cls ? " " + cls : "") }, ...[0, 1, 2, 3, 4, 5].map((i) => gi("item", it[i])), gi("item", it[6], "trinket"));
}

/** A match as one dense row: result strip, champion with spells and runes,
 *  K/D/A, numbers, items, both teams. The arrow opens the scoreboard in place. */
function sbRow(m) {
  const players = data.players.get(m.id) || [];
  const win = m.r === "win", loss = m.r === "loss";
  const res = win ? "Victory" : loss ? "Defeat" : "Remake";
  const n = myNumbers(m, players);
  const b = n?.me?.build || null;
  const k = m.k ?? 0, d = m.d ?? 0, a = m.a ?? 0;
  const multi = MULTI_NAMES[Math.min(5, b?.multikill || 0)];
  const kda = h("div", { class: "sb-kda" },
    h("b", { class: "num" }, `${k} / `, h("span", { class: "sb-d" }, String(d)), ` / ${a}`),
    h("span", { class: "num" }, `${kdaText(k, d, a)}:1 KDA`),
    multi ? h("em", { class: "sb-multi" }, multi) : null);
  const stats = h("div", { class: "sb-stats num" },
    n?.kp != null ? h("span", { class: "sb-kpv" }, `P/Kill ${n.kp}%`) : null,
    n?.me?.cs ? h("span", {}, `CS ${n.me.cs}${n.csm ? ` (${n.csm})` : ""}`) : null,
    b?.damage ? h("span", {}, `${shortNum(b.damage)} dmg`) : null,
    n && shortRank(n.me) ? h("span", { class: "sb-tier" }, tierName(n.me.rank_tier) + (APEX.includes(n.me.rank_tier) ? "" : " " + (n.me.rank_division || ""))) : null);
  const me = players.find((p) => p.is_me);
  const sides = [...new Set(players.map((p) => p.team))];
  if (me) sides.sort((x, y) => (y === me.team) - (x === me.team));
  const teams = sides.length === 2 ? h("div", { class: "sb-teams", "aria-hidden": "true" }, ...sides.map((t) => h("div", {},
    ...players.filter((p) => p.team === t).map((p) => h("div", { class: p.is_me ? "me" : "" }, champ(p.champion), h("span", {}, (p.riot_id || p.name || p.champion || "").split("#")[0])))))) : null;
  const link = h("a", { class: "sb-row" + (b ? " has-build" : ""), href: `#/m/${m.id}`,
    "aria-label": `${res}, ${m.c || "Unknown champion"}, ${k} kills ${d} deaths ${a} assists, ${queueKey(m)}, ${ago(m.started_at)}`,
    onclick: (e) => { e.preventDefault(); go(`#/m/${m.id}`); } },
    h("div", { class: "sb-meta" },
      h("b", { class: "sb-q" }, shortQueue(queueKey(m))),
      h("span", { class: "sb-ago" }, shortAgo(m.started_at)),
      h("i", { class: "sb-rule" }),
      h("b", { class: "sb-res" }, res),
      h("span", { class: "sb-dur num" }, m.dur ? durText(m.dur) : "")),
    h("div", { class: "sb-champ" }, champLevel(m.c, b?.level, "sbc"), loadout(b)),
    kda, stats, itemsRow(b), teams);
  const panel = h("div", { class: "sb-panel", hidden: true });
  const chev = h("button", { class: "sb-chev", type: "button", "aria-expanded": "false", "aria-label": `Show the scoreboard: ${m.c || "match"}` }, icon("chev"));
  chev.addEventListener("click", async () => {
    const open = chev.getAttribute("aria-expanded") !== "true";
    chev.setAttribute("aria-expanded", String(open));
    item.classList.toggle("open", open);
    panel.hidden = !open;
    if (open && !panel.firstChild) {
      put(panel, h("div", { class: "dim sb-wait" }, "Loading the scoreboard…"));
      const det = await loadDetails(m.id).catch(() => null);
      put(panel, det ? [sbScoreboard(det.players || [], det.opgg?.players || [], det.match), h("a", { class: "sb-more", href: `#/m/${m.id}`, onclick: (e) => { e.preventDefault(); go(`#/m/${m.id}`); } }, "Open the match: timeline, team analysis and build", icon("chev"))]
        : h("div", { class: "dim sb-wait" }, "Couldn't load this match."));
    }
  });
  const item = h("div", { class: "sb-item " + (win ? "win" : loss ? "loss" : "remake") }, link, chev, panel);
  return item;
}

/** The header: my profile icon, Riot ID and solo rank from my newest ranked game. */
function sbProfile(index) {
  const card = h("div", { class: "sb-profile" });
  const fill = () => {
    let me = null, ranked = null;
    for (const m of index.slice(0, 40)) {
      const p = (data.players.get(m.id) || []).find((x) => x.is_me);
      if (!p) continue;
      me = me || p;
      if (!ranked && TIERS.includes((p.rank_tier || "").toUpperCase())) ranked = p;
      if (me && ranked) break;
    }
    const iconP = index.slice(0, 40).map((m) => (data.players.get(m.id) || []).find((x) => x.is_me && x.profile_icon > 0)).find(Boolean);
    const acct = (me?.riot_id || index[0]?.acct || "").split("#");
    const games = ranked ? ranked.wins + ranked.losses : 0;
    const pct = ranked && ranked.losses > 0 ? winPct(ranked.wins, ranked.losses) : null;
    const big = h("span", { class: "sb-emblem" });
    if (ranked) setPicture(big, `https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-static-assets/global/default/images/ranked-emblem/emblem-${ranked.rank_tier.toLowerCase()}.png`);
    put(card,
      h("div", { class: "sb-id" },
        h("div", { class: "sb-face" }, profileIcon(iconP?.profile_icon || 0)),
        h("div", {},
          h("h2", {}, acct[0] || "Your games", acct[1] ? h("span", { class: "sb-tag" }, " #" + acct[1]) : null),
          h("div", { class: "dim sb-upd" }, index[0] ? `Last game ${ago(index[0].started_at)}` : ""))),
      h("div", { class: "sb-rank" },
        h("div", { class: "sb-rank-h" }, "Ranked Solo/Duo"),
        ranked ? h("div", { class: "sb-rank-b" }, big,
          h("div", {},
            h("b", {}, tierName(ranked.rank_tier) + (APEX.includes(ranked.rank_tier.toUpperCase()) ? "" : " " + (ranked.rank_division || ""))),
            h("div", { class: "num" }, `${ranked.rank_lp} LP`)),
          h("div", { class: "sb-wl num" },
            h("div", {}, games ? `${ranked.wins}W ${ranked.losses}L` : ""),
            pct !== null ? h("div", { class: "dim" }, `Win rate ${pct}%`) : null))
          : h("div", { class: "dim sb-unranked" }, "Unranked")));
  };
  fill();
  loadPlayers(index.slice(0, 40).map((m) => m.id)).then(fill).catch(() => {});
  return card;
}

const ROLE_ORDER = [["TOP", "Top"], ["JUNGLE", "Jg"], ["MIDDLE", "Mid"], ["BOTTOM", "Bot"], ["UTILITY", "Sup"]];
const roleKey = (pos) => ({ MID: "MIDDLE", ADC: "BOTTOM", SUPPORT: "UTILITY" })[pos] || pos;

/** The last 20 games: record ring, average K/D/A and kill share, top champions, roles. */
function sbSummary(list) {
  const recent = list.slice(0, 20);
  if (!recent.length) return null;
  const card = h("div", { class: "sb-sum" });
  const fill = () => {
    let w = 0, l = 0, k = 0, d = 0, a = 0, kpSum = 0, kpN = 0;
    const by = new Map(), roles = new Map();
    for (const m of recent) {
      w += m.r === "win"; l += m.r === "loss"; k += m.k || 0; d += m.d || 0; a += m.a || 0;
      const n = myNumbers(m, data.players.get(m.id) || []);
      if (n?.kp != null) { kpSum += n.kp; kpN++; }
      const role = roleKey(n?.me?.position || "");
      if (role) roles.set(role, (roles.get(role) || 0) + 1);
      if (!m.c) continue;
      const e = by.get(m.c) || { n: 0, w: 0, l: 0, k: 0, d: 0, a: 0 };
      e.n++; e.w += m.r === "win"; e.l += m.r === "loss"; e.k += m.k || 0; e.d += m.d || 0; e.a += m.a || 0;
      by.set(m.c, e);
    }
    const n = recent.length, decided = w + l, pct = decided ? Math.round(100 * w / decided) : null;
    const r = 30, c = 2 * Math.PI * r;
    const ring = h("div", { class: "sb-ring", role: "img", "aria-label": pct === null ? "No results" : `${pct}% win rate` });
    ring.innerHTML = `<svg viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="${r}" class="l"/>` +
      (decided ? `<circle cx="36" cy="36" r="${r}" class="w" stroke-dasharray="${(w / decided * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 36 36)"/>` : "") + "</svg>";
    ring.append(h("b", { class: "num", "aria-hidden": "true" }, pct === null ? "–" : pct + "%"));
    const top = [...by].sort((x, y) => y[1].n - x[1].n).slice(0, 3);
    const roleTotal = [...roles.values()].reduce((x, y) => x + y, 0);
    const roleBox = roleTotal ? h("div", { class: "sb-roles", role: "img", "aria-label": "Roles played: " + ROLE_ORDER.map(([key, label]) => `${label} ${roles.get(key) || 0}`).join(", ") },
      ...ROLE_ORDER.map(([key, label]) => h("div", {}, h("span", { class: "sb-role-bar" }, h("i", { style: `height:${Math.round(100 * (roles.get(key) || 0) / roleTotal)}%` })), h("span", { class: "sb-role-l" }, label)))) : null;
    put(card,
      h("div", { class: "sb-sum-h num" }, `Recent ${n} games`, h("span", {}, `${w}W ${l}L`)),
      h("div", { class: "sb-sum-b" },
        ring,
        h("div", { class: "sb-avg" },
          h("div", { class: "num" }, `${(k / n).toFixed(1)} / `, h("span", { class: "sb-d" }, (d / n).toFixed(1)), ` / ${(a / n).toFixed(1)}`),
          h("b", { class: "num" }, `${kdaText(k, d, a)}:1`),
          kpN ? h("div", { class: "sb-kp num" }, `P/Kill ${Math.round(kpSum / kpN)}%`) : null),
        roleBox,
        h("div", { class: "sb-top" }, ...top.map(([name, e]) => h("div", {},
          champ(name, "xs"),
          h("span", { class: "sb-top-n" }, h("b", {}, name), h("span", { class: "num dim" }, `${kdaText(e.k, e.d, e.a)} KDA`)),
          h("span", { class: "num sb-top-r" }, h("b", { class: e.w >= e.l ? "sb-good" : "sb-bad" }, `${Math.round(100 * e.w / Math.max(1, e.w + e.l))}%`), h("span", { class: "dim" }, `${e.w}W ${e.l}L`)))))));
  };
  fill();
  loadPlayers(recent.map((m) => m.id)).then(fill).catch(() => {});
  return card;
}

/** A match page's header in the scoreboard look: result, my champion with
 *  spells, runes and items, K/D/A and the numbers. */
function sbMatchHead(m, s, me, players, opgg) {
  const win = m.result === "win", loss = m.result === "loss";
  const queue = m.queue || (m.game_mode === "ARAM" ? "ARAM" : m.game_mode === "OUTPLAYED" ? "Imported" : "");
  const k = s.kills ?? me?.kills ?? 0, d = s.deaths ?? me?.deaths ?? 0, a = s.assists ?? me?.assists ?? 0;
  const n = myNumbers(m, players);
  const b = me?.build || null;
  const multi = MULTI_NAMES[Math.min(5, b?.multikill || 0)];
  const ext = (href, label) => h("a", { href, target: "_blank", rel: "noopener", "aria-label": `${label} on op.gg` }, label, h("span", { class: "dim" }, "op.gg"), icon("out"));
  return h("div", { class: "sb-mhead " + (win ? "win" : loss ? "loss" : "remake") },
    h("div", { class: "sb-mh-top" },
      h("b", { class: "sb-res" }, win ? "Victory" : loss ? "Defeat" : "Remake"),
      h("span", {}, queue),
      h("span", { class: "dim num" }, `${durText(m.duration)} · ${dateText(m.started_at)}`)),
    h("div", { class: "sb-mh-main" },
      h("div", { class: "sb-champ" }, champLevel(m.champion, b?.level, "sbc lg"), loadout(b, "lg")),
      h("div", { class: "sb-kda" },
        h("b", { class: "num" }, `${k} / `, h("span", { class: "sb-d" }, String(d)), ` / ${a}`),
        h("span", { class: "num" }, `${kdaText(k, d, a)}:1 KDA`),
        multi ? h("em", { class: "sb-multi" }, multi) : null),
      h("div", { class: "sb-stats num" },
        n?.kp != null ? h("span", { class: "sb-kpv" }, `P/Kill ${n.kp}%`) : null,
        me?.cs ? h("span", {}, `CS ${me.cs}${n?.csm ? ` (${n.csm})` : ""}`) : null,
        b?.damage ? h("span", {}, `Damage ${b.damage.toLocaleString()}`) : null,
        s.gold_final != null ? h("span", { class: s.gold_final >= 0 ? "sb-good" : "sb-bad" }, `Gold lead ${signedShort(s.gold_final)}`) : null),
      itemsRow(b, "lg")),
    (opgg.allies || opgg.enemies) ? h("div", { class: "links" },
      opgg.allies ? ext(opgg.allies, "Your team") : null,
      opgg.enemies ? ext(opgg.enemies, "Enemy team") : null) : null);
}

/** Both teams as tables: champion with spells and runes, player and rank,
 *  K/D/A with kill share, damage to champions, CS, items. */
function sbScoreboard(players, links, m) {
  if (!players.length) return h("div", { class: "card" }, h("h3", {}, "Players"), h("div", { class: "dim" }, "No player information for this match (imported from Outplayed)."));
  const me = players.find((p) => p.is_me);
  const sides = [...new Set(players.map((p) => p.team))];
  if (me) sides.sort((x, y) => (y === me.team) - (x === me.team));
  const mins = (m.duration || 0) / 60;
  const anyIcon = players.some((p) => p.profile_icon > 0);
  const anyBuild = players.some((p) => p.build);
  const maxDmg = Math.max(1, ...players.map((p) => p.build?.damage || 0));
  const table = (t) => {
    const mine = me && t === me.team;
    const result = !me || !m.result || m.result === "remake" ? "" : (mine === (m.result === "win")) ? "Victory" : "Defeat";
    const list = players.filter((p) => p.team === t);
    const kills = list.reduce((n, p) => n + (p.kills || 0), 0);
    const gold = list.reduce((n, p) => n + (p.build?.gold || 0), 0);
    const cls = result === "Victory" ? "win" : result === "Defeat" ? "loss" : "";
    return h("div", { class: "sb-team " + cls + (anyBuild ? " built" : "") },
      h("div", { class: "sb-th" },
        h("span", { class: "sb-th-t" }, h("b", {}, result || "Team"), ` (${t === "ORDER" ? "Blue" : t === "CHAOS" ? "Red" : t} Team)`,
          h("span", { class: "sb-th-sum num" }, `${kills} kills${gold ? ` · ${shortNum(gold)} gold` : ""}`)),
        h("span", { class: "num" }, "KDA"), anyBuild ? h("span", { class: "num" }, "Damage") : null, h("span", { class: "num" }, "CS"), anyBuild ? h("span", { class: "sb-th-items" }, "Items") : null),
      ...list.map((p) => {
        const link = links[players.indexOf(p)];
        const name = (p.riot_id || p.name || "").split("#")[0] || p.champion;
        const kp = kills ? Math.round(100 * ((p.kills || 0) + (p.assists || 0)) / kills) : null;
        const b = p.build;
        const rank = shortRank(p);
        const who = h("span", { class: "sb-who" }, champLevel(p.champion, b?.level, "sm"), loadout(b, "sm"),
          h("span", { class: "sb-nm" },
            h("span", { class: "sb-nm-1" }, anyIcon ? profileIcon(p.profile_icon || 0) : null, link
              ? h("a", { href: link, target: "_blank", rel: "noopener", title: `${p.riot_id || name} on op.gg` }, name)
              : h("b", {}, name)),
            h("span", { class: "sb-nm-2 dim" + (rank ? " ranked" : "") }, h("span", { class: "sb-pos" }, POSITIONS[p.position] || p.champion), rank ? [h("span", { class: "sb-pos" }, " · "), emblem(p.rank_tier), rank] : null)));
        return h("div", { class: "sb-tr" + (p.is_me ? " me" : "") },
          who,
          h("span", { class: "sb-c sb-kdac num" }, h("b", {}, `${p.kills}/`, h("span", { class: "sb-d" }, String(p.deaths)), `/${p.assists}`), h("span", { class: "dim" }, `${kdaText(p.kills, p.deaths, p.assists)}${kp !== null ? ` · ${kp}%` : ""}`)),
          anyBuild ? h("span", { class: "sb-c sb-dmg num" }, h("span", {}, (b?.damage || 0).toLocaleString()), h("span", { class: "sb-bar" }, h("i", { style: `width:${Math.round(100 * (b?.damage || 0) / maxDmg)}%` }))) : null,
          h("span", { class: "sb-c sb-cs num" }, h("b", {}, String(p.cs)), mins > 1 ? h("span", { class: "dim" }, `${(p.cs / mins).toFixed(1)}/m`) : null),
          anyBuild ? itemsRow(b) : null);
      }));
  };
  return h("div", { class: "sb-board" }, ...sides.map(table));
}

/** Team analysis: each team's share of kills, gold, damage, damage taken,
 *  wards and CS, then every player for the chosen number. */
function sbAnalysis(players, m, s) {
  const me = players.find((p) => p.is_me);
  const sides = [...new Set(players.map((p) => p.team))];
  if (me) sides.sort((x, y) => (y === me.team) - (x === me.team));
  const box = h("div", { class: "sb-ana" });
  if (sides.length !== 2) return h("div", { class: "card dim" }, "Team analysis needs both teams.");
  const hasBuild = players.some((p) => p.build);
  const STATS = [
    ["kills", "Kills", (p) => p.kills || 0],
    ["gold", "Gold earned", (p) => p.build?.gold || 0, true],
    ["damage", "Damage to champions", (p) => p.build?.damage || 0, true],
    ["taken", "Damage taken", (p) => p.build?.taken || 0, true],
    ["wards", "Wards placed", (p) => p.build?.wards || 0, true],
    ["cs", "CS", (p) => p.cs || 0],
  ].filter((x) => !x[3] || hasBuild);
  let pick = STATS.find((x) => x[0] === pref("anaStat", "damage")) || STATS[0];
  const label = (t) => (me ? (t === me.team ? "Your team" : "Enemy team") : t === "ORDER" ? "Blue" : "Red");
  const draw = () => {
    const rows = STATS.map(([key, name, f]) => {
      const [x, y] = sides.map((t) => players.filter((p) => p.team === t).reduce((n, p) => n + f(p), 0));
      const share = x + y ? (100 * x) / (x + y) : 50;
      return h("button", { type: "button", class: "sb-split" + (key === pick[0] ? " on" : ""), "aria-pressed": String(key === pick[0]), onclick: () => { pick = STATS.find((z) => z[0] === key); setPref("anaStat", key); draw(); } },
        h("span", { class: "sb-split-h" }, h("b", { class: "num sb-us" }, x.toLocaleString()), h("span", {}, name), h("b", { class: "num sb-them" }, y.toLocaleString())),
        h("span", { class: "sb-split-bar" }, h("i", { class: "us", style: `width:${share}%` }), h("i", { class: "them", style: `width:${100 - share}%` })));
    });
    const f = pick[2];
    const peak = Math.max(1, ...players.map(f));
    const list = sides.flatMap((t) => players.filter((p) => p.team === t)).map((p) => h("div", { class: "sb-pb" + (p.is_me ? " me" : "") },
      champ(p.champion, "xs"),
      h("span", { class: "sb-pb-n" }, (p.riot_id || p.name || p.champion || "").split("#")[0]),
      h("span", { class: "sb-pb-bar " + (me && p.team === me.team ? "us" : "them") }, h("i", { style: `width:${Math.round(100 * f(p) / peak)}%` })),
      h("b", { class: "num" }, f(p).toLocaleString())));
    put(box,
      h("div", { class: "card" }, h("h3", {}, "Team comparison", h("span", { class: "r dim sb-legend" }, h("i", { class: "us" }), label(sides[0]), h("i", { class: "them" }), label(sides[1]))), ...rows,
        hasBuild ? null : h("p", { class: "dim note" }, "Gold, damage and wards appear once Riftclips has read this game from the League client's match history.")),
      h("div", { class: "card" }, h("h3", {}, pick[1], h("span", { class: "r dim" }, "per player")), h("div", { class: "sb-pbs" }, ...list)));
  };
  draw();
  return box;
}

/** Build: my rune page, summoner spells and final items, with names. */
function sbBuild(me) {
  const b = me?.build;
  if (!b) return h("div", { class: "card dim" }, "Items and runes appear once Riftclips has read this game from the League client's match history (it does so by itself when the client is open).");
  const perks = b.perks || [];
  const rune = (id, cls) => h("div", { class: "sb-rune " + (cls || "") }, gi("rune", id), giText("rune", id));
  const it = b.items || [];
  return h("div", { class: "sb-buildv" },
    h("div", { class: "card" }, h("h3", {}, "Runes"),
      h("div", { class: "sb-runes" },
        h("div", {}, h("div", { class: "sb-tree" }, gi("rune", b.primary), giText("rune", b.primary)), rune(perks[0], "key"), rune(perks[1]), rune(perks[2]), rune(perks[3])),
        h("div", {}, h("div", { class: "sb-tree" }, gi("rune", b.secondary), giText("rune", b.secondary)), rune(perks[4]), rune(perks[5])))),
    h("div", { class: "card" }, h("h3", {}, "Summoner spells"),
      h("div", { class: "sb-named" }, ...(b.spells || []).map((id) => h("div", {}, gi("spell", id), giText("spell", id))))),
    h("div", { class: "card" }, h("h3", {}, "Items", h("span", { class: "r dim num" }, `${(b.gold || 0).toLocaleString()} gold earned`)),
      h("div", { class: "sb-named" }, ...it.map((id, i) => id ? h("div", {}, gi("item", id, i === 6 ? "trinket" : ""), giText("item", id)) : null))));
}

function teamsCard(players, links) {
  if (!players.length) return h("div", { class: "card" }, h("h3", {}, "Players"), h("div", { class: "dim" }, "No player information for this match (imported from Outplayed)."));
  const me = players.find((p) => p.is_me);
  const sides = [...new Set(players.map((p) => p.team))];
  if (me) sides.sort((x, y) => (y === me.team) - (x === me.team));
  const teamKills = (t) => players.filter((p) => p.team === t).reduce((n, p) => n + p.kills, 0);
  // Profile icons are saved for games played since they were added.
  const anyIcon = players.some((p) => p.profile_icon > 0);
  const row = (p) => {
    const link = links[players.indexOf(p)];
    const name = (p.riot_id || p.name || "").split("#")[0] || p.champion;
    const games = p.wins + p.losses;
    const wr = p.losses > 0 && games ? Math.round(100 * p.wins / games) : null;
    const body = [
      champ(p.champion, "sm"),
      h("div", { class: "info" },
        h("div", { class: "nm" }, anyIcon ? profileIcon(p.profile_icon || 0) : null, name),
        h("div", { class: "sub" }, POSITIONS[p.position] ? POSITIONS[p.position] + " · " : "", emblem(p.rank_tier), rankText(p), wr !== null ? ` · ${wr}%` : "")),
      h("div", { class: "sc num" }, `${p.kills} / ${p.deaths} / ${p.assists}`, h("div", {}, `${p.cs} CS`)),
    ];
    const title = [p.riot_id, p.champion, wr !== null ? `${wr}% win rate over ${games} ranked games` : ""].filter(Boolean).join(" · ");
    return link
      ? h("a", { class: "prow" + (p.is_me ? " me" : ""), href: link, target: "_blank", rel: "noopener", title: title + " · open on op.gg" }, ...body)
      : h("div", { class: "prow" + (p.is_me ? " me" : ""), title }, ...body);
  };
  return h("div", { class: "card" }, h("h3", {}, "Players", h("span", { class: "r dim" }, "Tap a player for op.gg")),
    h("div", { class: "teams-grid" }, ...sides.map((t, i) => h("div", { class: "team" },
      h("h4", {}, (me ? (i === 0 ? "Your team" : "Enemy team") : `Team ${i + 1}`), h("span", { class: "num" }, `${teamKills(t)} kills`)),
      ...players.filter((p) => p.team === t).map(row)))));
}

function goldCard(s, m) {
  const g = s.gold || [];
  const readout = h("span", { class: "r num " + side(s.gold_final) });
  const rest = () => { readout.className = "r num " + side(s.gold_final); readout.textContent = `peak ${signedShort(s.gold_peak)} · end ${signedShort(s.gold_final)}`; };
  const head = h("h3", {}, "Gold lead", g.length > 1 ? readout : null);
  if (g.length < 2) return h("div", { class: "card" }, head, h("div", { class: "dim" }, "Not recorded for this match."));
  rest();
  const W = 400, H = 112;
  const len = m.duration || g[g.length - 1].t || 1;
  const lo = Math.min(0, ...g.map((p) => p.diff)), hi = Math.max(0, ...g.map((p) => p.diff));
  const pad = (hi - lo) * 0.12 || 500;
  const Y = (v) => H - ((v - (lo - pad)) / ((hi + pad) - (lo - pad))) * H;
  const X = (t) => clamp(t / len, 0, 1) * W;
  const zero = Y(0);
  const line = g.map((p) => `${X(p.t).toFixed(1)},${Y(p.diff).toFixed(1)}`).join(" ");
  const area = `${X(g[0].t).toFixed(1)},${zero.toFixed(1)} ${line} ${X(g[g.length - 1].t).toFixed(1)},${zero.toFixed(1)}`;
  const box = h("div", { class: "chartbox", role: "img", "aria-label": `Gold lead over the game: peak ${signed(s.gold_peak)}, end ${signed(s.gold_final)}` });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="chart" aria-hidden="true">
    <defs><clipPath id="ab"><rect x="0" y="0" width="${W}" height="${zero}"/></clipPath><clipPath id="be"><rect x="0" y="${zero}" width="${W}" height="${H}"/></clipPath>
    <linearGradient id="gp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--up)" stop-opacity=".4"/><stop offset="1" style="stop-color:var(--up)" stop-opacity="0"/></linearGradient>
    <linearGradient id="gn" x1="0" y1="1" x2="0" y2="0"><stop offset="0" style="stop-color:var(--down)" stop-opacity=".4"/><stop offset="1" style="stop-color:var(--down)" stop-opacity="0"/></linearGradient></defs>
    <line x1="0" x2="${W}" y1="${zero}" y2="${zero}" stroke="rgba(255,255,255,.25)" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
    <polygon points="${area}" fill="url(#gp)" clip-path="url(#ab)"/><polygon points="${area}" fill="url(#gn)" clip-path="url(#be)"/>
    <polyline points="${line}" fill="none" style="stroke:var(--up)" stroke-width="2" clip-path="url(#ab)" vector-effect="non-scaling-stroke"/>
    <polyline points="${line}" fill="none" style="stroke:var(--down)" stroke-width="2" clip-path="url(#be)" vector-effect="non-scaling-stroke"/>
    <line class="cursor" x1="0" x2="0" y1="0" y2="${H}" vector-effect="non-scaling-stroke" visibility="hidden"/></svg>`;
  // Drag across the chart (finger or mouse) to read the lead at any minute.
  const cursor = box.querySelector(".cursor");
  const at = (e) => {
    const r = box.getBoundingClientRect();
    const t = clamp((e.clientX - r.left) / r.width, 0, 1) * len;
    let best = g[0];
    for (const p of g) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    cursor.setAttribute("x1", X(best.t)); cursor.setAttribute("x2", X(best.t)); cursor.setAttribute("visibility", "visible");
    readout.className = "r num " + side(best.diff);
    readout.textContent = `${clock(best.t)} · ${signed(best.diff)}`;
  };
  const end = () => { cursor.setAttribute("visibility", "hidden"); rest(); };
  box.addEventListener("pointerdown", (e) => { box.setPointerCapture(e.pointerId); at(e); });
  box.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" || box.hasPointerCapture(e.pointerId)) at(e); });
  box.addEventListener("pointerup", end);
  box.addEventListener("pointercancel", end);
  box.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") end(); });
  const q = (f) => clock(len * f);
  return h("div", { class: "card" }, head, box, h("div", { class: "axis num" }, h("span", {}, "00:00"), h("span", {}, q(1 / 3)), h("span", {}, q(2 / 3)), h("span", {}, clock(len))));
}

const OBJECTIVES = new Set(["dragon", "baron", "herald", "voidgrubs", "atakhan", "turret", "inhibitor"]);
let timelineAll = pref("timelineAll", "0") === "1";

const EV_PATHS = {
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
};
/** Which icon a moment gets, as on the desktop timeline. */
function evIconName(e) {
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
/** Its colour, as on the desktop timeline. */
function evClass(e) {
  if (e.type === "manual") return "k-mark";
  const mine = ["killer", "assist", "team"].includes(e.involvement);
  if (OBJECTIVES.has(e.type)) return mine ? "k-obj" : "k-enemy";
  if (e.involvement === "killer") return "k-kill";
  if (e.involvement === "victim") return "k-death";
  if (e.involvement === "assist") return "k-assist";
  return e.type === "ace" ? "k-enemy" : "k-other";
}
function evBadge(e, big) {
  const el = h("span", { class: `ev-badge ${evClass(e)}${big ? " big" : ""}` });
  el.innerHTML = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${EV_PATHS[evIconName(e)]}"/></svg>`;
  return el;
}

const MULTI_COUNT = { "Double kill": 2, "Triple kill": 3, "Quadra kill": 4, "Penta kill": 5 };

/**
 * Multikills with the kills they are made of: a multikill event takes the
 * killer's latest kills up to it; a triple replaces the double it grew from.
 * Returns the groups and every event they stand in for.
 */
function multikillGroups(events) {
  const groups = [];
  const kills = events.filter((e) => e.type === "champion_kill");
  for (const m of events.filter((e) => e.type === "multikill").sort((a, b) => a.rec_time - b.rec_time)) {
    const [word, killer] = (m.detail || "").split(" by ");
    const n = MULTI_COUNT[word];
    if (!n || !killer) continue;
    const mine = kills.filter((k) => (k.detail || "").startsWith(killer + " killed ") && k.rec_time <= m.rec_time + 1 && k.rec_time >= m.rec_time - 40)
      .sort((a, b) => a.rec_time - b.rec_time).slice(-n);
    if (mine.length < 2) continue;
    const grewFrom = groups.findIndex((g) => g.kills.some((k) => mine.includes(k)));
    if (grewFrom >= 0) groups.splice(grewFrom, 1);
    groups.push({ multi: m, kills: mine });
  }
  return { groups, merged: new Set(groups.flatMap((g) => [...g.kills, g.multi])) };
}

/**
 * The match as in the desktop app: a player on top, the timeline under it
 * (the moments as badges above a thin track, online clips as bands, a star
 * under favorites, moments outside the online clips faded), and the list of
 * moments beside it on wide screens or folded under it on phones.
 *
 * Tapping a moment loads the clip it is in into the player, showing its
 * thumbnail and a play button: the video is fetched only once play is
 * pressed. After that, other moments play straight away.
 */
function timelineCard(events, clips, m, selectedClip) {
  const kind = (e) => {
    if (e.type === "champion_kill") return { killer: "kill", victim: "death", assist: "assist" }[e.involvement] || "other";
    if (OBJECTIVES.has(e.type)) return e.involvement === "enemy" ? "theirs" : "ours";
    if (e.type === "multikill" || e.type === "first_blood" || e.type === "ace") return e.involvement === "killer" ? "kill" : "other";
    if (e.type === "manual") return "mark";
    return null;
  };
  const lastT = Math.max(0, ...events.map((e) => e.rec_time || 0), ...clips.map((c) => c.end || 0));
  const len = Math.max(m.duration || 0, lastT) || 1;
  const pct = (t) => clamp(t / len, 0, 1) * 100 + "%";
  const clipAt = (t) => clips.find((c) => t >= c.start - 0.5 && t <= c.end + 0.5) || null;
  // The game clock for a recording time, from the nearest event (they carry both).
  const gameClock = (t) => {
    let best = null;
    for (const e of events) if (e.game_time != null && (!best || Math.abs(e.rec_time - t) < Math.abs(best.rec_time - t))) best = e;
    return clock(best ? Math.max(0, t - best.rec_time + best.game_time) : t);
  };

  // ---- the player
  const stage = h("div", { class: "pl-stage" });
  const cap = h("div", { class: "pl-cap" });
  const player = clips.length ? h("div", { class: "pl" }, stage, cap) : null;
  let cur = null, video = null, started = false, bandEls = new Map(), playhead = null;
  const markBands = () => { for (const [id, el] of bandEls) el.classList.toggle("active", !!cur && cur.c.id === id); };
  const movePlayhead = () => {
    if (!playhead) return;
    if (!video || !cur) { playhead.hidden = true; return; }
    playhead.hidden = false;
    playhead.style.left = pct(cur.c.start + (video.currentTime || 0));
  };
  const stop = () => { if (video) { video.pause(); video.removeAttribute("src"); video.load(); video = null; } movePlayhead(); };
  async function start() {
    if (!cur) return;
    started = true;
    const { c, at } = cur;
    const btn = stage.querySelector(".pl-play");
    if (btn) { btn.disabled = true; btn.classList.add("busy"); }
    const url = (await fileUrls([c.video]).catch(() => new Map())).get(c.video);
    if (!cur || cur.c !== c) return;
    if (!url) { put(stage, h("div", { class: "pl-miss" }, "Couldn't load this clip.")); return; }
    stop();
    video = h("video", { class: "pl-video", controls: true, playsInline: true, preload: "auto", src: url });
    video.setAttribute("playsinline", "");
    const off = clamp((at ?? c.start) - c.start - 3, 0, Math.max(0, c.end - c.start - 0.5));
    video.addEventListener("loadedmetadata", () => { video.currentTime = off; }, { once: true });
    video.addEventListener("timeupdate", movePlayhead);
    put(stage, video);
    video.play().catch(() => {});
  }
  function load(c, at, label, when, play) {
    if (!player) return;
    const same = cur && cur.c.id === c.id;
    cur = { c, at };
    markBands();
    if (same && video) {
      // Same clip: just jump to the moment.
      video.currentTime = clamp((at ?? c.start) - c.start - 3, 0, Math.max(0, c.end - c.start - 0.5));
      video.play().catch(() => {});
    } else {
      stop();
      stage.style.backgroundImage = "";
      if (!stealth) fileUrls([c.thumb]).then((u) => { const url = u.get(c.thumb); if (url && cur?.c === c) setPicture(stage, url); }).catch(() => {});
      put(stage, h("button", { type: "button", class: "pl-play", "aria-label": `Play: ${c.title || "clip"}`, onclick: start }, icon("playBig")));
      if (play) start();
    }
    put(cap,
      h("span", { class: "pl-what" }, h("b", {}, label || c.title || "Clip"),
        h("span", { class: "dim num" }, [when, c.title && c.title !== label ? c.title : "", clipLength(c)].filter(Boolean).join(" · "))),
      h("a", { class: "pl-open", href: `#/clip/${c.id}`, onclick: (e) => { e.preventDefault(); go(`#/clip/${c.id}`); } }, "Clip page", icon("chev")));
    const r = player.getBoundingClientRect();
    if (r.top < 60 || r.bottom > window.innerHeight) player.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  const pick = (c, t, label, when) => load(c, t, label, when, started);

  // ---- the timeline and the moments
  const tlBox = h("div", { class: "tl-wrap" });
  const side = h("div", { class: "card mw-side" });
  let listOpen = false;

  const draw = () => {
    const shown = events.map((e) => [e, kind(e)]).filter(([, k]) => k && (timelineAll || k !== "other"));
    const { groups, merged } = multikillGroups(shown.map(([e]) => e));

    const bar = h("div", { class: "tl-bar", role: "group", "aria-label": "Timeline of the match" });
    const track = h("div", { class: "tl-track" + (clips.length ? " gaps" : "") });
    bar.append(track);
    bandEls = new Map();
    for (const c of clips) {
      const band = h("div", { class: "tl-clip" });
      band.style.left = pct(c.start);
      band.style.width = clamp((c.end - c.start) / len, 0, 1) * 100 + "%";
      track.append(band);
      bandEls.set(c.id, band);
      if (c.favorite) {
        const star = h("span", { class: "tl-star", "aria-hidden": "true" }, icon("star"));
        star.style.left = pct((c.start + c.end) / 2);
        bar.append(star);
      }
    }
    markBands();
    const items = [];
    const add = (t, e, label, n) => {
      const el = evBadge(e, n || e.type === "baron" || e.type === "atakhan");
      el.classList.add("tl-marker");
      if (clips.length && !clipAt(t)) el.classList.add("off");
      if (n) { el.classList.add("multi"); el.append(h("b", { class: "mk-n" }, String(n))); }
      el.style.left = pct(t);
      bar.append(el);
      items.push({ t, label, el });
    };
    for (const [e] of shown) {
      if (merged.has(e)) continue;
      // First blood and aces land on a kill already shown; the list keeps them.
      if ((e.type === "first_blood" || e.type === "ace") && shown.some(([o]) => o.type === "champion_kill" && Math.abs(o.rec_time - e.rec_time) < 1.5)) continue;
      add(e.rec_time, e, e.detail || e.type);
    }
    for (const g of groups) add(g.kills[0].rec_time, g.multi, `${g.multi.detail}\n${g.kills.map((k) => k.detail).join("\n")}`, g.kills.length);
    items.sort((a, b) => a.t - b.t);
    playhead = h("div", { class: "tl-playhead", hidden: true });
    bar.append(playhead);
    movePlayhead();

    // The tooltip: what a moment was, and whether it can be watched.
    const tip = h("div", { class: "tl-tip", hidden: true, role: "status" });
    bar.append(tip);
    const showTip = (it) => {
      for (const el of bar.querySelectorAll(".tl-marker.on")) el.classList.remove("on");
      if (!it) { tip.hidden = true; return; }
      it.el?.classList.add("on");
      const c = clipAt(it.t);
      put(tip, h("b", { class: "num" }, gameClock(it.t)), " ", it.label,
        h("span", { class: "tl-tip-note" }, c ? "Tap to watch" : clips.length ? "Not in a clip that's online" : "No clips of this match are online"));
      tip.hidden = false;
      const w = bar.clientWidth, x = (it.t / len) * w, half = Math.min(140, w / 2);
      tip.style.left = clamp(x, half, w - half) + "px";
    };
    const nearest = (clientX, reach) => {
      const r = bar.getBoundingClientRect();
      const t = (clamp(clientX - r.left, 0, r.width) / r.width) * len;
      let best = null;
      for (const it of items) if (!best || Math.abs(it.t - t) < Math.abs(best.t - t)) best = it;
      if (best && Math.abs(best.t - t) / len * r.width <= reach) return best;
      const c = clipAt(t);
      return c ? { t: Math.max(c.start, t), label: c.title || "Clip", clip: c } : null;
    };
    let down = null, moved = false;
    bar.addEventListener("pointerdown", (e) => { down = { x: e.clientX, moved: false }; showTip(nearest(e.clientX, 22)); });
    bar.addEventListener("pointermove", (e) => {
      if (down) { if (Math.abs(e.clientX - down.x) > 8) down.moved = true; showTip(nearest(e.clientX, 22)); }
      else if (e.pointerType === "mouse") showTip(nearest(e.clientX, 12));
    });
    bar.addEventListener("pointerup", () => { moved = !!down?.moved; down = null; if (moved) showTip(null); });
    bar.addEventListener("pointercancel", () => { down = null; showTip(null); });
    bar.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse" && !down) showTip(null); });
    // A tap (not a drag): load the clip the moment is in; else keep its tooltip up.
    bar.addEventListener("click", (e) => {
      if (moved) { moved = false; return; }
      const it = nearest(e.clientX, 22);
      const c = it && (it.clip || clipAt(it.t));
      if (c) { showTip(null); pick(c, it.t, it.label.split("\n")[0], gameClock(it.t)); }
      else showTip(it);
    });
    const q = (f) => gameClock(len * f);
    put(tlBox, bar, h("div", { class: "axis num" }, h("span", {}, q(0)), h("span", {}, q(1 / 3)), h("span", {}, q(2 / 3)), h("span", {}, q(1))));

    const chips = h("div", { class: "chips sm", role: "tablist", "aria-label": "Which moments" }, ...[[false, "Mine"], [true, "All"]].map(([all, label]) =>
      h("button", { class: all === timelineAll ? "on" : "", role: "tab", "aria-selected": String(all === timelineAll), type: "button", onclick: () => { timelineAll = all; setPref("timelineAll", all ? "1" : "0"); draw(); } }, label)));
    const list = shown.length ? h("ul", { class: "tl" + (listOpen ? "" : " folded") }, ...shown.map(([e, k]) => {
      const c = clipAt(e.rec_time);
      const playing = c && cur && cur.c.id === c.id;
      return h("li", { class: k + (c ? " has-clip" : "") + (playing ? " playing" : ""), onclick: c ? () => { pick(c, e.rec_time, e.detail || e.type, clock(e.game_time)); draw(); } : null },
        h("span", { class: "t num" }, clock(e.game_time)), evBadge(e), h("span", {}, e.detail || e.type),
        c ? h("span", { class: "tl-play", "aria-label": "Watch" }, icon("play")) : null);
    })) : h("div", { class: "dim" }, events.length ? "Nothing of yours on the timeline. Choose All to see every kill." : "No timeline for this match.");
    const toggle = shown.length ? h("button", { type: "button", class: "tl-toggle", "aria-expanded": String(listOpen),
      onclick: () => { listOpen = !listOpen; draw(); } }, listOpen ? "Hide the list" : `Show all moments (${shown.length})`, h("span", { class: "chev" + (listOpen ? " open" : "") }, icon("chev"))) : null;
    put(side, h("h3", { class: "tl-head" }, "Moments", h("span", { class: "tl-count dim num" }, String(shown.length)), chips), toggle, list);
  };
  draw();
  if (clips.length) {
    const first = clips.find((c) => c.id === selectedClip) || clips.slice().sort((a, b) => (b.favorite - a.favorite) || (a.start - b.start))[0];
    load(first, first.start, first.title || "Clip", gameClock(first.start), false);
  }
  return h("div", { class: "mw" + (player ? " has-player" : "") },
    h("div", { class: "card mw-main tlc" }, h("h3", { class: "tl-head" }, "Timeline", clips.length ? h("span", { class: "tl-count dim" }, plural(clips.length, "clip") + " online") : null), player, tlBox),
    side);
}

// ================================================================ start

let sessionEmail = "";
sb.auth.onAuthStateChange((event, session) => {
  sessionEmail = session?.user?.email || sessionEmail;
  if (event === "SIGNED_OUT") { data.index = null; data.details.clear(); data.players.clear(); }
});

if (!cfg.url || !cfg.key) shell.views.replaceChildren(h("div", { class: "card empty" }, "This site is missing its Supabase settings (see web/SETUP.md)."));
else {
  loadIcons();
  // A sign-in link lands with its tokens in the address; supabase-js reads
  // them while starting, then the address is tidied for the app's routes.
  sb.auth.getSession().then(({ data: { session } }) => {
    let hash = location.hash;
    if (/access_token|error_description/.test(hash)) {
      const err = new URLSearchParams(hash.slice(1)).get("error_description");
      history.replaceState(null, "", location.pathname + location.search);
      hash = "";
      if (!session && err) return showSignIn(err.replace(/\+/g, " "));
    }
    if (!session) return showSignIn();
    sessionEmail = session.user?.email || "";
    start(hash);
  });
}
