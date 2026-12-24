// TFDM Surface Manager (/tfdm/{apt}/queue): polls /api/tfdm/{apt}/queue every 15 s.
// Everything is derived server-side (DepartureQueue, TfdmBridge); this file lays it out as the
// Surface Manager does: departure queue graphs, runway queues, flight lists, the SMP Manager, the
// Airport Configuration table and TMIs, one workspace tab each.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const parts = location.pathname.split('/').filter(Boolean);
  // /tfdm/{apt}/queue, or /tfdm/queue?apt= (no airport yet)
  let apt = ((parts.length >= 3 ? parts[1] : null) || new URLSearchParams(location.search).get('apt') || 'ATL').toUpperCase();
  const qs = new URLSearchParams(location.search);
  if (qs.get('back')) $('back').value = qs.get('back');
  if (qs.get('ahead')) $('ahead').value = qs.get('ahead');
  $('empty').checked = qs.get('empty') === '1';
  $('seq').checked = qs.get('seq') !== '0';
  $('apt').value = apt;

  // The four real workspace tabs, in the real order, then two of ours.
  const WS = ['tmi', 'smp', 'config', 'watch', 'queues', 'flights'];
  const WS_NAME = { tmi: 'Traffic Management Initiatives', smp: 'SMP Manager', config: 'Airport Configuration',
    watch: 'Watch List Viewer', queues: 'Departure Queues (not TFDM)', flights: 'Flight Lists (not TFDM)' };
  let ws = WS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'queues';
  let data = null, timer = 0, failures = 0, nameFor = '';
  let selSmp = null, selCfg = 0, selTmi = 0;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function hhmm(t) {
    if (!t) return '';
    const d = new Date(t);
    if (isNaN(d)) return '';
    return String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0');
  }
  function min(x, digits) {
    if (x == null || isNaN(x)) return '';
    return (+x).toFixed(digits == null ? 0 : digits);
  }
  function lid(a) { return a && a.length === 4 && a[0] === 'K' ? a.slice(1) : (a || ''); }
  function sameApt(a, b) { return !!a && !!b && lid(String(a).toUpperCase()) === lid(String(b).toUpperCase()); }
  // ISO-8601 duration to minutes (PT10M, PT1H30M, PT45S), else null.
  function isoMin(v) {
    const m = /^(-)?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(String(v || ''));
    if (!m) return null;
    const x = (+m[2] || 0) * 1440 + (+m[3] || 0) * 60 + (+m[4] || 0) + (+m[5] || 0) / 60;
    return m[1] ? -x : x;
  }
  function title(s) { return String(s || '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()); }
  function taxiCls(m) { return m == null ? '' : m >= 25 ? 'bad' : m >= 15 ? 'warn' : ''; }
  function delayCell(d) {
    if (d == null || Math.abs(d) < 0.5) return '<td class="n dim">0</td>';
    return '<td class="n ' + (d >= 15 ? 'bad' : d >= 5 ? 'warn' : '') + '">' + (d > 0 ? '+' : '') + min(d) + '</td>';
  }
  function tmiCell(f) {
    const bits = [];
    if (f.apreq) bits.push('APREQ ' + hhmm(f.apreq));
    if (f.tmi) bits.push(f.tmi);
    return '<td>' + esc(bits.join(' ')) + '</td>';
  }
  const MOVING = ['RAMP TAXI OUT', 'AT SPOT OUT', 'AMA TAXI OUT', 'AMA HOLDING'];
  const QUEUED = ['IN DEPARTURE QUEUE', 'LUAW', 'TAKE OFF ROLL'];
  function stateCell(f) {
    if (!f.state) return '<td class="dim">' + esc(f.atcState || '') + '</td>';
    const cls = MOVING.includes(f.state) ? 'mov' : QUEUED.includes(f.state) ? 'q' : f.state === 'STAND METERING HOLD' ? 'hold' : '';
    return '<td><span class="st-pill ' + cls + '"' + (f.atcState ? ' title="ATC state: ' + esc(f.atcState) + '"' : '') + '>' +
      esc(title(f.state).replace(/\bAma\b/, 'AMA').replace(/\bLuaw\b/, 'LUAW')) + '</span></td>';
  }
  function exemptTag(f) {
    return f.exempt ? '<span class="tag ex" title="exempt from surface metering' + (f.exemptReason ? ': ' + esc(title(f.exemptReason)) : '') + '">EX</span>' : '';
  }

  function setUrl() {
    const p = new URLSearchParams();
    if ($('back').value !== '60') p.set('back', $('back').value);
    if ($('ahead').value !== '120') p.set('ahead', $('ahead').value);
    if ($('empty').checked) p.set('empty', '1');
    if (!$('seq').checked) p.set('seq', '0');
    const q = p.toString();
    history.replaceState(null, '', '/tfdm/' + apt.toLowerCase() + '/queue' + (q ? '?' + q : '') + (ws !== 'queues' ? '#' + ws : ''));
    window.AptNav.render(apt, 'queue');
    document.title = 'Surface Manager :: ' + apt;
    loadName();
  }

  // The title bar names the airport as the real Surface Manager does ("Surface Manager ::
  // CHARLOTTE/DOUGLAS INTL"). Filled after load so a slow lookup never holds up the page.
  async function loadName() {
    if (nameFor === apt) return;
    nameFor = apt;
    $('aptname').textContent = apt;
    try {
      const r = await fetch('/api/airports/find?codes=' + encodeURIComponent(apt));
      if (!r.ok) return;
      const a = ((await r.json()).airports || [])[0];
      if (a && a.name && nameFor === apt) $('aptname').textContent = a.name.toUpperCase();
    } catch (e) { /* keep the identifier */ }
  }

  function showWs(name) {
    ws = name;
    for (const s of document.querySelectorAll('.sm-ws')) s.hidden = s.dataset.ws !== ws;
    for (const b of document.querySelectorAll('#wstabs button, #wsmenu button')) b.classList.toggle('on', b.dataset.ws === ws);
    setUrl();
  }

  async function load() {
    clearTimeout(timer);
    try {
      const r = await fetch('/api/tfdm/' + encodeURIComponent(apt) + '/queue?back=' + $('back').value + '&ahead=' + $('ahead').value);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      data = await r.json();
      failures = 0;
      render();
      $('status').textContent = 'Updated ' + hhmm(data.ts) + 'Z';
    } catch (e) {
      failures++;
      $('status').textContent = 'Fetch failed (' + e.message + ')';
    }
    timer = setTimeout(load, failures >= 3 ? 60000 : 15000);
  }

  function cell(k, v, cls) {
    return '<div class="cell"><span class="k">' + k + '</span><span class="v ' + (cls || '') + '">' + v + '</span></div>';
  }

  // ── Metering configuration lookups ──
  function smpCfg() { return (data.smp && data.smp.config) || null; }
  // The metering resource for a runway, or for the airport queue (rwy null).
  function resourceFor(rwy) {
    const c = smpCfg();
    if (!c || !c.resources) return null;
    const rs = c.resources;
    if (rwy) return rs.find((r) => r.constraint && r.constraint.toUpperCase() === rwy.toUpperCase()) || null;
    return rs.find((r) => !r.constraint || sameApt(r.constraint, data.airport) || /AIRPORT/i.test(r.constraint)) ||
      (/SINGLE/.test(c.mode || '') && rs.length === 1 ? rs[0] : null);
  }
  // The live (not ended) base program on a resource: a runway, or the airport queue (rwy null).
  function smpFor(rwy) {
    return livePrograms().find((p) => !p.adjustmentType && (rwy
      ? String(p.constraint || '').toUpperCase() === rwy.toUpperCase()
      : /AIRPORT/.test(p.constraintType || '') || sameApt(p.constraint, data.airport))) || null;
  }
  function livePrograms() { return ((data.smp && data.smp.programs) || []).filter((p) => !p.ended); }

  function renderStrip() {
    const d = data, i = d.info || {};
    const t = d.taxiOut || {};
    const h = [];
    h.push(cell('Taxiing', d.counts.taxi));
    h.push(cell('At stand', d.counts.gate + ' <small>next ' + Math.round(d.aheadMin / 60) + ' h</small>'));
    h.push(cell('Departed', d.counts.departed + ' <small>last ' + (d.backMin < 60 ? d.backMin + ' min' : Math.round(d.backMin / 60) + ' h') + '</small>'));
    if (i.airportQueue != null) h.push(cell('Airport queue', i.airportQueue + (i.queueTime ? ' <small>at ' + hhmm(i.queueTime) + 'Z</small>' : '')));
    h.push(cell('Taxi-out measured', t.count ? min(t.median, 1) + ' <small>median, n ' + t.count + '</small>' : '<span class="dim">--</span>'));
    h.push(cell('EXOT avg', t.tfdmEstAvg != null ? min(t.tfdmEstAvg) + ' <small>min</small>' : '<span class="dim">--</span>', 'sm'));
    const live = livePrograms().filter((p) => !p.adjustmentType);
    h.push(cell('SMP', live.length ? esc(live.map((p) => title(p.status) + ' ' + (p.constraint || '')).join(', ')) : 'None', live.length ? 'sm warn' : 'sm'));
    const m = d.metering || {};
    const ct = d.compliance && d.compliance.mt && d.compliance.mt.total;
    if (m.flights) h.push(cell('Metered', m.flights + ' <small>with TMAT' + (ct && ct.totalCnc ? ', MT ' + Math.round(100 * ct.c / ct.totalCnc) + '% compliant' : '') + '</small>'));
    if (d.info) {
      h.push(cell('Config', esc(i.config || '--'), 'sm'));
      h.push(cell('AAR / ADR', esc((i.aar || '--') + ' / ' + (i.adr || '--')), 'sm'));
      if (i.departureDelay != null) h.push(cell('Dep delay', min(i.departureDelay) + ' <small>min</small>', i.departureDelay >= 15 ? 'warn' : ''));
      const gl = (s) => s && !/^NO_/.test(s);
      if (gl(i.gridlock) || gl(i.amaGridlock)) h.push(cell('Gridlock', esc(title((gl(i.amaGridlock) ? i.amaGridlock : i.gridlock).replace(/_/g, ' '))), 'sm bad'));
    }
    $('strip').innerHTML = h.join('');
    // Alerts: TFDM's own notification text (gridlock) and recommendations awaiting a decision.
    const al = [];
    for (const n of (d.info && d.info.notifications) || []) al.push('<div>' + esc(n.text) + '</div>');
    for (const p of livePrograms()) {
      const st = p.adjustmentType ? p.adjustmentStatus : p.status;
      if (st === 'RECOMMENDED') al.push('<div>SMP ' + esc(p.id) + (p.adjustmentType ? ' ' + esc(title(p.adjustmentType)) : '') +
        ' recommended for ' + esc(p.constraint || '') + (p.start ? ' from ' + hhmm(p.start) + 'Z' : '') + '</div>');
    }
    $('alerts').innerHTML = al.join('');
    if (!d.key) $('alerts').innerHTML = '<div>No TFDM data for this airport.</div>';
  }

  // ── Departure queue graphs (User Guide Figure 5): actual length, predicted length, target and
  // thresholds, one graph for the airport queue and one per active runway ──
  function graph(rwy) {
    const d = data;
    const now = new Date(d.ts).getTime();
    const t0 = now - 60 * 60e3, t1 = now + Math.min(d.aheadMin, 120) * 60e3;
    const W = 460, L = 28, R = 8, T = 8, B = 18, H = 150;
    const x = (t) => L + (W - L - R) * (t - t0) / (t1 - t0);
    const hist = (d.history || []).filter((h) => new Date(h.t).getTime() >= t0);
    const actual = hist.map((h) => [new Date(h.t).getTime(), rwy ? (h.tfdmRwy || {})[rwy] : h.tfdm]).filter((p) => p[1] != null);
    const ours = hist.map((h) => [new Date(h.t).getTime(), rwy ? (h.rwy || {})[rwy] || 0 : h.taxi]);
    const pred = (d.predicted || []).map((p) => ({
      a: new Date(p.t).getTime(), b: p.end ? new Date(p.end).getTime() : new Date(p.t).getTime() + 15 * 60e3,
      v: rwy ? (p.rwy || {})[rwy] : p.n,
    })).filter((p) => p.v != null && p.b > t0 && p.a < t1);
    const res = resourceFor(rwy);
    const tq = res ? +res.tql : NaN, lo = res ? +res.lower : NaN, hi = res ? +res.upper : NaN;
    // An SMP on this resource carries the queue with it (proposed) and without it (metered).
    const prog = smpFor(rwy);
    const steps = (list) => (list || []).map((p) => ({
      a: new Date(p.start).getTime(), b: p.end ? new Date(p.end).getTime() : new Date(p.start).getTime() + 15 * 60e3,
      v: rwy ? (p.runways || {})[rwy] : p.airport,
    })).filter((p) => p.v != null && p.b > t0 && p.a < t1);
    const prop = prog ? steps(prog.proposed) : [];
    const vals = actual.map((p) => p[1]).concat(ours.map((p) => p[1]), pred.map((p) => p.v), prop.map((p) => p.v), [tq, hi].filter(isFinite));
    const vMax = Math.max(4, ...vals) + 1;
    const y = (v) => T + (H - T - B) * (1 - v / vMax);
    const o = ['<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="departure queue length ' + esc(rwy || 'airport') + '">'];
    const step = Math.max(1, Math.ceil(vMax / 5));
    for (let v = 0; v <= vMax; v += step) {
      o.push('<line class="grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '"/>' +
        '<text class="lbl" x="' + (L - 3) + '" y="' + (y(v) + 3) + '" text-anchor="end">' + v + '</text>');
    }
    for (let t = Math.ceil(t0 / 1800e3) * 1800e3; t <= t1; t += 1800e3) {
      o.push('<line class="grid" x1="' + x(t) + '" x2="' + x(t) + '" y1="' + T + '" y2="' + (H - B) + '"/>' +
        '<text class="lbl" x="' + x(t) + '" y="' + (H - 5) + '" text-anchor="middle">' + hhmm(new Date(t)) + '</text>');
    }
    if (isFinite(lo) && isFinite(hi) && hi > lo) o.push('<rect class="band" x="' + L + '" width="' + (W - L - R) + '" y="' + y(hi) + '" height="' + (y(lo) - y(hi)) + '"/>');
    if (isFinite(tq)) o.push('<line class="l-target" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(tq) + '" y2="' + y(tq) + '"><title>target queue length ' + tq + '</title></line>');
    if (pred.length) {
      const pts = [];
      for (const p of pred) pts.push(x(Math.max(p.a, t0)).toFixed(1) + ',' + y(p.v).toFixed(1), x(Math.min(p.b, t1)).toFixed(1) + ',' + y(p.v).toFixed(1));
      o.push('<polyline class="l-pred" points="' + pts.join(' ') + '"/>');
    }
    if (prop.length) {
      const pts = [];
      for (const p of prop) pts.push(x(Math.max(p.a, t0)).toFixed(1) + ',' + y(p.v).toFixed(1), x(Math.min(p.b, t1)).toFixed(1) + ',' + y(p.v).toFixed(1));
      o.push('<polyline class="l-prop" points="' + pts.join(' ') + '"><title>predicted queue with SMP ' + esc(prog.id) + '</title></polyline>');
    }
    const poly = (pts, cls) => { if (pts.length >= 2) o.push('<polyline class="' + cls + '" points="' + pts.map((p) => x(p[0]).toFixed(1) + ',' + y(p[1]).toFixed(1)).join(' ') + '"/>'); };
    poly(ours, 'l-ours');
    poly(actual, 'l-actual');
    o.push('<line class="ax" x1="' + L + '" x2="' + (W - R) + '" y1="' + (H - B) + '" y2="' + (H - B) + '"/>');
    o.push('<line class="ax" x1="' + L + '" x2="' + L + '" y1="' + T + '" y2="' + (H - B) + '"/>');
    o.push('<line class="now" x1="' + x(now) + '" x2="' + x(now) + '" y1="' + T + '" y2="' + (H - B) + '"/>');
    o.push('</svg>');
    const curr = actual.length ? actual[actual.length - 1][1] : null;
    return '<div class="sm-graph"><div class="gt">' + (rwy ? 'Runway ' + esc(rwy) : 'Airport') + (prog ? (/ACTIVE|AFFIRMED/.test(prog.status || '') ? ' With SMP' : ' Before SMP') : '') +
      '<small>' + (curr != null ? 'queue ' + curr : '') + (res ? '  TQL ' + esc(res.tql || '-') + ' (' + esc(res.lower || '-') + '-' + esc(res.upper || '-') + ')' : '') + '</small></div>' + o.join('') + '</div>';
  }

  function renderGraphs() {
    const d = data;
    const hasHist = (d.history || []).length, hasPred = (d.predicted || []).length;
    if (!hasHist && !hasPred) {
      $('graphs').innerHTML = '<div class="sm-empty">No queue history or prediction yet. The server samples the queue once a minute; TFDM publishes its predicted queue with its airport information.</div>';
      $('legend').innerHTML = '';
      return;
    }
    const active = d.runways.filter((r) => r.taxi.length || r.tfdmQueue || resourceFor(r.rwy) ||
      (d.predicted || []).some((p) => (p.rwy || {})[r.rwy]));
    const g = [graph(null)].concat(active.slice(0, 6).map((r) => graph(r.rwy)));
    $('graphs').innerHTML = g.join('');
    // In the order and colors of the User Guide's Figure 5 legend, then ours.
    $('legend').innerHTML =
      '<span><i style="border-color:#008000"></i>Target Queue Length</span>' +
      '<span><i class="b"></i>Target Queue Length Range</span>' +
      '<span><i style="border-color:#0f4d7e;border-top-width:3px"></i>Predicted Queue Length</span>' +
      '<span><i style="border-color:#00b3dc"></i>Actual Length with Metering</span>' +
      ((d.smp && (d.smp.programs || []).some((p) => (p.proposed || []).length)) ? '<span><i style="border-color:#0f4d7e;border-top-style:dashed"></i>Predicted with SMP (proposed)</span>' : '') +
      '<span><i style="border-color:#00b3dc;border-top-style:dashed"></i>Taxiing, from timestamps (ours)</span>';
  }

  function renderSched() {
    const d = data;
    const sched = d.schedule || [];
    const adr15 = d.info && +d.info.adr ? +d.info.adr / 4 : null;
    const max = Math.max(1, ...sched.map((b) => b.n), adr15 || 0);
    const cap = adr15 ? '<div class="cap" style="bottom:calc(16px + ' + (80 * adr15 / max).toFixed(1) + '%)" title="ADR ' + esc(d.info.adr) + '/h = ' + adr15 + ' per 15 min"></div>' : '';
    $('sched').innerHTML = sched.length ? cap + sched.map((b) => '<div class="bin' + (adr15 && b.n > adr15 ? ' over' : '') + '" title="' + hhmm(b.t) + 'Z: ' + b.n + ' ' +
      esc(Object.entries(b.rwy || {}).map(([k, v]) => (k || '--') + ' ' + v).join(', ')) + '">' +
      '<span class="n">' + (b.n || '') + '</span><div class="bar" style="height:' + (80 * b.n / max).toFixed(1) + '%"></div>' +
      '<span class="t">' + hhmm(b.t) + '</span></div>').join('') : '<div class="sm-empty">No ETOTs in the window.</div>';
  }

  // TMAT entry compliance: minutes the flight entered the movement area after (+) or before (-)
  // its TMAT. The real compliance window is an SMP parameter (tmatComplianceWindow) when published.
  function tmatDeltaCell(f) {
    if (f.tmatDelta == null) return '<td class="n tm">' + (f.tmat ? hhmm(f.tmat) : '') + '</td>';
    const d = f.tmatDelta;
    return '<td class="n ' + (Math.abs(d) <= 5 ? 'ok' : 'warn') + '" title="entered the movement area ' +
      Math.abs(d).toFixed(1) + ' min ' + (d >= 0 ? 'after' : 'before') + ' TMAT ' + hhmm(f.tmat) + 'Z">' +
      (d > 0 ? '+' : '') + min(d) + '</td>';
  }
  // Sequencer columns (taxi-seq.js, ported from vatflow by Matt): suggested position, the
  // separation that sets the gap ahead, and the release time it works out to.
  const SEP_LABEL = { first: 'FIRST', diverge: 'DIV 1 NM', same: 'TRAIL 3 NM', unknown: 'TRAIL 3 NM', wake: 'WAKE', simul: '--' };
  function sepText(slot) {
    const p = slot.pair || {};
    if (p.kind === 'wake') return 'WAKE ' + Math.round(p.sec / 60) + ' MIN';
    if (p.rule === '3-9-6a') return 'RWY SEP';
    return SEP_LABEL[p.kind] || '';
  }
  function chip(f) {
    const b = f.brg == null ? NaN : +f.brg;
    const t = isFinite(b) ? 'course ' + Math.round(b) + '\u00b0 ' + window.TaxiSeq.compassOf(b) + ' from the field' : 'fix not found in NASR';
    return '<span class="crs" style="background:' + window.TaxiSeq.courseColor(b) + '" title="' + t + '"></span>';
  }
  function seqSummary(plan) {
    if (!plan) return '';
    const r = plan.result;
    const bits = ['Sequencer'];
    bits.push(r.moves.length ? 'saves ' + window.TaxiSeq.fmtSec(r.savedSec) + ' of total wait' : 'order already best');
    bits.push('in trail ' + r.fcfs.trail + ' \u2192 ' + r.best.trail);
    for (const m of r.moves) bits.push(esc(m.id) + ' ahead of ' + esc(m.ahead.join(', ')));
    if (plan.lastDep) bits.push('last off ' + esc(plan.lastDep.id) + ' ' + window.TaxiSeq.fmtSec(plan.lastDep.agoSec) + ' ago');
    return '<div class="sm-seq">' + bits.join(' \u00b7 ') + '</div>';
  }
  function renderClocks(sp) {
    const el = $('clocks');
    if (!sp) { el.innerHTML = ''; return; }
    const open = Object.entries(sp.clocks).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]);
    el.innerHTML = open.length
      ? '<span class="k" title="time until a departure to this fix is 3 miles in trail behind the last one to it (JO 7110.65 5-5-4)">Fix clocks</span>' +
        open.map(([k, s]) => '<span>' + esc(k.replace(/^G:/, 'GATE ')) + ' <b>' + window.TaxiSeq.fmtSec(s) + '</b></span>').join('')
      : '';
  }
  function taxiTable(rows, plan) {
    if (!rows.length) return '<div class="sm-empty">No departures taxiing.</div>';
    const slots = new Map(), pos = new Map(), moved = new Map();
    if (plan) {
      plan.result.best.slots.forEach((sl) => slots.set(sl.id, sl));
      plan.result.order.forEach((it, i) => pos.set(it.id, i + 1));
      plan.result.moves.forEach((m) => moved.set(m.id, m));
    }
    const metered = rows.some((f) => f.tmat);
    const hasWait = rows.some((f) => f.queueWait != null);
    const h = ['<div class="sm-wrap"><table class="sm-t"><tr><th>Seq</th><th>ACID</th><th>Type</th><th>Dest</th><th>Fix</th><th>Spot</th><th>State</th>' +
      '<th title="minutes since movement-area entry">Taxi</th>' +
      (hasWait ? '<th title="TFDM estimated departure queue waiting time, minutes">Q Wait</th>' : '') +
      '<th title="estimated takeoff time">ETOT</th>' +
      (metered ? '<th title="movement-area entry minus TMAT, minutes">TMAT &Delta;</th>' : '') +
      '<th title="TFDM delay, minutes">Dly</th>' +
      (plan ? '<th class="sq" title="suggested position in the departure order (sequencer)">Sugg</th>' +
        '<th class="sq" title="separation that sets the gap ahead of this departure, JO 7110.65">Sep</th>' +
        '<th class="sq" title="suggested takeoff roll, minutes:seconds from now">Rel</th>' : '') +
      '<th>TMI</th></tr>'];
    rows.forEach((f, ix) => {
      const sl = plan ? slots.get(f.cs || '?') : null;
      const mv = plan ? moved.get(f.cs || '?') : null;
      const seqCells = !plan ? '' :
        '<td class="n sq' + (mv ? ' up' : '') + '"' + (mv ? ' title="ahead of ' + esc(mv.ahead.join(', ')) + '"' : '') + '>' +
          (pos.get(f.cs || '?') || '') + (mv ? '\u25b2' : '') + '</td>' +
        '<td class="sq k-' + (sl ? sl.pair.kind : '') + '">' + (sl ? sepText(sl) : '') + '</td>' +
        '<td class="n sq' + (sl && sl.held ? ' warn' : '') + '"' + (sl && sl.held ? ' title="held for a departure already gone"' : '') + '>' +
          (sl ? window.TaxiSeq.fmtSec(sl.t) : '') + '</td>';
      h.push('<tr class="' + (f.inTrail ? 'it' : '') + '">' +
        '<td class="n dim">' + (f.seq != null ? f.seq : ix + 1) + '</td>' +
        '<td class="cs">' + esc(f.cs) + exemptTag(f) + '</td><td>' + esc(f.type) + '</td><td>' + esc(lid(f.dest)) + '</td>' +
        '<td>' + (plan ? chip(f) : '') + esc(f.fix || f.seqFix) + (f.inTrail ? '<span class="tag it" title="same departure fix as the flight ahead">IN TRAIL</span>' : '') + '</td>' +
        '<td>' + esc(f.spot) + '</td>' + stateCell(f) +
        '<td class="n ' + taxiCls(f.taxiMin) + '">' + min(f.taxiMin) + '</td>' +
        (hasWait ? '<td class="n">' + min(f.queueWait) + '</td>' : '') +
        '<td>' + hhmm(f.est) + '</td>' + (metered ? tmatDeltaCell(f) : '') +
        delayCell(f.delay) + seqCells + tmiCell(f) + '</tr>');
    });
    h.push('</table></div>');
    return h.join('');
  }

  // EXOT with its parts on hover: stand to spot, spot to the runway queue, wait in the queue.
  function exotCell(f) {
    const parts = [['ramp', f.rampTransit], ['spot to queue', f.spotToQueue], ['queue', f.queueWait]].filter((p) => p[1] != null);
    return '<td class="n dim"' + (parts.length ? ' title="' + parts.map((p) => p[0] + ' ' + min(p[1]) + ' min').join(', ') + '"' : '') + '>' +
      min(f.tfdmTaxiOut) + '</td>';
  }

  // TFDM's demand forecast for one runway: the interval under way (or the next one), all of them on hover.
  function demandStat(rwy) {
    const now = new Date(data.ts).getTime();
    const list = ((data.info && data.info.demand) || []).map((q) => ({ q, r: (q.runways || []).find((x) => x.rwy === rwy) }))
      .filter((x) => x.r && new Date(x.q.end || x.q.start).getTime() > now);
    if (!list.length) return '';
    const txt = (r) => (r.dep != null ? r.dep : '--') + ' dep / ' + (r.arr != null ? r.arr : '--') + ' arr';
    return '<span class="st" title="' + esc('TFDM demand forecast\n' + list.map((x) => hhmm(x.q.start) + '-' + hhmm(x.q.end) + 'Z  ' + txt(x.r)).join('\n')) + '">' +
      'Demand ' + hhmm(list[0].q.start) + 'Z <em>' + txt(list[0].r) + '</em></span>';
  }

  function renderRunways() {
    const d = data;
    const showEmpty = $('empty').checked;
    let sp = null;
    if ($('seq').checked && window.TaxiSeq) {
      try { sp = window.TaxiSeq.planAll(d); } catch (e) { console.error('sequencer', e); }
    }
    renderClocks(sp);
    const cards = [], idle = [];
    for (const r of d.runways) {
      const active = r.taxi.length || r.gate || r.departedLastHour;
      if (!active && !showEmpty) { idle.push(r.rwy + (r.closed ? ' (closed)' : '')); continue; }
      const fixes = Object.entries(r.fixes || {});
      const mismatch = r.tfdmQueue != null && r.tfdmQueue !== r.taxi.length;
      // A closure TFDM lists on a runway that is plainly in use is shown as what TFDM says.
      const closedTag = !r.closed ? '' : active
        ? '<span class="tag soft" title="TFDM lists this runway as closed, but flights are using it">TFDM: Closed</span>'
        : '<span class="tag">Closed</span>';
      cards.push('<div class="sm-rwy' + (r.closed && !active ? ' closed' : '') + '">' +
        '<div class="sm-rh"><b>' + esc(r.rwy) + '</b>' + closedTag +
        '<span class="st">Taxiing <em>' + r.taxi.length + '</em></span>' +
        '<span class="st" title="TFDM\'s own runway queue length">TFDM queue <em class="' + (mismatch ? 'mis' : '') + '">' + (r.tfdmQueue != null ? r.tfdmQueue : '--') + '</em></span>' +
        '<span class="st">At stand <em>' + r.gate + '</em></span>' +
        '<span class="st">Dep/hr <em>' + r.departedLastHour + '</em></span>' +
        '<span class="st" title="median measured ramp-to-runway, last hour">Taxi <em>' + (r.taxiMedian != null ? min(r.taxiMedian, 1) : '--') + '</em></span>' + demandStat(r.rwy) + '</div>' +
        (fixes.length ? '<div class="sm-fix" title="departure fixes queued on this runway, taxiing plus at stand">' +
          fixes.map(([k, v]) => '<span>' + esc(k) + '<i>' + v + '</i></span>').join('') + '</div>' : '') +
        (sp && sp.plans[r.rwy] ? seqSummary(sp.plans[r.rwy]) : '') +
        taxiTable(r.taxi, sp ? sp.plans[r.rwy] : null) + '</div>');
    }
    const un = Array.from(d.unassigned || []);
    if (un.length) cards.push('<div class="sm-rwy"><div class="sm-rh"><b>--</b><span class="st">no runway assigned or predicted</span></div>' + taxiTable(un) + '</div>');
    $('rwys').innerHTML = cards.length ? cards.join('') : '<div class="sm-empty">No departure activity in the window.</div>';
    $('idle').textContent = idle.length ? 'No activity: ' + idle.join('  ') : '';
  }

  function renderGate() {
    const rows = Array.from(data.gate || []);
    if (!rows.length) { $('gate').innerHTML = '<tr><td class="empty">No departures at stand in the window.</td></tr>'; return; }
    // TOBT, TMAT and metering hold exist only for flights in a surface metering program, so
    // their columns appear only when some flight carries them.
    const has = (k) => rows.some((f) => f[k] != null);
    const cTobt = has('tobt'), cTmat = has('tmat'), cHold = has('meteringHold'), cEobt = has('eobt');
    const h = ['<tr><th>ACID</th><th>Type</th><th>Dest</th><th>State</th>' +
      '<th title="initial off-block time: the first EOBT the operator gave">IOBT</th>' +
      (cEobt ? '<th title="earliest off-block time (operator)">EOBT</th>' : '') +
      (cTobt ? '<th title="target off-block time = TMAT minus ramp transit time">TOBT</th>' : '') +
      (cTmat ? '<th title="target movement area entry time">TMAT</th>' : '') +
      (cHold ? '<th title="metering hold: TOBT minus EOBT, minutes">Hold</th>' : '') +
      '<th>Rwy</th><th>Fix</th><th>Spot</th>' +
      '<th title="clearance delivered">CLR</th><th title="estimated takeoff time">ETOT</th>' +
      '<th title="total estimated taxi-out, stand to takeoff, minutes">EXOT</th><th title="TFDM delay, minutes">Dly</th><th>TMI</th></tr>'];
    for (const f of rows) {
      h.push('<tr><td class="cs">' + esc(f.cs) + exemptTag(f) + '</td><td>' + esc(f.type) + '</td><td>' + esc(lid(f.dest)) + '</td>' +
        stateCell(f) + '<td>' + hhmm(f.offBlock) + '</td>' +
        (cEobt ? '<td>' + hhmm(f.eobt) + '</td>' : '') +
        (cTobt ? '<td class="tm">' + hhmm(f.tobt) + '</td>' : '') +
        (cTmat ? '<td class="tm">' + hhmm(f.tmat) + '</td>' : '') +
        (cHold ? '<td class="n">' + min(f.meteringHold) + '</td>' : '') +
        '<td>' + esc(f.rwy) + '</td><td>' + esc(f.fix) + '</td><td>' + esc(f.spot) + '</td>' +
        '<td class="' + (f.clearance ? 'ok' : 'dim') + '">' + (f.clearance ? hhmm(f.clearance) : '--') + '</td>' +
        '<td>' + hhmm(f.est) + '</td>' + exotCell(f) + delayCell(f.delay) + tmiCell(f) + '</tr>');
    }
    $('gate').innerHTML = h.join('');
  }

  function renderDeparted() {
    const t = data.taxiOut || {};
    const bins = t.bins || [];
    const max = Math.max(1, ...bins.map((b) => b.n));
    const nowMs = new Date(data.ts).getTime();
    $('trend').innerHTML = bins.map((b) => {
      const start = new Date(b.t).getTime();
      const cur = nowMs >= start && nowMs < start + 900000;
      return '<div class="b' + (cur ? ' now' : '') + '" title="' + b.n + ' departures' + (b.avg != null ? ', avg taxi ' + min(b.avg, 1) + ' min' : '') + '">' +
        '<span class="avg">' + (b.avg != null ? min(b.avg, 1) : '') + '</span>' +
        '<span class="n">' + (b.n || '') + '</span>' +
        '<div class="bar" style="height:' + Math.round(65 * b.n / max) + '%"></div>' +
        '<span class="t">' + hhmm(b.t) + '</span></div>';
    }).join('');

    const rows = Array.from(data.departed || []);
    if (!rows.length) { $('dep').innerHTML = '<tr><td class="empty">No departures in the window.</td></tr>'; return; }
    const h = ['<tr><th title="runway entry">Off</th><th>ACID</th><th>Type</th><th>Dest</th><th>Rwy</th><th>Fix</th>' +
      '<th title="movement-area entry">AMAT</th><th title="runway queue entry">AQET</th><th title="measured movement-area entry to runway, minutes">Taxi</th>' +
      '<th title="TFDM total estimated taxi-out (EXOT), stand to takeoff, minutes">EXOT</th><th title="movement-area entry minus TMAT, minutes">TMAT &Delta;</th><th title="TFDM delay, minutes">Dly</th></tr>'];
    for (const f of rows) {
      h.push('<tr><td>' + hhmm(f.rwyEntry) + '</td><td class="cs">' + esc(f.cs) + exemptTag(f) + '</td><td>' + esc(f.type) + '</td>' +
        '<td>' + esc(lid(f.dest)) + '</td><td>' + esc(f.rwy) + '</td><td>' + esc(f.fix) + '</td>' +
        '<td>' + hhmm(f.moveArea) + '</td><td>' + hhmm(f.queueEntry) + '</td><td class="n ' + taxiCls(f.taxiMin) + '">' + min(f.taxiMin, 1) + '</td>' +
        exotCell(f) + tmatDeltaCell(f) + delayCell(f.delay) + '</tr>');
    }
    $('dep').innerHTML = h.join('');
  }

  // ── Time formats: the grid shows DDHHMM (271452), the dialogs MM/DD/YYYY HH:MM ──
  function ddhhmm(t) {
    const d = new Date(t || '');
    if (!t || isNaN(d)) return '';
    return String(d.getUTCDate()).padStart(2, '0') + hhmm(d);
  }
  function mdy(t) {
    const d = new Date(t || '');
    if (!t || isNaN(d)) return '';
    return String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0') + '/' + d.getUTCFullYear() +
      ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  }
  const DASH = '--';   // what the real grid shows for a value it does not have

  // ── Dialogs: the dark Surface Manager dialog (title #48433d, body #524d47). All read only:
  // nothing can be sent back to TFDM over SWIM. ──
  function dlg(id, ttl, body, footL, footR, status) {
    let el = document.getElementById('dlg-' + id);
    const fresh = !el;
    if (fresh) { el = document.createElement('div'); el.className = 'sm-dlg'; el.id = 'dlg-' + id; $('dlgs').appendChild(el); }
    el.innerHTML = '<div class="dt"><span class="dti">&#9638;</span><span class="dtt">' + esc(ttl) + '</span>' +
      (status ? '<span class="dts">' + esc(status) + '</span>' : '') + '<button type="button" class="x" data-close title="Close">&times;</button></div>' +
      '<div class="db">' + body + '</div><div class="df"><span>' + (footL || '') + '</span><span>' + (footR || '') + '</span></div>';
    if (fresh) {
      const n = document.querySelectorAll('.sm-dlg').length;
      el.style.left = Math.max(10, Math.min(window.innerWidth - 520, 80 + n * 24)) + 'px';
      el.style.top = (window.scrollY + 70 + n * 24) + 'px';
    }
    el.style.zIndex = String(20 + document.querySelectorAll('.sm-dlg').length + (++zTop));
    return el;
  }
  let zTop = 0;
  const RO = ' title="read only: nothing can be sent back to TFDM" disabled';
  function inp(v, w) { return '<input class="ro" readonly value="' + esc(v == null ? '' : v) + '"' + (w ? ' style="width:' + w + 'px"' : '') + '>'; }
  function spin(v, unit) { return '<span class="spin">' + inp(v, 46) + '<i>&#8661;</i></span>' + (unit ? ' <span class="u">' + unit + '</span>' : ''); }
  function chk(on, lbl) { return '<label class="ck"><input type="checkbox" disabled' + (on ? ' checked' : '') + '> ' + lbl + '</label>'; }
  function radio(on, lbl) { return '<label class="ck"><input type="radio" disabled' + (on ? ' checked' : '') + '> ' + lbl + '</label>'; }
  function grp(lbl, body, cls) { return '<fieldset class="g ' + (cls || '') + '"><legend>' + lbl + '</legend>' + body + '</fieldset>'; }
  function frow(lbl, ctl) { return '<div class="fr"><span class="fl">' + lbl + '</span><span class="fc">' + ctl + '</span></div>'; }

  // ── SMP Manager: the SMP fields the User Guide (p.37) and DOUG (p.26-27) list ──
  function renderSmp() {
    const progs = Array.from((data.smp && data.smp.programs) || []);
    if (!progs.length) {
      $('smpt').innerHTML = '<tr><td class="empty">No surface metering program has been published for this airport' +
        (data.smp ? '' : ' since the server started') + '. TFDM publishes recommended, affirmed, active and ended programs on its SMP service.</td></tr>';
      $('smpdetail').hidden = true;
    } else {
      // Programs first, each followed by its adjustments.
      const base = progs.filter((p) => !p.adjustmentType && !p.adjustmentStatus);
      const adj = progs.filter((p) => p.adjustmentType || p.adjustmentStatus);
      const order = [];
      for (const p of base) { order.push(p); for (const a of adj) if (a.id === p.id) order.push(a); }
      for (const a of adj) if (!order.includes(a)) order.push(a);
      if (!selSmp || !order.some((p) => p.key === selSmp)) selSmp = (order.find((p) => !p.ended) || order[0]).key;
      const h = ['<tr><th>SMP ID</th><th>Status</th><th>Constraint Type</th><th>Constraint</th><th>Start Time</th><th>End Time</th>' +
        '<th>Number of Flights Affected</th>' +
        '<th title="average metering hold with / without the SMP, minutes">Avg. Metering Hold</th>' +
        '<th title="maximum metering hold with / without the SMP, minutes">Max. Metering Hold</th>' +
        '<th title="average time in queue with / without the SMP, minutes">Avg. Time in Queue</th>' +
        '<th title="predicted gate conflicts with / without the SMP">Gate Conflicts</th>' +
        '<th>Probability of Extension</th><th>SMP Reason</th></tr>'];
      const pair = (a, b, digits) => a == null && b == null ? '' : (a == null ? '-' : min(a, digits)) + ' / ' + (b == null ? '-' : min(b, digits));
      for (const p of order) {
        const isAdj = !!(p.adjustmentType || p.adjustmentStatus);
        const st = isAdj ? p.adjustmentStatus : p.status;
        const cls = (p.ended ? 'dim' : st === 'ACTIVE' ? 'active' : '') + (p.key === selSmp ? ' sel' : '');
        h.push('<tr class="' + cls + '" data-smp="' + esc(p.key) + '"><td class="cs">' + (isAdj ? '&#8627; ' + esc(title(p.adjustmentType || 'Adjustment')) : esc(p.id)) + '</td>' +
          '<td class="' + (st === 'RECOMMENDED' ? 'warn' : '') + '">' + esc(title(st)) + '</td>' +
          '<td>' + esc(title(p.constraintType)) + '</td><td>' + esc(p.constraint) + '</td>' +
          '<td>' + ddhhmm(p.start) + '</td><td>' + ddhhmm(p.end) + '</td>' +
          '<td class="n">' + esc(p.flightsAffected) + '</td>' +
          '<td class="n">' + pair(p.avgHold, p.avgHoldWithout, 1) + '</td>' +
          '<td class="n">' + pair(p.maxHold, p.maxHoldWithout, 1) + '</td>' +
          '<td class="n">' + pair(p.avgQueue, p.avgQueueWithout, 1) + '</td>' +
          '<td class="n">' + esc(p.gateConflicts == null && p.gateConflictsWithout == null ? '' : (p.gateConflicts || '-') + ' / ' + (p.gateConflictsWithout || '-')) + '</td>' +
          '<td>' + esc(title(p.extensionProbability)) + '</td><td>' + esc(p.reason) + '</td></tr>');
      }
      $('smpt').innerHTML = h.join('');
      renderSmpDetail(order.find((p) => p.key === selSmp));
    }
    const notes = [];
    for (const n of (data.smp && data.smp.notifications) || [])
      notes.push('<div><b>' + hhmm(n.at) + 'Z</b>' + esc(n.kind) + (n.text ? ': ' + esc(n.text) : '') + '</div>');
    for (const n of (data.info && data.info.notifications) || [])
      notes.push('<div><b>' + hhmm(n.at) + 'Z</b>' + esc(n.kind) + ': ' + esc(n.text) + '</div>');
    $('notes').innerHTML = notes.length ? notes.join('') : '<div class="sm-empty">No notifications.</div>';
  }

  // One SMP: its flight list with TMATs and its queue with and without the program.
  function renderSmpDetail(p) {
    if (!p) { $('smpdetail').hidden = true; return; }
    $('smpdetail').hidden = false;
    $('smpdtitle').textContent = 'SMP ' + p.id + (p.adjustmentType ? ' ' + title(p.adjustmentType) : '') + ' :: ' + (p.constraint || '');
    const q = (list) => (list || []).map((x) => {
      const v = x.runways && p.constraint && x.runways[p.constraint] != null ? x.runways[p.constraint] : x.airport;
      return v == null ? '' : '<span>' + hhmm(x.start) + ' <b>' + v + '</b></span>';
    }).join('');
    const fl = p.flights || [];
    $('smpd').innerHTML =
      '<div class="sm-qrow"><span class="k">Predicted queue without SMP (metered)</span>' + (q(p.metered) || '<span class="dim">not published</span>') + '</div>' +
      '<div class="sm-qrow"><span class="k">Predicted queue with SMP (proposed)</span>' + (q(p.proposed) || '<span class="dim">not published</span>') + '</div>' +
      '<div class="sm-wrap"><table class="sm-t"><tr><th>ACID</th><th>Origin</th><th>Destination</th><th>TMAT</th></tr>' +
      (fl.length ? fl.map((f) => '<tr><td class="cs">' + esc(f.cs) + '</td><td>' + esc(lid(f.dep)) + '</td><td>' + esc(lid(f.dest)) + '</td><td class="tm">' + hhmm(f.tmat) + '</td></tr>').join('')
        : '<tr><td class="empty" colspan="4">No flight list published for this program.</td></tr>') + '</table></div>';
  }

  // ── Edit SMP Parameters (SMP tech talk Part 2, slide 12): exact labels and layout, read only.
  // The DOUG element name behind each field is tried in order; a field TFDM has not published
  // stays empty. ──
  function param(keys) {
    const p = (data && data.smp && data.smp.parameters) || {};
    for (const k of keys) if (p[k] != null) return p[k];
    return null;
  }
  function pMin(keys) {
    const v = param(keys);
    if (v == null) return '';
    const m = isoMin(v);
    return m != null ? min(m) : v;
  }
  function pBool(keys) { return param(keys) === 'true'; }
  function openSmpParams() {
    const left =
      grp('SMP Planning',
        frow('SMP Lead Time', spin(pMin(['smpLeadTime', 'leadTime']), 'min')) +
        frow('Planning Horizon', spin(pMin(['planningHorizon']), 'min')) +
        frow('Static Time Horizon', spin(pMin(['staticTimeHorizon']), 'min')) +
        grp('Notification Thresholds',
          frow('Unscheduled Flights Over UDB', spin(param(['unscheduledFlightsUpperThreshold']) || '', 'flts/hr')) +
          frow('Unscheduled Flights Under UDB', spin(param(['unscheduledFlightsLowerThreshold']) || '', 'flts/hr')), 'sub')) +
      grp('SMP Exemptions',
        chk(pBool(['deicingMeteringExempt', 'exemptDeicingFlights']), 'Exempt Deicing Flights From Metering') +
        '<div class="inner">' + chk(pBool(['cfrMeteringExempt']), 'Default Exempt CFR Flights From Metering') +
        frow('Reason for Change', inp('', 220)) + '</div>');
    const right = grp('SMP Adjustments',
      chk(pBool(['compressionAutomaticAffirmation']), 'Compression Automatic Affirmation') +
      chk(pBool(['reassignmentAutomaticAffirmation']), 'Reassignment Automatic Affirmation') + '<hr>' +
      frow('Extension Evaluation Interval', spin(pMin(['extensionEvaluationInterval']), 'min')) +
      frow('SMP Deferral Lead Time', spin(pMin(['deferralLeadTime']), 'min')) +
      frow('SMP Deferral Timeout', spin(pMin(['deferralTimeout', 'smpDeferralTimeout']), 'min')) +
      frow('Average Metering Hold Threshold', spin(param(['averageMeteringHoldThreshold']) || '', '%')) +
      frow('Flights Affected Threshold', spin(param(['flightsAffectedThreshold']) || '', '%')) +
      frow('Reclamation Window', spin(pMin(['reclamationWindow']), 'min')) +
      frow('Protection Period', spin(pMin(['protectionPeriod']), 'min')) +
      frow('Flight Suspension Time', spin(pMin(['flightSuspensionTime']), 'min')) +
      frow('Flight Suspension Warning Time', spin(pMin(['flightSuspensionWarningTime']), 'min')), 'adj');
    const ro = (v) => '<span class="rov">' + (v === '' ? '&nbsp;' : esc(v)) + '</span> min';
    const bottom = grp('TMAT Adjustments',
      '<div class="two"><div>' +
        frow('TMAT Compliance Lower Window', ro(pMin(['tmatComplianceLowerWindow']))) +
        frow('TMAT Compliance Upper Window', ro(pMin(['tmatComplianceUpperWindow', 'tmatComplianceWindow']))) +
      '</div><div>' +
        frow('Compression Minimum Time', spin(pMin(['compressionMinimumTMATAdjustmentTime']), 'min')) +
        frow('Reassignment of TMATs Minimum Time', ro(pMin(['minimumTMATAdjustmentTime']))) +
      '</div></div>', 'wide');
    const has = data && data.smp && data.smp.parameters;
    dlg('smpp', 'Edit SMP Parameters',
      '<div class="smpp"><div>' + left + '</div><div>' + right + '</div>' + bottom + '</div>' +
      (has ? '' : '<div class="dnote">TFDM has not published SMP parameters for this airport, so every field is empty.</div>'),
      '<button type="button"' + RO + '>Save As</button><button type="button"' + RO + '>Load</button><button type="button"' + RO + '>Reset All</button>',
      '<button type="button" disabled>Apply</button><button type="button" data-close>Close</button>', 'Status : Current');
  }

  // ── Airport Configuration (SMP tech talk Part 1, slide 14): one row per configuration, the
  // per-runway values stacked as lines inside the runway cells (dark green), airport-level values
  // in gray. Values the feed does not carry show "--" as the real grid does. ──
  function configs() {
    const i = data.info || {};
    const out = [];
    const cur = i.current || (i.config ? { name: i.config, aar: i.aar, adr: i.adr, runways: [] } : null);
    if (cur) out.push({ cfg: cur, status: 'Active' });
    for (const s of i.scheduled || []) out.push({ cfg: s, status: 'Scheduled' });
    return out;
  }
  // The SMP metering configuration that goes with an airport configuration: the current one for
  // the active configuration, a scheduled one with the same start for a scheduled configuration.
  function smpCfgFor(row) {
    if (!data.smp) return null;
    if (row.status === 'Active') return data.smp.config || null;
    return (data.smp.scheduled || []).find((c) => c.start && row.cfg.start && new Date(c.start).getTime() === new Date(row.cfg.start).getTime()) || null;
  }
  function meteringMode(c) {
    if (!c || !c.mode) return DASH;
    return /RUNWAY|MULTIPLE/.test(c.mode) ? 'RUNWAY' : /AIRPORT|SINGLE/.test(c.mode) ? 'AIRPORT' : c.mode;
  }
  function resIn(c, rwy) {
    return c && c.resources ? c.resources.find((r) => r.constraint && rwy && r.constraint.toUpperCase() === rwy.toUpperCase()) || null : null;
  }
  function renderConfig() {
    const i = data.info || {};
    const closed = new Set(((i.closedRunways) || []).map((r) => r.toUpperCase()));
    const obs = Object.fromEntries(data.runways.map((r) => [r.rwy, r.departedLastHour]));
    const udb = param(['unscheduledDemandBuffer']);
    const udbPct = (data.smp && data.smp.udbPercent) || {};
    const cols = ['Status', 'Start Time', 'Name', 'Op Cond', 'Runway(s)', 'Blocking', 'Rwy Closure', 'RAR', 'RDR', 'RDR Obs', 'RDR Acc (%)',
      'RwyUDB (%)', 'AAR', 'ADR', 'UDB (flts/hr)', 'Metering Mode', 'TQL', 'TQLLT', 'TQLUT'];
    const tips = { RAR: 'runway arrival rate', RDR: 'runway departure rate', 'RDR Obs': 'departures off the runway in the last hour (our count)',
      'RDR Acc (%)': 'RDR accuracy: not on the feed', Blocking: 'not on the feed', 'RwyUDB (%)': 'share of the unscheduled demand buffer per runway',
      TQL: 'target queue length', TQLLT: 'target queue length lower threshold', TQLUT: 'target queue length upper threshold', 'Op Cond': 'operating condition (IMC/VMC)' };
    const h = ['<tr>' + cols.map((c) => '<th' + (tips[c] ? ' title="' + tips[c] + '"' : '') + '>' + c + '</th>').join('') + '</tr>'];
    const rows = configs();
    if (selCfg >= rows.length) selCfg = 0;
    rows.forEach((row, ix) => {
      const c = row.cfg, sc = smpCfgFor(row);
      const rws = (c.runways || []).map((r) => r.rwy);
      const lines = (f) => rws.length ? rws.map((r) => '<div>' + f(r) + '</div>').join('') : DASH;
      const rw = (r) => (c.runways || []).find((x) => x.rwy === r) || {};
      const act = row.status === 'Active';
      h.push('<tr class="cfgrow' + (ix === selCfg ? ' sel' : '') + '" data-cfg="' + ix + '">' +
        '<td>' + row.status + '</td><td>' + (ddhhmm(c.start) || DASH) + '</td><td>' + esc(c.name || c.id || DASH) + '</td>' +
        '<td>' + esc(c.opCond || DASH) + '</td>' +
        '<td class="rw">' + lines((r) => esc(r)) + '</td>' +
        '<td class="rw">' + lines(() => DASH) + '</td>' +
        '<td class="rw">' + lines((r) => closed.has(r.toUpperCase()) ? 'Closed' : '') + '</td>' +
        '<td class="rw">' + lines((r) => esc(rw(r).rar || DASH)) + '</td>' +
        '<td class="rw">' + lines((r) => esc(rw(r).rdr || DASH)) + '</td>' +
        '<td class="rw">' + lines((r) => act && obs[r] != null ? obs[r] : DASH) + '</td>' +
        '<td class="rw">' + lines(() => DASH) + '</td>' +
        '<td class="rw">' + lines((r) => act && udbPct[r] != null ? esc(udbPct[r]) : DASH) + '</td>' +
        '<td>' + esc(c.aar || DASH) + '</td><td>' + esc(c.adr || DASH) + '</td>' +
        '<td>' + (act && udb != null ? esc(udb) : DASH) + '</td>' +
        '<td>' + meteringMode(sc) + '</td>' +
        ['tql', 'lower', 'upper'].map((k) => '<td class="rw">' + lines((r) => { const x = resIn(sc, r); return x && x[k] != null ? esc(x[k]) : DASH; }) + '</td>').join('') +
        '</tr>');
    });
    if (!rows.length) h.push('<tr><td class="empty" colspan="19">TFDM has not published an airport configuration for this airport.</td></tr>');
    $('cfg').innerHTML = h.join('');

    const cl = i.closures || [];
    $('closures').innerHTML = cl.length
      ? '<tr><th>Closure Name</th><th>State</th><th>Regions</th><th>Resource</th><th>Closure Start</th><th>Closure End</th></tr>' + cl.map((x) =>
        '<tr><td class="cs">' + esc(x.name || x.id) + '</td><td>' + esc(title(x.state)) + '</td><td>' + esc((x.kinds || []).filter((k) => k !== 'closed').map(title).join(', ')) + '</td>' +
        '<td>' + esc((x.regions || []).join('|')) + '</td><td>' + ddhhmm(x.start) + '</td><td>' + ddhhmm(x.end) + '</td></tr>').join('')
      : '<tr><td class="empty">No closures published.</td></tr>';
  }

  // Edit Airport Configuration (Part 1 slide 14) for the selected row, read only. A scheduled
  // configuration opens the same dialog; the Schedule New dialog (Part 2 slide 13) differs only
  // in its date picker and buttons, and scheduling is not possible from here.
  function openCfgEdit() {
    const rows = configs();
    const row = rows[selCfg];
    if (!row) { dlg('cfge', 'Edit Airport Configuration', '<div class="dnote">TFDM has not published an airport configuration for this airport.</div>', '', '<button type="button" data-close>Cancel</button>'); return; }
    const c = row.cfg, sc = smpCfgFor(row);
    const rws = c.runways || [];
    const sum = (k) => rws.reduce((a, r) => a + (+r[k] || 0), 0);
    const aarSum = rws.length && +c.aar === sum('rar'), adrSum = rws.length && +c.adr === sum('rdr');
    const udbPct = (data.smp && data.smp.udbPercent) || {};
    const rwt = '<table class="dt-t"><tr><th></th><th>Active</th><th>RAR</th><th>RDR</th><th>Blocking</th><th>UDB %</th></tr>' +
      (rws.length ? rws.map((r) => '<tr><td>' + esc(r.rwy) + '</td><td><input type="checkbox" disabled checked></td><td>' + esc(r.rar || '') + '</td><td>' + esc(r.rdr || '') + '</td>' +
        '<td><input type="checkbox" disabled></td><td>' + esc(row.status === 'Active' && udbPct[r.rwy] != null ? udbPct[r.rwy] : '') + '</td></tr>').join('') : '<tr><td colspan="6">&nbsp;</td></tr>') + '</table>';
    const mode = meteringMode(sc);
    const mt = '<table class="dt-t"><tr><th>Runways</th><th>TQL</th><th>TQLLT</th><th>TQLUT</th></tr>' +
      ((sc && sc.resources && sc.resources.length) ? sc.resources.map((r) => '<tr><td>' + esc(r.constraint || 'Airport') + '</td><td>' + esc(r.tql || '') + '</td><td>' + esc(r.lower || '') + '</td><td>' + esc(r.upper || '') + '</td></tr>').join('')
        : '<tr><td colspan="4">&nbsp;</td></tr>') + '</table>';
    const fx = Object.entries((data.smp && data.smp.fixPercent) || {});
    const qt = '<table class="dt-t"><tr><th></th><th>Queue %</th></tr>' + (fx.length ? fx.map(([k, v]) => '<tr><td>' + esc(k) + '</td><td>' + esc(v) + '</td></tr>').join('') : '<tr><td colspan="2">&nbsp;</td></tr>') + '</table>';
    const body =
      '<div class="fr top"><span class="fl">Scheduled Start:</span><span class="fc">' + esc(mdy(c.start) || '') + '</span></div>' +
      grp('Configuration Parameters',
        frow('Name', inp(c.name || c.id || '', 180) + ' <button type="button"' + RO + '>Predefined Configurations</button>') +
        frow('Operating Condition', inp(c.opCond || '', 80) + ' <button type="button"' + RO + '>Load Default Rates</button>') +
        frow('Airport Arrival Rate', radio(aarSum, 'Sum of Runway Rates') + radio(!aarSum, 'Manual') + inp(c.aar || '', 50)) +
        frow('Airport Departure Rate', radio(adrSum, 'Sum of Runway Rates') + radio(!adrSum, 'Manual') + inp(c.adr || '', 50)) +
        frow('Unscheduled Demand Buffer (flights / hour)', inp(row.status === 'Active' ? param(['unscheduledDemandBuffer']) || '' : '', 50)) +
        '<div class="three">' +
          grp('Runway Configuration', rwt + '<button type="button"' + RO + '>Runway Assignment Rules</button>') +
          grp('Metering Modes', radio(mode === 'RUNWAY', 'Runway') + radio(mode === 'AIRPORT', 'Airport') + frow('Group Set', inp('', 100)) + mt) +
          grp('Resource Queue Percentages', radio(fx.length > 0, 'Fixes') + radio(false, 'Fix Groups') + radio(false, 'Like Routes') + qt +
            grp('Group Preview', '<div class="gp">&nbsp;</div>')) +
        '</div>');
    dlg('cfge', 'Edit Airport Configuration', body,
      '', '<button type="button" disabled>Apply Changes</button><button type="button"' + RO + '>Save As Custom Predefined</button><button type="button" data-close>Cancel</button>', row.status);
  }

  // ── Traffic Management Initiatives: one row per TMR, columns the TTP fields (DOUG p.25). ──
  function renderTmis() {
    const t = Array.from(data.tmis || []);
    if (selTmi >= t.length) selTmi = 0;
    const tm = (x) => x ? ddhhmm(x) : '';
    $('tmis').innerHTML = t.length
      ? '<tr><th>TMI Name</th><th>Initiative Type</th><th>Status</th><th>Controlled Element</th><th>NAS Element (via)</th><th>Time</th><th>To</th>' +
        '<th>MIT</th><th>MINIT</th><th>Type</th><th>APREQ Mode</th><th>Restriction</th><th>Reason</th><th>Providing</th><th>Requesting</th><th>Source</th></tr>' +
        t.map((x, ix) => '<tr class="' + (ix === selTmi ? 'sel' : '') + '" data-tmi="' + ix + '"><td class="cs">' + esc(x.name) + '</td><td>' + esc(x.type) + '</td><td>' + esc(x.status) + '</td>' +
          '<td>' + esc(x.controlledElement) + '</td><td>' + esc(x.nasElement) + '</td>' +
          '<td>' + tm(x.startTime) + '</td><td>' + (x.ufn ? 'UFN' : tm(x.endTime)) + '</td>' +
          '<td class="n">' + esc(x.milesInTrail) + '</td><td class="n">' + esc(x.minutesInTrail) + '</td>' +
          '<td>' + esc(title(x.engineType)) + '</td><td>' + esc(title(x.apreqMode)) + '</td><td>' + esc(x.restriction) + '</td>' +
          '<td>' + esc(x.reason) + '</td><td>' + esc(x.providingFacility) + '</td><td>' + esc(x.requestingFacility) + '</td><td>' + esc(x.producer) + '</td></tr>').join('')
      : '<tr><td class="empty">No traffic management initiatives published for this airport.</td></tr>';
  }

  // Add/Edit TMI (Part 2 slides 54 APREQ and 55 MIT), read only, filled from the TMR.
  function openTmi() {
    const x = (data.tmis || [])[selTmi];
    if (!x) { dlg('tmi', 'Add/Edit TMI', '<div class="dnote">No TMI selected.</div>', '', '<button type="button" data-close>Cancel</button>'); return; }
    const type = String(x.type || '').toUpperCase();
    const mit = type === 'MIT' || type === 'MINIT', apreq = type === 'APREQ';
    const req = (on) => on ? '<span class="req">*</span>' : '';
    const eng = String(x.engineType || 'ALL').toUpperCase();
    let body =
      frow(req(true) + 'TMI Name', inp(x.name || '', 300) + ' <button type="button"' + RO + '>&#10227;</button>') +
      frow(req(true) + 'Initiative Type', '<select disabled><option>' + esc(type) + '</option></select>' +
        ' <span class="fl in">' + req(mit) + 'MIT</span>' + inp(x.milesInTrail || '', 40) + ' <span class="fl in">' + req(mit) + 'MINIT</span>' + inp(x.minutesInTrail || '', 40)) +
      frow(req(true) + 'Time', inp(mdy(x.startTime), 130) + ' To ' + inp(x.ufn ? '' : mdy(x.endTime), 130) + ' ' +
        chk(x.expectedUpdate, 'Expected Update') + chk(x.ufn, 'UFN') + chk(x.asOne, 'As One')) +
      frow(req(true) + 'Controlled Element', inp(x.controlledElement || '', 120)) +
      frow(req(mit) + 'NAS Element (via)', inp(x.nasElement || '', 200)) +
      frow('Type', radio(eng === 'ALL', 'All') + radio(eng === 'JET', 'Jet') + radio(eng === 'PROP', 'Prop') + radio(!['ALL', 'JET', 'PROP'].includes(eng), 'Other') +
        ' <span class="fl in">Altitude</span><select disabled><option>AOA</option></select> ' + inp('', 40) + ' to ' + inp('', 40));
    if (apreq) body += grp('CFR Criteria',
      chk(pBool(['cfrMeteringExempt']), 'Exempt CFR Flights without time from Metering Hold') +
      chk(/AUTO/.test(String(x.apreqMode || '').toUpperCase()), 'Automatically Request Release Times') +
      grp('Call For Release Trigger',
        '<div>' + radio(false, 'Time:') + ' ' + inp('', 40) + ' min before <select disabled><option>IOBT</option></select> ' + chk(false, 'Or strip is at:') + ' <select disabled><option>CLEARANCE DELIVERY</option></select></div>' +
        '<div>' + radio(false, 'Strip is at:') + ' <select disabled><option>CLEARANCE DELIVERY</option></select></div>' +
        '<div>' + radio(false, 'Flight is at:') + ' <select disabled><option>DEPARTURE AT STAND</option></select></div>', 'sub'));
    if (mit) {
      const res = resIn(data.smp && data.smp.config, x.name) || resIn(data.smp && data.smp.config, x.id);
      body += chk(!!res, 'In-Trail Metering Resource') + grp('In-Trail SMP Criteria',
        frow('Target Queue Length', inp(res ? res.tql : '', 40)) +
        frow('Target Queue Length Upper Threshold', inp(res ? res.upper : '', 40)) +
        frow('Target Queue Length Lower Threshold', inp(res ? res.lower : '', 40)));
    }
    body += frow('<button type="button"' + RO + '>Qualifiers</button>', inp(x.restriction || '', 300)) +
      frow('Exclusions/Remarks', inp('', 300)) +
      grp('Additional Criteria', '<div class="lb">&nbsp;</div><button type="button"' + RO + '>Add</button><button type="button"' + RO + '>Edit</button><button type="button"' + RO + '>Remove</button>') +
      grp('Daily Reporting', frow('Charge To', inp(x.providingFacility || '', 80)) + frow('<button type="button"' + RO + '>Reason</button>', inp(x.reason || '', 300)));
    dlg('tmi', 'Add/Edit TMI', '<div class="tmid">' + body + '</div>',
      '<button type="button"' + RO + '>Save</button><button type="button"' + RO + '>Load</button>',
      '<button type="button" disabled>OK</button><button type="button" data-close>Cancel</button>', x.status ? title(x.status) : '');
  }

  // ── Flights: every departure row the server sent, for Search and the Watch List ──
  function allFlights() {
    const out = [];
    const add = (f, where) => { if (f && f.cs) out.push(Object.assign({ where }, f)); };
    for (const r of data.runways || []) for (const f of r.taxi || []) add(f, 'Taxiing');
    for (const f of data.unassigned || []) add(f, 'Taxiing');
    for (const f of data.gate || []) add(f, 'At stand');
    for (const f of data.departed || []) add(f, 'Departed');
    return out;
  }
  function watchKey() { return 'tfdm.watch.' + apt; }
  function watchList() { try { return JSON.parse(localStorage.getItem(watchKey()) || '[]'); } catch (e) { return []; } }
  function setWatch(list) { try { localStorage.setItem(watchKey(), JSON.stringify(list)); } catch (e) { /* private mode */ } }
  // The flight fields the DOUG defines (p.14-23), with their abbreviations.
  const FIELDS = [['cs', 'Callsign'], ['type', 'Type'], ['dest', 'Destination'], ['state', 'Flight State'], ['atcState', 'ATC Flight State'],
    ['offBlock', 'IOBT', 1], ['eobt', 'EOBT', 1], ['tobt', 'TOBT', 1], ['tmat', 'TMAT', 1], ['meteringHold', 'Metering Hold (min)'],
    ['clearance', 'Clearance Delivery', 1], ['moveArea', 'AMAT', 1], ['queueEntry', 'Actual Queue Entry', 1], ['rwyEntry', 'Actual Runway Entry', 1],
    ['est', 'ETOT', 1], ['rwy', 'Runway'], ['fix', 'Departure Fix'], ['spot', 'Spot'], ['tfdmTaxiOut', 'EXOT (min)'], ['rampTransit', 'Ramp Transit (min)'], ['spotToQueue', 'Spot to Queue (min)'], ['queueWait', 'Predicted Queue Waiting (min)'],
    ['delay', 'Departure Delay (min)'], ['apreq', 'APREQ Release Time', 1], ['tmi', 'TMI'], ['exemptReason', 'SMP Exemption Reason']];
  function fieldVal(f, k, isTime) {
    const v = f[k];
    if (v == null || v === '') return '';
    if (isTime) return hhmm(v) + 'Z';
    if (typeof v === 'number') return min(v, 1);
    return String(v);
  }
  function openFlight(f) {
    const inWatch = watchList().includes(f.cs);
    const body = '<table class="dt-t kv">' + FIELDS.map(([k, l, t]) => { const v = fieldVal(f, k, t); return v ? '<tr><th>' + l + '</th><td>' + esc(k === 'state' || k === 'atcState' ? title(v) : v) + '</td></tr>' : ''; }).join('') + '</table>';
    const el = dlg('fl', f.cs + ' :: ' + f.where, body, '',
      (inWatch ? '<button type="button" data-unwatch="' + esc(f.cs) + '">Remove from Watch List</button>' : '<button type="button" data-watch="' + esc(f.cs) + '">Add to Watch List</button>') +
      '<button type="button" data-close>Close</button>');
    return el;
  }
  function doSearch(q) {
    q = String(q || '').trim().toUpperCase();
    if (!q || !data) return;
    const all = allFlights();
    const f = all.find((x) => x.cs.toUpperCase() === q) || all.find((x) => x.cs.toUpperCase().startsWith(q));
    if (f) openFlight(f);
    else $('status').textContent = q + ' not found at ' + apt;
  }
  function renderWatch() {
    const list = watchList();
    const all = allFlights();
    if (!list.length) { $('watch').innerHTML = '<tr><td class="empty">The watch list is empty. Find a flight with Search and add it.</td></tr>'; return; }
    const h = ['<tr><th>ACID</th><th>Type</th><th>Dest</th><th>Flight State</th><th>ATC Flight State</th><th>EOBT</th><th>TOBT</th><th>TMAT</th>' +
      '<th>ETOT</th><th>Rwy</th><th>Fix</th><th>Spot</th><th>Delay</th><th>TMI</th><th></th></tr>'];
    for (const cs of list) {
      const f = all.find((x) => x.cs === cs);
      if (!f) { h.push('<tr><td class="cs">' + esc(cs) + '</td><td class="dim" colspan="13">not in TFDM\'s current data for ' + esc(apt) + '</td><td><button type="button" class="mini" data-unwatch="' + esc(cs) + '">Remove</button></td></tr>'); continue; }
      h.push('<tr data-fl="' + esc(cs) + '"><td class="cs">' + esc(cs) + exemptTag(f) + '</td><td>' + esc(f.type) + '</td><td>' + esc(lid(f.dest)) + '</td>' + stateCell(f) +
        '<td>' + esc(title(f.atcState)) + '</td><td>' + hhmm(f.eobt || f.offBlock) + '</td><td class="tm">' + hhmm(f.tobt) + '</td><td class="tm">' + hhmm(f.tmat) + '</td>' +
        '<td>' + hhmm(f.est || f.rwyEntry) + '</td><td>' + esc(f.rwy) + '</td><td>' + esc(f.fix) + '</td><td>' + esc(f.spot) + '</td>' + delayCell(f.delay) + tmiCell(f) +
        '<td><button type="button" class="mini" data-unwatch="' + esc(cs) + '">Remove</button></td></tr>');
    }
    $('watch').innerHTML = h.join('');
  }

  // ── Legend: what this page's colors mean. The real Legend window's contents are in no
  // document; these are ours. ──
  function openLegend() {
    const sw = (bg, fg, t) => '<tr><td><span class="lg" style="background:' + bg + ';color:' + (fg || '#fff') + '">' + t + '</span></td>';
    dlg('lg', 'Legend',
      '<table class="dt-t kv">' +
      sw('#004426', '#fff', '36C') + '<td>Per-runway value in the Airport Configuration grid</td></tr>' +
      sw('#808080', '#fff', 'IMC') + '<td>Airport-level value in the grid</td></tr>' +
      sw('#2a5a6a', '#d6f6ff', 'Ramp Taxi Out') + '<td>Flight state: moving (Ramp Taxi Out, At Spot Out, AMA Taxi Out, AMA Holding)</td></tr>' +
      sw('#1f6a4a', '#d8ffe8', 'In Departure Queue') + '<td>Flight state: queued (In Departure Queue, LUAW, Take Off Roll)</td></tr>' +
      sw('#7a5a1a', '#fff0c8', 'Stand Metering Hold') + '<td>Flight state: held at the stand by an SMP</td></tr>' +
      sw('#2a4f6f', '#cfe6ff', 'EX') + '<td>Exempt from surface metering</td></tr>' +
      sw('#6e6450', '#fff', 'IN TRAIL') + '<td>Same departure fix as the flight ahead (ours)</td></tr>' +
      sw('#cfdddf', '#000', 'band') + '<td>Target Queue Length Range (TQLLT to TQLUT)</td></tr>' +
      '</table><div class="dnote">The real Legend window is not shown in any TFDM document; this one explains this page.</div>',
      '', '<button type="button" data-close>Close</button>');
  }

  // ── Reporting: shapes from the Surface Working Group guide's notional after-action report
  // (Appendix B), drawn from what this server holds (the last hour or two). ──
  function openReport(kind) {
    if (!data) return;
    if (kind === 'rptmt' || kind === 'rptmrt') {
      const c = data.compliance || {}, mt = kind === 'rptmt';
      const t = (mt ? c.mt : c.mrt) || { rows: [], total: null };
      const ab = mt ? 'MT' : 'MRT';
      const tr = (r, cls) => '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td>' + esc(r.group) + '</td><td class="n">' + r.c + '</td><td class="n">' + r.nc + '</td><td class="n">' + r.nm +
        '</td><td class="n">' + r.total + '</td><td class="n">' + r.totalCnc + '</td></tr>';
      const tot = t.total;
      const pct = tot && tot.totalCnc ? ' (' + Math.round(100 * tot.c / tot.totalCnc) + '% of metered flights compliant)' : '';
      dlg('rpt', (mt ? 'I. Metering Time (MT)' : 'II. Metering Ready Time (MRT)') + ' Compliance by Carrier Group',
        '<table class="dt-t"><tr><th>Carrier Group</th><th>' + ab + ' Compliant</th><th>' + ab + ' Noncompliant</th><th>Not Metered</th><th>Total</th><th>Total (C+NC)</th></tr>' +
        (t.rows.length ? t.rows.map((r) => tr(r)).join('') + tr(tot, 'tot') : '<tr><td colspan="6">No departures held.</td></tr>') + '</table>' +
        '<div class="dnote">' + (mt
          ? 'Compliant: began its final taxi from the metering control point (movement-area entry) within the TMAT window. '
          : 'Noncompliant: left the gate (AOBT) after the Compliance End Time, or entered the movement area before the Compliance Start Time. ') +
        'Not Metered: no TMAT, or SMP exempt. TMAT window ' + min(c.lower, c.lower % 1 ? 1 : 0) + ' min before to ' + min(c.upper, c.upper % 1 ? 1 : 0) + ' min after' +
        (c.published ? ' (TFDM\'s SMP parameters)' : ' (the SWG example; TFDM has published no compliance window)') + pct + '. ' +
        'Over the flights this server holds: the last ' + data.backMin + ' minutes of departures, everything taxiing, and metered flights still at the stand past their window. ' +
        'Carrier groups are ours; SkyWest, Republic and foreign carriers fall under Other.</div>',
        '', '<button type="button" data-close>Close</button>');
      return;
    }
    if (kind === 'rptsmp') {
      const ps = ((data.smp && data.smp.programs) || []).filter((p) => !p.adjustmentType);
      const rej = ps.filter((p) => p.status === 'REJECTED').map((p) => p.id);
      const ok = ps.filter((p) => p.status !== 'REJECTED');
      dlg('rpt', 'III. Surface Metering Programs',
        '<div class="dnote">Rejected SMPs: ' + (rej.length ? esc(rej.join(', ')) : 'None') + '</div>' +
        '<table class="dt-t"><tr><th>SMP Start Time</th><th>SMP End Time</th><th>SMP Constraint</th><th>Resource Queue Target</th><th>Number of Flights Affected</th>' +
        '<th>Avg. Metering Hold With SMP (min)</th><th>Max. Metering Hold With SMP (min)</th></tr>' +
        (ok.length ? ok.map((p) => { const r = resIn(data.smp.config, p.constraint);
          return '<tr><td>' + hhmm(p.start) + '</td><td>' + hhmm(p.end) + '</td><td>' + esc(p.constraint) + '</td><td>' + esc(r ? r.tql : '') + '</td><td>' + esc(p.flightsAffected) + '</td>' +
            '<td>' + min(p.avgHold, 1) + '</td><td>' + min(p.maxHold, 1) + '</td></tr>'; }).join('') : '<tr><td colspan="7">None</td></tr>') + '</table>' +
        '<div class="dnote">The SWG report lists SMP Affirmed Time first; the SMP service does not carry it. Programs are held only since the server started.</div>',
        '', '<button type="button" data-close>Close</button>');
      return;
    }
    // 15-minute bins over the departed list.
    const dep = (data.departed || []).filter((f) => f.rwyEntry);
    const now = data.ts ? new Date(data.ts).getTime() : Date.now();
    const t0 = Math.floor((now - data.backMin * 60e3) / 900e3) * 900e3;
    const bins = [];
    for (let t = t0; t <= now; t += 900e3) bins.push({ t, fl: dep.filter((f) => { const x = new Date(f.rwyEntry).getTime(); return x >= t && x < t + 900e3; }) });
    if (kind === 'rptrwy') {
      const rwys = Array.from(new Set(dep.map((f) => f.rwy || '--'))).sort();
      const pal = ['#808080', '#d95319', '#edb120', '#7e2f8e', '#77ac30', '#4dbeee', '#a2142f', '#0072bd'];
      const max = Math.max(1, ...bins.map((b) => b.fl.length));
      const bars = bins.map((b) => '<div class="rb" title="' + hhmm(new Date(b.t)) + 'Z: ' + b.fl.length + '"><div class="stk" style="height:' + (100 * b.fl.length / max).toFixed(0) + '%">' +
        rwys.map((r, i) => { const n = b.fl.filter((f) => (f.rwy || '--') === r).length; return n ? '<i style="flex:' + n + ';background:' + pal[i % pal.length] + '"></i>' : ''; }).join('') +
        '</div><span>' + hhmm(new Date(b.t)) + '</span></div>').join('');
      dlg('rpt', 'Runway Departures', '<div class="rbars">' + bars + '</div><div class="sm-legend">' +
        rwys.map((r, i) => '<span><i class="b" style="background:' + pal[i % pal.length] + ';opacity:1"></i>' + esc(r) + '</span>').join('') + '</div>' +
        '<div class="dnote">Departures per 15 minutes by runway, in the SWG report\'s colors, over the last ' + data.backMin + ' minutes.</div>', '', '<button type="button" data-close>Close</button>');
      return;
    }
    // Outbound taxi: the parts of the SWG's stacked means the feed gives (AMA taxi, queue time).
    const mean = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
    const dm = (a, b) => (a && b) ? (new Date(b) - new Date(a)) / 60e3 : null;
    const rows = bins.map((b) => {
      const ama = b.fl.map((f) => dm(f.moveArea, f.queueEntry || f.rwyEntry)).filter((x) => x != null && x >= 0 && x < 90);
      const q = b.fl.map((f) => f.queueEntry ? dm(f.queueEntry, f.rwyEntry) : null).filter((x) => x != null && x >= 0 && x < 90);
      return { t: b.t, ama: mean(ama), q: mean(q), n: b.fl.length };
    });
    const max = Math.max(1, ...rows.map((r) => r.ama + r.q));
    dlg('rpt', 'Outbound Taxi/Hold Time', '<div class="rbars">' + rows.map((r) => '<div class="rb" title="' + hhmm(new Date(r.t)) + 'Z: AMA taxi ' + min(r.ama, 1) + ', queue ' + min(r.q, 1) + ' min, n ' + r.n + '">' +
      '<div class="stk" style="height:' + (100 * (r.ama + r.q) / max).toFixed(0) + '%">' + (r.q ? '<i style="flex:' + r.q + ';background:#7e2f8e"></i>' : '') + (r.ama ? '<i style="flex:' + r.ama + ';background:#edb120"></i>' : '') + '</div>' +
      '<span>' + hhmm(new Date(r.t)) + '</span></div>').join('') + '</div>' +
      '<div class="sm-legend"><span><i class="b" style="background:#edb120;opacity:1"></i>Mean Outbound AMA Taxi Time</span><span><i class="b" style="background:#7e2f8e;opacity:1"></i>Mean Outbound Queue Time</span></div>' +
      '<div class="dnote">The SWG chart also stacks stand metering, ramp taxi and AMA hold; the feed gives no off-block or hold-region times for those.</div>', '', '<button type="button" data-close>Close</button>');
  }

  function act(a) {
    if (a === 'smpparams') openSmpParams();
    else if (a === 'cfgedit') openCfgEdit();
    else if (a === 'tmiedit') openTmi();
    else if (a === 'legend') openLegend();
    else if (/^rpt/.test(a)) openReport(a);
  }

  function badges() {
    const n = { smp: livePrograms().length, tmi: (data.tmis || []).length, watch: watchList().length };
    for (const b of document.querySelectorAll('#wstabs button')) {
      const k = b.dataset.ws;
      let el = b.querySelector('.badge');
      if (n[k]) {
        if (!el) { el = document.createElement('span'); el.className = 'badge'; b.appendChild(el); }
        el.textContent = n[k];
      } else if (el) el.remove();
    }
  }

  function render() {
    if (!data) return;
    renderStrip();
    renderGraphs();
    renderSched();
    renderRunways();
    renderGate();
    renderDeparted();
    renderSmp();
    renderConfig();
    renderTmis();
    renderWatch();
    badges();
    $('note').innerHTML =
      'The window, menu bar, workspace tabs, Airport Configuration grid and the Edit Airport Configuration, Edit SMP Parameters and Add/Edit TMI dialogs follow the five Surface Manager screens in the FAA Surface CDM tech talks. ' +
      'The documents show no flight list, SMP Manager, TMI or Watch List layout, so those are laid out by us from the fields the TFDM Data Operational User Guide defines; Departure Queues and Flight Lists are our own workspaces. Everything is read only. Flight states, queue lengths, the predicted queue, configurations, closures, SMPs and their parameters are TFDM\'s own, as published on its SWIM services. ' +
      'Where TFDM did not stamp a time, a flight\'s place is taken from its timestamps: <b>taxiing</b> means it has entered the movement area (or TFDM\'s state says it has pushed) and not yet the runway. ' +
      'TFDM does not close out every flight, so one that entered the movement area more than ' + data.staleMin + ' minutes ago and never reached a runway is left off. ' +
      'Queue order is TFDM\'s departure sequence where it gives one, then ETOT. <b>IN TRAIL</b> marks a flight with the same departure fix as the one ahead. ' +
      'The dashed line on each graph is our own count of taxiing flights, sampled once a minute by this server, since TFDM publishes no queue history. ' +
      'TOBT, TMAT and metering hold exist only during a surface metering program; hold is TOBT minus EOBT. RDR Obs is our count of departures off the runway in the last hour. ' +
      'The server drops a TFDM flight 30 minutes after its last message, so older departures are gone. Aircraft type comes from TFMS. ' +
      ($('seq').checked ? '<b>Sequencer</b> (ported from vatflow, by Matt) is not part of TFDM: it suggests an order for each runway\'s taxi queue so successive departures split onto different courses: ' +
        '1 mile when courses diverge 15\u00b0 or more, 3 miles in trail otherwise, 2 minutes behind a heavy and 3 behind a super, and never less than about 45 s of runway separation (JO 7110.65 5-8-3, 5-5-4, 3-9-6). ' +
        'Nobody is moved more than two places from first come, first served. The fix chip\'s hue is the course from the field to the departure fix. ' +
        'TFDM sends no surface position, so a flight is taken to reach the runway one median taxi-out after it entered the movement area. The real tower order is the controller\'s. ' : '') +
      data.counts.records + ' TFDM records held for this airport.';
  }

  function tick() {
    const d = new Date();
    $('clock').textContent = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ':' + String(d.getUTCSeconds()).padStart(2, '0') + 'Z';
  }

  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('apt').value.trim().toUpperCase();
    if (v) apt = v;
    closeMenus();
    setUrl();
    load();
  });
  $('back').addEventListener('change', () => { setUrl(); load(); });
  $('ahead').addEventListener('change', () => { setUrl(); load(); });
  $('empty').addEventListener('change', () => { setUrl(); render(); });
  $('seq').addEventListener('change', () => { setUrl(); render(); });
  $('wstabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ws]');
    if (b) showWs(b.dataset.ws);
  });
  $('wsmenu').innerHTML = WS.map((w) => '<button type="button" class="mi" data-ws="' + w + '">' + WS_NAME[w] + '</button>').join('');

  // Menus open on click and close on any click outside them, or on Esc.
  function closeMenus(except) { for (const m of document.querySelectorAll('.sm-menu.open')) if (m !== except) m.classList.remove('open'); }
  document.addEventListener('click', (e) => {
    const mb = e.target.closest('.sm-mb');
    if (mb) { const m = mb.parentElement; closeMenus(m); m.classList.toggle('open'); return; }
    const inMenu = e.target.closest('.sm-dd');
    const wsb = e.target.closest('.sm-dd button[data-ws]');
    if (wsb) { showWs(wsb.dataset.ws); closeMenus(); return; }
    const ab = e.target.closest('[data-act]');
    if (ab && !ab.disabled) { act(ab.dataset.act); closeMenus(); return; }
    if (!inMenu) closeMenus();
    const cl = e.target.closest('[data-close]');
    if (cl) { cl.closest('.sm-dlg').remove(); return; }
    const w = e.target.closest('[data-watch]');
    if (w) { const l = watchList(); if (!l.includes(w.dataset.watch)) l.push(w.dataset.watch); setWatch(l); renderWatch(); badges(); w.closest('.sm-dlg').remove(); return; }
    const uw = e.target.closest('[data-unwatch]');
    if (uw) { setWatch(watchList().filter((x) => x !== uw.dataset.unwatch)); renderWatch(); badges(); const d = uw.closest('.sm-dlg'); if (d) d.remove(); return; }
    const sr = e.target.closest('tr[data-smp]');
    if (sr) { selSmp = sr.dataset.smp; renderSmp(); return; }
    const cr = e.target.closest('tr[data-cfg]');
    if (cr) { selCfg = +cr.dataset.cfg; renderConfig(); return; }
    const tr = e.target.closest('tr[data-tmi]');
    if (tr) { selTmi = +tr.dataset.tmi; renderTmis(); return; }
    const fr = e.target.closest('tr[data-fl]');
    if (fr) { const f = allFlights().find((x) => x.cs === fr.dataset.fl); if (f) openFlight(f); }
  });
  document.addEventListener('dblclick', (e) => {
    if (e.target.closest('tr[data-cfg]')) openCfgEdit();
    else if (e.target.closest('tr[data-tmi]')) openTmi();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (document.querySelector('.sm-menu.open')) closeMenus();
    else { const ds = document.querySelectorAll('.sm-dlg'); if (ds.length) ds[ds.length - 1].remove(); }
  });
  $('search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch($('search').value); } });
  // Dialogs move by their title bar.
  document.addEventListener('pointerdown', (e) => {
    const bar = e.target.closest('.sm-dlg .dt');
    if (!bar || e.target.closest('button')) return;
    const d = bar.parentElement;
    d.style.zIndex = String(30 + (++zTop));
    const sx = e.clientX - d.offsetLeft, sy = e.clientY - d.offsetTop;
    const mv = (ev) => { d.style.left = Math.max(0, ev.clientX - sx) + 'px'; d.style.top = Math.max(0, ev.clientY - sy) + 'px'; };
    const up = () => { document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', up); };
    document.addEventListener('pointermove', mv);
    document.addEventListener('pointerup', up);
  });
  window.addEventListener('hashchange', () => {
    const h = location.hash.slice(1);
    if (WS.includes(h) && h !== ws) showWs(h);
  });

  showWs(ws);
  tick();
  setInterval(tick, 1000);
  load();
})();
