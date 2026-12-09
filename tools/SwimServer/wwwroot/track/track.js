// Track a single flight — aggregates /api/track/{callsign} across all sources, mobile-first.
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => (s == null ? '' : String(s)).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const out = $('out'), statusText = $('statusText'), dot = $('dot');
  const POLL_MS = 4000, SLOW_POLL_MS = 15000;
  let current = '', timer = null, lastData = null, selFac = null, fails = 0, depFilter = null, pollMs = 0;
  // Poll cadence, backed off while the connection is failing (see poll()).
  function setPoll(ms) { if (pollMs === ms) return; pollMs = ms; if (timer) clearInterval(timer); timer = setInterval(poll, ms); }

  // ── format helpers ──
  const fl = a => (a == null ? null : String(Math.round(a / 100)).padStart(3, '0'));
  // An altitude the way a controller or pilot says it: a flight level at or above the US
  // transition altitude of 18,000 ft, plain feet below it. Mirrors FmtAlt in TrackRoutes.cs.
  // Everything here used to print 'FL' + ft/100 unconditionally, so an arrival on approach read
  // in a unit that doesn't apply to it ('at FL38' for 3,800 ft). `fl` above is the data-block
  // form (zero-padded hundreds, no unit) and stays as it is.
  const altFt = a => (a == null ? null
    : a >= 18000 ? 'FL' + String(Math.round(a / 100)).padStart(3, '0')
    : (Math.round(a / 100) * 100).toLocaleString('en-US') + ' ft');
  const lid = a => (a && a.length === 4 && a[0] === 'K') ? a.slice(1) : (a || '');
  const stripRmk = s => (s == null ? '' : String(s).replace(/\|/g, ' ').replace(/\s+/g, ' ').trim());
  const extractSec = s => { if (!s) return ''; const i = String(s).indexOf('/'); return i >= 0 ? s.slice(i + 1) : s; };
  // iOS Safari is strict about ISO strings with >3 fractional-second digits — parse defensively.
  function pd(iso) { if (!iso) return null; let d = new Date(iso); if (!isNaN(d.getTime())) return d; d = new Date(String(iso).replace(/(\.\d{3})\d+/, '$1').replace(' ', 'T')); return isNaN(d.getTime()) ? null : d; }
  function agoStr(iso) { const d = pd(iso); if (!d) return ''; const s = Math.round((Date.now() - d.getTime()) / 1000); if (s < 1) return 'now'; if (s < 60) return s + 's ago'; if (s < 3600) return Math.round(s / 60) + 'm ago'; return Math.round(s / 3600) + 'h ago'; }
  function hhmm(iso) { const d = pd(iso); if (!d) return ''; return String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0') + 'Z'; }
  function grid(rows) {
    const r = rows.filter(x => x[1] != null && x[1] !== '');
    if (!r.length) return '';
    return `<div class="grid">${r.map(([k, v, c]) => `<span class="k">${esc(k)}</span><span class="v${c ? ' ' + c : ''}">${esc(v)}</span>`).join('')}</div>`;
  }

  // ── routing / search ──
  function initialCallsign() {
    const m = location.pathname.match(/^\/track\/([A-Za-z0-9]+)/);
    if (m) return m[1].toUpperCase();
    // /track?q=AAL123: the home page's quick-track form when its script has not run.
    const q = (new URLSearchParams(location.search).get('q') || '').replace(/[^A-Za-z0-9]/g, '');
    return q.toUpperCase();
  }
  $('f').addEventListener('submit', function (e) {
    e.preventDefault();
    const cs = $('cs').value.trim().toUpperCase();
    if (!cs) return;
    history.pushState({}, '', '/track/' + encodeURIComponent(cs));
    $('cs').blur();
    startTrack(cs);
  });
  window.addEventListener('popstate', function () { const cs = initialCallsign(); if (cs) { $('cs').value = cs; startTrack(cs); } });
  window.trackSelFac = function (fac) { selFac = fac; if (lastData) render(lastData); };
  // Departure-airport filter — a callsign reused for an inbound + outbound leg (same flight number
  // both directions) mixes the two flights' clearance/surface data. Pick one departure to view.
  window.trackSelDep = function (dep) { depFilter = dep || null; if (lastData) render(lastData); };

  function startTrack(cs) {
    current = cs; selFac = null; lastData = null; fails = 0; depFilter = null;
    if (timer) clearInterval(timer);
    timer = null; pollMs = 0;
    out.innerHTML = '';
    statusText.textContent = 'Loading ' + cs + '…';
    poll();
    setPoll(POLL_MS);
  }
  // Back from a dead connection — poll at once rather than waiting out the 15s backoff.
  window.addEventListener('online', function () { if (current && !document.hidden) { poll(); setPoll(POLL_MS); } });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { if (timer) { clearInterval(timer); timer = null; pollMs = 0; } }
    else if (current && !timer) { poll(); setPoll(POLL_MS); }
  });

  function poll() {
    if (!current) return;
    const ctl = new AbortController();
    const to = setTimeout(function () { ctl.abort(); }, 9000);
    fetch('/api/track/' + encodeURIComponent(current), { signal: ctl.signal }).then(function (r) {
      clearTimeout(to);
      if (!r.ok) { dot.className = 'dot'; statusText.textContent = 'Error ' + r.status; return null; }
      dot.className = 'dot live'; fails = 0; setPoll(POLL_MS); return r.json();
    }).then(function (d) { if (d) { try { render(d); } catch (e) { statusText.textContent = 'Render error: ' + e.message; } } })
      .catch(function () {
        clearTimeout(to);
        dot.className = 'dot'; fails++;
        statusText.textContent = 'Slow / offline — retrying (' + fails + ')…';
        // Was a bail-out to the /t text page; that page is gone, so just stop hammering
        // a connection that clearly isn't working. Full rate resumes on the next success.
        if (fails >= 3) setPoll(SLOW_POLL_MS);
      });
  }

  // ── render ──
  // FAC/SECTOR → controller frequency (from vNAS), populated per render.
  var FREQS = {};
  function freqOf(facSlashSec) {
    if (!facSlashSec) return '';
    var v = FREQS[facSlashSec];
    return v ? v + ' MHz' : '';
  }
  // Append " · 128.3 MHz" to a "FAC/SECTOR" label when a frequency is known.
  function withFreq(facSlashSec) {
    if (!facSlashSec) return facSlashSec;
    var f = freqOf(facSlashSec);
    return f ? facSlashSec + '  ·  ' + f : facSlashSec;
  }
  // SFDPS reports a TRACON's controlling facility as a NAS code (e.g. ORT); the server resolves it
  // to the real id (C90). Show the real id with the raw code in parens: "C90/1J (ORT)".
  function facDisp(fac, sec, tracon) {
    var secp = sec ? '/' + sec : '';
    return tracon ? tracon + secp + ' (' + (fac || '') + ')' : (fac || '') + secp;
  }
  // Receiving handoff token with the raw NAS code in parens when the server mapped it — and only
  // when it differs, since a facility whose NAS code IS its STARS id gave "RDU/1N (RDU)".
  function recvDisp(f) {
    if (!f.handoffReceiving) return '?';
    var raw = f.handoffReceiving.split('/')[0];
    if (!f.handoffReceivingMapped) return f.handoffReceiving;
    return f.handoffReceivingMapped === f.handoffReceiving
      ? f.handoffReceivingMapped
      : f.handoffReceivingMapped + ' (' + raw + ')';
  }

  // Positions SFDPS says a transfer is outstanding TO, populated per render.
  //
  // TAIS takes a STARS track's owner from <cps>, and STARS puts the RECEIVING position there while
  // an ownership change is still open — so on a center-to-approach handoff the TRACON reads as the
  // owner before the pilot has been shipped. Anything in here is the NEXT controller, not the
  // current one. See IsPendingReceiver in TrackRoutes.cs for the measurement behind this.
  var PENDING_TO = {};
  function isPendingTcp(fac, tcp) { return !!(fac && tcp && PENDING_TO[fac + '/' + tcp]); }
  // Annotate every "FAC/SECTOR" token found in free text with its frequency, if known.
  function annotateFreqs(text) {
    if (!text) return text;
    return text.replace(/[A-Z]{2,4}\/[0-9A-Z]{1,3}/g, function (m) {
      var v = FREQS[m];
      return v ? m + ' [' + v + ']' : m;
    });
  }

  function render(d) {
    lastData = d;
    FREQS = d.freqs || {};
    PENDING_TO = {};
    (d.sfdps || []).forEach(function (f) {
      if (!f.handoffEvent || !f.handoffReceiving) return;
      PENDING_TO[f.handoffReceiving] = 1;
      if (f.handoffReceivingMapped) PENDING_TO[f.handoffReceivingMapped] = 1;
    });
    if (!d.found) {
      statusText.textContent = 'No live data for ' + d.callsign;
      out.innerHTML = `<div class="msg">Nothing is tracking <b>${esc(d.callsign)}</b> right now.<br>It may not be airborne or filed yet. Use the exact callsign (e.g. AAL123, not AA123) or the tail number.</div>`;
      return;
    }
    statusText.textContent = (d.resolvedFrom ? `${d.resolvedFrom} is flying as ${d.callsign}` : `Tracking ${d.callsign}`)
      + ` · updated ${agoStr(d.ts) || 'now'}`;
    const flightsAll = (d.sfdps || []).slice().sort(function (a, b) {
      const ap = a.lat != null ? 0 : 1, bp = b.lat != null ? 0 : 1;
      return ap !== bp ? ap - bp : (a.posAgeSec == null ? 9999 : a.posAgeSec) - (b.posAgeSec == null ? 9999 : b.posAgeSec);
    });

    // Departure-airport filter: when the same callsign carries legs from >1 departure airport
    // (inbound + outbound), filter the departure-side data (SFDPS leg, TDLS/PDC, surface, EDCT) to
    // the chosen airport so the two flights don't mix. Default to the freshest leg's departure.
    const deps = departureAirports(d);
    if (deps.size <= 1) depFilter = null;
    else if (depFilter == null && flightsAll[0] && flightsAll[0].origin) depFilter = normDep(flightsAll[0].origin);
    else if (depFilter != null && !deps.has(depFilter)) depFilter = null;

    const flights = depFilter ? flightsAll.filter(f => f.origin && normDep(f.origin) === depFilter) : flightsAll;
    // The selected leg's arrival airport(s) — surface data can be at the destination (taxi-in), so
    // keep ASDE-X for the departure OR the arrival of the chosen leg.
    const selDests = new Set(flights.map(f => normDep(f.dest)).filter(Boolean));
    const df = !depFilter ? d : Object.assign({}, d, {
      sfdps: flights,
      tdls:  (d.tdls  || []).filter(e => e.airport && normDep(e.airport) === depFilter),
      tfdm:  (d.tfdm  || []).filter(f => f.airport && normDep(f.airport) === depFilter),
      asdex: (d.asdex || []).filter(e => e.airport && (normDep(e.airport) === depFilter || selDests.has(normDep(e.airport)))),
      tfms:  (d.tfms && d.tfms.depArpt && normDep(d.tfms.depArpt) === depFilter) ? d.tfms : null,
      // TBFM is keyed on (callsign, DESTINATION), so the leg it belongs to is decided by where it
      // is landing, not where it left — and matching on departure does not even work: TBFM writes
      // bare IATA-style ids where SFDPS writes ICAO, so ROU1721 came through as YYZ against
      // SFDPS's CYYZ and normDep (which only strips a leading K) left them unequal, blanking the
      // card on a real 4-center hold. Destinations agree after normDep (PHX vs KPHX), and an
      // unknown destination is kept rather than dropped.
      tbfm:  (!d.tbfm || !d.tbfm.dest || !selDests.size || selDests.has(normDep(d.tbfm.dest))) ? d.tbfm : null,
    });
    const taisList = df.tais || [];
    const asd = (df.asdex || [])[0] || null;
    const edctVal = (flights[0] && flights[0].edct) || (!depFilter ? d.edct : null);

    // Cards are grouped by what question they answer, in the order someone following a flight asks
    // them: where is it, what is ahead of it, what was planned, what already happened. Before this
    // the order was the order the sources were added (EDCT between the handoff log and the flight
    // plan; TFMS, often the ONLY source for an inbound international leg, last), which read as a
    // pile of feeds rather than one flight. A group heading is emitted only if the group has a card.
    const groups = [
      ['', [
        heroCard(df, flights[0] || null, taisList[0] || null, asd),
        departureBar(deps, depFilter),
      ]],
      ['WHERE IT IS', [
        ownershipCard(flights),
        taisList.length ? taisCard(taisList) : '',
        (df.asdex && df.asdex.length) ? asdexCard(df.asdex) : '',
      ]],
      ['WHAT IS AHEAD', [
        df.tbfm ? tbfmCard(df.tbfm) : '',
        df.tfms ? tfmsCard(df.tfms) : '',
      ]],
      ['PLAN AND CLEARANCES', [
        flights[0] ? flightPlanCard(flights[0]) : '',
        edctVal ? `<div class="card"><h2>EDCT <span class="tag">departure slot</span></h2>${grid([['Controlled Departure', hhmm(edctVal), 'hl'], ['Slot', String(edctVal).slice(0, 16).replace('T', ' ') + 'Z']])}</div>` : '',
        (df.tdls && df.tdls.length) ? tdlsCard(df.tdls) : '',
        (df.tfdm && df.tfdm.length) ? tfdmCard(df.tfdm) : '',
      ]],
      ['WHAT HAPPENED', [
        handoffHistoryCard(d.handoffHistory),
      ]],
    ];
    out.innerHTML = groups.map(function (g) {
      const body = g[1].filter(Boolean).join('');
      if (!body) return '';
      return (g[0] ? `<div class="grphdr">${g[0]}</div>` : '') + body;
    }).join('');
  }

  // Normalized departure code (strip the ICAO K so KIND == IND) for grouping/compare.
  function normDep(a) { a = String(a || '').trim().toUpperCase(); return (a.length === 4 && a[0] === 'K') ? a.slice(1) : a; }
  // Distinct departure airports across every departure-tied source → Map(normalized → display).
  function departureAirports(d) {
    const m = new Map();
    (d.sfdps || []).forEach(f => { if (f.origin)  m.set(normDep(f.origin),  lid(f.origin)  || f.origin); });
    (d.tdls  || []).forEach(e => { if (e.airport) m.set(normDep(e.airport), lid(e.airport) || e.airport); });
    (d.tfdm  || []).forEach(f => { if (f.airport) m.set(normDep(f.airport), lid(f.airport) || f.airport); });
    (d.asdex || []).forEach(e => { if (e.airport) m.set(normDep(e.airport), lid(e.airport) || e.airport); });
    if (d.tfms && d.tfms.depArpt) m.set(normDep(d.tfms.depArpt), lid(d.tfms.depArpt) || d.tfms.depArpt);
    return m;
  }
  // The DEPARTURE section — clickable chips, only shown when a callsign has >1 departure airport.
  function departureBar(deps, sel) {
    if (deps.size <= 1) return '';
    let chips = '';
    deps.forEach(function (disp, norm) {
      chips += `<span class="depchip${sel === norm ? ' on' : ''}" onclick="trackSelDep('${esc(norm)}')">${esc(disp)}</span>`;
    });
    chips += `<span class="depchip${sel == null ? ' on' : ''}" onclick="trackSelDep('')">ALL</span>`;
    return `<div class="card"><h2>DEPARTURE <span class="tag">same callsign — pick the leg</span></h2><div class="deps">${chips}</div></div>`;
  }

  function phaseOf(d, f, tais, asd) {
    // SFDPS truth wins first — a midflight aircraft can briefly show up in ASDE-X
    // surface data, and we must NOT mislabel an airborne flight as departing.
    if (f) {
      // A position counts as a live radar picture for 60 s — the same grace the ERAM scope gives
      // a DROPPED flight before it leaves the display.
      const livePos = f.lat != null && f.posAgeSec != null && f.posAgeSec <= 60;
      if (f.status === 'CANCELLED') return ['CANCELLED', '#ff4444'];
      // SFDPS publishes COMPLETED with an actual arrival time, so it is down. Without this the
      // status was ignored and a flight still rolling out read AIRBORNE off its last radar speed.
      if (f.status === 'COMPLETED') return ['LANDED', '#8a8a3a'];
      // DROPPED is a handoff artifact as often as a real loss of track — the losing center drops
      // it before the receiving one reports — so with a live position it says nothing about the
      // flight and alarms someone who is just following it.
      // A surface movement radar outranks BOTH SFDPS signals below for an aircraft that has
      // landed, so it sits above the DROPPED test as well as AIRBORNE. SFDPS's speed is its last
      // radar fix — taken on final or during the rollout — and both the speed and the track then
      // stop updating, while ASDE-X reports every second; a dropped en-route track says nothing
      // about an aircraft a surface radar is actively watching. Measured: 11 of 290 ASDE-X
      // callsigns had SFDPS claiming 81-147 kt while the surface radar had them at 1-15 kt.
      // Gated on ASDE-X itself reporting slow and a known low Mode C, so a midflight aircraft
      // appearing briefly in surface data can't match.
      if (asd && (asd.track.spdKts || 0) < 40 && f.reportedAlt != null && f.reportedAlt < 1500)
        return ['ON SURFACE', '#39ff62'];
      if (f.status === 'DROPPED' && !livePos) return ['DROPPED', '#ff4444'];
      // Deliberately NOT gated on livePos: a coasting flight is still airborne, and making the
      // label depend on freshness would flip it back and forth across a missed radar scan.
      if (f.lat != null && (f.gs || 0) > 40) return ['AIRBORNE', '#44cc44'];
      if (f.status === 'PROPOSED' || f.lat == null) return ['PRE-DEPARTURE', '#8a8a3a'];
    }
    // ASDE-X only implies ON SURFACE for genuinely slow (taxiing) targets — no DEPARTING guess.
    if (asd && (asd.track.spdKts || 0) < 40) return ['ON SURFACE', '#39ff62'];
    if (tais) return ['TERMINAL', '#39ff62'];
    return ['TRACKED', '#cccc44'];
  }

  function heroCard(d, f, tais, asd) {
    const type = (f && f.acType) || (tais && tais.acType) || (asd && asd.track.acType) || (d.tfms && d.tfms.acType) || '';
    const wake = (f && f.equip) ? '/' + f.equip : ''; // FAA equipment suffix (e.g. /L), not wake class
    const org = (f && f.origin) || (tais && tais.origin) || (asd && asd.track.origin) || (d.tfms && d.tfms.depArpt) || '';
    const dst = (f && f.dest) || (tais && tais.dest) || (asd && asd.track.dest) || (d.tfms && d.tfms.arrArpt) || '';
    const ph = phaseOf(d, f, tais, asd);
    const chips = [['SFDPS', (d.sfdps || []).length > 0], ['TFMS', !!d.tfms], ['TDLS', (d.tdls || []).length > 0],
      ['STARS', (d.tais || []).length > 0], ['ASDE-X', (d.asdex || []).length > 0], ['TFDM', (d.tfdm || []).length > 0], ['TBFM', !!d.tbfm], ['EDCT', !!d.edct]]
      .map(function (x) { return `<span class="chip${x[1] ? ' on' : ''}">${x[0]}</span>`; }).join('');
    const sub = [type + wake, (f && f.registration) || ''].filter(Boolean).join(' · ');
    const freq = f && f.sectorFreq;
    const ctrl = f ? facDisp(f.controllingFacility, f.controllingSector, f.controllingTracon) : '';
    // Terminal (STARS) frequency — the flight can be in a TRACON while ERAM still owns it. A
    // pending receiver is not on frequency yet, so it must not be shown as the terminal one.
    const sOwner = tais && tais.owner && !isPendingTcp(tais.facility, tais.owner)
      ? (tais.facility + '/' + tais.owner) : '';
    const sfreq = sOwner ? (FREQS[sOwner] || '') : '';
    // Prominent handoff banner: the sector the flight is moving to next + its frequency.
    // Works for en-route (SFDPS) handoffs and terminal (STARS/TAIS) handoffs.
    let hoBanner = '';
    const hoF = (d.sfdps || []).find(function (x) { return x.handoffEvent && x.handoffReceiving; });
    const tHo = (d.tais || []).find(function (t) { return t.handoff; });
    if (hoF) {
      const he = (hoF.handoffEvent || '').toUpperCase();
      const pending = /INITIAT|PROPOS/.test(he);
      const label = pending ? 'HANDOFF PENDING' : /ACCEPT/.test(he) ? 'HANDOFF ACCEPTED' : /EXECUT/.test(he) ? 'HANDING OFF' : 'HANDOFF';
      const recv = hoF.handoffReceivingMapped || hoF.handoffReceiving; // mapped key resolves the freq
      let rf = freqOf(recv);
      // ERAM handoff code (e.g. BOA/1M) can differ from the STARS facility id (A90/1M);
      // fall back to a TAIS track whose owner matches the receiving sector code.
      if (!rf && recv && recv.indexOf('/') > 0) {
        const recvSec = recv.split('/')[1];
        const match = (d.tais || []).find(function (t) { return t.owner === recvSec && FREQS[t.facility + '/' + t.owner]; });
        if (match) rf = freqOf(match.facility + '/' + match.owner);
      }
      hoBanner = `<div class="hobar${pending ? ' pend' : ''}"><span class="hol">${label}</span> NEXT &rarr; <b>${esc(recvDisp(hoF))}</b>${rf ? ` &middot; <b>${esc(rf)}</b>` : ''}</div>`;
    } else if (tHo) {
      const recv = tHo.facility + '/' + tHo.handoff;
      const rf = freqOf(recv);
      hoBanner = `<div class="hobar pend"><span class="hol">STARS HANDOFF</span> NEXT &rarr; <b>${esc(recv)}</b>${rf ? ` &middot; <b>${esc(rf)}</b>` : ''}</div>`;
    }
    return `<div class="hero">
      <div class="cs">${esc(d.callsign)}</div>
      <div class="od">${esc(org || '????')} <span class="arrow">▸</span> ${esc(dst || '????')}</div>
      <div class="sub">${esc(sub)}</div>
      ${hoBanner}
      ${freq ? `<div class="freq">&#9673; <b>${esc(freq)}</b> MHz <span>${esc(ctrl)} · center</span></div>` : ''}
      ${sfreq ? `<div class="freq term">&#9673; <b>${esc(sfreq)}</b> MHz <span>${esc(sOwner)} · terminal</span></div>` : ''}
      ${starsStripHtml(tais)}
      <div class="phase" style="background:#111;color:${ph[1]};border-color:${ph[1]}66">${ph[0]}</div>
      <div class="chips">${chips}</div>
      <div class="exlinks">
        <a href="https://www.flightaware.com/live/flight/${encodeURIComponent(d.callsign)}" target="_blank" rel="noopener">FlightAware &#8599;</a>
      </div>
    </div>`;
  }

  // ── mock data blocks ──
  function altLine(f) {
    const aFL = fl(f.assignedAlt), rFL = fl(f.reportedAlt), iFL = fl(f.interimAlt);
    if (f.blockFloor != null && f.blockCeil != null) return `${fl(f.blockFloor)}B${fl(f.blockCeil)}`;
    if (f.assignedVfr) return 'VFR' + (rFL ? '/' + rFL : '');
    if (iFL) return `${iFL}T${rFL || '---'}`;
    if (aFL) { if (rFL == null) return aFL; const dd = parseInt(rFL) - parseInt(aFL); return Math.abs(dd) <= 2 ? `${aFL}C` : `${aFL}${dd < 0 ? '↑' : '↓'}${rFL}`; }
    return rFL || '---';
  }
  const pad = (s, w) => { s = String(s); return s + ' '.repeat(Math.max(0, w - s.length)); };
  // Field E as HTML: emergency, or a FLASHING handoff indicator (H|O + sector) alternating with
  // groundspeed (like a real ERAM block), or just groundspeed. Flash is driven by body.fp toggle.
  function eramFieldEHtml(f) {
    const gs = f.gs != null ? String(Math.round(f.gs)) : '';
    if (f.squawk === '7700') return '<span class="emrg">EMRG</span>';
    if (f.squawk === '7600') return '<span class="emrg">RDOF</span>';
    if (f.squawk === '7500') return '<span class="emrg">HIJK</span>';
    if (f.handoffEvent && f.handoffReceiving) {
      const ind = (/ACCEPT|OK/i.test(f.handoffEvent) ? 'O' : 'H') + extractSec(f.handoffReceiving);
      const w = Math.max(ind.length, gs.length);
      return `<span class="feflash"><span class="fa">${esc(pad(ind, w))}</span><span class="fb">${esc(pad(gs, w))}</span></span>`;
    }
    return esc(gs);
  }
  function eramLine4(f) {
    if (f.clrText) return f.clrText;
    const hs = []; if (f.clrHeading) hs.push('H' + f.clrHeading); if (f.clrSpeed) hs.push(f.clrSpeed);
    if (hs.length) return hs.join(' ');
    return lid(f.dest);
  }
  function eramBlockHtml(f) {
    if (!f) return null;
    const cid = (f.cids && f.controllingFacility && f.cids[f.controllingFacility]) || f.cid || '----';
    const L = [];
    if (f.pointoutOrig || f.pointoutRecv) L.push('  <span class="po">P</span>');  // line 0: point-out (flashes via .po)
    L.push('◇ ' + esc(f.callsign || '???'));           // line 1
    L.push('   ' + esc(altLine(f)));                        // line 2
    L.push('   ' + esc(cid) + ' ' + eramFieldEHtml(f));     // line 3: CID + Field E
    const l4 = eramLine4(f); if (l4) L.push('   ' + esc(l4));  // line 4: HSF or destination
    return L.join('\n');
  }
  function starsBlockHtml(t) {
    if (!t) return null;
    const alt = t.altFt != null ? String(Math.round(t.altFt / 100)).padStart(3, '0') : '---';
    const trend = t.vs > 200 ? '↑' : (t.vs < -200 ? '↓' : ' ');
    const gs = t.gs != null ? String(Math.round(t.gs / 10)).padStart(2, '0') : '';
    const L = [esc(t.callsign || '???'), esc(`${alt}${trend}  ${gs}`)];
    const sp = [t.sp1, t.sp2].filter(Boolean).join(' '); if (sp) L.push(esc(sp));
    const own = [];
    if (t.owner) own.push(esc('OWN ' + t.owner));
    if (t.handoff) own.push('<span class="blink">' + esc('→' + t.handoff) + '</span>');  // handoff flashes
    if (t.exitFix) own.push(esc('X:' + t.exitFix));
    if (own.length) L.push(own.join('  '));
    return L.join('\n');
  }
  function blocksCard(flights, taisList) {
    let f = flights.find(function (x) { return (x.controllingFacility || x.reportingFacility) === selFac; }) || flights[0] || null;
    const tais = taisList[0] || null;
    const e = eramBlockHtml(f);
    const s = tais ? starsBlockHtml(tais) : (f ? starsBlockHtml({ callsign: f.callsign, altFt: f.reportedAlt, gs: f.gs, sp1: lid(f.dest), vs: 0, exitFix: f.star, handoff: f.handoffReceiving ? extractSec(f.handoffReceiving) : null }) : null);
    if (!e && !s) return '';
    let sel = '';
    if (flights.length > 1) {
      sel = '<div class="facsel">' + flights.map(function (x) {
        const fc = x.controllingFacility || x.reportingFacility || '?';
        const c = (x.cids && x.cids[fc]) ? ' · ' + x.cids[fc] : '';
        return `<button class="facbtn${x === f ? ' on' : ''}" onclick="trackSelFac('${esc(fc)}')">${esc(fc)}${esc(c)}</button>`;
      }).join('') + '</div>';
    }
    let inner = '';
    if (e) inner += `<div class="db"><div class="lbl">ERAM · ${esc((f && (f.controllingFacility || f.reportingFacility)) || 'EN ROUTE')}</div><div class="eram-db">${e}</div></div>`;
    if (s) inner += `<div class="db"><div class="lbl">STARS · ${esc((tais && tais.facility) || 'TERMINAL')}</div><div class="stars-db">${s}</div></div>`;
    return `<div class="card"><h2>DATA BLOCK <span class="tag">live — handoff flashes</span></h2>${sel}<div class="blocks">${inner}</div></div>`;
  }

  function altSummary(f) {
    if (f.assignedVfr) return 'VFR' + (f.reportedAlt ? ' / at ' + altFt(f.reportedAlt) : '');
    if (f.blockFloor != null && f.blockCeil != null) return `block ${altFt(f.blockFloor)}-${altFt(f.blockCeil)}`;
    const p = [];
    if (f.assignedAlt != null) p.push('assigned ' + altFt(f.assignedAlt));
    if (f.interimAlt != null) p.push('interim ' + altFt(f.interimAlt));
    if (f.reportedAlt != null) p.push('at ' + altFt(f.reportedAlt));
    return p.join(' · ') || null;
  }
  function hsf(f) { const p = []; if (f.clrHeading) p.push('H' + f.clrHeading); if (f.clrSpeed) p.push('S' + f.clrSpeed); if (f.clrText) p.push(f.clrText); return p.join(' ') || null; }
  function cidsStr(f) { if (!f.cids) return null; return Object.keys(f.cids).map(function (k) { return k + ':' + f.cids[k]; }).join('   '); }
  function handoffStr(f) {
    if (!f.handoffEvent) return null;
    const e = f.handoffEvent.toUpperCase();
    let st = e;
    if (/ACCEPT/.test(e)) st = 'ACCEPTED — control transferring';
    else if (/INITIAT|PROPOS/.test(e)) st = 'PENDING — proposed';
    else if (/EXECUT/.test(e)) st = 'EXECUTING';
    else if (/RETRACT/.test(e)) st = 'RETRACTED';
    else if (/FAIL/.test(e)) st = 'FAILED';
    return `${st}  ·  ${f.handoffTransferring || '?'} ▸ ${f.handoffReceiving || '?'}`;
  }
  // Same as handoffStr but appends the controller frequency to each sector when known.
  function handoffStrFreq(f) {
    if (!f.handoffEvent) return null;
    const e = f.handoffEvent.toUpperCase();
    let st = e;
    if (/ACCEPT/.test(e)) st = 'ACCEPTED — control transferring';
    else if (/INITIAT|PROPOS/.test(e)) st = 'PENDING — proposed';
    else if (/EXECUT/.test(e)) st = 'EXECUTING';
    else if (/RETRACT/.test(e)) st = 'RETRACTED';
    else if (/FAIL/.test(e)) st = 'FAILED';
    const recvKey = f.handoffReceivingMapped || f.handoffReceiving;
    const recvTxt = f.handoffReceiving ? (recvDisp(f) + (freqOf(recvKey) ? '  ·  ' + freqOf(recvKey) : '')) : '?';
    return `${st}  ·  ${f.handoffTransferring ? withFreq(f.handoffTransferring) : '?'} ▸ ${recvTxt}`;
  }
  // All ARTCCs that touch this callsign (controlling + reporting + every facility with a CID) —
  // shown as a stable set instead of a single reportingFacility that flip-flops between centers.
  function reportingArtccs(flights) {
    const s = [];
    const add = x => { if (x && s.indexOf(x) < 0) s.push(x); };
    flights.forEach(function (f) { add(f.controllingTracon || f.controllingFacility); add(f.reportingFacility); if (f.cids) Object.keys(f.cids).forEach(add); });
    return s.length ? s.join('  ') : null;
  }

  // Deep-link to the ERAM scope, pre-selecting the flight's controlling ARTCC + sector so the
  // scope opens already working that sector. Only for en-route ARTCC facilities (Zxx).
  function eramLink(f) {
    const fac = (f.controllingFacility || '').toUpperCase();
    if (!/^Z[A-Z]{2}$/.test(fac)) return '';
    const sec = f.controllingSector ? '&sectors=' + encodeURIComponent(f.controllingSector) : '';
    const lbl = 'Open ERAM ' + fac + (f.controllingSector ? ' sector ' + f.controllingSector : '');
    return ` <a href="/eram/scope?facility=${encodeURIComponent(fac)}${sec}&center=1" target="_blank" rel="noopener" title="${esc(lbl)}" style="color:#cccc44;text-decoration:none;font-size:11px;margin-left:8px;border:1px solid #4a4a2a;padding:0 5px;border-radius:3px;white-space:nowrap">▶ ERAM</a>`;
  }
  function ownershipCard(flights) {
    if (!flights.length) return '';
    let rows = grid([['Tracked by', reportingArtccs(flights), 'hl']]);
    flights.forEach(function (f, i) {
      const subFac = f.controllingTracon ? f.controllingTracon + ' (' + f.controllingFacility + ')' : (f.controllingFacility || f.reportingFacility || '?');
      rows += `<div class="subhdr">${esc(subFac)}${i > 0 ? ' (also tracking)' : ''}${eramLink(f)}</div>`;
      const ho = handoffStr(f);
      rows += grid([
        ['Controlling', f.controllingFacility ? facDisp(f.controllingFacility, f.controllingSector, f.controllingTracon) : '—', 'hl'],
        ['Frequency', f.sectorFreq ? f.sectorFreq + ' MHz' : null, 'hl'],
        ['CIDs', cidsStr(f)],
        ['Handoff', ho ? handoffStrFreq(f) : 'none pending', ho ? 'warn' : ''],
        ['Point-out', f.pointoutOrig ? `${withFreq(f.pointoutOrig)} ▸ ${f.pointoutRecv ? withFreq(f.pointoutRecv) : '?'}` : null],
        ['Altitude', altSummary(f), 'hl'],
        ['Line 4 (HSF)', hsf(f), 'warn'],
        ['Ground Spd', f.gs != null ? Math.round(f.gs) + ' kt' : null],
        ['Squawk', f.squawk], ['Assigned Sqk', f.assignedSquawk],
        ['Position', f.lat != null ? `${f.lat.toFixed(3)}, ${f.lon.toFixed(3)}` : null],
        ['Pos age', f.posAgeSec != null ? f.posAgeSec + 's' : null],
        ['Coast', f.coast ? 'YES' : null, 'warn'],
        ['Status', f.status],
      ]);
    });
    return `<div class="card"><h2>POSITION / OWNERSHIP</h2>${rows}</div>`;
  }

  function handoffHistoryCard(hist) {
    if (!hist || !hist.length) return '';
    const rows = hist.map(function (h) {
      return `<div class="tmsg"><div class="th"><span class="badge">${esc(h.source)}${h.center ? ' · ' + esc(h.center) : ''}</span><span>${esc(hhmm(h.time) || h.time)}</span></div><div class="body">${esc(annotateFreqs(h.summary || ''))}</div></div>`;
    }).join('');
    return `<div class="card"><h2>HANDOFF / POINT-OUT HISTORY</h2>${rows}</div>`;
  }

  function flightPlanCard(f) {
    const plan = grid([
      ['Origin', f.origin], ['Destination', f.dest], ['Alternate', f.alternate],
      ['Rules', f.rules], ['Type', f.flightType], ['STAR', f.star],
      ['Req. Alt', altFt(f.reqAlt)],
      ['Req. Speed', f.reqSpeed ? Math.round(f.reqSpeed) + ' kt' : null],
      ['EET (FIR)', f.eet], ['Operator', f.oper], ['Originator', f.originator], ['Remarks', stripRmk(f.remarks) || null],
    ]);
    const cap = grid([
      ['Equipment', f.equip], ['PBN', f.pbn],
      ['Navigation', [f.nav, f.otherNav].filter(Boolean).join('  ')],
      ['Comm', [f.comm, f.otherComm].filter(Boolean).join('  ')],
      ['Data Link', [f.dataLink, f.otherDataLink].filter(Boolean).join('  ')],
      ['Surveillance', [f.surv, f.otherSurv].filter(Boolean).join('  ')],
      ['SELCAL', f.selcal], ['Performance', f.perf],
    ]);
    const route = (f.originalRoute || f.route) ? `<div class="subhdr">ROUTE</div><div class="route">${esc(f.originalRoute || f.route)}</div>` : '';
    return `<div class="card"><h2>FLIGHT PLAN <span class="tag">ICAO</span></h2>${plan}${route}<div class="subhdr">EQUIPMENT / CAPABILITIES</div>${cap}</div>`;
  }

  function tdlsCard(tdls) {
    let inner = '';
    tdls.forEach(function (entry) {
      const ac = entry.aircraft;
      inner += `<div class="subhdr">${esc(entry.airport)} · ${esc(ac.acType || '')}${ac.destination ? ' → ' + esc(ac.destination) : ''}</div>`;
      (ac.messages || []).slice().reverse().forEach(function (m) {
        if (m.type === 'DEPART') {
          const parts = [];
          if (m.gate) parts.push('Gate ' + m.gate);
          if (m.clearanceTime) parts.push('CLR ' + hhmm(m.clearanceTime));
          if (m.taxiTime) parts.push('TAXI ' + hhmm(m.taxiTime));
          if (m.takeoffTime) parts.push('T/O ' + hhmm(m.takeoffTime));
          if (m.runway) parts.push('RWY ' + m.runway);
          inner += `<div class="tmsg"><div class="th"><span class="badge dep">DEPARTURE</span><span>${hhmm(m.time)}</span></div><div class="body depline">${esc(parts.join('  ·  ') || '—')}</div></div>`;
        } else {
          const body = (m.dataBody || '').replace(/^\d{3}\s*/, '');
          inner += `<div class="tmsg"><div class="th"><span class="badge">CPDLC${m.destination ? ' → ' + esc(m.destination) : ''}</span><span>${hhmm(m.time)}</span></div><div class="body">${esc(body)}</div></div>`;
        }
      });
    });
    return `<div class="card"><h2>TDLS <span class="tag">clearance / departure</span></h2>${inner}</div>`;
  }

  function asdexCard(asdex) {
    let inner = '';
    asdex.forEach(function (e) {
      const t = e.track;
      inner += `<div class="subhdr">${esc(e.airport)} · SURFACE</div>`;
      inner += grid([
        ['Type', t.tgtType], ['Gate', t.gate || t.gateCode], ['Runway', t.runway],
        ['Speed', t.spdKts != null ? t.spdKts + ' kt' : null],
        ['Heading', t.hdg != null ? Math.round(t.hdg) + '°' : null],
        ['Altitude', altFt(t.altFt)],
        ['Squawk', t.squawk],
        ['Position', t.lat != null ? `${t.lat.toFixed(4)}, ${t.lon.toFixed(4)}` : null],
        ['Age', t.ageSec != null ? t.ageSec + 's' : null],
      ]);
    });
    return `<div class="card"><h2>SURFACE (ASDE-X)</h2>${inner}</div>`;
  }

  // TFDM surface / departure timing — pairs with the SFDPS flight-plan card above
  // (SFDPS = route/type/altitude, TFDM = off-block/TSAT/spot/taxi/sequence).
  function tfdmCard(tfdm) {
    const dur = function (d) {
      if (!d) return null;
      const m = /P(?:T)?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d); if (!m) return d;
      const min = (+(m[1] || 0)) * 60 + (+(m[2] || 0)) + Math.round((+(m[3] || 0)) / 60);
      return min + ' min';
    };
    let inner = '';
    tfdm.forEach(function (f) {
      inner += `<div class="subhdr">${esc(f.airport || '')} · SURFACE / DEPARTURE</div>`;
      inner += grid([
        ['Off-block (TOBT)', hhmm(f.offBlock), 'hl'],
        ['TSAT (est. departure)', hhmm(f.estDeparture), 'hl'],
        ['Earliest departure', hhmm(f.earliestDeparture)],
        ['Runway', f.rwyActual || f.rwyAssigned || f.rwyPredicted],
        ['Ramp spot', f.spot],
        ['Taxi-out est.', dur(f.taxiOutEst)],
        ['Dep. sequence', f.depSeq],
        ['Delay', dur(f.delay)],
        ['Reportable delay', dur(f.reportableDelay)],
        ['Delay reason', f.delayReason],
        ['Delay charged to', f.delayChargeTo],
        ['TMI', f.tmi],
        ['APREQ release', hhmm(f.apreqRelease)],
        ['Clearance', hhmm(f.clearance)],
        ['Class', f.flightClass],
        ['Arrival ETA', hhmm(f.arrivalEst)],
        ['Arrival spot', f.arrivalSpot],
        ['Taxi-in est.', dur(f.taxiInEst)],
        ['Dest', f.dest], ['Origin', f.origin],
        ['Age', f.ageSec != null ? f.ageSec + 's' : null],
      ]);
    });
    return `<div class="card"><h2>SURFACE / DEPARTURE (TFDM)</h2>${inner}</div>`;
  }

  function taisCard(tais) {
    let inner = '';
    tais.forEach(function (t) {
      const pend = isPendingTcp(t.facility, t.owner);
      inner += `<div class="subhdr">${esc(t.facility)} · STARS</div>`;
      inner += grid([
        ['Track #', t.trackNum], ['Scratchpad', [t.sp1, t.sp2].filter(Boolean).join(' / ')],
        ['Runway', t.runway],
        [pend ? 'Handoff to' : 'Owner', t.owner, pend ? 'warn' : 'hl'],
        [pend ? 'Frequency next' : 'Frequency', freqOf(t.facility + '/' + t.owner), pend ? 'warn' : 'hl'],
        ['Handoff', t.handoff ? (t.handoff + (freqOf(t.facility + '/' + t.handoff) ? '  ·  ' + freqOf(t.facility + '/' + t.handoff) : '')) : null, 'warn'],
        ['Entry Fix', t.entryFix], ['Exit Fix', t.exitFix],
        ['Sqk (asgn)', t.assignedSqk], ['Sqk (rcvd)', t.reportedSqk],
        ['Altitude', altFt(t.altFt)],
        ['Ground Spd', t.gs != null ? Math.round(t.gs) + ' kt' : null],
      ]);
    });
    return `<div class="card"><h2>TERMINAL (STARS / TAIS)</h2>${inner}</div>`;
  }

  // Compact STARS summary shown in the hero when terminal (TAIS) data exists.
  function starsStripHtml(t) {
    if (!t) return '';
    const sp = [t.sp1, t.sp2].filter(Boolean).join(' ');
    const ownLbl = t.owner ? (isPendingTcp(t.facility, t.owner) ? 'H/O TO ' : 'OWNER ') + t.owner : '';
    const ownParts = [ownLbl, t.runway ? 'RWY ' + t.runway : ''].filter(Boolean).join('  ·  ');
    return `<div class="stars-strip">
      <div class="ss-hd">${esc(t.facility)} STARS</div>
      <div class="ss-route">${esc(t.entryFix || '—')} <span class="arw">&#9656;</span> ${esc(t.exitFix || '—')}</div>
      ${sp ? `<span class="ss-sp">SP ${esc(sp)}</span>` : ''}
      ${t.handoff ? `<span class="ss-ho">H/O ${esc(t.handoff)}${freqOf(t.facility + '/' + t.handoff) ? ' ' + esc(freqOf(t.facility + '/' + t.handoff)) : ''}</span>` : ''}
      ${ownParts ? `<div class="ss-own">${esc(ownParts)}</div>` : ''}
    </div>`;
  }

  // An ordered crossing list (route fixes / centers / sectors). Times come from the server already
  // resolved to wall-clock UTC; the first crossing still in the future is highlighted and the ones
  // behind the aircraft are dimmed, so the list reads as "where it is along the route".
  function pathRow(items, cls, cap) {
    if (!items || !items.length) return '';
    const now = Date.now();
    let nextIdx = -1;
    items.forEach(function (x, i) { const d = pd(x.time); if (nextIdx < 0 && d && d.getTime() > now) nextIdx = i; });
    // When the list is too long for a phone, window it around the next crossing so the part of the
    // route the aircraft is actually flying stays on screen, and count off what was trimmed.
    let start = 0;
    if (cap && items.length > cap) start = nextIdx < 0 ? 0 : Math.max(0, Math.min(items.length - cap, nextIdx - 2));
    const shown = (cap && items.length > cap) ? items.slice(start, start + cap) : items;
    const dots = n => `<span class="sep">&#8250;</span><span class="pf more">+${n}</span>`;
    let html = shown.map(function (x, i) {
      const d = pd(x.time);
      const k = (start + i) === nextIdx ? ' next' : ((d && d.getTime() <= now) ? ' past' : '');
      return `<span class="pf${k}"><b>${esc(x.name)}</b>${d ? `<i>${hhmm(x.time)}</i>` : ''}</span>`;
    }).join('<span class="sep">&#8250;</span>');
    if (start > 0) html = `<span class="pf more">+${start}</span><span class="sep">&#8250;</span>` + html;
    const tail = items.length - (start + shown.length);
    if (tail > 0) html += dots(tail);
    return `<div class="path${cls ? ' ' + cls : ''}">${html}</div>`;
  }

  // Minutes between two ISO times, signed, as "+23 min" / "-4 min" (null when either is missing).
  function deltaMin(later, earlier) {
    const a = pd(later), b = pd(earlier);
    if (!a || !b) return null;
    const m = Math.round((a.getTime() - b.getTime()) / 60000);
    return m === 0 ? null : (m > 0 ? '+' : '') + m + ' min';
  }

  // TFMS carries the filed NAS route plus the predicted center/sector transit, and it usually has a
  // flight hours before it reaches US airspace and shows up in SFDPS. For an inbound international
  // leg this is often the only source with a route at all, so show it in full rather than a summary.
  // TBFM arrival metering. The one source that answers "am I going to be held on the way in".
  //
  // The delay shown at the top is the chain MAXIMUM, not a sum: TBFM distributes a hold upstream,
  // so once a center has absorbed it the next point down reads ~0 and adding them would
  // double-count. The per-link rows below show each center's own figure, which is what the sector
  // working that point actually sees — two different roll-ups of the same number, each right for
  // its own question (see TbfmDashboard.cs).
  function tbfmCard(t) {
    const mins = v => v == null ? null : (v > 0 ? '+' : '') + v.toFixed(1) + ' min';
    const held = t.delayMin != null && t.delayMin >= 1;
    const tag = held ? `<span class="tag">held ${t.delayMin.toFixed(1)} min</span>` : '';
    // When the hold sits on the next point anyway, the row below already names it — don't print
    // the same fix on two consecutive rows.
    const sameLink = !!t.holdPoint && t.holdPoint === t.point && t.holdCtr === t.ctr;
    const flags = [t.frozen ? 'frozen' : null, t.suspended ? 'suspended' : null,
                   t.manual ? 'manual' : null].filter(Boolean).join('  ');
    // The hold and the next point are usually DIFFERENT links, so the hold row names its own
    // point: live, SKW6450 was next at CORKR with zero delay while its 1.3 min came from BRUSR
    // two centers later. Two adjacent rows reading "hold 1.3 min" / "next point CORKR" say the
    // delay is somewhere it is not.
    const head = grid([
      ['Hold assigned', t.delayMin == null ? null
        : mins(t.delayMin) + ((t.holdPoint && !sameLink) ? '  at ' + t.holdPoint + (t.holdCtr ? ' (' + t.holdCtr + ')' : '') : ''),
        t.delayMin >= 5 ? 'warn' : (held ? 'hl' : '')],
      ['Next meter point', [t.point, t.pointType ? '(' + t.pointType + ')' : null, t.ctr].filter(Boolean).join('  ')],
      ['STA vs ETA', (t.staPoint || t.etaPoint) ? [hhmm(t.staPoint) || '—', hhmm(t.etaPoint) || '—'].join('  vs  ') : null],
      ['Runway STA', t.staRwy ? hhmm(t.staRwy) + (t.rwy ? '  RWY ' + t.rwy : '') : null],
      ['Runway hold', mins(t.rwyDelayMin), t.rwyDelayMin >= 5 ? 'warn' : ''],
      ['Schedule', flags],
      ['Destination', t.dest],
      ['Metered by', t.centers + (t.centers === 1 ? ' center' : ' centers')],
    ]);
    // WHAT IT IS METERED UNDER. All of this was already in the API and none of it was rendered:
    // the arrival gate, the stream class the schedule sits in, the TRACON, the runway config in
    // force, and whether TBFM is treating it as an arrival, a satellite arrival or an overflight.
    // The meter fix is listed separately from "next meter point" because they are NOT always the
    // same point — TBFM schedules to <sfx>, which can differ from the airport's <mfx>.
    const struct_ = grid([
      ['Meter fix', t.meterFix && t.meterFix !== t.point ? t.meterFix : null],
      ['Arrival gate', t.gate],
      ['Stream class', t.streamClass],
      ['TRACON', t.tracon],
      ['Runway config', t.cfg],
      ['Metering type', t.cat ? t.cat.replace(/_/g, ' ') : null],
    ]);
    const structBlk = struct_ ? '<div class="subhdr">METERED UNDER</div>' + struct_ : '';
    // The arcs ahead of the fix. A flight crosses the outer arcs (OMA / OOA / O3A / O4A) before
    // the meter fix, each on its own STA, so these are the restrictions it meets first. Passed
    // arcs are already dropped server-side.
    const arcRows = Object.entries(t.arcs || {}).map(function (e) {
      const a = e[1];
      return [e[0].toUpperCase(), [a.name, hhmm(a.sta) ? 'STA ' + hhmm(a.sta) : null,
        hhmm(a.eta) ? 'ETA ' + hhmm(a.eta) : null].filter(Boolean).join('  ·  ')];
    });
    const arcBlk = arcRows.length
      ? '<div class="subhdr">ARCS AHEAD <span class="tag">crossed before the fix</span></div>'
        + grid(arcRows) : '';
    // Chain overview reuses the TFMS crossing row, so passed links dim and the next is called out.
    const chain = t.chain || [];
    const overview = chain.length > 1
      ? `<div class="subhdr">METERING CHAIN (${chain.length}) <span class="tag">nearest the field last</span></div>`
        + pathRow(chain.map(l => ({ name: l.ctr || '?', time: l.sta })), 'ctr')
      : '';
    const rows = chain.map(function (l) {
      const bits = [
        l.point ? l.point + (l.pointType ? ' (' + l.pointType + ')' : '') : null,
        hhmm(l.sta) ? 'STA ' + hhmm(l.sta) : null,
        hhmm(l.eta) ? 'ETA ' + hhmm(l.eta) : null,
        l.delayMin != null ? mins(l.delayMin) : null,
        l.frozen ? 'frozen' : null,
        l.passed ? 'passed' : null,
      ].filter(Boolean).join('  ·  ');
      return [l.ctr || '?', bits];
    });
    const detail = rows.length ? `<div class="subhdr">BY CENTER</div>` + grid(rows) : '';
    return `<div class="card"><h2>ARRIVAL METERING (TBFM)${tag}</h2>${head}${structBlk}${arcBlk}${overview}${detail}</div>`;
  }

  function tfmsCard(t) {
    const dp = [t.dpName, t.dpTransitionFix].filter(Boolean).join('.');
    const star = [t.starTransitionFix, t.star].filter(Boolean).join('.');
    const delay = deltaMin(t.eta, t.originalArrival);
    const late = delay && parseInt(delay, 10) >= 15;
    const routeBlk = t.route
      ? `<div class="subhdr">ROUTE <span class="tag">filed</span></div><div class="route">${esc(t.route)}</div>` : '';
    const proc = grid([
      ['Departure proc', dp + (t.dpType && dp ? '  (' + t.dpType + ')' : '')],
      ['Arrival proc', star],
      ['Airways', (t.airways || []).join('  ')],
      ['Departure fix', t.depFix ? t.depFix + (hhmm(t.departureFixTime) ? '  ' + hhmm(t.departureFixTime) : '') : null],
      ['Arrival fix', t.arrFix ? t.arrFix + (hhmm(t.arrivalFixTime) ? '  ' + hhmm(t.arrivalFixTime) : '') : null],
      ['Coordination fix', t.coordinationFix ? t.coordinationFix + (hhmm(t.coordinationTime) ? '  ' + hhmm(t.coordinationTime) : '') : null],
      ['Boundary fix', t.boundaryFix ? t.boundaryFix
        + (t.boundaryRadial != null && t.boundaryDistance != null ? '  ' + String(t.boundaryRadial).padStart(3, '0') + '/' + t.boundaryDistance : '')
        + (hhmm(t.boundaryCrossingTime) ? '  ' + hhmm(t.boundaryCrossingTime) : '') : null],
    ]);
    const fixes = (t.fixes || []), centers = (t.centers || []), sectors = (t.sectors || []);
    const transit =
      (fixes.length ? `<div class="subhdr">ROUTE FIXES (${fixes.length}) <span class="tag">predicted</span></div>` + pathRow(fixes, 'fix', 28) : '') +
      (centers.length ? `<div class="subhdr">CENTERS (${centers.length})</div>` + pathRow(centers, 'ctr') : '') +
      (sectors.length ? `<div class="subhdr">SECTORS (${sectors.length})</div>` + pathRow(sectors, 'sec', 16) : '');
    const plan = grid([
      ['Departure', t.depArpt], ['Arrival', t.arrArpt], ['Status', t.status],
      ['Type', [t.acType || t.acModel, t.equipmentQualifier].filter(Boolean).join('/')],
      ['Class', [t.category, t.userCategory, t.engineClass].filter(Boolean).join(' · ')],
      ['Beacon', t.beaconCode],
      ['Req. Alt', altFt(t.requestedAlt)],
      ['Assigned Alt', altFt(t.assignedAlt)],
      ['Filed speed', [t.filedTas ? t.filedTas + ' kt TAS' : null, t.filedMach ? 'M' + t.filedMach : null].filter(Boolean).join('  ')],
      ['Facility', [t.facility, t.cid ? 'CID ' + t.cid : null].filter(Boolean).join('  ')],
      ['Diversion', t.diversion, 'warn'],
    ]);
    const times = grid([
      ['Filed dep (IGTD)', hhmm(t.igtd)], ['ETD', hhmm(t.etd), 'hl'], ['ETA', hhmm(t.eta), 'hl'],
      ['vs original ETA', delay, late ? 'warn' : ''],
      ['Gate dep / arr', [hhmm(t.gateDeparture), hhmm(t.gateArrival)].filter(Boolean).join('  →  ')],
      ['Runway dep / arr', [hhmm(t.runwayDeparture), hhmm(t.runwayArrival)].filter(Boolean).join('  →  ')],
      ['Airline OUT/OFF', [hhmm(t.airlineOutTime), hhmm(t.airlineOffTime)].filter(Boolean).join('  ')],
      ['Airline ON/IN', [hhmm(t.airlineOnTime), hhmm(t.airlineInTime)].filter(Boolean).join('  ')],
    ]);
    const pos = grid([
      ['Position', (t.lat != null && t.lon != null) ? t.lat.toFixed(3) + ', ' + t.lon.toFixed(3) : null],
      ['Altitude', altFt(t.altitude)],
      ['Speed', [t.speed ? Math.round(t.speed) + ' kt' : null, t.groundSpeed ? t.groundSpeed + ' kt GS' : null].filter(Boolean).join('  ')],
      ['Reported', t.positionTime ? hhmm(t.positionTime) + '  (' + agoStr(t.positionTime) + ')' : null],
    ]);
    return `<div class="card"><h2>TRAFFIC FLOW (TFMS)</h2>${routeBlk}` +
      (proc ? `<div class="subhdr">PROCEDURES / ENTRY</div>${proc}` : '') + transit +
      (plan ? `<div class="subhdr">FLIGHT</div>${plan}` : '') +
      (times ? `<div class="subhdr">TIMES</div>${times}` : '') +
      (pos ? `<div class="subhdr">TFMS POSITION</div>${pos}` : '') + `</div>`;
  }

  // ── boot ──
  setInterval(function () { document.body.classList.toggle('fp'); }, 500);  // drives handoff/point-out flash
  const initial = initialCallsign();
  if (initial) { $('cs').value = initial; startTrack(initial); } else { try { $('cs').focus(); } catch (e) { } }
})();
