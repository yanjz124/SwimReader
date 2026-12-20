// Departure taxi sequencer: suggest an order for each runway's queue so successive
// departures split onto different departure fixes.
//
// Ported from vatflow's shared/taxi-sequencer.js (github.com/djbrombizzle/vatflow, by Matt),
// with the author's permission. The separation rules, the constrained-position-shifting search
// and the ATL departure gates are his; what changed is the input. vatflow reads VATSIM
// positions and a procedure database; here a departure comes from TFDM (runway, departure fix,
// movement-area entry), TFMS (type, SID) and NASR (fix and runway geometry), which the server
// joins in /api/tfdm/{apt}/queue.
//
// A departure's course is the bearing from the field to its departure fix. It sets both its
// color (hue = bearing, so complementary colors are opposite courses) and the interval it needs
// behind the departures ahead of it, per FAA JO 7110.65:
//
//   diverge   1 mile: courses diverge 15 deg or more immediately after departure (5-8-3a),
//             10 deg when both fly an RNAV SID off the same runway (5-8-3b)
//   same      3 miles radar in trail (5-5-4): the same fix, or less divergence
//   wake      2 minutes behind a heavy, 3 behind a super (3-9-6f)
//
// All times are takeoff roll to takeoff roll; miles become seconds at the initial climb
// groundspeed. Off the same runway nobody rolls before runway separation (3-9-6a), about 45 s
// for a jet, so that floor, not the 1 mile, limits diverging departures there.
//
// Pure: no DOM, no fetch. Loads in a page as window.TaxiSeq and in node on globalThis.
(function (root) {
  'use strict';

  const DIVERGE_MIN_DEG = 15;
  const DIVERGE_RNAV_DEG = 10;
  const CLOSE_PARALLEL_FT = 2500;
  const DEFAULT_INTERVALS = { rwySep: 45, divergeNm: 1, trailNm: 3, climbKt: 170, wake: 120, wakeSuper: 180 };
  const MAX_SHIFT = 2;
  const MAX_OPTIMIZE = 12;
  const MAX_NODES = 250000;

  const rad = (d) => (d * Math.PI) / 180;
  const deg = (r) => (r * 180) / Math.PI;
  const iv_ = (intervals) => Object.assign({}, DEFAULT_INTERVALS, intervals || {});

  // Departure gates by SID base name, for fields that split departures by gate rather than by
  // fix (vatflow's table). A gate replaces the fix: the same gate back to back is in trail, any
  // two different gates are split.
  const DEPARTURE_GATES = {
    KATL: {
      PENCL: 'N1', VARNM: 'N1', PADGT: 'N2', SMKEY: 'N2',
      CUTTN: 'W2', NASSA: 'W2', KAJIN: 'W1', POUNC: 'W1',
      HAALO: 'S2', BANNG: 'S2', SMLTZ: 'S1', VRSTY: 'S1',
      GAIRY: 'E2', PHIIL: 'E2', JACCC: 'E1', PLMMR: 'E1',
    },
  };

  function departureGate(icao, sid) {
    let k = String(icao || '').toUpperCase();
    if (k.length === 3) k = 'K' + k;
    const gates = DEPARTURE_GATES[k];
    if (!gates || !sid) return '';
    return gates[String(sid).toUpperCase().replace(/\d[A-Z]?$/, '')] || '';
  }

  function gcNm(lat1, lon1, lat2, lon2) {
    const p1 = rad(lat1), p2 = rad(lat2), dp = rad(lat2 - lat1), dl = rad(lon2 - lon1);
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function bearingDeg(lat1, lon1, lat2, lon2) {
    const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
    const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }
  function angleDiff(a, b) {
    const d = Math.abs((((a - b) % 360) + 360) % 360);
    return d > 180 ? 360 - d : d;
  }
  function milesSec(nm, intervals) {
    const iv = iv_(intervals);
    return Math.round((Math.max(0, nm) * 3600) / Math.max(60, iv.climbKt));
  }
  function trailSec(intervals) { return milesSec(iv_(intervals).trailNm, intervals); }

  function courseColor(brg, light) {
    if (!isFinite(brg)) return 'hsl(0, 0%, 55%)';
    return 'hsl(' + (Math.round(brg) % 360) + ', 82%, ' + (light || 62) + '%)';
  }
  function compassOf(brg) {
    if (!isFinite(brg)) return '';
    return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(brg / 45) % 8];
  }

  const HEAVY = new Set(('A124 A225 A306 A30B A310 A332 A333 A337 A338 A339 A342 A343 A345 A346 A359 A35K A388 ' +
    'B703 B741 B742 B743 B744 B748 B74D B74R B74S B762 B763 B764 B772 B773 B778 B779 B77L B77W B788 B789 B78X ' +
    'C135 C141 C17 C5 C5M DC10 E3CF E3TF E6 IL76 IL96 K35R KC10 L101 MD11 A400 B52').split(' '));
  const SUPER = new Set(['A388', 'A225', 'A124']);

  // "H/B744/L", "B744", "B744/H" -> "B744"
  function aircraftType(raw) {
    return String(raw || '').toUpperCase().replace(/^[HMLJS]\//, '').split('/')[0].trim();
  }
  function wakeOf(raw) {
    const t = aircraftType(raw);
    return SUPER.has(t) ? 'super' : HEAVY.has(t) ? 'heavy' : '';
  }

  // Interval the follower needs behind the leader, and why. relation: 'same' runway (default),
  // 'close' parallel under 2,500 ft, or 'far' (2,500 ft or more apart, or not parallel).
  function pairInterval(lead, follow, intervals, relation) {
    const iv = iv_(intervals);
    relation = relation || 'same';
    if (!lead || !follow) return { sec: 0, kind: 'diverge', delta: 180, rule: '' };
    const sameFix = lead.fix && follow.fix && lead.fix === follow.fix;
    let delta = sameFix ? 0 : (isFinite(lead.bearing) && isFinite(follow.bearing) ? angleDiff(lead.bearing, follow.bearing) : NaN);
    const rnav = relation === 'same' && lead.rnav && follow.rnav;
    const minDeg = rnav ? DIVERGE_RNAV_DEG : DIVERGE_MIN_DEG;
    if (lead.gate && follow.gate) delta = lead.gate === follow.gate ? 0 : Math.max(isFinite(delta) ? delta : 0, minDeg);
    const floor = relation === 'same' ? iv.rwySep : 0;
    const miles = (nm, kind, rule) => {
      const sec = milesSec(nm, iv);
      return sec >= floor ? { sec, kind, delta, rule } : { sec: floor, kind, delta, rule: '3-9-6a' };
    };
    let out;
    if (!isFinite(delta)) out = miles(iv.trailNm, 'unknown', '5-5-4');
    else if (delta < minDeg) out = miles(iv.trailNm, 'same', '5-5-4');
    else if (relation === 'far') out = { sec: 0, kind: 'simul', delta, rule: '5-8-3a2' };
    else out = miles(iv.divergeNm, 'diverge', rnav ? '5-8-3b' : '5-8-3a');
    if (relation !== 'far') {
      const wake = lead.wake === 'super' ? iv.wakeSuper : lead.wake === 'heavy' && follow.wake !== 'super' ? iv.wake : 0;
      if (wake > out.sec) out = { sec: wake, kind: 'wake', delta, rule: '3-9-6f' };
    }
    return out;
  }

  // "9L", "09L" -> "09L", so the reciprocal test below can read the number and the side.
  function rwyId(id) {
    const m = /^(\d{1,2})([LRC]?)$/.exec(String(id || '').toUpperCase().trim());
    return m ? m[1].padStart(2, '0') + m[2] : String(id || '').toUpperCase();
  }

  // How two runway ends relate: 'same' (the same runway either way), 'close' (parallel,
  // centerlines under 2,500 ft apart) or 'far'. Ends are { id, lat, lon, hdg }.
  function runwayRelation(a, b, closeFt) {
    if (!a || !b) return 'far';
    const ia = rwyId(a.id), ib = rwyId(b.id);
    if (ia === ib) return 'same';
    const numA = parseInt(ia, 10), numB = parseInt(ib, 10);
    if (ia.slice(2) === ({ L: 'R', R: 'L', C: 'C', '': '' }[ib.slice(2)]) && ((numA + 17) % 36) + 1 === numB) return 'same';
    if (!isFinite(a.hdg) || !isFinite(b.hdg)) return 'far';
    const parallel = angleDiff(a.hdg, b.hdg) < 15 || angleDiff(a.hdg, b.hdg) > 165;
    if (!parallel || !isFinite(a.lat) || !isFinite(b.lat)) return 'far';
    const nm = gcNm(a.lat, a.lon, b.lat, b.lon);
    const off = Math.abs(nm * Math.sin(rad(bearingDeg(a.lat, a.lon, b.lat, b.lon) - a.hdg))) * 6076.12;
    return off < (closeFt || CLOSE_PARALLEL_FT) ? 'close' : 'far';
  }

  // Earliest release (s from now) behind departures already gone off any runway, or -Infinity.
  function releaseFloor(ac, recent, intervals) {
    let floor = -Infinity;
    for (const d of recent || []) {
      const need = pairInterval(d, ac, intervals, d.relation || 'same').sec;
      if (need > 0) floor = Math.max(floor, need - Math.max(0, d.agoSec || 0));
    }
    return floor;
  }

  function isTrail(pair) { return !!pair && (pair.kind === 'same' || pair.kind === 'unknown'); }

  // Takeoff times (s from now) for an order. Items { id, fix, bearing, wake, rnav, gate, ready, floor }.
  function scheduleOrder(order, ctx) {
    ctx = ctx || {};
    const floors = {};
    const iv = ctx.intervals;
    const out = [];
    let prev = ctx.lastDep || null;
    let prevT = prev ? -Math.max(0, prev.agoSec || 0) : -Infinity;
    for (const ac of order) {
      const pair = prev ? pairInterval(prev, ac, iv) : { sec: 0, kind: 'first', delta: NaN, rule: '' };
      let t = Math.max(Math.max(0, ac.ready || 0), prevT + pair.sec);
      const floor = Math.max(isFinite(ac.floor) ? ac.floor : -Infinity, ac.fix && isFinite(floors[ac.fix]) ? floors[ac.fix] : -Infinity);
      const held = floor > t;
      if (held) t = floor;
      out.push({ id: ac.id, t, wait: t - Math.max(0, ac.ready || 0), pair, held });
      if (ac.fix) floors[ac.fix] = t + trailSec(iv);
      prev = ac; prevT = t;
    }
    const total = out.reduce((s, x) => s + x.t, 0);
    const span = out.length ? out[out.length - 1].t : 0;
    const trail = out.filter((x) => isTrail(x.pair)).length;
    return { slots: out, total, span, trail, cost: total + trail * Math.max(0, ctx.trailPenalty || 0) };
  }

  // Best order for one runway's queue: every order within maxShift places of first-come
  // first-served (nobody is jumped more than twice), least total wait.
  function sequenceRunway(queue, ctx) {
    ctx = ctx || {};
    const fcfsOrder = (queue || []).slice().sort((a, b) => (a.ready - b.ready) || String(a.id).localeCompare(String(b.id)));
    const fcfs = scheduleOrder(fcfsOrder, ctx);
    const maxShift = Math.max(0, ctx.maxShift == null ? MAX_SHIFT : ctx.maxShift);
    const head = fcfsOrder.slice(0, MAX_OPTIMIZE), tail = fcfsOrder.slice(MAX_OPTIMIZE);
    const n = head.length;
    let bestOrder = head.slice();
    let bestCost = scheduleOrder(head, ctx);
    let nodes = 0;
    const iv = ctx.intervals;
    const used = new Array(n).fill(false);
    const pick = [];
    const pen = Math.max(0, ctx.trailPenalty || 0);

    const dfs = (prev, prevT, floors, cost) => {
      if (++nodes > MAX_NODES) return;
      const p = pick.length;
      if (p === n) {
        if (cost < bestCost.cost || (cost === bestCost.cost && prevT < bestCost.span)) {
          bestCost = { cost, span: prevT }; bestOrder = pick.map((i) => head[i]);
        }
        return;
      }
      const forced = used.findIndex((u, i) => !u && i + maxShift <= p);
      const cands = forced >= 0 ? [forced] : [];
      if (forced < 0) for (let i = Math.max(0, p - maxShift); i <= Math.min(n - 1, p + maxShift); i++) if (!used[i]) cands.push(i);
      for (const i of cands) {
        const ac = head[i];
        const pair = prev ? pairInterval(prev, ac, iv) : null;
        let t = Math.max(Math.max(0, ac.ready || 0), pair ? prevT + pair.sec : -Infinity);
        if (isFinite(ac.floor) && ac.floor > t) t = ac.floor;
        const fl = ac.fix ? floors[ac.fix] : undefined;
        if (isFinite(fl) && fl > t) t = fl;
        const next = cost + t + (isTrail(pair) ? pen : 0);
        if (next >= bestCost.cost) continue;
        const nextFloors = ac.fix ? Object.assign({}, floors, { [ac.fix]: t + trailSec(iv) }) : floors;
        pick.push(i); used[i] = true;
        dfs(ac, t, nextFloors, next);
        pick.pop(); used[i] = false;
      }
    };
    const last = ctx.lastDep || null;
    if (n > 1 && maxShift > 0) dfs(last, last ? -Math.max(0, last.agoSec || 0) : -Infinity, {}, 0);

    const order = bestOrder.concat(tail);
    const best = scheduleOrder(order, ctx);
    const fcfsIdx = new Map(fcfsOrder.map((a, i) => [a.id, i]));
    const moves = [];
    order.forEach((a, to) => {
      const from = fcfsIdx.get(a.id);
      if (to < from) {
        const ahead = fcfsOrder.slice(to, from).filter((b) => order.indexOf(b) > to).map((b) => b.id);
        if (ahead.length) moves.push({ id: a.id, from, to, ahead });
      }
    });
    return { fcfs, best, order, fcfsOrder, savedSec: Math.max(0, fcfs.total - best.total), moves };
  }

  // Seconds until a departure to each fix is clean in trail (3 miles) behind the last one to it.
  function fixClocks(departures, intervals) {
    const out = {};
    for (const d of departures || []) {
      if (!d || !d.fix) continue;
      const left = trailSec(intervals) - Math.max(0, d.agoSec || 0);
      if (!(d.fix in out) || left > out[d.fix]) out[d.fix] = left;
    }
    for (const k of Object.keys(out)) out[k] = Math.max(0, Math.round(out[k]));
    return out;
  }

  function fmtSec(sec) {
    if (!isFinite(sec)) return '--';
    const s = Math.max(0, Math.round(sec));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  // ── Adapter for /api/tfdm/{apt}/queue ──────────────────────────────────────
  // A row becomes a sequencer item: fix and course from the server's NASR join, wake from the
  // TFMS type, gate from the TFMS SID. Ready time is when the flight should reach the runway:
  // its movement-area entry plus the runway's median measured taxi-out (the field's when the
  // runway has none, else 6 min), never earlier than now. TFDM gives no surface position, so a
  // flight already holding short reads as ready now only once that much time has passed.
  const DEFAULT_TAXI_MIN = 6;

  function item(f, apt, nowMs, taxiMin) {
    const fix = f.seqFix || f.fix || '';
    const gate = departureGate(apt, f.sid);
    const enter = f.moveArea ? new Date(f.moveArea).getTime() : NaN;
    const ready = isFinite(enter) ? Math.max(0, (enter + taxiMin * 60e3 - nowMs) / 1000) : 0;
    return {
      id: f.cs || '?', fix: gate ? 'G:' + gate : fix, fixName: fix, gate,
      bearing: f.brg == null ? NaN : +f.brg, wake: wakeOf(f.type), rnav: false, ready: Math.round(ready), row: f,
    };
  }

  // Sequence every runway of a queue snapshot. Returns rwy -> { result, items, lastDep }.
  function planAll(data, opts) {
    opts = opts || {};
    const nowMs = new Date(data.ts).getTime();
    const apt = data.airport;
    const ends = new Map((data.rwyEnds || []).map((e) => [rwyId(e.id), { id: rwyId(e.id), lat: +e.lat, lon: +e.lon, hdg: +e.hdg }]));
    const endOf = (r) => ends.get(rwyId(r)) || { id: rwyId(r) };
    const fieldTaxi = data.taxiOut && data.taxiOut.median;
    const deps = Array.from(data.departed || []).filter((d) => d.rwyEntry).map((d) => {
      const fix = d.seqFix || d.fix || '';
      const gate = departureGate(apt, d.sid);
      return {
        id: d.cs, rwy: d.rwy, fix: gate ? 'G:' + gate : fix, gate, bearing: d.brg == null ? NaN : +d.brg,
        wake: wakeOf(d.type), rnav: false, agoSec: Math.max(0, (nowMs - new Date(d.rwyEntry).getTime()) / 1000),
      };
    }).sort((a, b) => a.agoSec - b.agoSec);
    const out = {};
    for (const r of data.runways || []) {
      if (!r.taxi || !r.taxi.length) continue;
      const taxiMin = r.taxiMedian || fieldTaxi || DEFAULT_TAXI_MIN;
      const me = endOf(r.rwy);
      let lastDep = null;
      const others = [];
      for (const d of deps) {
        const rel = runwayRelation(me, endOf(d.rwy));
        if (rel === 'same' && !lastDep) lastDep = d;
        else if (d.agoSec < 300) others.push(Object.assign({}, d, { relation: rel }));
      }
      const items = r.taxi.map((f) => item(f, apt, nowMs, taxiMin));
      for (const it of items) it.floor = releaseFloor(it, others, opts.intervals);
      const result = sequenceRunway(items, { lastDep, intervals: opts.intervals, trailPenalty: opts.trailPenalty || 0 });
      out[r.rwy] = { result, items, lastDep, taxiMin };
    }
    return { plans: out, clocks: fixClocks(deps.filter((d) => d.agoSec < 600), opts.intervals), deps };
  }

  const api = {
    DEFAULT_INTERVALS, DEPARTURE_GATES, MAX_SHIFT, MAX_OPTIMIZE, DIVERGE_MIN_DEG, DIVERGE_RNAV_DEG, CLOSE_PARALLEL_FT,
    departureGate, gcNm, bearingDeg, angleDiff, milesSec, trailSec, courseColor, compassOf, aircraftType, wakeOf,
    pairInterval, rwyId, runwayRelation, releaseFloor, isTrail, scheduleOrder, sequenceRunway, fixClocks, fmtSec,
    planAll,
  };
  root.TaxiSeq = api;
})(typeof window !== 'undefined' ? window : globalThis);
