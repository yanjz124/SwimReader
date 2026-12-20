// ─────────────────────────────────────────────────────────────────────────────
// One ARTCC's TBFM: its meter points, the hold each is assigning, its acceptance rates, and the
// adaptation geometry drawn on a map with the traffic being metered to it.
//
// The geometry, the boundaries and the traffic layer all live in map.js, shared with the airport
// board — the two pages draw the same things and differ only in which points and which flights.
// ─────────────────────────────────────────────────────────────────────────────

const segs = location.pathname.split('/').filter(Boolean);
const CTR = decodeURIComponent(segs[segs.length - 1] || '').toUpperCase();

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hhmm = iso => iso ? String(iso).slice(11, 16) : '';

let board = null, map = null, layer = null;
let sortKey = 'scheduled', sortDir = -1;

const TYPE_COLOR = TbfmMap.TYPE_COLOR;

// The traffic layer: its own endpoint, its own 12 s timer, its own controls. A center map shows
// THIS center's link for every flight, because that is what its controllers are scheduling.
const traffic = TbfmMap.Traffic({
    url: () => '/api/tbfm/center/' + encodeURIComponent(CTR) + '/traffic',
    getMap: () => map,
    geometry: () => (board && board.geometry) || [],
    legendEl: 'tlegend',
});

// ── map ─────────────────────────────────────────────────────────────────────
function drawMap() {
    const g = (board.geometry || []).filter(p => p.lat != null && p.lon != null);
    if (!g.length) {
        if (!map) $('map').innerHTML = '<div class="pgui-dl" style="padding:20px">NO ADAPTATION GEOMETRY '
            + 'RECEIVED FOR ' + esc(CTR) + ' YET. TBFM PUBLISHES ADAPTATION RARELY; IT IS CACHED TO DISK '
            + 'AND FILLS IN OVER HOURS.</div>';
        return;
    }
    // Load counts so a point that is actually being metered stands out from one only adapted.
    const load = {};
    for (const p of (board.points || [])) load[p.name] = p;

    if (!map) {
        map = L.map('map', { zoomControl: true, attributionControl: false, preferCanvas: true });
        TbfmMap.pgui(map, 'PGUI-' + CTR);
        addScale(map);
        map.on('contextmenu', e => { L.DomEvent.preventDefault(e.originalEvent); showMenu(e.originalEvent); });
        // Undo Zoom: each settled view is remembered as the one to go back to after the next move.
        map.on('moveend', () => {
            const v = [map.getCenter(), map.getZoom()];
            if (lastView && !undoing) { zoomStack.push(lastView); if (zoomStack.length > 20) zoomStack.shift(); }
            lastView = v;
        });
    }
    // Once; fire-and-forget so a slow fetch never holds up the adaptation.
    TbfmMap.drawBoundaries({
        map,
        highlight: [CTR],
        get bndLayer() { return map._tbfmBnd; },
        set bndLayer(v) { map._tbfmBnd = v; },
    });
    if (layer) layer.remove();
    layer = L.layerGroup().addTo(map);

    const { bounds, busyBounds } = TbfmMap.drawPoints(layer, g,
        p => load[p.name] || load[p.name.replace(/\.$/, '')] || null);

    // Fit to the points being METERED, not to all of them. A center's adaptation reaches well
    // outside its own airspace for extended metering — ZLA adapts points as far as the east coast
    // — so fitting everything shrank the SoCal cluster that is the actual subject to a smudge.
    // Everything is still drawn; only the initial view is narrowed, and a center with nothing
    // scheduled falls back to its whole adaptation.
    //
    // Only on the first draw — a refresh every 10s must not yank a view the reader has panned.
    const fit = busyBounds.length ? busyBounds : bounds;
    if (fit.length && !map._tbfmFitted) {
        map.fitBounds(L.latLngBounds(fit).pad(0.1));
        map._tbfmFitted = true;
    }

    const kinds = [...new Set(g.map(p => p.type).filter(Boolean))].sort();
    $('legend').innerHTML = kinds.map(k =>
        `<i style="background:${TYPE_COLOR[k] || '#888'}"></i>${k}`).join('')
        + `<i style="background:${TbfmMap.PGUI.line}"></i>ARTCC lines`
        + '<p>Solid = being metered now, dashed = adapted but idle, thick = holding. '
        + `${g.length} of ${board.adaptedPoints} adapted points have coordinates`
        + (busyBounds.length
            ? '; the first view is fitted to the ones in use. Zoom out for the rest, which reach '
              + 'outside this center for extended metering.</p>'
            : '.</p>');
}

// ── PGUI chrome: data line, scale bar, panels, General Menu ────────────────
function setStatus(t, bad) {
    $('status').textContent = t;
    $('status').classList.toggle('bad', !!bad);
}

// The fixed 25 nm scale bar (TI 6480.10G ch. 3). Its length follows the zoom; the distance does not.
function addScale(m) {
    const Scale = L.Control.extend({
        onAdd() {
            const d = L.DomUtil.create('div', 'pgui-scale');
            d.innerHTML = '25 NM<i></i>';
            const bar = d.querySelector('i');
            const upd = () => {
                if (!m._loaded) return;
                const c = m.getCenter();
                const p0 = m.latLngToContainerPoint(c);
                const p1 = m.latLngToContainerPoint(L.latLng(c.lat, c.lng + 25 / (60 * Math.cos(c.lat * Math.PI / 180))));
                bar.style.width = Math.max(4, Math.round(Math.abs(p1.x - p0.x))) + 'px';
            };
            m.on('load zoomend moveend', upd);
            upd();
            return d;
        },
    });
    new Scale({ position: 'bottomleft' }).addTo(m);
}

const zoomStack = [];
let undoing = false, lastView = null;
function undoZoom() {
    const v = zoomStack.pop();
    if (!v || !map) return;
    undoing = true;
    map.once('moveend', () => { undoing = false; lastView = v; });
    map.setView(v[0], v[1]);
}

let winPos = {};
try { winPos = JSON.parse(localStorage.getItem('pgui.win.v1') || '{}'); } catch { winPos = {}; }
let zTop = 50;
function raise(w) { w.style.zIndex = ++zTop; }
function place(w) {
    const p = winPos[w.id];
    const r = w.getBoundingClientRect();
    // Unplaced windows cascade, so a second panel never opens exactly over the first.
    const n = [...document.querySelectorAll('.mo-win')].filter(o => o !== w && !o.hidden).length;
    const x = p ? p[0] : Math.max(8, (innerWidth - r.width) / 2) + n * 28;
    const y = p ? p[1] : Math.max(8, (innerHeight - r.height) / 3) + n * 28;
    w.style.left = Math.min(Math.max(0, x), innerWidth - 60) + 'px';
    w.style.top = Math.min(Math.max(0, y), innerHeight - 24) + 'px';
}
function openWin(id) {
    const w = $(id);
    if (w.hidden) { w.hidden = false; place(w); }
    raise(w);
    hideMenu();
}
function topWin() {
    let best = null;
    document.querySelectorAll('.mo-win').forEach(w => {
        if (!w.hidden && (!best || (+w.style.zIndex || 0) > (+best.style.zIndex || 0))) best = w;
    });
    return best;
}

// The General Menu (right-click off a target). Our tables come first; the PGUI's own items follow.
const MENU = [
    ['Meter Points', '', () => openWin('w-pts')],
    ['Acceptance Rates', '', () => openWin('w-rates')],
    ['Adapted Airports', '', () => openWin('w-apts')],
    null,
    ['General Setup', 'F2', () => openWin('w-gen')],
    ['Map Options', 'F3', () => openWin('w-map')],
    ['Load Display Files', 'F4'], ['Select Weather', 'F5'], ['Winds/Temperature', 'F6'],
    ['Sequence List Options', 'F7'],
    ['TRACON Connection Status', 'F8', () => openWin('w-conn')],
    ['Timeline Options', 'F10'],
    null,
    ['Undo Zoom', '', undoZoom],
    ['Move Scratch Pad', '', () => $('mapwrap').classList.toggle('sp-top')],
    ['Help', 'F12', () => openWin('w-help')],
];
function hideMenu() { $('pgui-menu').hidden = true; }
function showMenu(ev) {
    const m = $('pgui-menu');
    m.innerHTML = '<div class="mo-mtitle">General Menu</div>' + MENU.map((it, i) => it == null
        ? '<div style="border-top:1px solid #8c8c8c;margin:2px 0"></div>'
        : `<div class="mo-mi${it[2] ? '' : ' off'}" data-i="${i}"><span>${it[0]}</span><span class="mo-acc">${it[1]}</span></div>`).join('');
    m.hidden = false;
    const r = m.getBoundingClientRect();
    m.style.left = Math.min(ev.clientX, innerWidth - r.width - 4) + 'px';
    m.style.top = Math.min(ev.clientY, innerHeight - r.height - 4) + 'px';
}

function bindPanels() {
    $('pgui-menu').addEventListener('click', e => {
        const mi = e.target.closest('.mo-mi');
        if (!mi || mi.classList.contains('off')) return;
        const it = MENU[+mi.dataset.i];
        hideMenu();
        if (it && it[2]) it[2]();
    });
    document.addEventListener('pointerdown', e => {
        if (!e.target.closest('.mo-menu')) hideMenu();
        const w = e.target.closest('.mo-win');
        if (w) raise(w);
        const t = e.target.closest('.mo-title');
        if (!t || !w || e.button !== 0) return;
        e.preventDefault();
        const r = w.getBoundingClientRect();
        const dx = e.clientX - r.left, dy = e.clientY - r.top;
        const move = ev => {
            w.style.left = Math.max(0, Math.min(ev.clientX - dx, innerWidth - 60)) + 'px';
            w.style.top = Math.max(0, Math.min(ev.clientY - dy, innerHeight - 24)) + 'px';
        };
        const up = () => {
            removeEventListener('pointermove', move);
            removeEventListener('pointerup', up);
            winPos[w.id] = [parseInt(w.style.left, 10), parseInt(w.style.top, 10)];
            try { localStorage.setItem('pgui.win.v1', JSON.stringify(winPos)); } catch { }
        };
        addEventListener('pointermove', move);
        addEventListener('pointerup', up);
    });
    document.addEventListener('click', e => {
        if (e.target.closest('[data-close]')) e.target.closest('.mo-win').hidden = true;
    });
    const KEYS = { F2: 'w-gen', F3: 'w-map', F8: 'w-conn', F12: 'w-help' };
    document.addEventListener('keydown', e => {
        if (KEYS[e.key]) {
            e.preventDefault();
            const w = $(KEYS[e.key]);
            if (w.hidden) openWin(KEYS[e.key]); else w.hidden = true;
        } else if (e.key === 'Escape') {
            if (!$('pgui-menu').hidden) hideMenu();
            else { const w = topWin(); if (w) w.hidden = true; }
        }
    });
}

// ── strip / info ────────────────────────────────────────────────────────────
function cell(k, v, cls) {
    return `<tr><th>${k}</th><td class="${cls === 'bad' ? 'mo-warn' : ''}">${v}</td></tr>`;
}

function renderStrip() {
    const b = board;
    const stale = b.lastMessageSec == null || b.lastMessageSec > 300;
    $('strip').innerHTML =
        cell('SCHEDULED', b.scheduled) +
        cell('HELD &ge;1 MIN', b.delayed, b.delayed ? 'warn' : '') +
        cell('HOLD ASSIGNED', `${b.delayMin} min`,
            b.delayMin > 100 ? 'bad' : b.delayMin ? 'warn' : '') +
        cell('LONGEST', `${b.maxDelayMin} min`,
            b.maxDelayMin >= 10 ? 'bad' : b.maxDelayMin >= 1 ? 'warn' : '') +
        cell('POINTS IN USE', (b.points || []).length) +
        cell('ADAPTED POINTS', b.adaptedPoints, 'sm') +
        cell('ADAPTED APTS', b.adaptedAirports, 'sm') +
        cell('HEARTBEAT', b.heartbeatSec == null ? '—' : b.heartbeatSec + 's',
            stale ? 'bad' : 'good') +
        cell('LAST MESSAGE', b.lastMessageSec == null ? '—' : b.lastMessageSec + 's', stale ? 'bad' : '');
    // The data line's update-failure mark (TI 6480.10G ch. 3): red X when nothing has arrived for
    // five minutes, yellow X when it is over a minute behind.
    const x = $('pgui-x');
    const late = b.lastMessageSec == null ? Infinity : b.lastMessageSec;
    x.hidden = late <= 60;
    x.className = 'pgui-x ' + (late > 300 ? 'red' : 'yellow');
    x.textContent = 'X';
    x.title = late > 300 ? 'TBFM data update failure' : 'TBFM data delayed';
}

function renderInfo() {
    const b = board;
    const bits = [];
    const tr = (b.tracons || []).filter(t => t !== 'EDC');
    if (tr.length) bits.push('TRACONs ' + esc(tr.join(' ')));
    bits.push(`${Object.keys(b.gates || {}).length} gates`);
    bits.push(`${b.streamClasses} stream classes`);
    if ((b.otherConfigKinds || []).length)
        bits.push('Config records with no rate: ' + b.otherConfigKinds
            .map(k => `${esc(k.kind)} (${k.n})`).join(', '));
    $('info').innerHTML = bits.join(' · ');
    $('tracons').textContent = tr.join(' ');
}

// ── meter-point table ───────────────────────────────────────────────────────
const PCOLS = [
    { k: 'name', t: 'POINT' }, { k: 'type', t: 'KIND' }, { k: 'tracon', t: 'TRACON' },
    { k: 'gate', t: 'GATE' }, { k: 'scheduled', t: 'SCHED', n: 1 },
    { k: 'delayed', t: 'HELD', n: 1 }, { k: 'delayMin', t: 'HOLD MIN', n: 1 },
    { k: 'maxDelayMin', t: 'LONGEST', n: 1 }, { k: 'frozen', t: 'FRZ', n: 1 },
    { k: 'airports', t: 'AIRPORTS' }, { k: 'nextSta', t: 'NEXT STA' },
    { k: 'radiusNm', t: 'GEOMETRY' },
];

function renderPHeader() {
    $('phdr').innerHTML = PCOLS.map(c =>
        `<th class="sortable ${c.n ? 'num' : ''}" data-k="${c.k}">${c.t}` +
        (sortKey === c.k ? `<span class="arr"> ${sortDir > 0 ? '▲' : '▼'}</span>` : '') + '</th>'
    ).join('');
    for (const th of $('phdr').querySelectorAll('th.sortable')) {
        th.onclick = () => {
            const k = th.dataset.k;
            if (sortKey === k) sortDir = -sortDir;
            else { sortKey = k; sortDir = PCOLS.find(c => c.k === k).n ? -1 : 1; }
            renderPHeader(); renderPoints();
        };
    }
}

function renderPoints() {
    const q = $('q').value.trim().toUpperCase();
    const onlyDly = $('onlydly').checked;
    let rows = (board.points || []).filter(p => {
        if (onlyDly && !p.delayed) return false;
        if (!q) return true;
        const hay = [p.name, p.type, p.tracon, p.gate,
            ...(p.airports || []).map(a => a.apt)].join(' ').toUpperCase();
        return q.split(/\s+/).filter(Boolean).every(t => hay.includes(t));
    });
    rows.sort((a, b) => {
        let x = a[sortKey], y = b[sortKey];
        if (sortKey === 'airports') { x = (a.airports[0] || {}).apt; y = (b.airports[0] || {}).apt; }
        if (x == null && y == null) return 0;
        if (x == null) return 1;
        if (y == null) return -1;
        if (typeof x === 'number' && typeof y === 'number') return (x - y) * sortDir;
        return String(x).localeCompare(String(y)) * sortDir;
    });
    $('count').textContent = `${rows.length} of ${(board.points || []).length}`;
    if (!rows.length) {
        $('pbody').innerHTML = `<tr><td class="empty" colspan="${PCOLS.length}">No meter points match.</td></tr>`;
        return;
    }
    $('pbody').innerHTML = rows.map(p => {
        const col = TYPE_COLOR[p.type] || '#888';
        const geo = p.radiusNm
            ? `${p.radiusNm} nm ${p.leftAngle}°–${p.rightAngle}°`
            : p.lat != null ? 'fix' : '';
        const dCls = p.delayMin >= 60 ? 'pos big' : p.delayMin ? 'pos' : 'ok';
        return `<tr>
            <td><i style="display:inline-block;width:8px;height:8px;background:${col};margin-right:4px"></i><b>${esc(p.name)}</b></td>
            <td class="dim">${esc(p.type || '')}</td>
            <td>${esc(p.tracon || '')}</td>
            <td class="dim">${esc(p.gate || '')}</td>
            <td class="num">${p.scheduled}</td>
            <td class="num ${p.delayed ? 'pos' : 'dim'}">${p.delayed || ''}</td>
            <td class="num ${dCls}">${p.delayMin || ''}</td>
            <td class="num ${p.maxDelayMin >= 10 ? 'pos big' : p.maxDelayMin >= 1 ? 'pos' : 'dim'}">${p.maxDelayMin || ''}</td>
            <td class="num dim">${p.frozen || ''}</td>
            <td>${(p.airports || []).map(a =>
            `<a href="/tbfm/${esc(a.apt.toLowerCase())}">${esc(a.apt)}</a><span class="dim">·${a.n}</span>`).join(' ')}</td>
            <td class="dim">${hhmm(p.nextSta)}</td>
            <td class="dim">${geo}</td>
        </tr>`;
    }).join('');
}

function renderRates() {
    const rs = board.rates || [];
    $('rbody').innerHTML = rs.length ? rs.map(r => `<tr>
        <td>${esc(r.kind.toUpperCase())}</td>
        <td><b>${esc(r.id)}</b></td>
        <td class="dim">${esc(r.tracon || '')}</td>
        <td class="num ${r.restricted ? 'pos' : 'dim'}">${r.rate}${r.restricted ? '' : ' <span class="dim">(none)</span>'}</td>
        <td class="dim">${esc(r.type || '')}</td>
        <td class="dim">${(r.effective || '').replace('T', ' ').replace('Z', 'Z')}</td>
      </tr>`).join('')
        // Rates are NOT persisted across a restart (only adaptation is), and <con> is a rare
        // message — ~1.3% of TBFM traffic — so an empty table shortly after a deploy is expected
        // rather than broken. Say so, since "No rates published" reads like a fault.
        : '<tr><td class="empty" colspan="6">No rates published yet. Rates arrive on TBFM’s '
        + 'rare <code>con</code> messages and are rebuilt from the feed after a restart, so this '
        + 'fills in over the following hour.</td></tr>';
}

function renderAirports() {
    // A center adapts every airport it might meter to, which for ZLA is 67 — and ~60 of those are
    // bare EDC entries with no runways, no configs and nothing scheduled. They are real, but a
    // screenful of empty rows buries the handful that matter, so they're behind a toggle.
    const all = (board.airports || []).slice()
        .sort((a, b) => b.metered - a.metered || a.name.localeCompare(b.name));
    const useful = a => a.metered > 0 || (a.runways || []).length
        || Object.keys(a.configs || {}).length;
    const showAll = $('allapts').checked;
    const as = showAll ? all : all.filter(useful);
    const hidden = all.length - all.filter(useful).length;
    $('aptnote').innerHTML = hidden
        ? `${hidden} adapted airport${hidden === 1 ? '' : 's'} with no runways, configs or traffic `
          + `${showAll ? 'shown' : 'hidden'}`
        : '';
    $('abody').innerHTML = as.length ? as.map(a => `<tr>
        <td><a href="/tbfm/${esc(a.name.toLowerCase())}">${esc(a.name)}</a></td>
        <td class="dim">${esc(a.tracon || '')}</td>
        <td class="num ${a.metered ? '' : 'dim'}">${a.metered || ''}</td>
        <td class="dim">${esc((a.runways || []).join(' '))}</td>
        <td class="dim">${esc(Object.keys(a.configs || {}).join(' '))}</td>
      </tr>`).join('')
        : '<tr><td class="empty" colspan="5">No airports in adaptation yet.</td></tr>';
}



async function load() {
    try {
        const r = await fetch('/api/tbfm/center/' + encodeURIComponent(CTR));
        if (!r.ok) {
            setStatus('NO TBFM SYSTEM CALLED ' + CTR, true);
            return;
        }
        board = await r.json();
        document.title = 'PGUI-' + board.ctr;
        setStatus(`${board.ctr} SCHEDULED ${board.scheduled}  HELD ${board.delayed}  `
            + `HOLD ${board.delayMin} MIN  UPDATED ${new Date().toISOString().slice(11, 19)}Z`);
        renderStrip(); renderInfo(); drawMap(); renderPoints(); renderRates(); renderAirports();
        traffic.draw();   // the geometry it just loaded is what aims each leader
        $('note').innerHTML = 'A meter point’s hold is its <b>own</b> — what the sector working '
            + 'it sees — so these do not add up to an airport’s total: a flight held here reads '
            + '~0 at the next point downstream once that hold has been absorbed. '
            + 'An arc (MFA / OMA / OOA / O3A / O4A) is a segment of a circle at the published radius '
            + 'from the TRACON reference, drawn clockwise from its left bearing to its right. '
            + 'Rates of 3600/hr are TBFM’s “no restriction” default, not real '
            + 'acceptance rates.';
    } catch (e) {
        console.error(e);
        setStatus('UPDATE FAILED', true);
    }
}


$('allapts').onchange = () => board && renderAirports();
$('q').oninput = () => board && renderPoints();
$('onlydly').onchange = () => board && renderPoints();

traffic.bindControls();
TbfmMap.bindMapSize('mapwrap', () => map);
bindPanels();

renderPHeader();
load();
setInterval(load, 10000);
// Its own timer, matched to SFDPS's ~12 s cadence. Separate from load() on purpose: a position
// refresh must not re-render the tables, the rates and the adaptation just to move a dot.
traffic.load();
setInterval(() => traffic.load(), 12000);
