// Departure queue (/tfdm/{apt}/queue): polls /api/tfdm/{apt}/queue every 15 s.
// Everything is derived server-side (DepartureQueue); this file only lays it out.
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

  let data = null, timer = 0, failures = 0;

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
  function taxiCls(m) { return m == null ? '' : m >= 25 ? 'bad' : m >= 15 ? 'warn' : ''; }
  function delayCell(d) {
    if (d == null || Math.abs(d) < 0.5) return '<td class="n dim">0</td>';
    return '<td class="n ' + (d >= 15 ? 'bad' : d >= 5 ? 'warn' : '') + '">' + (d > 0 ? '+' : '') + min(d) + '</td>';
  }
  function tmiCell(f) {
    const bits = [];
    if (f.apreq) bits.push('APREQ ' + hhmm(f.apreq));
    if (f.tmi) bits.push(f.tmi);
    return '<td class="tmi">' + esc(bits.join(' ')) + '</td>';
  }

  function setUrl() {
    const p = new URLSearchParams();
    if ($('back').value !== '60') p.set('back', $('back').value);
    if ($('ahead').value !== '120') p.set('ahead', $('ahead').value);
    if ($('empty').checked) p.set('empty', '1');
    if (!$('seq').checked) p.set('seq', '0');
    const q = p.toString();
    history.replaceState(null, '', '/tfdm/' + apt.toLowerCase() + '/queue' + (q ? '?' + q : ''));
    window.AptNav.render(apt, 'queue');
    document.title = apt + ' departure queue';
    $('title').textContent = apt + ' DEPARTURE QUEUE';
  }

  async function load() {
    clearTimeout(timer);
    try {
      const r = await fetch('/api/tfdm/' + encodeURIComponent(apt) + '/queue?back=' + $('back').value + '&ahead=' + $('ahead').value);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      data = await r.json();
      failures = 0;
      render();
      $('status').textContent = 'updated ' + hhmm(data.ts) + 'Z';
    } catch (e) {
      failures++;
      $('status').textContent = 'fetch failed (' + e.message + ')';
    }
    timer = setTimeout(load, failures >= 3 ? 60000 : 15000);
  }

  function cell(k, v, cls) {
    return '<div class="cell"><span class="k">' + k + '</span><span class="v ' + (cls || '') + '">' + v + '</span></div>';
  }

  function renderStrip() {
    const d = data, i = d.info || {};
    const t = d.taxiOut || {};
    const h = [];
    h.push(cell('TAXIING', d.counts.taxi));
    h.push(cell('AT GATE', d.counts.gate + ' <small>next ' + Math.round(d.aheadMin / 60) + ' h</small>'));
    h.push(cell('DEPARTED', d.counts.departed + ' <small>last ' + (d.backMin < 60 ? d.backMin + ' min' : Math.round(d.backMin / 60) + ' h') + '</small>'));
    h.push(cell('TAXI-OUT MEASURED', t.count ? min(t.median, 1) + ' <small>median · avg ' + min(t.avg, 1) + ' min · n ' + t.count + '</small>' : '<span class="dim">--</span>'));
    h.push(cell('EXOT AVG', t.tfdmEstAvg != null ? min(t.tfdmEstAvg, 0) + ' <small>min, stand to takeoff</small>' : '<span class="dim">--</span>', 'sm'));
    const m = d.metering || {};
    if (m.flights) h.push(cell('METERED', m.flights + ' <small>with TMAT' + (m.entered ? ' · ' + Math.round(100 * m.within5 / m.entered) + '% within 5 min' : '') + '</small>'));
    if (d.info) {
      h.push(cell('CONFIG', esc(i.config || '--'), 'sm'));
      h.push(cell('ADR', esc(i.adr || '--')));
      h.push(cell('TFDM DEP DELAY', i.departureDelay != null ? min(i.departureDelay) + ' <small>min</small>' : '--', i.departureDelay >= 15 ? 'warn' : ''));
      if (i.closed && i.closed.length) h.push(cell('CLOSED', esc(i.closed.join(' ')), 'sm warn'));
    }
    $('strip').innerHTML = h.join('');
    $('aptname').textContent = d.key ? '' : 'no TFDM data for this airport';
  }

  // TMAT entry compliance: minutes the flight entered the movement area after (+) or before (-)
  // its TMAT. The real compliance window is a local parameter the feed does not carry.
  function tmatDeltaCell(f) {
    if (f.tmatDelta == null) return '<td class="n dim">' + (f.tmat ? hhmm(f.tmat) : '') + '</td>';
    const d = f.tmatDelta;
    return '<td class="n ' + (Math.abs(d) <= 5 ? 'ok' : 'warn') + '" title="entered the movement area ' +
      Math.abs(d).toFixed(1) + ' min ' + (d >= 0 ? 'after' : 'before') + ' TMAT ' + hhmm(f.tmat) + 'Z">' +
      (d > 0 ? '+' : '') + min(d) + '</td>';
  }
  // Sequencer columns (taxi-seq.js, ported from vatflow): suggested position, the separation
  // that sets the gap ahead, and the release time it works out to.
  const SEP_LABEL = { first: 'FIRST', diverge: 'DIV 1 NM', same: 'TRAIL 3 NM', unknown: 'TRAIL 3 NM', wake: 'WAKE', simul: '--' };
  function sepText(slot) {
    const p = slot.pair || {};
    if (p.kind === 'wake') return 'WAKE ' + Math.round(p.sec / 60) + ' MIN';
    if (p.rule === '3-9-6a') return 'RWY SEP';
    return SEP_LABEL[p.kind] || '';
  }
  function chip(f) {
    const b = f.brg == null ? NaN : +f.brg;
    const title = isFinite(b) ? 'course ' + Math.round(b) + '\u00b0 ' + window.TaxiSeq.compassOf(b) + ' from the field' : 'fix not found in NASR';
    return '<span class="crs" style="background:' + window.TaxiSeq.courseColor(b) + '" title="' + title + '"></span>';
  }
  function taxiTable(rows, plan) {
    if (!rows.length) return '<div class="dq-empty">No one taxiing.</div>';
    const slots = new Map(), pos = new Map(), moved = new Map();
    if (plan) {
      plan.result.best.slots.forEach((sl) => slots.set(sl.id, sl));
      plan.result.order.forEach((it, i) => pos.set(it.id, i + 1));
      plan.result.moves.forEach((m) => moved.set(m.id, m));
    }
    const metered = rows.some((f) => f.tmat);
    const hasWait = rows.some((f) => f.queueWait != null);
    const h = ['<div class="dq-tw"><table class="dq-t"><tr><th>#</th><th>CALLSIGN</th><th>TYPE</th><th>DEST</th><th>FIX</th><th>SPOT</th>' +
      '<th title="minutes since entering the movement area">TAXI</th>' +
      (hasWait ? '<th title="TFDM predicted departure queue waiting time, minutes">Q WAIT</th>' : '') +
      '<th title="estimated takeoff time (TFDM runway schedule)">ETOT</th>' +
      (metered ? '<th title="movement-area entry minus TMAT, minutes">TMAT &Delta;</th>' : '') +
      '<th title="TFDM delay, minutes">DLY</th>' +
      (plan ? '<th class="sq" title="suggested position in the departure order (sequencer)">SUGG</th>' +
        '<th class="sq" title="separation that sets the gap ahead of this departure, JO 7110.65">SEP</th>' +
        '<th class="sq" title="suggested takeoff roll, minutes:seconds from now">REL</th>' : '') +
      '<th></th></tr>'];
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
        '<td class="cs">' + esc(f.cs) + '</td><td>' + esc(f.type) + '</td><td>' + esc(lid(f.dest)) + '</td>' +
        '<td>' + (plan ? chip(f) : '') + esc(f.fix || f.seqFix) + (f.inTrail ? '<span class="it-tag" title="same departure fix as the flight ahead">IN TRAIL</span>' : '') + '</td>' +
        '<td>' + esc(f.spot) + '</td>' +
        '<td class="n ' + taxiCls(f.taxiMin) + '">' + min(f.taxiMin) + '</td>' +
        (hasWait ? '<td class="n">' + min(f.queueWait) + '</td>' : '') +
        '<td>' + hhmm(f.est) + '</td>' + (metered ? tmatDeltaCell(f) : '') +
        delayCell(f.delay) + seqCells + tmiCell(f) + '</tr>');
    });
    h.push('</table></div>');
    return h.join('');
  }

  function seqSummary(plan) {
    if (!plan) return '';
    const r = plan.result;
    const bits = ['SEQUENCER'];
    bits.push(r.moves.length ? 'saves ' + window.TaxiSeq.fmtSec(r.savedSec) + ' of total wait' : 'order already best');
    bits.push('in trail ' + r.fcfs.trail + ' \u2192 ' + r.best.trail);
    for (const m of r.moves) bits.push(esc(m.id) + ' ahead of ' + esc(m.ahead.join(', ')));
    if (plan.lastDep) bits.push('last off ' + esc(plan.lastDep.id) + ' ' + window.TaxiSeq.fmtSec(plan.lastDep.agoSec) + ' ago');
    return '<div class="dq-seq">' + bits.join(' \u00b7 ') + '</div>';
  }
  function renderClocks(sp) {
    const el = $('clocks');
    if (!sp) { el.innerHTML = ''; return; }
    const open = Object.entries(sp.clocks).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]);
    el.innerHTML = open.length
      ? '<span class="k" title="time until a departure to this fix is 3 miles in trail behind the last one to it (JO 7110.65 5-5-4)">FIX CLOCKS</span>' +
        open.map(([k, s]) => '<span>' + esc(k.replace(/^G:/, 'GATE ')) + ' <b>' + window.TaxiSeq.fmtSec(s) + '</b></span>').join('')
      : '';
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
      // TFDM's closure list can name a runway that is plainly in use (ATL 27R with 19
      // departures an hour), so a closure on an active runway is shown as what TFDM says,
      // not as a fact.
      const closedTag = !r.closed ? '' : active
        ? '<span class="tag soft" title="TFDM lists this runway as closed, but flights are using it">TFDM: CLOSED</span>'
        : '<span class="tag">CLOSED</span>';
      cards.push('<div class="dq-rwy' + (r.closed && !active ? ' closed' : '') + '">' +
        '<div class="dq-rh"><b>' + esc(r.rwy) + '</b>' + closedTag +
        '<span class="st">TAXI <em>' + r.taxi.length + '</em></span>' +
        '<span class="st">GATE <em>' + r.gate + '</em></span>' +
        '<span class="st" title="TFDM\'s own runway queue count">TFDM Q <em class="' + (mismatch ? 'mis' : '') + '">' + (r.tfdmQueue != null ? r.tfdmQueue : '--') + '</em></span>' +
        '<span class="st">DEP/HR <em>' + r.departedLastHour + '</em></span>' +
        '<span class="st" title="median measured ramp-to-runway, last hour">TAXI <em>' + (r.taxiMedian != null ? min(r.taxiMedian, 1) : '--') + '</em></span></div>' +
        (fixes.length ? '<div class="dq-fix" title="departure fixes queued on this runway, taxiing plus gate">' +
          fixes.map(([k, v]) => '<span>' + esc(k) + '<i>' + v + '</i></span>').join('') + '</div>' : '') +
        (sp && sp.plans[r.rwy] ? seqSummary(sp.plans[r.rwy]) : '') +
        taxiTable(r.taxi, sp ? sp.plans[r.rwy] : null) + '</div>');
    }
    const un = Array.from(d.unassigned || []);
    if (un.length) cards.push('<div class="dq-rwy"><div class="dq-rh"><b>--</b><span class="st">no runway assigned or predicted</span></div>' + taxiTable(un) + '</div>');
    $('rwys').innerHTML = cards.length ? cards.join('') : '<div class="dq-empty">No departure activity in the window.</div>';
    $('idle').textContent = idle.length ? 'No activity: ' + idle.join('  ') : '';
  }

  function renderGate() {
    const rows = Array.from(data.gate || []);
    if (!rows.length) { $('gate').innerHTML = '<tr><td class="dim">No flights at the gate in the window.</td></tr>'; return; }
    // TOBT, TMAT and metering hold exist only for flights in a surface metering program, so
    // their columns appear only when some flight carries them.
    const has = (k) => rows.some((f) => f[k] != null);
    const cTobt = has('tobt'), cTmat = has('tmat'), cHold = has('meteringHold'), cEobt = has('eobt');
    const h = ['<tr><th title="initial off-block time: the first EOBT the operator gave">IOBT</th>' +
      (cEobt ? '<th title="earliest off-block time (operator)">EOBT</th>' : '') +
      (cTobt ? '<th title="target off-block time = TMAT minus ramp transit time">TOBT</th>' : '') +
      (cTmat ? '<th title="target movement area entry time (surface metering)">TMAT</th>' : '') +
      (cHold ? '<th title="metering hold, minutes">HOLD</th>' : '') +
      '<th>CALLSIGN</th><th>TYPE</th><th>DEST</th><th>RWY</th><th>FIX</th><th>SPOT</th>' +
      '<th title="clearance delivered">CLR</th><th title="estimated takeoff time (TFDM runway schedule)">ETOT</th>' +
      '<th title="total estimated taxi-out, stand to takeoff, minutes">EXOT</th><th title="TFDM delay, minutes">DLY</th><th></th></tr>'];
    for (const f of rows) {
      h.push('<tr><td>' + hhmm(f.offBlock) + '</td>' +
        (cEobt ? '<td>' + hhmm(f.eobt) + '</td>' : '') +
        (cTobt ? '<td class="tm">' + hhmm(f.tobt) + '</td>' : '') +
        (cTmat ? '<td class="tm">' + hhmm(f.tmat) + '</td>' : '') +
        (cHold ? '<td class="n hold">' + min(f.meteringHold) + '</td>' : '') +
        '<td class="cs">' + esc(f.cs) + '</td><td>' + esc(f.type) + '</td>' +
        '<td>' + esc(lid(f.dest)) + '</td><td>' + esc(f.rwy) + '</td><td>' + esc(f.fix) + '</td><td>' + esc(f.spot) + '</td>' +
        '<td class="' + (f.clearance ? 'ok' : 'dim') + '">' + (f.clearance ? hhmm(f.clearance) : '--') + '</td>' +
        '<td>' + hhmm(f.est) + '</td><td class="n dim">' + min(f.tfdmTaxiOut) + '</td>' + delayCell(f.delay) + tmiCell(f) + '</tr>');
    }
    $('gate').innerHTML = h.join('');
  }

  function renderTaxiOut() {
    const t = data.taxiOut || {};
    const bins = t.bins || [];
    const max = Math.max(1, ...bins.map((b) => b.n));
    const nowMs = new Date(data.ts).getTime();
    $('trend').innerHTML = bins.map((b) => {
      const start = new Date(b.t).getTime();
      const cur = nowMs >= start && nowMs < start + 900000;
      return '<div class="dq-bin' + (cur ? ' now' : '') + '" title="' + b.n + ' departures' + (b.avg != null ? ', avg taxi ' + min(b.avg, 1) + ' min' : '') + '">' +
        '<span class="avg">' + (b.avg != null ? min(b.avg, 1) : '') + '</span>' +
        '<span class="n">' + (b.n || '') + '</span>' +
        '<div class="bar" style="height:' + Math.round(70 * b.n / max) + '%"></div>' +
        '<span class="t">' + hhmm(b.t) + '</span></div>';
    }).join('');

    const rows = Array.from(data.departed || []);
    if (!rows.length) { $('dep').innerHTML = '<tr><td class="dim">No departures in the window.</td></tr>'; return; }
    const h = ['<tr><th title="runway entry">OFF</th><th>CALLSIGN</th><th>TYPE</th><th>DEST</th><th>RWY</th><th>FIX</th>' +
      '<th title="movement-area entry">RAMP</th><th title="measured ramp exit to runway, minutes">TAXI</th>' +
      '<th title="TFDM total estimated taxi-out (EXOT), stand to takeoff, minutes">EXOT</th><th title="TFDM delay, minutes">DLY</th></tr>'];
    for (const f of rows) {
      h.push('<tr><td>' + hhmm(f.rwyEntry) + '</td><td class="cs">' + esc(f.cs) + '</td><td>' + esc(f.type) + '</td>' +
        '<td>' + esc(lid(f.dest)) + '</td><td>' + esc(f.rwy) + '</td><td>' + esc(f.fix) + '</td>' +
        '<td>' + hhmm(f.moveArea) + '</td><td class="n ' + taxiCls(f.taxiMin) + '">' + min(f.taxiMin, 1) + '</td>' +
        '<td class="n dim">' + min(f.tfdmTaxiOut) + '</td>' + delayCell(f.delay) + '</tr>');
    }
    $('dep').innerHTML = h.join('');
  }

  // ── Surface metering program (TTP SMP service) ──
  function renderSmp() {
    const list = Array.from(data.smps || []);
    const el = $('smp');
    const ended = (p) => /TERMINAT|REJECT|CANCEL|EXPIRE|COMPLETE/i.test(p.status || '');
    const live = list.filter((p) => !ended(p));
    el.className = 'dq-smp' + (live.length ? ' on' : '');
    if (!list.length) {
      el.innerHTML = '<span class="smp-h">SURFACE METERING</span><span class="smp-off">No surface metering program published for this airport.</span>';
      return;
    }
    el.innerHTML = '<span class="smp-h">SURFACE METERING</span>' + list.map((p) => {
      const kv = (k, v, cls) => v == null || v === '' ? '' : '<span><span class="k">' + k + '</span><span class="v ' + (cls || '') + '">' + v + '</span></span>';
      const st = (p.status || '').toUpperCase();
      return '<div class="smp-row">' +
        kv('PROGRAM', esc(p.id)) +
        kv('STATUS', esc(st || '--'), ended(p) ? 'st-ended' : 'st-' + st.replace(/[^A-Z]/g, '')) +
        kv('CONSTRAINT', esc([p.constraintType, p.constraint].filter(Boolean).join(' '))) +
        kv('START', p.start ? hhmm(p.start) + 'Z' : null) + kv('END', p.end ? hhmm(p.end) + 'Z' : null) +
        kv('TARGET QUEUE', p.targetQueue != null ? esc(p.targetQueue) + (p.targetQueueLower != null || p.targetQueueUpper != null
          ? ' <small>(' + esc(p.targetQueueLower || '?') + '-' + esc(p.targetQueueUpper || '?') + ')</small>' : '') : null) +
        kv('FLIGHTS', esc(p.flightsAffected)) +
        kv('AVG HOLD', p.avgHold != null ? min(p.avgHold) + ' min' : null) +
        kv('MAX HOLD', p.maxHold != null ? min(p.maxHold) + ' min' : null) +
        kv('EXTENSION', esc(p.extensionProbability)) +
        kv('REASON', esc(p.reason)) + '</div>';
    }).join('');
  }

  // ── Queue chart: actual queue length (past) over predicted takeoffs (future), one time axis ──
  function renderChart() {
    const d = data;
    const sel = $('chartRwy');
    const rwys = d.runways.map((r) => r.rwy);
    const cur = sel.value;
    sel.innerHTML = '<option value="">ALL RUNWAYS</option>' + rwys.map((r) => '<option' + (r === cur ? ' selected' : '') + '>' + esc(r) + '</option>').join('');
    const rwy = rwys.includes(cur) ? cur : '';
    const hist = Array.from(d.history || []);
    const sched = Array.from(d.schedule || []);
    if (!hist.length && !sched.length) { $('chart').innerHTML = '<div class="dq-chart-empty">No queue history or schedule yet. The server samples the queue once a minute.</div>'; return; }

    const now = new Date(d.ts).getTime();
    const t0 = Math.min(now - 2 * 3600e3, hist.length ? new Date(hist[0].t).getTime() : now);
    const t1 = now + d.aheadMin * 60e3;
    const W = 1000, L = 34, R = 10, H1 = 120, H2 = 90, GAP = 26, T = 14, B = 18;
    const H = T + H1 + GAP + H2 + B;
    const x = (t) => L + (W - L - R) * (t - t0) / (t1 - t0);
    const qv = (h, k) => rwy ? (k === 'taxi' ? (h.rwy || {})[rwy] || 0 : (h.tfdmRwy || {})[rwy]) : h[k];
    const qVals = hist.map((h) => qv(h, 'taxi')).concat(hist.map((h) => qv(h, 'tfdm')).filter((v) => v != null));
    const smp = (d.smps || []).find((p) => p.targetQueue != null || p.targetQueueUpper != null);
    const tq = smp ? +smp.targetQueue : null, tlo = smp ? +smp.targetQueueLower : null, thi = smp ? +smp.targetQueueUpper : null;
    const qMax = Math.max(4, ...qVals, ...(isFinite(thi) ? [thi + 1] : []));
    const y1 = (v) => T + H1 - H1 * v / qMax;
    const sv = sched.map((b) => rwy ? (b.rwy || {})[rwy] || 0 : b.n);
    const adr15 = !rwy && d.info && +d.info.adr ? +d.info.adr / 4 : null;
    const sMax = Math.max(4, ...sv, adr15 || 0);
    const top2 = T + H1 + GAP;
    const y2 = (v) => top2 + H2 - H2 * v / sMax;
    const o = [];
    o.push('<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="queue length and predicted takeoffs">');
    // hour grid + labels
    for (let t = Math.ceil(t0 / 3600e3) * 3600e3; t <= t1; t += 3600e3) {
      o.push('<line class="grid" x1="' + x(t) + '" x2="' + x(t) + '" y1="' + T + '" y2="' + (H - B) + '"/>');
      o.push('<text class="lbl" x="' + x(t) + '" y="' + (H - 4) + '" text-anchor="middle">' + hhmm(new Date(t)) + 'Z</text>');
    }
    // top panel
    o.push('<text class="ttl" x="' + L + '" y="' + (T - 3) + '">QUEUE LENGTH' + (rwy ? ' ' + esc(rwy) : '') + '</text>');
    for (let v = 0; v <= qMax; v += Math.max(1, Math.ceil(qMax / 4))) {
      o.push('<line class="grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y1(v) + '" y2="' + y1(v) + '"/><text class="lbl" x="' + (L - 4) + '" y="' + (y1(v) + 3) + '" text-anchor="end">' + v + '</text>');
    }
    if (smp && smp.start) {
      const a = Math.max(t0, new Date(smp.start).getTime()), b = Math.min(t1, smp.end ? new Date(smp.end).getTime() : t1);
      if (isFinite(tlo) && isFinite(thi) && b > a) o.push('<rect class="band" x="' + x(a) + '" width="' + (x(b) - x(a)) + '" y="' + y1(thi) + '" height="' + (y1(tlo) - y1(thi)) + '"/>');
      if (isFinite(tq) && b > a) o.push('<line class="target" x1="' + x(a) + '" x2="' + x(b) + '" y1="' + y1(tq) + '" y2="' + y1(tq) + '"/>');
    }
    const line = (k, cls) => {
      const pts = hist.map((h) => [new Date(h.t).getTime(), qv(h, k)]).filter((p) => p[1] != null);
      if (pts.length < 2) return;
      o.push('<polyline class="' + cls + '" points="' + pts.map((p) => x(p[0]).toFixed(1) + ',' + y1(p[1]).toFixed(1)).join(' ') + '"/>');
    };
    line('tfdm', 'l-tfdm');
    line('taxi', 'l-taxi');
    o.push('<line class="ax" x1="' + L + '" x2="' + (W - R) + '" y1="' + (T + H1) + '" y2="' + (T + H1) + '"/>');
    // bottom panel: predicted takeoffs per 15 min
    o.push('<text class="ttl" x="' + L + '" y="' + (top2 - 3) + '">PREDICTED TAKEOFFS / 15 MIN (ETOT)' + (rwy ? ' ' + esc(rwy) : '') + '</text>');
    sched.forEach((b, i) => {
      const a = new Date(b.t).getTime(), w = x(a + 15 * 60e3) - x(a);
      const v = sv[i];
      if (v) o.push('<rect class="bar" x="' + (x(a) + 1).toFixed(1) + '" width="' + Math.max(1, w - 2).toFixed(1) + '" y="' + y2(v).toFixed(1) + '" height="' + (top2 + H2 - y2(v)).toFixed(1) + '"><title>' + hhmm(b.t) + 'Z: ' + v + '</title></rect>');
      if (v) o.push('<text class="lbl" x="' + (x(a) + w / 2).toFixed(1) + '" y="' + (y2(v) - 2).toFixed(1) + '" text-anchor="middle">' + v + '</text>');
    });
    if (adr15) o.push('<line class="adr" x1="' + x(now) + '" x2="' + (W - R) + '" y1="' + y2(adr15) + '" y2="' + y2(adr15) + '"><title>ADR ' + d.info.adr + '/h = ' + adr15 + ' per 15 min</title></line>');
    o.push('<line class="ax" x1="' + L + '" x2="' + (W - R) + '" y1="' + (top2 + H2) + '" y2="' + (top2 + H2) + '"/>');
    o.push('<line class="now" x1="' + x(now) + '" x2="' + x(now) + '" y1="' + T + '" y2="' + (H - B) + '"/>');
    // legend
    const lg = [['l-taxi', 'taxiing (from timestamps)'], ['l-tfdm', 'TFDM queue count']];
    if (smp) lg.push(['target', 'SMP target queue'], ['band', 'target range']);
    if (adr15) lg.push(['adr', 'ADR per 15 min']);
    let lx = W - R - 4;
    for (let i = lg.length - 1; i >= 0; i--) {
      const [cls, txt] = lg[i];
      lx -= txt.length * 6 + 26;
      o.push(cls === 'band' ? '<rect class="band" x="' + lx + '" y="' + (T - 11) + '" width="16" height="8"/>'
        : '<line class="' + cls + '" x1="' + lx + '" x2="' + (lx + 16) + '" y1="' + (T - 7) + '" y2="' + (T - 7) + '"/>');
      o.push('<text class="lbl leg" x="' + (lx + 20) + '" y="' + (T - 3) + '">' + txt + '</text>');
    }
    o.push('</svg>');
    $('chart').innerHTML = o.join('');
  }

  function render() {
    if (!data) return;
    renderStrip();
    renderSmp();
    renderChart();
    renderRunways();
    renderGate();
    renderTaxiOut();
    $('note').innerHTML =
      'Phases come from TFDM\'s own timestamps: <b>taxiing</b> means the flight has entered the movement area and not yet the runway, ' +
      '<b>departed</b> means it has entered the runway. TFDM does not close out every flight, so one that entered the movement area more than ' +
      data.staleMin + ' minutes ago and never reached a runway is left off. Queue order is TFDM\'s departure sequence where it gives one, then the departure estimate; the gate list is ordered by departure estimate, since TOBT is often hours stale. ' +
      '<b>IN TRAIL</b> marks a flight with the same departure fix as the one ahead of it. TFDM Q is TFDM\'s own per-runway queue count, shown beside ours ' +
      '(amber where they differ). Measured taxi-out runs from the ramp to the runway; EXOT is TFDM\'s total estimated taxi-out from the stand, so the two are not the same quantity. ' +
      'Times use the TFDM terms: IOBT is the first off-block time the operator gave, ETOT is TFDM\'s estimated takeoff time, and TOBT/TMAT (target off-block and target movement-area entry) exist only during a surface metering program. ' +
      'The queue chart\'s past half is sampled once a minute by this server, since TFDM publishes no history; the future half is TFDM\'s own runway schedule. ' +
      'The server drops a TFDM flight 30 minutes after its last message, so departures older than about that are gone and early bins in a long window read empty. ' +
      ($('seq').checked ? '<b>SEQUENCER</b> (ported from vatflow, by Matt) suggests an order for each runway\'s taxi queue so successive departures split onto different courses: ' +
        '1 mile when courses diverge 15\u00b0 or more, 3 miles in trail otherwise, 2 minutes behind a heavy and 3 behind a super, and never less than about 45 s of runway separation (JO 7110.65 5-8-3, 5-5-4, 3-9-6). ' +
        'Nobody is moved more than two places from first come, first served. The course is the bearing from the field to the departure fix, and the fix chip\'s hue is that course. ' +
        'TFDM sends no surface position, so a flight is taken to reach the runway one median taxi-out after it entered the movement area; RNAV SID pairs are not detected, so the 15\u00b0 rule is used for all. The real tower order is the controller\'s, not this. ' : '') +
      'Aircraft type comes from TFMS. ' + data.counts.records + ' TFDM records held for this airport.';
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
  $('chartRwy').addEventListener('change', () => render());

  setUrl();
  load();
})();
