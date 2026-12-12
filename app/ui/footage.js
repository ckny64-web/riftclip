"use strict";

// Event clocks can drift apart across a loading screen or reconnect.
const Footage = {
  covers(c, t) { return t >= c.start - 0.5 && t <= c.end; },
  available(details, t) {
    return Boolean(details.match.recording_path || details.clips.some((c) => Footage.covers(c, t)));
  },
  recordingTime(events, gameTime) {
    let nearest;
    for (const e of events) {
      if (Number.isFinite(e.game_time) && (!nearest || Math.abs(e.game_time - gameTime) < Math.abs(nearest.game_time - gameTime))) nearest = e;
    }
    return nearest ? gameTime + (nearest.rec_time - nearest.game_time) : gameTime;
  },
  destination(tab, from, opts, preferred) {
    return {
      from: tab === "matches" ? from : tab,
      mode: opts.clip || opts.event ? "watch" : opts.mode || preferred,
    };
  },
};
if (typeof module !== "undefined") module.exports = Footage;
