// One airport, every carrier's flying in and out of it, from /api/airports/research/{code}. The same flight-log
// index as Airline Research: carrier = callsign prefix (regionals are their own carrier), air time ≈ last seen −
// actual departure, a ground stop of 5 h+ at this airport is a night (or maintenance, or a spare).
// The server sends movements per (carrier, fleet type) pair, so both filters apply to every tab without a reload.
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n0 = v => v == null ? '—' : Math.round(v).toLocaleString();
const n1 = v => v == null ? '—' : (+v).toLocaleString(undefined, { maximumFractionDigits: 1 });
const hm = m => m == null ? '—' : m >= 60 ? `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, '0')}` : `${Math.round(m)}m`;
const aptKey = c => (c && c.length === 4 && (c[0] === 'K' || c[0] === 'P')) ? c.slice(1) : (c || '');
const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const CAT_LABEL = { mainline: 'MAINLINE', lowcost: 'LOW-COST', regional: 'REGIONAL', cargo: 'CARGO', charter: 'CHARTER', other: 'OTHER' };
const HUB_LABEL = { large: 'LARGE HUB', medium: 'MEDIUM HUB', small: 'SMALL HUB', nonhub: 'NON-HUB', intl: 'OUTSIDE US' };
const DOMESTIC = new Set(['US', 'PR', 'VI', 'GU', 'AS', 'MP', 'UM']);
const COL_DEP = '#cccc44', COL_ARR = '#39d2c0';

const CODE = decodeURIComponent(location.pathname.split('/')[2] || '').toUpperCase();
const params = new URLSearchParams(location.search);
const hashP = new URLSearchParams(location.hash.slice(1));
let days = parseInt(params.get('days') || '7', 10) || 7;
let data = null, tab = hashP.get('tab') || 'network', loadTimer = null;
let fC = hashP.get('airline') || null, fT = hashP.get('type') || null;   // filters, by ICAO and by type name
let selDest = null, minPw = 0;

function saveUrl() {
    const h = new URLSearchParams();
    if (tab !== 'network') h.set('tab', tab);
    if (fC) h.set('airline', fC);
    if (fT) h.set('type', fT);
    history.replaceState(null, '', `/airports/${encodeURIComponent(CODE)}?days=${days}` + (h.toString() ? '#' + h : ''));
}

function renderWindow() {
    const max = data ? data.windowDays : 90;
    $('win').innerHTML = [1, 7, 30, 90].filter(d => d <= max)
        .map(d => `<button data-d="${d}" class="${d === days ? 'on' : ''}">${d}D</button>`).join('');
}

// ── Filtering ──────────────────────────────────────────────────────────────────
const cIx = () => fC == null ? -1 : data.carriers.findIndex(c => c.icao === fC);
const tIx = () => fT == null ? -1 : data.types.findIndex(t => t.type === fT);
function okPair(c, t, ci = cIx(), ti = tIx()) { return (ci < 0 || c === ci) && (ti < 0 || t === ti); }
const combosShown = () => { const ci = cIx(), ti = tIx(); return data.combos.filter(x => okPair(x.c, x.t, ci, ti)); };

/** Routes as the filters see them: each route's movements re-summed from its (carrier, type) tuples. */
function routeView() {
    const ci = cIx(), ti = tIx(), span = data.span || days, out = [];
    for (const r of data.routes) {
        let o = 0, i = 0, am = 0, tm = 0;
        const cs = new Map();
        for (const [c, t, oo, ii, a, n] of r.by) {
            if (!okPair(c, t, ci, ti)) continue;
            o += oo; i += ii; am += a; tm += n;
            cs.set(c, (cs.get(c) || 0) + oo + ii);
        }
        if (o + i === 0) continue;
        out.push({ ...r, out: o, in: i, total: o + i, perWeek: Math.round((o + i) * 70 / span) / 10,
                   avgMin: tm ? am / tm : null, carriers: [...cs].sort((a, b) => b[1] - a[1]) });
    }
    return out;
}

function sum(list, f) { let s = 0; for (const x of list) s += f(x); return s; }

function renderFilters() {
    // Each dropdown counts movements under the OTHER filter, so the numbers always answer "what would I get".
    const ti = tIx(), ci = cIx();
    const byC = new Map(), byT = new Map();
    for (const x of data.combos) {
        const m = x.dep + x.arr;
        if (ti < 0 || x.t === ti) byC.set(x.c, (byC.get(x.c) || 0) + m);
        if (ci < 0 || x.c === ci) byT.set(x.t, (byT.get(x.t) || 0) + m);
    }
    const span = data.span || days;
    const cOpts = data.carriers.map((c, i) => ({ c, i, m: byC.get(i) || 0 })).filter(o => o.m > 0 || o.c.icao === fC)
        .sort((a, b) => b.m - a.m);
    $('fCarrier').innerHTML = '<option value="">All airlines</option>' + cOpts.map(o =>
        `<option value="${esc(o.c.icao)}">${esc(o.c.icao)}${o.c.name ? ' · ' + esc(o.c.name) : ''} · ${n1(o.m / span)}/day</option>`).join('');
    $('fCarrier').value = fC || '';
    const tOpts = data.types.map((t, i) => ({ t, i, m: byT.get(i) || 0 })).filter(o => o.m > 0 || o.t.type === fT)
        .sort((a, b) => b.m - a.m);
    $('fType').innerHTML = '<option value="">All fleet types</option>' + tOpts.map(o =>
        `<option value="${esc(o.t.type)}">${o.t.type === '?' ? 'Unknown type' : esc(o.t.type)} · ${n1(o.m / span)}/day</option>`).join('');
    $('fType').value = fT || '';
    $('fLinks').innerHTML = fC
        ? `<a href="/airlines/${encodeURIComponent(fC)}?days=${days}">${esc(fC)} in Airline Research</a>`
        : '';
}

// ── Header / KPIs ──────────────────────────────────────────────────────────────
function renderHeader() {
    document.title = `${data.code} · Airport research`;
    $('title').textContent = `${data.code}${data.name ? ' · ' + data.name : ''}`;
    $('hub').hidden = !data.hub || data.hub === 'unknown';
    $('hub').textContent = HUB_LABEL[data.hub] || '';
    $('hub').title = data.sharePct != null
        ? `${data.sharePct}% of US movements by the catalog's US passenger carriers, against the FAA's enplanement thresholds (large 1%+, medium 0.25%+, small 0.05%+). Our reading, not the FAA's list.`
        : '';
    $('tzn').textContent = [data.city, data.country && data.country !== 'US' ? data.country : ''].filter(Boolean).join(', ');
}

function renderKpis() {
    const cs = combosShown(), span = data.span || days;
    const dep = sum(cs, x => x.dep), arr = sum(cs, x => x.arr);
    const carriers = new Set(cs.filter(x => x.dep + x.arr > 0).map(x => x.c)).size;
    const types = new Set(cs.filter(x => x.dep + x.arr > 0).map(x => x.t)).size;
    const rv = routeView();
    const turns = sum(cs, x => x.turns), turnSum = sum(cs, x => x.turnSum), nights = sum(cs, x => x.nights);
    let intl = 0, located = 0;
    for (const r of rv) if (r.country) { located += r.total; if (!DOMESTIC.has(r.country)) intl += r.total; }
    const k = [
        ['FLIGHTS / DAY', n1((dep + arr) / span), `${n0(dep + arr)} airline departures and arrivals over ${n1(span)} day(s) of data`],
        ['DEPARTURES', n0(dep), 'Airline departures in the window'],
        ['ARRIVALS', n0(arr), 'Airline arrivals in the window'],
        ['CARRIERS', n0(carriers), 'Distinct airline callsign prefixes (regionals count separately from their brands)'],
        ['DESTINATIONS', n0(rv.length), 'Airports with a flight to or from this one'],
        ['FLEET TYPES', n0(types), 'Distinct aircraft types'],
        ['AVG TURN', turns ? hm(turnSum / turns / 60) : '—', `Average ground time here between an arrival and the same tail's next departure, under 5 h (${n0(turns)} turns)`],
        ['NIGHTS / DAY', n1(nights / span), 'Ground stops of 5 h or more here per day: overnights, maintenance, spares'],
        ['INTERNATIONAL', located ? n1(intl / located * 100) + '%' : '—', 'Flights to or from an airport outside the US and its territories'],
    ];
    $('kpis').innerHTML = k.map(([l, v, tip]) =>
        `<div class="kpi" title="${esc(tip)}"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');
}

// ── Load ────────────────────────────────────────────────────────────────────────
async function load() {
    clearTimeout(loadTimer);
    $('status').textContent = 'loading...';
    $('status').className = 'status';
    let r;
    try { r = await fetch(`/api/airports/research/${encodeURIComponent(CODE)}?days=${days}`); }
    catch { $('status').textContent = 'load failed'; return; }
    if (r.status === 404) { notFound(); return; }
    if (!r.ok) { $('status').textContent = `load failed (${r.status})`; return; }
    data = await r.json();
    if (fC && !data.carriers.some(c => c.icao === fC)) fC = null;
    if (fT && !data.types.some(t => t.type === fT)) fT = null;
    renderHeader();
    renderWindow();
    renderAll();
    $('status').textContent = data.ready ? 'ready' : 'indexing…';
    $('status').className = data.ready ? 'status ok' : 'status';
    $('banner').hidden = !!data.ready;
    if (!data.ready) {
        $('banner').textContent = 'The index is still loading from the flight log. Numbers are partial and refresh every 15 s.';
        loadTimer = setTimeout(load, 15000);
    }
}

function notFound() {
    $('status').textContent = 'not found';
    $('kpis').innerHTML = '';
    $('main').innerHTML = `<div class="empty">No airline flights to or from <b>${esc(CODE)}</b> in the last ${days} day(s), and the code isn't a known airport.<br><a href="/airports" style="color:#cccc44">Back to the airport list</a></div>`;
}

function renderAll() {
    renderFilters();
    renderKpis();
    renderTab();
}

function renderTab() {
    document.querySelectorAll('.tabbar2 .tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    for (const p of ['network', 'carriers', 'banks']) $('pane-' + p).hidden = p !== tab;
    if (!data) return;
    if (tab === 'network') renderNetwork();
    else if (tab === 'carriers') renderCarriers();
    else renderBanks();
}

// ── Shared table helpers ────────────────────────────────────────────────────────
function sortRows(rows, s, val) {
    return rows.slice().sort((x, y) => {
        const a = val(x, s.k), b = val(y, s.k);
        if (a === b) return 0;
        if (a == null || a === '') return 1;
        if (b == null || b === '') return -1;
        return (a < b ? -1 : 1) * (s.asc ? 1 : -1);
    });
}
function headCells(cols, s) {
    return cols.map(c => `<th data-k="${c.k}" class="${c.num ? 'num' : ''} ${s.k === c.k ? 'sorted' : ''}"${c.tip ? ` title="${esc(c.tip)}"` : ''}>${c.l}${s.k === c.k ? (s.asc ? ' ▲' : ' ▼') : ''}</th>`).join('');
}
function toggleSort(s, k, textKeys) {
    if (s.k === k) s.asc = !s.asc;
    else { s.k = k; s.asc = textKeys.includes(k); }
}

// ── NETWORK ─────────────────────────────────────────────────────────────────────
let map = null, routeLayer = null, aptLayer = null, netFitted = false;
const rSort = { k: 'perWeek', asc: false };

function ensureMap() {
    if (map) return;
    map = L.map('map', { preferCanvas: true, worldCopyJump: true }).setView([39, -97], 4);
    L.tileLayer(OSM, { maxZoom: 12, className: 'darktiles', attribution: '&copy; OpenStreetMap' }).addTo(map);
    routeLayer = L.layerGroup().addTo(map);
    aptLayer = L.layerGroup().addTo(map);
    map.on('click', () => { if (selDest) { selDest = null; renderNetwork(); } });
}

function gcPoints(a, b, nm) {
    const R = Math.PI / 180, D = 180 / Math.PI;
    const p1 = a[0] * R, l1 = a[1] * R, p2 = b[0] * R, l2 = b[1] * R;
    const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2));
    if (d < 1e-6) return [a, b];
    const n = Math.max(4, Math.min(48, Math.round((nm || 500) / 80)));
    const pts = [];
    for (let i = 0; i <= n; i++) {
        const f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
        const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
        const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
        const z = A * Math.sin(p1) + B * Math.sin(p2);
        pts.push([Math.atan2(z, Math.sqrt(x * x + y * y)) * D, Math.atan2(y, x) * D]);
    }
    for (let i = 1; i < pts.length; i++) {   // keep longitude continuous across the antimeridian
        while (pts[i][1] - pts[i - 1][1] > 180) pts[i][1] -= 360;
        while (pts[i][1] - pts[i - 1][1] < -180) pts[i][1] += 360;
    }
    return pts;
}
function routeColor(pw) { return pw >= 70 ? '#ffdd55' : pw >= 21 ? '#cccc44' : pw >= 7 ? '#9a9a3a' : '#5d6a48'; }
const carrierList = r => r.carriers.slice(0, 8).map(([c, m]) => `${esc(data.carriers[c].icao)} ${n0(m)}`).join(' · ')
    + (r.carriers.length > 8 ? ` · +${r.carriers.length - 8} more` : '');

function renderNetwork() {
    ensureMap();
    setTimeout(() => map.invalidateSize(), 0);
    const rv = routeView();
    if (selDest && !rv.some(r => aptKey(r.code) === selDest)) selDest = null;
    const maxPw = Math.max(1, ...rv.map(r => r.perWeek || 0));
    const s = $('minPw');
    s.max = Math.ceil(maxPw);
    if (minPw > maxPw) minPw = 0;
    s.value = minPw;
    $('minPwLabel').textContent = minPw;
    const shown = rv.filter(r => r.perWeek >= minPw);
    routeLayer.clearLayers();
    aptLayer.clearLayers();
    const home = data.lat != null ? [data.lat, data.lon] : null;
    if (home) {
        for (const r of shown.slice().sort((x, y) => x.perWeek - y.perWeek)) {
            if (r.lat == null) continue;
            const on = !selDest || aptKey(r.code) === selDest;
            const rel = Math.sqrt(r.perWeek / maxPw);
            const line = L.polyline(gcPoints(home, [r.lat, r.lon], r.nm), {
                color: routeColor(r.perWeek), weight: 0.7 + 3.3 * rel, opacity: on ? 0.45 + 0.5 * rel : 0.05, interactive: on,
            });
            line.bindTooltip(`<b>${esc(data.code)} ↔ ${esc(r.code)}</b> ${esc(r.city || r.name || '')}<br>${n1(r.perWeek)} flights/week · ${n0(r.out)} out / ${n0(r.in)} in`
                + `<br>${r.avgMin != null ? 'avg air ' + hm(r.avgMin) + ' · ' : ''}${r.nm != null ? n0(r.nm) + ' nm' : ''}<br>${carrierList(r)}`, { sticky: true, className: 'tt' });
            routeLayer.addLayer(line);
        }
        const maxT = Math.max(1, ...rv.map(r => r.total));
        for (const r of shown) {
            if (r.lat == null) continue;
            const k = aptKey(r.code), on = !selDest || k === selDest;
            const m = L.circleMarker([r.lat, r.lon], {
                radius: 2.5 + 9 * Math.sqrt(r.total / maxT), color: '#39d2c0', weight: 1, opacity: on ? 0.95 : 0.15,
                fillColor: '#39d2c0', fillOpacity: k === selDest ? 0.9 : on ? 0.4 : 0.05,
            });
            m.bindTooltip(`<b>${esc(r.code)}</b> ${esc(r.name || '')}${r.city ? ' · ' + esc(r.city) : ''}<br>${n0(r.out)} out · ${n0(r.in)} in`, { className: 'tt' });
            m.on('click', e => { L.DomEvent.stopPropagation(e); selectDest(k === selDest ? null : k); });
            aptLayer.addLayer(m);
        }
        aptLayer.addLayer(L.circleMarker(home, { radius: 9, color: '#fff', weight: 2, fillColor: '#cccc44', fillOpacity: 0.95 })
            .bindTooltip(`<b>${esc(data.code)}</b> ${esc(data.name || '')}`, { className: 'tt' }));
        if (!netFitted) {
            // Fit to the destinations carrying 75% of the flights, so a handful of long-haul routes doesn't zoom a
            // hub out to the whole world. The rest are still drawn, a pan away.
            const located = rv.filter(r => r.lat != null).sort((a, b) => b.total - a.total);
            const all = sum(located, r => r.total);
            let acc = 0;
            const core = located.filter(r => (acc += r.total) - r.total < all * 0.75);
            const pts = core.map(r => [r.lat, r.lon]).concat([home]);
            map.fitBounds(pts, { padding: [30, 30], maxZoom: 7 });
            netFitted = true;
        }
    }
    const fNote = [fC, fT].filter(Boolean).join(' · ');
    $('routeShown').textContent = `${n0(shown.length)} of ${n0(rv.length)} destinations shown${fNote ? ' · ' + fNote : ''}`;
    $('tabnote').textContent = `${n0(rv.length)} destinations${fNote ? ' · ' + fNote + ' only' : ''} · last ${days}D`;
    renderSide(rv, shown);
}

function selectDest(k) {
    selDest = k;
    renderNetwork();
    const r = k && routeView().find(x => aptKey(x.code) === k);
    if (r && r.lat != null && data.lat != null) map.fitBounds([[r.lat, r.lon], [data.lat, data.lon]], { padding: [80, 80], maxZoom: 7 });
}

function renderSide(rv, shown) {
    const sel = selDest ? rv.find(r => aptKey(r.code) === selDest) : null;
    if (sel) {
        const span = data.span || days;
        $('sideHead').innerHTML = `<b>${esc(data.code)} ↔ ${esc(sel.code)}</b> ${esc(sel.city || sel.name || '')} · <a href="#" id="clearDest">show all</a><br>`
            + `${n1(sel.perWeek)}/week · ${n0(sel.out)} out · ${n0(sel.in)} in${sel.nm != null ? ' · ' + n0(sel.nm) + ' nm' : ''}`
            + `<br>` + sel.carriers.map(([c, m]) => `<a href="#" data-pick="${esc(data.carriers[c].icao)}">${esc(data.carriers[c].icao)}</a> ${n1(m * 7 / span)}/wk`).join(' · ');
    } else {
        $('sideHead').innerHTML = 'Click a destination on the map or in the list to isolate it and see who flies it.';
    }
    const cols = [
        { k: 'code', l: 'DEST' }, { k: 'city', l: 'CITY' }, { k: 'perWeek', l: '/WK', num: 1 },
        { k: 'out', l: 'OUT', num: 1 }, { k: 'in', l: 'IN', num: 1 }, { k: 'nm', l: 'NM', num: 1 },
        { k: 'ncar', l: 'CARRIERS', num: 1, tip: 'Airlines flying it, under the current fleet-type filter' },
    ];
    const rows = sortRows(shown, rSort, (r, k) => k === 'ncar' ? r.carriers.length : k === 'city' ? (r.city || r.name || '') : r[k]).slice(0, 1500);
    $('sideBody').innerHTML = `<table class="mini"><thead><tr>${headCells(cols, rSort)}</tr></thead><tbody>` +
        rows.map(r => `<tr data-apt="${esc(r.code)}" class="${aptKey(r.code) === selDest ? 'on' : ''}" title="${esc(carrierList(r).replace(/&amp;/g, '&'))}"><td>${esc(r.code)}${r.lat == null ? ' <span class="dim" title="No coordinates">?</span>' : ''}</td>`
            + `<td class="dim city" title="${esc(r.city || r.name || '')}">${esc(r.city || r.name || '')}</td><td class="num">${n1(r.perWeek)}</td><td class="num">${n0(r.out)}</td>`
            + `<td class="num">${n0(r.in)}</td><td class="num">${r.nm != null ? n0(r.nm) : '—'}</td><td class="num">${n0(r.carriers.length)}</td></tr>`).join('')
        + '</tbody></table>';
}

$('minPw').addEventListener('input', () => {
    minPw = +$('minPw').value;
    $('minPwLabel').textContent = minPw;
    clearTimeout($('minPw')._t);
    $('minPw')._t = setTimeout(renderNetwork, 60);
});
$('sideHead').addEventListener('click', e => {
    if (e.target.id === 'clearDest') { e.preventDefault(); selectDest(null); return; }
    const p = e.target.closest('[data-pick]');
    if (p) { e.preventDefault(); setCarrier(p.dataset.pick); }
});
$('sideBody').addEventListener('click', e => {
    const th = e.target.closest('th[data-k]');
    if (th) { toggleSort(rSort, th.dataset.k, ['code', 'city']); renderNetwork(); return; }
    const tr = e.target.closest('tr[data-apt]');
    if (tr) selectDest(aptKey(tr.dataset.apt) === selDest ? null : aptKey(tr.dataset.apt));
});

// ── CARRIERS & FLEET ────────────────────────────────────────────────────────────
const cSort = { k: 'moves', asc: false }, tSort = { k: 'moves', asc: false };

function card(title, sub, body, wide) {
    return `<div class="card2${wide ? ' wide' : ''}"><h3>${title}</h3>${sub ? `<div class="sub">${sub}</div>` : ''}${body}</div>`;
}

function renderCarriers() {
    const span = data.span || days, ti = tIx(), ci = cIx();
    // Carrier share honors the fleet filter (all A321 flying, by airline); fleet mix honors the airline filter.
    const byC = new Map(), byT = new Map();
    for (const x of data.combos) {
        if (ti < 0 || x.t === ti) {
            const a = byC.get(x.c) || { dep: 0, arr: 0, turns: 0, turnSum: 0, nights: 0, types: new Set() };
            a.dep += x.dep; a.arr += x.arr; a.turns += x.turns; a.turnSum += x.turnSum; a.nights += x.nights;
            if (x.dep + x.arr) a.types.add(x.t);
            byC.set(x.c, a);
        }
        if (ci < 0 || x.c === ci) {
            const a = byT.get(x.t) || { dep: 0, arr: 0, carriers: new Set(), airMin: 0, timed: 0 };
            a.dep += x.dep; a.arr += x.arr; a.airMin += x.airMin; a.timed += x.timed;
            if (x.dep + x.arr) a.carriers.add(x.c);
            byT.set(x.t, a);
        }
    }
    const destsOf = (want) => {   // destinations per carrier or per type, under the other filter
        const m = new Map();
        for (const r of data.routes) for (const [c, t, o, i] of r.by) {
            if (o + i === 0) continue;
            const k = want === 'c' ? (ti < 0 || t === ti ? c : null) : (ci < 0 || c === ci ? t : null);
            if (k == null) continue;
            if (!m.has(k)) m.set(k, new Set());
            m.get(k).add(r.code);
        }
        return m;
    };
    const cDest = destsOf('c'), tDest = destsOf('t');
    const cTot = [...byC.values()].reduce((s, a) => s + a.dep + a.arr, 0);
    const tTot = [...byT.values()].reduce((s, a) => s + a.dep + a.arr, 0);

    let cRows = [...byC].map(([i, a]) => ({ i, c: data.carriers[i], moves: a.dep + a.arr, dep: a.dep, arr: a.arr,
        share: cTot ? (a.dep + a.arr) / cTot * 100 : 0, dests: cDest.get(i)?.size || 0, types: a.types.size,
        turn: a.turns ? a.turnSum / a.turns / 60 : null, nights: a.nights / span }))
        .filter(r => r.moves > 0);
    cRows = sortRows(cRows, cSort, (r, k) => k === 'icao' ? r.c.icao : k === 'cat' ? r.c.category : r[k]);
    const cCols = [
        { k: 'icao', l: 'CARRIER' }, { k: 'cat', l: 'TYPE' }, { k: 'share', l: 'SHARE', num: 1 },
        { k: 'moves', l: 'FLTS/DAY', num: 1 }, { k: 'dep', l: 'DEP', num: 1 }, { k: 'arr', l: 'ARR', num: 1 },
        { k: 'dests', l: 'DESTS', num: 1 }, { k: 'types', l: 'FLEET TYPES', num: 1 },
        { k: 'turn', l: 'AVG TURN', num: 1, tip: 'Average ground time here between arrival and next departure, under 5 h' },
        { k: 'nights', l: 'NIGHTS/DAY', num: 1, tip: 'Ground stops of 5 h or more here per day' },
    ];
    const maxShare = Math.max(1, ...cRows.map(r => r.share));
    const cTable = `<table class="grid cmp" data-table="c"><thead><tr>${headCells(cCols, cSort)}</tr></thead><tbody>` + cRows.map(r =>
        `<tr data-carrier="${esc(r.c.icao)}" class="${r.c.icao === fC ? 'on' : ''}"><td class="rtl">${esc(r.c.icao)} <span class="dim">${esc(r.c.name || '')}</span></td>`
        + `<td><span class="cat ${esc(r.c.category)}">${CAT_LABEL[r.c.category] || esc(r.c.category).toUpperCase()}</span></td>`
        + `<td class="num"><span class="share" style="width:${Math.round(r.share / maxShare * 80)}px"></span> ${n1(r.share)}%</td>`
        + `<td class="num">${n1(r.moves / span)}</td><td class="num">${n0(r.dep)}</td><td class="num">${n0(r.arr)}</td>`
        + `<td class="num">${n0(r.dests)}</td><td class="num">${n0(r.types)}</td><td class="num">${hm(r.turn)}</td><td class="num">${r.nights ? n1(r.nights) : '—'}</td></tr>`).join('')
        + '</tbody></table>';

    let tRows = [...byT].map(([i, a]) => ({ i, type: data.types[i].type, moves: a.dep + a.arr, dep: a.dep, arr: a.arr,
        share: tTot ? (a.dep + a.arr) / tTot * 100 : 0, carriers: a.carriers.size, dests: tDest.get(i)?.size || 0,
        sector: a.timed ? a.airMin / a.timed : null }))
        .filter(r => r.moves > 0);
    tRows = sortRows(tRows, tSort, (r, k) => r[k]);
    const tCols = [
        { k: 'type', l: 'TYPE' }, { k: 'share', l: 'SHARE', num: 1 }, { k: 'moves', l: 'FLTS/DAY', num: 1 },
        { k: 'dep', l: 'DEP', num: 1 }, { k: 'arr', l: 'ARR', num: 1 }, { k: 'carriers', l: 'CARRIERS', num: 1 },
        { k: 'dests', l: 'DESTS', num: 1 },
        { k: 'sector', l: 'AVG SECTOR', num: 1, tip: 'Average observed air time per leg. Stops at the edge of US airspace, so long-haul legs read short.' },
    ];
    const maxT = Math.max(1, ...tRows.map(r => r.share));
    const tTable = `<table class="grid cmp" data-table="t"><thead><tr>${headCells(tCols, tSort)}</tr></thead><tbody>` + tRows.map(r =>
        `<tr data-type="${esc(r.type)}" class="${r.type === fT ? 'on' : ''}"><td class="rtl">${r.type === '?' ? 'Unknown type' : esc(r.type)}</td>`
        + `<td class="num"><span class="share t" style="width:${Math.round(r.share / maxT * 80)}px"></span> ${n1(r.share)}%</td>`
        + `<td class="num">${n1(r.moves / span)}</td><td class="num">${n0(r.dep)}</td><td class="num">${n0(r.arr)}</td>`
        + `<td class="num">${n0(r.carriers)}</td><td class="num">${n0(r.dests)}</td><td class="num">${hm(r.sector)}</td></tr>`).join('')
        + '</tbody></table>';

    $('carriers').innerHTML =
        card('CARRIER SHARE', `${fT ? esc(fT) + ' flying only. ' : ''}Share of airline movements here. Click a carrier to filter every tab to it.`, `<div class="scroll" style="max-height:none">${cTable}</div>`, true)
        + card('FLEET MIX', `${fC ? esc(fC) + ' only. ' : ''}Click a type to filter every tab to it.`, `<div class="scroll" style="max-height:none">${tTable}</div>`, true);
    $('tabnote').textContent = `${n0(cRows.length)} carriers · ${n0(tRows.length)} fleet types · last ${days}D`;
}

$('carriers').addEventListener('click', e => {
    const th = e.target.closest('th[data-k]');
    if (th) {
        const which = th.closest('table').dataset.table;
        if (which === 'c') toggleSort(cSort, th.dataset.k, ['icao', 'cat']);
        else toggleSort(tSort, th.dataset.k, ['type']);
        renderCarriers();
        return;
    }
    const c = e.target.closest('tr[data-carrier]');
    if (c) { setCarrier(c.dataset.carrier === fC ? null : c.dataset.carrier); return; }
    const t = e.target.closest('tr[data-type]');
    if (t) setType(t.dataset.type === fT ? null : t.dataset.type);
});

// ── BANKS ───────────────────────────────────────────────────────────────────────
function hourChart(dep, arr, o = {}) {
    const W = o.w || 900, H = o.h || 200, pad = { l: o.small ? 4 : 36, r: 4, t: 8, b: 18 };
    const max = o.max || Math.max(1, ...dep, ...arr);
    const cw = (W - pad.l - pad.r) / 24, bw = Math.max(1, cw / 2 - 1), ih = H - pad.t - pad.b;
    let s = o.small
        ? `<svg class="banks" viewBox="0 0 ${W} ${H}">`
        : `<svg class="banks" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
    if (!o.small) for (const f of [0.5, 1]) {
        const y = pad.t + ih * (1 - f);
        s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="#1c1c1c"/><text x="${pad.l - 4}" y="${y + 3}" fill="#555" font-size="9" text-anchor="end">${n1(max * f / (o.per || 1))}</text>`;
    }
    for (let h = 0; h < 24; h++) {
        const x = pad.l + h * cw;
        const hd = dep[h] / max * ih, ha = arr[h] / max * ih;
        const tip = `${String(h).padStart(2, '0')}:00 · ${n1(arr[h] / (o.per || 1))} arr · ${n1(dep[h] / (o.per || 1))} dep${o.per ? ' per day' : ''}`;
        s += `<g><title>${tip}</title><rect x="${x + 1}" y="${pad.t + ih - ha}" width="${bw}" height="${ha}" fill="${COL_ARR}"/>`
            + `<rect x="${x + 1 + bw + 1}" y="${pad.t + ih - hd}" width="${bw}" height="${hd}" fill="${COL_DEP}"/></g>`;
        if (!o.small || h % 6 === 0) s += `<text x="${x + cw / 2}" y="${H - 5}" fill="#555" font-size="9" text-anchor="middle">${String(h).padStart(2, '0')}</text>`;
    }
    return s + '</svg>';
}

function renderBanks() {
    const span = data.span || days, cs = combosShown();
    const chartW = Math.max(300, $('banks').clientWidth - 54);   // drawn at the real width, so text isn't stretched
    const dep = Array(24).fill(0), arr = Array(24).fill(0);
    for (const x of cs) for (let h = 0; h < 24; h++) { dep[h] += x.depH[h]; arr[h] += x.arrH[h]; }
    const zone = data.tz ? `local time (${esc(data.tz)})` : 'UTC';
    const legend = `<div class="legend2"><i style="background:${COL_ARR}"></i>arrivals (last seen)<i style="background:${COL_DEP}"></i>departures (actual off)</div>`;
    let html = card('HOUR OF DAY', `Average flights per day by hour, ${zone}${fC || fT ? ' · ' + esc([fC, fT].filter(Boolean).join(' · ')) : ''}. A hub's banks show as alternating arrival and departure waves.`,
        legend + hourChart(dep, arr, { per: span, h: 220, w: chartW }), true);

    // Per-carrier small multiples, each on its own scale: on a shared one the hub carrier flattens everyone else into
    // a line and nobody's banks can be read. The peak hour is in each header so sizes still compare.
    if (!fC) {
        const ti = tIx(), byC = new Map();
        for (const x of data.combos) {
            if (ti >= 0 && x.t !== ti) continue;
            const a = byC.get(x.c) || { dep: Array(24).fill(0), arr: Array(24).fill(0), m: 0 };
            for (let h = 0; h < 24; h++) { a.dep[h] += x.depH[h]; a.arr[h] += x.arrH[h]; }
            a.m += x.dep + x.arr;
            byC.set(x.c, a);
        }
        const top = [...byC].sort((a, b) => b[1].m - a[1].m).slice(0, 12);
        html += card('BY CARRIER', `The ${top.length} busiest carriers here, each on its own scale (peak hour in the header). Click one to filter to it.`,
            '<div class="smalls">' + top.map(([i, a]) => {
                const peak = Math.max(1, ...a.dep, ...a.arr);
                return `<div data-carrier="${esc(data.carriers[i].icao)}" style="cursor:pointer"><div class="h"><b>${esc(data.carriers[i].icao)}</b> ${esc(data.carriers[i].name || '')} · ${n1(a.m / span)}/day · peak ${n1(peak / span)}/hr</div>`
                    + hourChart(a.dep, a.arr, { w: 300, h: 70, small: true, max: peak, per: span }) + '</div>';
            }).join('') + '</div>', true);
    }

    // Day by day (all carriers; the server keeps per-day totals, not per carrier).
    const dd = data.daily || [];
    if (dd.length > 1) {
        const W = chartW, H = 120, max = Math.max(1, ...dd.map(d => d.dep + d.arr)), bw = W / dd.length;
        let s = `<svg class="banks" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`;
        dd.forEach((d, i) => {
            const hd = d.dep / max * (H - 16), ha = d.arr / max * (H - 16);
            s += `<g><title>${d.d}: ${n0(d.arr)} arr · ${n0(d.dep)} dep</title><rect x="${i * bw + 1}" y="${H - 14 - ha - hd}" width="${Math.max(1, bw - 2)}" height="${ha}" fill="${COL_ARR}"/>`
                + `<rect x="${i * bw + 1}" y="${H - 14 - hd}" width="${Math.max(1, bw - 2)}" height="${hd}" fill="${COL_DEP}"/></g>`;
            if (dd.length <= 31 || i % 7 === 0) s += `<text x="${i * bw + bw / 2}" y="${H - 3}" fill="#555" font-size="9" text-anchor="middle">${d.d.slice(5)}</text>`;
        });
        html += card('BY DAY (UTC)', 'All airline flights here per UTC day. The filters above don\'t apply to this chart.', s + '</svg>', true);
    }
    if (data.newRoutes || data.droppedRoutes) {
        const li = (list, k) => list && list.length
            ? list.map(r => `<span class="rtl">${esc(r.code)}</span> <span class="dim">${n0(r[k])}</span>`).join(' · ')
            : '<span class="dim">none</span>';
        html += card('NEW DESTINATIONS', 'Flown in the last 7 days and not before in the window (all carriers).', li(data.newRoutes, 'recent'))
            + card('DROPPED DESTINATIONS', 'Flown earlier in the window and not in the last 7 days (all carriers).', li(data.droppedRoutes, 'earlier'));
    }
    $('banks').innerHTML = html;
    $('tabnote').textContent = `times are ${data.tz ? 'local' : 'UTC'} · arrival = last seen, so a few minutes late`;
}

$('banks').addEventListener('click', e => {
    const c = e.target.closest('[data-carrier]');
    if (c) setCarrier(c.dataset.carrier);
});

// ── Wiring ──────────────────────────────────────────────────────────────────────
function setCarrier(icao) { fC = icao || null; saveUrl(); renderAll(); }
function setType(t) { fT = t || null; saveUrl(); renderAll(); }
$('fCarrier').addEventListener('change', () => setCarrier($('fCarrier').value));
$('fType').addEventListener('change', () => setType($('fType').value));
document.querySelector('.tabbar2').addEventListener('click', e => {
    const t = e.target.closest('[data-tab]');
    if (!t) return;
    tab = t.dataset.tab;
    saveUrl();
    renderTab();
});
$('win').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    days = +b.dataset.d;
    saveUrl();
    load();
});

let resizeT;
addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (data && tab === 'banks') renderBanks(); }, 150); });

(function init() {
    if (!['network', 'carriers', 'banks'].includes(tab)) tab = 'network';
    renderWindow();
    load();
})();
