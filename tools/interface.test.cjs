// Run with node --test tools/interface.test.cjs. No live media, Tauri or server.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Footage = require("../app/ui/footage.js");
const read = (file) => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const desktop = read("app/ui/app.js");
const mobile = read("web/site/app.js");
const clips = [{ id: 5, match_id: 1, start: 120, end: 140 }, { id: 6, match_id: 1, start: 300, end: 325 }];
const details = { match: { id: 1 }, clips };

function element() {
  return {
    children: [], dataset: {}, style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    querySelector: element, querySelectorAll: () => [], addEventListener() {}, setAttribute() {},
  };
}
function desktopApp(context) {
  const document = { body: element(), documentElement: element(), getElementById: element,
    createElementNS: element, createElement: element, createTextNode: String, addEventListener() {}, querySelectorAll: () => [] };
  const window = { __TAURI__: { core: {} }, addEventListener() {} };
  const run = vm.createContext({ window, document, Footage, setInterval() {}, ...context });
  vm.runInContext(desktop.slice(0, desktop.lastIndexOf("(async () => {")), run);
  return (code) => vm.runInContext(code, run);
}

test("Home requests summaries and counts without opening a player", async () => {
  const calls = [];
  const run = desktopApp({ invokeTest: async (cmd) => {
    calls.push(cmd);
    return cmd === "list_matches" ? [{ id: 1 }] : [55743, 2];
  } });
  await run('tauri.core.invoke = invokeTest; wantIcons = () => {}; state.tab = "home"; loadMatches()');
  assert.deepEqual(calls.sort(), ["clip_counts", "list_matches"]);
  assert.equal(run("state.selectedId"), null);
});

test("opening a clip from Review shows Watch and restores the Clips origin", async () => {
  const played = [];
  const run = desktopApp({ details, played });
  await run(`
    state.tab = "clips";
    state.matchMode = "review";
    loadPref = () => "review";
    showTab = (tab) => { state.tab = tab; };
    selectMatch = async () => { state.details = details; video = { readyState: 1 }; };
    playClip = (c) => played.push(c.id);
    openInMatch(details.clips[1]);
  `);
  assert.equal(run("state.matchMode"), "watch");
  assert.equal(run("state.matchFrom"), "clips");
  assert.deepEqual(played, [6]);
});

test("a gap never jumps forward, and lead-in stays within a clip", () => {
  const played = [];
  const run = desktopApp({ details, played });
  run(`
    state.details = details;
    video = {};
    state.clipFile = true;
    toast = () => played.push("unavailable");
    playClip = (c, opts) => played.push(c.id, opts.at);
    goTo(200, 6);
    goTo(302, 6);
  `);
  assert.deepEqual(played, ["unavailable", 6, 300]);
  assert.equal(Footage.available(details, 200), false);
  assert.equal(Footage.available({ match: { recording_path: "full.mp4" }, clips }, 200), true);
});

test("clock mapping uses a nearby event after a reconnect", () => {
  const events = [{ game_time: 275, rec_time: 350 }, { game_time: 510, rec_time: 540 }];
  assert.equal(Footage.recordingTime(events, 275), 350);
  assert.equal(Footage.recordingTime(events, 512), 542);
});

test("mobile parent navigation carries the selected clip", () => {
  const parse = vm.runInNewContext(mobile.slice(mobile.indexOf("function parse(hash)"), mobile.indexOf("const curScreen")) + ";parse");
  assert.equal(parse("#/m/42?clip=37").clip, 37);
  assert.equal(parse("#/m/42").id, 42);
});

test("mobile thumbnails wait for the viewport before requesting more", async () => {
  const requests = [];
  let intersect;
  const scr = { el: element(), body: element() };
  const context = {
    scr, clipFilter: "all", data: { index: [] }, loadIndex: async () => [],
    h: (tag, props) => Object.assign(element(), props), largeTitle: element, put() {},
    clipCard: element, dayLabel: () => "Today",
    loadClips: async () => Array.from({ length: 121 }, (_, id) => ({ id, thumb: String(id) })),
    fileUrls: async (paths) => { requests.push(paths.length); return new Map(); },
    IntersectionObserver: class { constructor(fn) { intersect = fn; } disconnect() {} observe() {} },
  };
  await vm.runInNewContext(mobile.slice(mobile.indexOf("async function buildClips("), mobile.indexOf("async function buildClip(")) + ";buildClips(scr)", context);
  await new Promise(setImmediate);
  assert.deepEqual(requests, [40]);
  for (let i = 0; i < 3; i++) { intersect([{ isIntersecting: true }]); await new Promise(setImmediate); }
  assert.deepEqual(requests, [40, 40, 40, 1]);
});

test("a delayed media load cannot play over another match", () => {
  const run = desktopApp({});
  const n = run(`
    let completions = 0, ready;
    video = { src: "first", addEventListener: (_, callback) => { ready = callback; } };
    whenReady(() => completions++);
    video.src = "second";
    ready();
    whenReady(() => completions++);
    video = { src: "third" };
    ready();
    completions;
  `);
  assert.equal(n, 0);
});

test("review examples skip gaps and use the selected games", async () => {
  const opened = [];
  const run = desktopApp({ details, opened, element });
  await run(`
    state.tab = "insights";
    h = (tag, props, ...children) => ({ ...props, isConnected: true, children });
    tauri.core.invoke = async (cmd) => cmd === "match_details" ? { ...details, events: [] } :
      { report: { deaths: [{ t: 200, overstayed: true }, { t: 310, overstayed: true }, { t: 312, overstayed: false }] } };
    openMatch = (id, opts) => opened.push(id, opts.event.rec_time);
    reviewQueue([{ id: 1 }]).children.at(-1).onclick();
  `);
  assert.deepEqual(opened, [1, 310]);
});
