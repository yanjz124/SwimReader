// History trail catch-up for a background tab.
//
// The scope drops a history dot on each radar sweep (radarSweep in scope.js, RadarWindow.cs
// 5277-5322: every HistoryRate seconds the current return moves into History[0]). The sweep runs on
// a 1 s setInterval, and a browser throttles timers in a hidden tab: about 10 s after the tab is
// left, Chrome holds them to a small CPU budget, and after 5 min to one run a minute. The sweep
// then fires late or not at all, so the trail stopped growing while you were away and came back
// with a gap. The feed itself keeps arriving (stream reads are not timers).
//
// So each track keeps its recent position fixes with their time, speed and track, and when the
// sweep finally runs it adds the dots for the sweeps it missed: for each missed sweep time, the
// last fix at or before it, extrapolated along its track the way the sweep itself would have.
// Pure; loads in node as globalThis.StarsHistory.
(function (root) {
  "use strict";

  // Keep fixes long enough to rebuild a full trail (HistoryNum x HistoryRate is 45 s by default).
  const KEEP_MS = 120000;
  const MAX_FIXES = 60;

  /** Record a position fix: { t (ms), lat, lon, gs (kt) | null, trk (deg) | null }. Oldest first. */
  function recordFix(fixes, fix, keepMs = KEEP_MS) {
    if (fixes.length && fix.t < fixes[fixes.length - 1].t) return fixes;  // out of order: ignore
    fixes.push(fix);
    while (fixes.length > MAX_FIXES || (fixes.length > 1 && fix.t - fixes[0].t > keepMs)) fixes.shift();
    return fixes;
  }

  /** Position at time T: the last fix at or before T, extrapolated along its track; null if none. */
  function posAt(fixes, T) {
    let f = null;
    for (let i = fixes.length - 1; i >= 0; i--) if (fixes[i].t <= T) { f = fixes[i]; break; }
    if (!f) return null;
    if (f.gs == null || f.trk == null || T === f.t) return { Latitude: f.lat, Longitude: f.lon };
    const miles = f.gs * (T - f.t) / 3600000;
    const th = f.trk * Math.PI / 180;
    return {
      Latitude: f.lat + miles * Math.cos(th) / 60,
      Longitude: f.lon + miles * Math.sin(th) / (60 * Math.cos(f.lat * Math.PI / 180)),
    };
  }

  /**
   * Sweep times missed between the last history dot and now, oldest first, for the sweep to fill
   * before it records the current one. At most cap (older dots would fall off the trail anyway).
   */
  function missedSweeps(lastMs, nowMs, rateMs, cap) {
    if (!(rateMs > 0) || !(cap > 0)) return [];
    const n = Math.floor((nowMs - lastMs) / rateMs) - 1;   // the last one is this sweep's own dot
    if (n <= 0) return [];
    const out = [];
    for (let k = Math.max(1, n - cap + 1); k <= n; k++) out.push(lastMs + k * rateMs);
    return out;
  }

  root.StarsHistory = { KEEP_MS, MAX_FIXES, recordFix, posAt, missedSweeps };
})(typeof window !== "undefined" ? window : globalThis);
