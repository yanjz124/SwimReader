// Departure queue (/tfdm/{apt}/queue): polls /api/tfdm/{apt}/queue every 15 s.
// Everything is derived server-side (DepartureQueue); this file only lays it out.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const parts = location.pathname.split('/').filter(Boolean);
  // /tfdm/{apt}/queue, or /tfdm/queue?apt= (the home page card, which has no airport yet)
  let apt = ((parts.length >= 3 ? parts[1] : null) || new URLSearchParams(location.search).get('apt') || 'ATL').toUpperCase();
  const qs = new URLSearchParams(location.search);
  if (qs.get('back')) $('back').value = qs.get('back');
  if (qs.get('ahead')) $('ahead').value = qs.get('ahead');
  $('empty').checked = qs.get('empty') === '1';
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
    const q = p.toString();
    history.replaceState(null, '', '/tfdm/' + apt.toLowerCase() + '/queue' + (q ? '?' + q : ''));
    $('boardlink').href = '/tfdm/' + apt.toLowerCase();
    $('demandlink').href = '/tfm/demand?apt=' + encodeURIComponent(apt);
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
    h.push(cell('TFDM TAXI EST', t.tfdmEstAvg != null ? min(t.tfdmEstAvg, 0) + ' <small>min, gate to rwy</small>' : '<span class="dim">--</span>', 'sm'));
    if (d.info) {
      h.push(cell('CONFIG', esc(i.config || '--'), 'sm'));
      h.push(cell('ADR', esc(i.adr || '--')));
      h.push(cell('TFDM DEP DELAY', i.departureDelay != null ? min(i.departureDelay) + ' <small>min</small>' : '--', i.departureDelay >= 15 ? 'warn' : ''));
      if (i.closed && i.closed.length) h.push(cell('CLOSED', esc(i.closed.join(' ')), 'sm warn'));
    }
    $('strip').innerHTML = h.join('');
    $('aptname').textContent = d.key ? '' : 'no TFDM data for this airport';
  }

  function taxiTable(rows) {
    if (!rows.length) return '<div class="dq-empty">No one taxiing.</div>';
    const h = ['<div class="dq-tw"><table class="dq-t"><tr><th>#</th><th>CALLSIGN</th><th>TYPE</th><th>DEST</th><th>FIX</th><th>SPOT</th>' +
      '<th title="minutes since entering the movement area">TAXI</th><th>EST</th><th title="TFDM delay, minutes">DLY</th><th></th></tr>'];
    rows.forEach((f, ix) => {
      h.push('<tr class="' + (f.inTrail ? 'it' : '') + '">' +
        '<td class="n dim">' + (f.seq != null ? f.seq : ix + 1) + '</td>' +
        '<td class="cs">' + esc(f.cs) + '</td><td>' + esc(f.type) + '</td><td>' + esc(lid(f.dest)) + '</td>' +
        '<td>' + esc(f.fix) + (f.inTrail ? '<span class="it-tag" title="same departure fix as the flight ahead">IN TRAIL</span>' : '') + '</td>' +
        '<td>' + esc(f.spot) + '</td>' +
        '<td class="n ' + taxiCls(f.taxiMin) + '">' + min(f.taxiMin) + '</td>' +
        '<td>' + hhmm(f.est) + '</td>' + delayCell(f.delay) + tmiCell(f) + '</tr>');
    });
    h.push('</table></div>');
    return h.join('');
  }

  function renderRunways() {
    const d = data;
    const showEmpty = $('empty').checked;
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
        taxiTable(r.taxi) + '</div>');
    }
    const un = Array.from(d.unassigned || []);
    if (un.length) cards.push('<div class="dq-rwy"><div class="dq-rh"><b>--</b><span class="st">no runway assigned or predicted</span></div>' + taxiTable(un) + '</div>');
    $('rwys').innerHTML = cards.length ? cards.join('') : '<div class="dq-empty">No departure activity in the window.</div>';
    $('idle').textContent = idle.length ? 'No activity: ' + idle.join('  ') : '';
  }

  function renderGate() {
    const rows = Array.from(data.gate || []);
    if (!rows.length) { $('gate').innerHTML = '<tr><td class="dim">No flights at the gate in the window.</td></tr>'; return; }
    const h = ['<tr><th title="target off-block time">TOBT</th><th>CALLSIGN</th><th>TYPE</th><th>DEST</th><th>RWY</th><th>FIX</th><th>SPOT</th>' +
      '<th title="clearance delivered">CLR</th><th>EST DEP</th><th title="TFDM delay, minutes">DLY</th><th></th></tr>'];
    for (const f of rows) {
      h.push('<tr><td>' + hhmm(f.offBlock) + '</td><td class="cs">' + esc(f.cs) + '</td><td>' + esc(f.type) + '</td>' +
        '<td>' + esc(lid(f.dest)) + '</td><td>' + esc(f.rwy) + '</td><td>' + esc(f.fix) + '</td><td>' + esc(f.spot) + '</td>' +
        '<td class="' + (f.clearance ? 'ok' : 'dim') + '">' + (f.clearance ? hhmm(f.clearance) : '--') + '</td>' +
        '<td>' + hhmm(f.est) + '</td>' + delayCell(f.delay) + tmiCell(f) + '</tr>');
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
      '<th title="TFDM gate-to-runway estimate, minutes">TFDM EST</th><th title="TFDM delay, minutes">DLY</th></tr>'];
    for (const f of rows) {
      h.push('<tr><td>' + hhmm(f.rwyEntry) + '</td><td class="cs">' + esc(f.cs) + '</td><td>' + esc(f.type) + '</td>' +
        '<td>' + esc(lid(f.dest)) + '</td><td>' + esc(f.rwy) + '</td><td>' + esc(f.fix) + '</td>' +
        '<td>' + hhmm(f.moveArea) + '</td><td class="n ' + taxiCls(f.taxiMin) + '">' + min(f.taxiMin, 1) + '</td>' +
        '<td class="n dim">' + min(f.tfdmTaxiOut) + '</td>' + delayCell(f.delay) + '</tr>');
    }
    $('dep').innerHTML = h.join('');
  }

  function render() {
    if (!data) return;
    renderStrip();
    renderRunways();
    renderGate();
    renderTaxiOut();
    $('note').innerHTML =
      'Phases come from TFDM\'s own timestamps: <b>taxiing</b> means the flight has entered the movement area and not yet the runway, ' +
      '<b>departed</b> means it has entered the runway. TFDM does not close out every flight, so one that entered the movement area more than ' +
      data.staleMin + ' minutes ago and never reached a runway is left off. Queue order is TFDM\'s departure sequence where it gives one, then the departure estimate; the gate list is ordered by departure estimate, since TOBT is often hours stale. ' +
      '<b>IN TRAIL</b> marks a flight with the same departure fix as the one ahead of it. TFDM Q is TFDM\'s own per-runway queue count, shown beside ours ' +
      '(amber where they differ). Measured taxi-out runs from the ramp to the runway; TFDM EST is TFDM\'s gate-to-runway estimate, so the two are not the same quantity. ' +
      'The server drops a TFDM flight 30 minutes after its last message, so departures older than about that are gone and early bins in a long window read empty. ' +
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

  setUrl();
  load();
})();
