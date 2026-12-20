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

  const WS = ['queues', 'flights', 'smp', 'config', 'tmi'];
  let ws = WS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'queues';
  let data = null, timer = 0, failures = 0, nameFor = '';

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
    for (const b of document.querySelectorAll('#wstabs button')) b.classList.toggle('on', b.dataset.ws === ws);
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
    if (m.flights) h.push(cell('Metered', m.flights + ' <small>with TMAT' + (m.entered ? ', ' + Math.round(100 * m.within5 / m.entered) + '% within 5 min' : '') + '</small>'));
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
    const vals = actual.map((p) => p[1]).concat(ours.map((p) => p[1]), pred.map((p) => p.v), [tq, hi].filter(isFinite));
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
    if (isFinite(lo)) o.push('<line class="l-thresh" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(lo) + '" y2="' + y(lo) + '"/>');
    if (isFinite(hi)) o.push('<line class="l-thresh" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(hi) + '" y2="' + y(hi) + '"/>');
    if (isFinite(tq)) o.push('<line class="l-target" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(tq) + '" y2="' + y(tq) + '"><title>target queue length ' + tq + '</title></line>');
    if (pred.length) {
      const pts = [];
      for (const p of pred) pts.push(x(Math.max(p.a, t0)).toFixed(1) + ',' + y(p.v).toFixed(1), x(Math.min(p.b, t1)).toFixed(1) + ',' + y(p.v).toFixed(1));
      o.push('<polyline class="l-pred" points="' + pts.join(' ') + '"/>');
    }
    const poly = (pts, cls) => { if (pts.length >= 2) o.push('<polyline class="' + cls + '" points="' + pts.map((p) => x(p[0]).toFixed(1) + ',' + y(p[1]).toFixed(1)).join(' ') + '"/>'); };
    poly(ours, 'l-ours');
    poly(actual, 'l-actual');
    o.push('<line class="ax" x1="' + L + '" x2="' + (W - R) + '" y1="' + (H - B) + '" y2="' + (H - B) + '"/>');
    o.push('<line class="ax" x1="' + L + '" x2="' + L + '" y1="' + T + '" y2="' + (H - B) + '"/>');
    o.push('<line class="now" x1="' + x(now) + '" x2="' + x(now) + '" y1="' + T + '" y2="' + (H - B) + '"/>');
    o.push('</svg>');
    const curr = actual.length ? actual[actual.length - 1][1] : null;
    return '<div class="sm-graph"><div class="gt">' + (rwy ? 'Runway ' + esc(rwy) : 'Airport') +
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
    $('legend').innerHTML =
      '<span><i style="border-color:#13b5cc"></i>Actual queue length (TFDM)</span>' +
      '<span><i style="border-color:#13b5cc;border-top-style:dashed"></i>Taxiing, from timestamps (ours)</span>' +
      '<span><i style="border-color:#1d3f9c"></i>Predicted queue length (TFDM)</span>' +
      '<span><i style="border-color:#2e9a2e"></i>Target queue length</span>' +
      '<span><i class="b"></i>Target queue length range</span>' +
      '<span><i style="border-color:#d33;border-top-style:dashed"></i>Lower / upper threshold</span>';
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
        '<span class="st" title="median measured ramp-to-runway, last hour">Taxi <em>' + (r.taxiMedian != null ? min(r.taxiMedian, 1) : '--') + '</em></span></div>' +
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
        '<td>' + hhmm(f.est) + '</td><td class="n dim">' + min(f.tfdmTaxiOut) + '</td>' + delayCell(f.delay) + tmiCell(f) + '</tr>');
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
        '<td class="n dim">' + min(f.tfdmTaxiOut) + '</td>' + tmatDeltaCell(f) + delayCell(f.delay) + '</tr>');
    }
    $('dep').innerHTML = h.join('');
  }

  // ── SMP Manager ──
  function renderSmp() {
    const progs = Array.from((data.smp && data.smp.programs) || []);
    if (!progs.length) {
      $('smpt').innerHTML = '<tr><td class="empty">No surface metering program has been published for this airport' +
        (data.smp ? '' : ' since the server started') + '. TFDM publishes proposed, active and deleted programs on its SMP service.</td></tr>';
    } else {
      // Programs first, each followed by its proposed adjustments.
      const base = progs.filter((p) => !p.adjustmentType && !p.adjustmentStatus);
      const adj = progs.filter((p) => p.adjustmentType || p.adjustmentStatus);
      const order = [];
      for (const p of base) { order.push(p); for (const a of adj) if (a.id === p.id) order.push(a); }
      for (const a of adj) if (!order.includes(a)) order.push(a);
      const h = ['<tr><th>SMP ID</th><th>Status</th><th>Constraint Type</th><th>Constraint</th><th>Start</th><th>End</th>' +
        '<th title="number of flights affected">Flights</th>' +
        '<th title="average metering hold with / without the SMP, minutes">Avg Hold</th>' +
        '<th title="maximum metering hold with / without the SMP, minutes">Max Hold</th>' +
        '<th title="average time in queue with / without the SMP, minutes">Avg Queue</th>' +
        '<th title="gate conflicts with / without the SMP">Gate Conflicts</th>' +
        '<th>Ext. Prob.</th><th>Reason</th></tr>'];
      const pair = (a, b, digits) => a == null && b == null ? '' : (a == null ? '-' : min(a, digits)) + ' / ' + (b == null ? '-' : min(b, digits));
      for (const p of order) {
        const isAdj = !!(p.adjustmentType || p.adjustmentStatus);
        const st = isAdj ? p.adjustmentStatus : p.status;
        const cls = p.ended ? 'dim' : st === 'ACTIVE' ? 'active' : '';
        h.push('<tr class="' + cls + '"><td class="cs">' + (isAdj ? '&#8627; ' + esc(title(p.adjustmentType || 'Adjustment')) : esc(p.id)) + '</td>' +
          '<td class="' + (st === 'RECOMMENDED' ? 'warn' : '') + '">' + esc(title(st)) + '</td>' +
          '<td>' + esc(title(p.constraintType)) + '</td><td>' + esc(p.constraint) + '</td>' +
          '<td>' + (p.start ? hhmm(p.start) + 'Z' : '') + '</td><td>' + (p.end ? hhmm(p.end) + 'Z' : '') + '</td>' +
          '<td class="n">' + esc(p.flightsAffected) + '</td>' +
          '<td class="n">' + pair(p.avgHold, p.avgHoldWithout) + '</td>' +
          '<td class="n">' + pair(p.maxHold, p.maxHoldWithout) + '</td>' +
          '<td class="n">' + pair(p.avgQueue, p.avgQueueWithout) + '</td>' +
          '<td class="n">' + esc(p.gateConflicts == null && p.gateConflictsWithout == null ? '' : (p.gateConflicts || '-') + ' / ' + (p.gateConflictsWithout || '-')) + '</td>' +
          '<td>' + esc(title(p.extensionProbability)) + '</td><td>' + esc(p.reason) + '</td></tr>');
      }
      $('smpt').innerHTML = h.join('');
    }
    renderParams();
    const notes = [];
    for (const n of (data.smp && data.smp.notifications) || [])
      notes.push('<div><b>' + hhmm(n.at) + 'Z</b>' + esc(title(n.kind.replace(/([a-z])([A-Z])/g, '$1 $2')).replace(/^Smp\b/, 'SMP').replace(/\bTmat\b/, 'TMAT')) + (n.text ? ': ' + esc(n.text) : '') + '</div>');
    for (const n of (data.info && data.info.notifications) || [])
      notes.push('<div><b>' + hhmm(n.at) + 'Z</b>' + esc(n.text) + '</div>');
    $('notes').innerHTML = notes.length ? notes.join('') : '<div class="sm-empty">No notifications.</div>';
  }

  // Grouped as the Surface Manager's Edit SMP Parameters dialog groups them; here read only.
  const PARAM_GROUPS = [
    ['SMP Planning', [['planningHorizon', 'Planning Horizon'], ['staticTimeHorizon', 'Static Time Horizon'],
      ['unscheduledDemandBuffer', 'Unscheduled Demand Buffer (flts/hr)'],
      ['unscheduledFlightsLowerThreshold', 'UDB Under Notification Threshold'], ['unscheduledFlightsUpperThreshold', 'UDB Over Notification Threshold']]],
    ['SMP Exemptions', [['cfrMeteringExempt', 'CFR Flights Without a Time Exempt']]],
    ['SMP Adjustments', [['compressionAutomaticAffirmation', 'Compression Automatic Affirmation'],
      ['reassignmentAutomaticAffirmation', 'Reassignment Automatic Affirmation'], ['extensionEvaluationInterval', 'Extension Evaluation Interval'],
      ['deferralLeadTime', 'SMP Deferral Lead Time'], ['averageMeteringHoldThreshold', 'Avg Metering Hold Threshold (%)'],
      ['flightsAffectedThreshold', 'Flights Affected Threshold (%)'], ['reclamationWindow', 'Reclamation Window'],
      ['protectionPeriod', 'Protection Period'], ['flightSuspensionTime', 'Flight Suspension Time'],
      ['flightSuspensionWarningTime', 'Flight Suspension Warning Time']]],
    ['TMAT Adjustments', [['tmatComplianceWindow', 'TMAT Compliance Window'], ['compressionMinimumTMATAdjustmentTime', 'Compression Minimum Time'],
      ['minimumTMATAdjustmentTime', 'Reassignment of TMATs Minimum Time'], ['controlledTimeOfDepartureBuffer', 'Controlled Time of Departure Buffer']]],
  ];
  function paramVal(v) {
    if (v === 'true') return 'Yes';
    if (v === 'false') return 'No';
    const m = isoMin(v);
    return m != null ? min(m) + ' min' : v;
  }
  function renderParams() {
    const p = (data.smp && data.smp.parameters) || null;
    const fx = Object.entries((data.smp && data.smp.fixPercent) || {});
    if (!p && !fx.length) { $('params').innerHTML = '<div class="sm-empty">TFDM has not published SMP parameters for this airport.</div>'; return; }
    const used = new Set();
    const out = [];
    for (const [g, items] of PARAM_GROUPS) {
      const rows = items.filter(([k]) => p && p[k] != null).map(([k, lbl]) => { used.add(k); return '<div class="row"><b>' + esc(lbl) + '</b><span>' + esc(paramVal(p[k])) + '</span></div>'; });
      if (rows.length) out.push('<fieldset><legend>' + g + '</legend>' + rows.join('') + '</fieldset>');
    }
    const rest = p ? Object.keys(p).filter((k) => !used.has(k)) : [];
    if (rest.length) out.push('<fieldset><legend>Other</legend>' + rest.map((k) => '<div class="row"><b>' + esc(k.replace(/([a-z])([A-Z])/g, '$1 $2')) + '</b><span>' + esc(paramVal(p[k])) + '</span></div>').join('') + '</fieldset>');
    if (fx.length) out.push('<fieldset><legend>Departure Fix Queue %</legend>' + fx.map(([k, v]) => '<div class="row"><b>' + esc(k) + '</b><span>' + esc(v) + '</span></div>').join('') + '</fieldset>');
    $('params').innerHTML = out.join('');
  }

  // ── Airport Configuration table: the real table's columns, less those the feed does not carry
  // (Op Cond, Blocking, RDR Acc, RwyUDB). RDR Obs is departures off the runway in the last hour. ──
  function renderConfig() {
    const i = data.info;
    const c = smpCfg();
    const closed = new Set(((i && i.closed) || []).map((r) => r.toUpperCase()));
    const obs = Object.fromEntries(data.runways.map((r) => [r.rwy, r.departedLastHour]));
    const udb = data.smp && data.smp.parameters && data.smp.parameters.unscheduledDemandBuffer;
    const h = ['<tr><th>Status</th><th>Start Time</th><th>Name</th><th>Runway(s)</th><th>Rwy Closure</th>' +
      '<th title="runway arrival rate">RAR</th><th title="runway departure rate">RDR</th><th title="departures off this runway in the last hour">RDR Obs</th>' +
      '<th>AAR</th><th>ADR</th><th title="unscheduled demand buffer, flights per hour">UDB (flts/hr)</th>' +
      '<th>Metering Mode</th><th title="target queue length">TQL</th><th title="target queue length lower threshold">TQLLT</th><th title="target queue length upper threshold">TQLUT</th></tr>'];
    const rows = (cfg, status, ref) => {
      const rws = cfg.runways && cfg.runways.length ? cfg.runways : [{ rwy: '' }];
      const refRw = ref ? Object.fromEntries((ref.runways || []).map((r) => [r.rwy, r])) : null;
      // In a scheduled configuration, values that differ from the active one show in red.
      const chg = (v, was) => ref && String(v || '') !== String(was || '') ? ' class="chg"' : '';
      rws.forEach((r, ix) => {
        const res = resourceFor(r.rwy) || (ix === 0 ? resourceFor(null) : null);
        const was = refRw ? refRw[r.rwy] || {} : {};
        h.push('<tr class="' + (status === 'Active' ? 'active' : '') + '">' +
          '<td>' + (ix === 0 ? status : '') + '</td>' +
          '<td>' + (ix === 0 && cfg.start ? hhmm(cfg.start) + 'Z' : '') + '</td>' +
          '<td>' + (ix === 0 ? esc(cfg.name || cfg.id || '') : '') + '</td>' +
          '<td' + (ref && !refRw[r.rwy] ? ' class="chg"' : '') + '>' + esc(r.rwy) + '</td>' +
          '<td>' + (r.rwy && closed.has(r.rwy.toUpperCase()) ? 'Closed' : '') + '</td>' +
          '<td class="n"' + chg(r.rar, was.rar) + '>' + esc(r.rar || '') + '</td>' +
          '<td class="n"' + chg(r.rdr, was.rdr) + '>' + esc(r.rdr || '') + '</td>' +
          '<td class="n">' + (status === 'Active' && r.rwy && obs[r.rwy] != null ? obs[r.rwy] : '') + '</td>' +
          '<td class="n"' + (ix === 0 ? chg(cfg.aar, ref && ref.aar) : '') + '>' + (ix === 0 ? esc(cfg.aar || '') : '') + '</td>' +
          '<td class="n"' + (ix === 0 ? chg(cfg.adr, ref && ref.adr) : '') + '>' + (ix === 0 ? esc(cfg.adr || '') : '') + '</td>' +
          '<td class="n">' + (ix === 0 && status === 'Active' && udb != null ? esc(udb) : '') + '</td>' +
          '<td>' + (ix === 0 && status === 'Active' && c ? esc(title(c.mode)) : '') + '</td>' +
          '<td class="n">' + (status === 'Active' && res ? esc(res.tql || '') : '') + '</td>' +
          '<td class="n">' + (status === 'Active' && res ? esc(res.lower || '') : '') + '</td>' +
          '<td class="n">' + (status === 'Active' && res ? esc(res.upper || '') : '') + '</td></tr>');
      });
    };
    const cur = i && (i.current || (i.config ? { name: i.config, aar: i.aar, adr: i.adr } : null));
    if (cur) rows(cur, 'Active', null);
    for (const s of (i && i.scheduled) || []) rows(s, 'Scheduled', cur);
    if (!cur && !(i && i.scheduled && i.scheduled.length)) h.push('<tr><td class="empty" colspan="15">TFDM has not published an airport configuration for this airport.</td></tr>');
    $('cfg').innerHTML = h.join('');

    const cl = (i && i.closures) || [];
    $('closures').innerHTML = cl.length
      ? '<tr><th>Name</th><th>State</th><th>Kind</th><th>Regions</th><th>Start</th></tr>' + cl.map((x) =>
        '<tr><td class="cs">' + esc(x.name || x.id) + '</td><td>' + esc(title(x.state)) + '</td><td>' + esc((x.kinds || []).filter((k) => k !== 'closed').map(title).join(', ')) + '</td>' +
        '<td>' + esc((x.regions || []).join(' ')) + '</td><td>' + (x.start ? hhmm(x.start) + 'Z' : '') + '</td></tr>').join('')
      : '<tr><td class="empty">No closures published.</td></tr>';
  }

  function renderTmis() {
    const t = Array.from(data.tmis || []);
    $('tmis').innerHTML = t.length
      ? '<tr><th>Name</th><th>Type</th><th>Status</th><th>Element</th><th>Restriction</th><th>MIT</th><th>MINIT</th><th>Provider</th><th>Start</th><th>Reason</th></tr>' +
        t.map((x) => '<tr><td class="cs">' + esc(x.name) + '</td><td>' + esc(x.type) + '</td><td>' + esc(x.status) + '</td>' +
          '<td>' + esc(x.controlledElement) + '</td><td>' + esc(x.restriction) + '</td>' +
          '<td class="n">' + esc(x.milesInTrail) + '</td><td class="n">' + esc(x.minutesInTrail) + '</td>' +
          '<td>' + esc(x.providingFacility) + '</td><td>' + (x.startTime ? hhmm(x.startTime) + 'Z' : '') + (x.ufn ? ' UFN' : '') + '</td>' +
          '<td>' + esc(x.reason) + '</td></tr>').join('')
      : '<tr><td class="empty">No terminal traffic management restrictions published.</td></tr>';
  }

  function badges() {
    const n = { smp: livePrograms().length, tmi: (data.tmis || []).length };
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
    badges();
    $('note').innerHTML =
      'Laid out after the TFDM Surface Manager. Flight states, queue lengths, the predicted queue, configurations, closures, SMPs and their parameters are TFDM\'s own, as published on its SWIM services. ' +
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
  window.addEventListener('hashchange', () => {
    const h = location.hash.slice(1);
    if (WS.includes(h) && h !== ws) showWs(h);
  });

  showWs(ws);
  tick();
  setInterval(tick, 1000);
  load();
})();
