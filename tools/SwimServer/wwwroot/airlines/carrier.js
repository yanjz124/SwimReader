// One carrier's route network, fleet utilization and operating patterns, from /api/airlines/{icao}.
// Carrier = callsign prefix (regionals are their own carrier); air time ≈ last seen − actual departure;
// ground time ≈ next departure − last seen; a ground stop of 5 h+ is a "long stop" (overnight / maintenance / spare).
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n0 = v => v == null ? '—' : Math.round(v).toLocaleString();
const n1 = v => v == null ? '—' : (+v).toLocaleString(undefined, { maximumFractionDigits: 1 });
const n2 = v => v == null ? '—' : (+v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hm = m => m == null ? '—' : m >= 60 ? `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, '0')}` : `${Math.round(m)}m`;
const utc = t => t ? new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') + 'Z' : '—';
const hhmm = t => t ? new Date(t * 1000).toISOString().slice(11, 16) + 'Z' : '—';
const ago = t => {
    if (!t) return '—';
    const d = Date.now() / 1000 - t;
    return d < 5400 ? Math.max(0, Math.round(d / 60)) + 'm ago' : d < 172800 ? Math.round(d / 3600) + 'h ago' : Math.round(d / 86400) + 'd ago';
};
const aptKey = c => (c && c.length === 4 && (c[0] === 'K' || c[0] === 'P')) ? c.slice(1) : (c || '');
const bestT = f => f.dep || f.first || f.last;
const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const CAT_LABEL = { mainline: 'MAINLINE', lowcost: 'LOW-COST', regional: 'REGIONAL', cargo: 'CARGO', charter: 'CHARTER', other: 'OTHER' };
// Per-flight coloring shared by the tail timeline, the LEGS table and the tail map — kept in one place so
// they always agree. GAP is deliberately a hue none of the three fills use, so it never reads as a fourth
// category by mistake.
// Fills, not text. The page's accent gold reads well as small text but turns into a wall of neon when it's
// filling most of a timeline, so the carrier's own bars use a muted olive-gold; the rarer other-airline and
// non-revenue legs stay brighter on purpose, so the exceptions are what catches the eye.
const FCOL = { MINE: '#9a9a3a', OTHER: '#4f8fff', NONREV: '#ffa64d', GAP: '#c9a6ff' };
const hexToRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const flightColor = f => f.carrier === ICAO ? FCOL.MINE : f.carrier ? FCOL.OTHER : FCOL.NONREV;

const ICAO = decodeURIComponent(location.pathname.split('/')[2] || '').toUpperCase();
let days = parseInt(new URLSearchParams(location.search).get('days') || '7', 10) || 7;
let data = null, tab = 'network', loadTimer = null, aptByKey = new Map();
let openTailKey = null;
let fType = null;   // fleet-type filter, shared by the NETWORK map and the FLEET table

// ── URL / header / KPIs ─────────────────────────────────────────────────────────
function saveUrl() {
    const h = new URLSearchParams();
    if (tab !== 'network') h.set('tab', tab);
    if (fType) h.set('type', fType);
    if (openTailKey) h.set('tail', openTailKey);
    history.replaceState(null, '', `/airlines/${encodeURIComponent(ICAO)}?days=${days}` + (h.toString() ? '#' + h : ''));
}

function renderWindow() {
    const max = data ? data.windowDays : 90;
    $('win').innerHTML = [1, 7, 30, 90].filter(d => d <= max)
        .map(d => `<button data-d="${d}" class="${d === days ? 'on' : ''}">${d}D</button>`).join('');
}

function renderHeader() {
    const c = data.carrier;
    const hint = (data.ops || []).find(o => o.op !== ICAO);
    const name = c ? c.name : (hint ? hint.op : 'Not in the Part 121 catalog');
    document.title = `${ICAO} · ${c ? c.name : 'Airline research'}`;
    $('title').textContent = `${ICAO} · ${name}`;
    const cat = c ? c.category : 'other';
    $('cat').className = 'cat ' + cat;
    $('cat').textContent = CAT_LABEL[cat] || cat.toUpperCase();
    const partners = c && c.partners && c.partners.length ? 'flies for ' + c.partners.join(' · ') : '';
    $('partners').textContent = [partners, c && c.note].filter(Boolean).join(' — ');
    $('partners').title = c ? [c.note, c.confidence ? 'catalog confidence: ' + c.confidence : ''].filter(Boolean).join(' — ')
                            : 'Not in the curated Part 121 catalog (/airlines/carriers.json)';
}

function renderKpis() {
    const s = data.summary;
    const k = [
        ['FLIGHTS / DAY', n1(s.perDay), `${n0(s.flights)} flights over ${n1(data.span)} day(s) of data`],
        ['ACTIVE TAILS', n0(s.tails), 'Distinct airframes that flew at least one leg under this callsign prefix'],
        ['AIRPORTS', n0(s.airports), 'Airports served'],
        ['ROUTES', n0(s.routes), 'City pairs, either direction'],
        ['AIR HRS / TAIL / DAY', s.hpd == null ? '—' : `${n2(s.hpd)}h <span class="pct">${n1(s.hpd / 24 * 100)}%</span>`,
            `Estimated air time (last seen − actual departure), per tail per calendar day — i.e. utilization: the % of a 24h day the average tail spends airborne. ${n0(s.timedPct)}% of flights had a departure time.`],
        ['LEGS / TAIL / DAY', n2(s.flightsPerTailDay), 'Flights per tail on the days it flew'],
        ['AVG TURN', hm(s.turnMin), 'Average ground time between legs shorter than 5 h'],
        ['STAGE LENGTH', s.stageNm != null ? n0(s.stageNm) + ' nm' : '—', 'Average great-circle distance per flight'],
        ['INTERNATIONAL', s.intlPct != null ? n1(s.intlPct) + '%' : '—', 'Flights with an endpoint outside the US and its territories'],
        ['OPR MATCH', s.opMatchPct != null ? n1(s.opMatchPct) + '%' : '—', `Filed operator resolves to ${ICAO} on this share of the ${n0(s.opKnown)} flights whose operator could be resolved to a designator (unrecognized names aren't counted)`],
        ['NON-REVENUE LEGS', n0(s.nonRevenue), 'Legs these tails flew under a registration or non-airline callsign (ferry, test, positioning)'],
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
    try { r = await fetch(`/api/airlines/${encodeURIComponent(ICAO)}?days=${days}`); }
    catch { $('status').textContent = 'load failed'; return; }
    if (r.status === 404) { notFound(); return; }
    if (!r.ok) { $('status').textContent = `load failed (${r.status})`; return; }
    data = await r.json();
    aptByKey = new Map(data.airports.map(a => [aptKey(a.code), a]));
    if (selApt && !aptByKey.has(selApt)) selApt = null;
    renderHeader();
    renderKpis();
    renderWindow();
    renderTypeSelect();
    renderTab();
    $('status').textContent = data.ready ? 'ready' : 'indexing…';
    $('status').className = data.ready ? 'status ok' : 'status';
    $('banner').hidden = !!data.ready;
    if (!data.ready) {
        $('banner').textContent = 'The airline index is still loading from the flight log — numbers are partial and refresh every 15 s.';
        loadTimer = setTimeout(load, 15000);
    }
    if (openTailKey) openTail(openTailKey);
}

function notFound() {
    $('status').textContent = 'not found';
    $('kpis').innerHTML = '';
    $('main').innerHTML = `<div class="empty">No flights under the <b>${esc(ICAO)}</b> callsign prefix in the last ${days} day(s), and it isn't in the Part 121 catalog.<br><a href="/airlines" style="color:#cccc44">Back to the carrier list</a></div>`;
}

// ── Tabs ────────────────────────────────────────────────────────────────────────
function renderTab() {
    document.querySelectorAll('.tabbar2 .tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    for (const p of ['network', 'fleet', 'intel']) $('pane-' + p).hidden = p !== tab;
    if (!data) return;
    if (tab === 'network') renderNetwork();
    else if (tab === 'fleet') { renderFleet(); $('tabnote').textContent = `${n0(data.tails.length)} tails · estimates from SWIM last-seen times`; }
    else { renderIntel(); $('tabnote').textContent = 'Patterns and cross-checks (whole carrier)'; }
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
const typeLabel = t => t === '?' ? 'Unknown type' : t;

// ── NETWORK ─────────────────────────────────────────────────────────────────────
let map = null, routeLayer = null, aptLayer = null, netFitted = false;
let selApt = null, minPw = 0, sideTab = 'routes';
const rSort = { k: 'perWeek', asc: false }, aSort = { k: 'moves', asc: false };

function renderTypeSelect() {
    const types = data.types.map(t => t.type);
    if (data.routes.some(r => r.byType && r.byType['?'])) types.push('?');
    if (fType && !types.includes(fType)) fType = null;
    $('netType').innerHTML = '<option value="">All fleet types</option>' + types.map(t => {
        const info = data.types.find(x => x.type === t);
        return `<option value="${esc(t)}">${esc(typeLabel(t))}${info ? ` · ${n0(info.tails)} tails` : ''}</option>`;
    }).join('');
    $('netType').value = fType || '';
}

// Routes and airports as the map shows them: the whole carrier, or only the selected fleet type's flights (each route
// and airport carries a per-type breakdown; frequencies are re-derived from that type's own flights).
function netView() {
    if (!fType) return { routes: data.routes, airports: data.airports };
    const span = data.span || days, routes = [], airports = [];
    for (const r of data.routes) {
        const b = r.byType && r.byType[fType];
        if (!b || !b[0]) continue;
        routes.push({ ...r, total: b[0], ab: b[1], ba: b[2], avgMin: b[3] >= 0 ? b[3] : undefined, tails: b[4],
                      perWeek: Math.round(b[0] * 70 / span) / 10 });
    }
    for (const a of data.airports) {
        const b = a.byType && a.byType[fType];
        if (!b || b[0] + b[1] + b[2] === 0) continue;
        airports.push({ ...a, dep: b[0], arr: b[1], stops: b[2] });
    }
    return { routes, airports };
}

function ensureMap() {
    if (map) return;
    map = L.map('map', { preferCanvas: true, worldCopyJump: true }).setView([39, -97], 4);
    L.tileLayer(OSM, { maxZoom: 12, className: 'darktiles', attribution: '&copy; OpenStreetMap' }).addTo(map);
    routeLayer = L.layerGroup().addTo(map);
    aptLayer = L.layerGroup().addTo(map);
    map.on('click', () => { if (selApt) { selApt = null; renderNetwork(); } });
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
function touches(r, k) { return aptKey(r.a) === k || aptKey(r.b) === k; }
const shownRoutes = nv => nv.routes.filter(r => (r.perWeek || 0) >= minPw);

function setupSlider(nv) {
    const maxPw = Math.max(1, ...nv.routes.map(r => r.perWeek || 0));
    const s = $('minPw');
    s.max = Math.ceil(maxPw);
    if (minPw > maxPw) minPw = 0;
    s.value = minPw;
    $('minPwLabel').textContent = minPw;
}

function renderNetwork() {
    ensureMap();
    setTimeout(() => map.invalidateSize(), 0);
    const nv = netView();
    if (selApt && !nv.airports.some(a => aptKey(a.code) === selApt)) selApt = null;
    setupSlider(nv);
    routeLayer.clearLayers();
    aptLayer.clearLayers();
    const maxPw = Math.max(1, ...nv.routes.map(r => r.perWeek || 0));
    const shown = shownRoutes(nv);
    const connected = new Set();
    if (selApt) shown.forEach(r => { if (touches(r, selApt)) { connected.add(aptKey(r.a)); connected.add(aptKey(r.b)); } });

    // Least frequent first so the busiest routes draw on top.
    for (const r of shown.slice().sort((x, y) => (x.perWeek || 0) - (y.perWeek || 0))) {
        const A = aptByKey.get(aptKey(r.a)), B = aptByKey.get(aptKey(r.b));
        if (!A || A.lat == null || !B || B.lat == null) continue;
        const on = !selApt || touches(r, selApt);
        const pw = r.perWeek || 0, rel = Math.sqrt(pw / maxPw);
        const line = L.polyline(gcPoints([A.lat, A.lon], [B.lat, B.lon], r.nm), {
            color: routeColor(pw), weight: 0.7 + 3.3 * rel, opacity: on ? 0.45 + 0.5 * rel : 0.05, interactive: on,
        });
        line.bindTooltip(`<b>${esc(r.a)} ↔ ${esc(r.b)}</b>${fType ? ' · ' + esc(typeLabel(fType)) : ''}<br>${n1(pw)} flights/week · ${n0(r.total)} in window (${n0(r.ab)} → / ${n0(r.ba)} ←)`
            + `<br>${r.avgMin != null ? 'avg air ' + hm(r.avgMin) + ' · ' : ''}${r.nm != null ? n0(r.nm) + ' nm · ' : ''}${n0(r.tails)} tails`, { sticky: true, className: 'tt' });
        routeLayer.addLayer(line);
    }
    const maxMv = Math.max(1, ...nv.airports.map(a => a.dep + a.arr));
    for (const a of nv.airports) {
        if (a.lat == null) continue;
        const k = aptKey(a.code);
        const on = !selApt || k === selApt || connected.has(k);
        const base = a.stops >= 3;
        const m = L.circleMarker([a.lat, a.lon], {
            radius: 2.5 + 11 * Math.sqrt((a.dep + a.arr) / maxMv),
            color: base ? '#ff8844' : '#39d2c0', weight: base ? 1.6 : 1, opacity: on ? 0.95 : 0.15,
            fillColor: '#39d2c0', fillOpacity: k === selApt ? 0.9 : on ? 0.4 : 0.05,
        });
        m.bindTooltip(`<b>${esc(a.code)}</b> ${esc(a.name || '')}${a.city ? ' · ' + esc(a.city) : ''}`
            + `<br>${n0(a.dep)} dep · ${n0(a.arr)} arr${a.stops ? ' · ' + n0(a.stops) + ' long stops' : ''}`, { className: 'tt' });
        m.on('click', e => { L.DomEvent.stopPropagation(e); selectAirport(k === selApt ? null : k); });
        aptLayer.addLayer(m);
    }
    if (!netFitted) {
        const pts = data.airports.filter(a => a.lat != null).map(a => [a.lat, a.lon]);
        if (pts.length) { map.fitBounds(pts, { padding: [30, 30], maxZoom: 7 }); netFitted = true; }
    }
    const typeNote = fType ? ` · ${typeLabel(fType)} only` : '';
    $('routeShown').textContent = `${n0(shown.length)} of ${n0(nv.routes.length)} routes shown${typeNote}`;
    $('tabnote').textContent = `${n0(nv.routes.length)} routes · ${n0(nv.airports.length)} airports${typeNote} · last ${days}D (UTC)`;
    renderSide(nv, shown);
}

function selectAirport(k) {
    selApt = k;
    renderNetwork();
    if (k) {
        const a = aptByKey.get(k);
        if (a && a.lat != null) map.panTo([a.lat, a.lon]);
    }
}

function renderSide(nv, shown) {
    const sel = selApt ? nv.airports.find(a => aptKey(a.code) === selApt) : null;
    $('sideHead').innerHTML = sel
        ? `<b>${esc(sel.code)}</b> ${esc(sel.name || '')}${sel.city ? ' · ' + esc(sel.city) : ''}<br>${n0(sel.dep)} departures · ${n0(sel.arr)} arrivals · ${n0(sel.stops)} long stops · <a href="#" id="clearApt">show all</a> · <a href="/airports/${encodeURIComponent(sel.code)}?days=${days}">every carrier here</a>`
        : `Click an airport on the map or in the list to isolate its routes.`;
    document.querySelectorAll('.sidetabs .tab').forEach(t => t.classList.toggle('active', t.dataset.side === sideTab));
    if (sideTab === 'routes') {
        const cols = [
            { k: 'route', l: 'ROUTE' }, { k: 'perWeek', l: '/WK', num: 1 }, { k: 'total', l: 'FLTS', num: 1 },
            { k: 'avgMin', l: 'AIR', num: 1 }, { k: 'nm', l: 'NM', num: 1 }, { k: 'tails', l: 'TAILS', num: 1 },
        ];
        let rows = shown.filter(r => !selApt || touches(r, selApt));
        rows = sortRows(rows, rSort, (r, k) => k === 'route' ? r.a + r.b : r[k]).slice(0, 1500);
        $('sideBody').innerHTML = `<table class="mini" data-table="routes"><thead><tr>${headCells(cols, rSort)}</tr></thead><tbody>` +
            rows.map(r => `<tr data-route="${esc(r.a)}|${esc(r.b)}"><td>${esc(r.a)} ↔ ${esc(r.b)}</td><td class="num">${n1(r.perWeek)}</td>`
                + `<td class="num">${n0(r.total)}</td><td class="num">${hm(r.avgMin)}</td><td class="num">${r.nm != null ? n0(r.nm) : '—'}</td>`
                + `<td class="num">${n0(r.tails)}</td></tr>`).join('') + '</tbody></table>';
    } else {
        const cols = [
            { k: 'code', l: 'AIRPORT' }, { k: 'city', l: 'CITY' }, { k: 'dep', l: 'DEP', num: 1 }, { k: 'arr', l: 'ARR', num: 1 },
            { k: 'stops', l: 'LONG STOPS', num: 1, tip: 'Ground stops of 5 h or more at this airport' },
        ];
        let rows = nv.airports;
        if (selApt) {
            const conn = new Set([selApt]);
            nv.routes.forEach(r => { if (touches(r, selApt)) { conn.add(aptKey(r.a)); conn.add(aptKey(r.b)); } });
            rows = rows.filter(a => conn.has(aptKey(a.code)));
        }
        rows = sortRows(rows, aSort, (a, k) => k === 'moves' ? a.dep + a.arr : a[k]);
        $('sideBody').innerHTML = `<table class="mini" data-table="airports"><thead><tr>${headCells(cols, aSort)}</tr></thead><tbody>` +
            rows.map(a => `<tr data-apt="${esc(a.code)}"><td>${esc(a.code)}${a.lat == null ? ' <span class="dim" title="No coordinates">?</span>' : ''}</td>`
                + `<td class="dim">${esc(a.city || a.name || '')}</td><td class="num">${n0(a.dep)}</td><td class="num">${n0(a.arr)}</td>`
                + `<td class="num ${a.stops >= 3 ? 'warn' : ''}">${n0(a.stops)}</td></tr>`).join('') + '</tbody></table>';
    }
}

function rerenderSide() {
    const nv = netView();
    renderSide(nv, shownRoutes(nv));
}

$('netType').addEventListener('change', () => {
    fType = $('netType').value || null;
    saveUrl();
    renderNetwork();
});
$('minPw').addEventListener('input', () => {
    minPw = +$('minPw').value;
    $('minPwLabel').textContent = minPw;
    clearTimeout($('minPw')._t);
    $('minPw')._t = setTimeout(renderNetwork, 60);
});
document.querySelector('.sidetabs').addEventListener('click', e => {
    const t = e.target.closest('[data-side]');
    if (!t) return;
    sideTab = t.dataset.side;
    rerenderSide();
});
$('sideHead').addEventListener('click', e => {
    if (e.target.id === 'clearApt') { e.preventDefault(); selectAirport(null); }
});
$('sideBody').addEventListener('click', e => {
    const th = e.target.closest('th[data-k]');
    if (th) {
        const which = th.closest('table').dataset.table;
        if (which === 'routes') toggleSort(rSort, th.dataset.k, ['route']);
        else toggleSort(aSort, th.dataset.k, ['code', 'city']);
        rerenderSide();
        return;
    }
    const rt = e.target.closest('tr[data-route]');
    if (rt) {
        const [a, b] = rt.dataset.route.split('|');
        const A = aptByKey.get(aptKey(a)), B = aptByKey.get(aptKey(b));
        if (A && B && A.lat != null && B.lat != null) map.fitBounds([[A.lat, A.lon], [B.lat, B.lon]], { padding: [80, 80], maxZoom: 7 });
        return;
    }
    const ap = e.target.closest('tr[data-apt]');
    if (ap) selectAirport(aptKey(ap.dataset.apt) === selApt ? null : aptKey(ap.dataset.apt));
});

// ── FLEET ───────────────────────────────────────────────────────────────────────
const fSort = { k: 'flights', asc: false };
const FCOLS = [
    { k: 'reg', l: 'REG' }, { k: 'hex', l: 'ICAO24' }, { k: 'type', l: 'TYPE' },
    { k: 'flights', l: 'FLIGHTS', num: 1 },
    { k: 'days', l: 'ACTIVE DAYS', num: 1 },
    { k: 'hours', l: 'AIR HRS', num: 1 },
    { k: 'hpd', l: 'HRS/DAY', num: 1, tip: 'Estimated air hours per calendar day in the window — utilization, as a % of 24h, shown alongside' },
    { k: 'turnMin', l: 'AVG TURN', num: 1, tip: 'Average ground time between legs shorter than 5 h' },
    { k: 'stops', l: 'LONG STOPS', num: 1, tip: 'Ground stops of 5 h or more — overnights, maintenance, spare time' },
    { k: 'idle', l: 'IDLE DAYS', num: 1, tip: 'Days between its first and last flight in the window with no flight at all' },
    { k: 'longestH', l: 'LONGEST STOP', num: 1, tip: 'Longest single ground stop' },
    { k: 'lastAt', l: 'LAST AT' },
    { k: 'lastSeen', l: 'LAST FLIGHT', num: 1 },
    { k: 'share', l: 'SHARE', num: 1, tip: "Share of this tail's flights in the window flown under this callsign prefix" },
    { k: 'other', l: 'OTHER CALLSIGNS' },
];

function median(v) {
    const a = v.filter(x => x != null).sort((x, y) => x - y);
    return a.length ? a[Math.floor(a.length / 2)] : 0;
}

// One fleet's utilization, where it goes and what it flies. Everything here is computed server
// side (see AirlineResearch typeRows) so the numbers match what /api/airlines/{icao} reports.
// Air time is only counted while an aircraft is inside US airspace, which is all the feed sees,
// while sector distance is the full great-circle between the route's endpoints. For a domestic
// fleet the two agree; for a long-haul one they cannot, and the giveaway is the implied ground
// speed. Deriving it catches every case - including a narrowbody flying transatlantic - instead
// of hard-coding a list of widebody types.
const MAX_KT = 650;
function impliedKt(t) {
    if (!t.avgSectorNm || !t.avgSectorMin) return 0;
    return t.avgSectorNm / (t.avgSectorMin / 60);
}
const CLIPPED_TIP = 'Air time is only measured inside US airspace, but sector distance is the '
    + 'full route - so this fleet\'s hours, utilization and sector time cover just the domestic '
    + 'portion of each flight. The implied ground speed gives it away.';

// Time + distance for a sector, marked when the two cannot describe the same flight.
function sectorCell(t) {
    if (!t.avgSectorMin) return '\u2014';
    const nm = t.avgSectorNm ? ` <span class="dim">${n0(t.avgSectorNm)}nm</span>` : '';
    return impliedKt(t) > MAX_KT
        ? `<span class="warn" title="${CLIPPED_TIP}">${hm(t.avgSectorMin)}\u26a0</span>${nm}`
        : `${hm(t.avgSectorMin)}${nm}`;
}

function intlNote(t) {
    return impliedKt(t) > MAX_KT
        ? ` <span class="warn" title="${CLIPPED_TIP}">\u00b7 US airspace only \u24d8</span>`
        : '';
}

function fleetIntelHtml(t) {
    const util = v => `<div class="fi-s"><div class="v${v.warn ? ' warn' : ''}">${v.v}</div><div class="k">${v.k}</div></div>`;
    const stats = [
        { k: 'TAILS', v: `${n0(t.tails)}${t.parkedTails ? ` <small>${n0(t.parkedTails)} parked</small>` : ''}`, warn: t.parkedTails > t.activeTails },
        { k: 'AIR H / TAIL-DAY', v: impliedKt(t) > MAX_KT
            ? `<span title="${CLIPPED_TIP}">${n2(t.hpd)} <small>${n0(t.utilPct)}% domestic only</small></span>`
            : `${n2(t.hpd)} <small>${n0(t.utilPct)}%</small>` },
        { k: 'LEGS / TAIL-DAY', v: n2(t.legsPerTailDay) },
        { k: 'AVG LEG', v: sectorCell(t) },
        { k: 'TURN', v: hm(t.turnMin) },
        { k: 'NIGHT STOPS', v: n0(t.nightStops) },
        { k: 'IDLE DAYS', v: n0(t.idleDays), warn: t.idleDays > t.tails },
        { k: 'SHARE', v: `${n0(t.shareFlights)}% <small>legs</small>` },
    ];
    const longest = t.longest
        ? `<div class="fi-h" style="margin:8px 0 0">LONGEST LEG <b>${esc(t.longest.route)}</b> ${hm(t.longest.min)}${t.longest.nm ? ' · ' + n0(t.longest.nm) + ' nm' : ''}</div>`
        : '';

    const dests = (t.topDests || []).map(d => `<tr>
        <td class="code">${esc(d.code)}</td>
        <td class="dim">${esc((d.name || '').slice(0, 18))}</td>
        <td class="num">${n0(d.dep + d.arr)}</td>
        <td class="num dim" title="nights parked here">${d.stops ? n0(d.stops) : ''}</td></tr>`).join('');
    const routes = (t.topRoutes || []).map(r => `<tr>
        <td class="code">${esc(r.a)}–${esc(r.b)}</td>
        <td class="num">${n0(r.n)}</td>
        <td class="num dim">${n1(r.perWeek)}/wk</td>
        <td class="num dim">${hm(r.avgMin)}</td>
        <td class="num dim" title="tails on this route">${n0(r.tails)}</td></tr>`).join('');

    return `<div class="fi-wrap">
      <div class="fi-box">
        <div class="fi-h">UTILISATION <b>${esc(typeLabel(t.type))}</b> · ${n0(t.flights)} legs · ${n0(t.hours)} air h${intlNote(t)}</div>
        <div class="fi-stats">${stats.map(util).join('')}</div>
        ${longest}
      </div>
      <div class="fi-box">
        <div class="fi-h">DESTINATIONS · <b>${n0(t.destinations)}</b> airports served</div>
        <table class="fi-t"><thead><tr><th>APT</th><th></th><th class="num">MOVES</th><th class="num">O/N</th></tr></thead>
        <tbody>${dests || '<tr><td colspan="4" class="dim">no airport data</td></tr>'}</tbody></table>
      </div>
      <div class="fi-box">
        <div class="fi-h">ROUTES · <b>${n0(t.routeCount)}</b> flown</div>
        <table class="fi-t"><thead><tr><th>ROUTE</th><th class="num">N</th><th class="num">FREQ</th><th class="num">AVG</th><th class="num">TAILS</th></tr></thead>
        <tbody>${routes || '<tr><td colspan="5" class="dim">no route data</td></tr>'}</tbody></table>
      </div>
    </div>`;
}

// With no fleet selected, compare them side by side — the view that answers "which of our types
// works hardest, and which is sitting around".
function fleetCompareHtml() {
    const rows = data.types || [];
    if (!rows.length) return '';
    const maxH = Math.max(...rows.map(t => t.hpd || 0), 0.01);
    return `<table class="fleetcmp"><thead><tr>
        <th>FLEET</th><th class="num">TAILS</th><th class="num">LEGS</th><th class="num">AIR H</th>
        <th class="num">H/TAIL/DAY</th><th></th><th class="num">LEGS/TAIL/DAY</th>
        <th class="num">AVG LEG</th><th class="num">TURN</th><th class="num">DESTS</th>
        <th class="num">ROUTES</th><th class="num">SHARE</th></tr></thead><tbody>`
        + rows.map(t => `<tr data-type="${esc(t.type)}" title="Click for ${esc(typeLabel(t.type))} destinations and routes">
            <td class="ty">${esc(typeLabel(t.type))}</td>
            <td class="num">${n0(t.tails)}${t.parkedTails ? ` <span class="dim">(${n0(t.parkedTails)})</span>` : ''}</td>
            <td class="num">${n0(t.flights)}</td>
            <td class="num">${n0(t.hours)}</td>
            <td class="num">${n2(t.hpd)}</td>
            <td><span class="bar" style="width:${Math.max(2, Math.round(60 * (t.hpd || 0) / maxH))}px"></span></td>
            <td class="num">${n2(t.legsPerTailDay)}</td>
            <td class="num">${sectorCell(t)}</td>
            <td class="num">${hm(t.turnMin)}</td>
            <td class="num">${n0(t.destinations)}</td>
            <td class="num">${n0(t.routeCount)}</td>
            <td class="num dim">${n0(t.shareFlights)}%</td>
        </tr>`).join('') + '</tbody></table>';
}

function renderFleet() {
    $('types').innerHTML = data.types.map(t =>
        `<span class="tchip ${fType === t.type ? 'on' : ''}" data-type="${esc(t.type)}" title="${n0(t.flights)} flights · ${n0(t.hours)} air hours">`
        + `<b>${esc(t.type)}</b> ${n0(t.tails)} tails · ${n2(t.hpd)} h/day · ${n2(t.flightsPerDay)} legs/day</span>`).join('')
        || '<span class="dim">No aircraft type data</span>';
    const sel = fType ? (data.types || []).find(t => t.type === fType) : null;
    $('fleetIntel').innerHTML = sel ? fleetIntelHtml(sel) : fleetCompareHtml();

    const q = $('fleetQ').value.trim().toUpperCase();
    const matchesType = t => !fType || (fType === '?' ? !t.type : t.type === fType);
    let rows = data.tails.filter(t => matchesType(t)
        && (!q || [t.reg, t.hex, t.type, t.lastAt, t.lastCs, (t.other || []).join(' ')].some(v => (v || '').toUpperCase().includes(q))));
    const med = median(data.tails.map(t => t.hpd));
    rows = sortRows(rows, fSort, (t, k) => k === 'other' ? (t.other || []).join(',') : t[k]);
    $('fleetList').innerHTML = `<table class="grid"><thead><tr>${headCells(FCOLS, fSort)}</tr></thead><tbody>` + rows.map(t => {
        const lowUse = med > 0 && t.hpd < med * 0.4;
        return `<tr data-key="${esc(t.key)}" class="${t.key === openTailKey ? 'sel' : ''}">
            <td class="reg">${esc(t.reg || '—')}${t.sharedCode ? ' <span class="shared" title="The feed files this Mode S code for more than one airframe, so the two were being counted as one airplane. They are split apart here by registration — but only back to when the log started recording it, so this tail&apos;s earlier flights may be missing.">⧉</span>' : ''}</td>
            <td class="dim${t.sharedCode ? ' shared' : ''}">${esc(t.hex || '')}</td>
            <td>${esc(t.type || '')}</td>
            <td class="num">${n0(t.flights)}</td>
            <td class="num">${n0(t.days)}</td>
            <td class="num">${n1(t.hours)}</td>
            <td class="num ${lowUse ? 'warn' : ''}" title="${n1(t.hpd / 24 * 100)}% utilization${lowUse ? ' — under 40% of the fleet median' : ''}">${n2(t.hpd)} <span class="dim">${n0(t.hpd / 24 * 100)}%</span></td>
            <td class="num">${hm(t.turnMin)}</td>
            <td class="num">${n0(t.stops)}</td>
            <td class="num ${t.idle >= 2 ? 'warn' : ''}">${n0(t.idle)}</td>
            <td class="num">${t.longestH ? n1(t.longestH) + 'h' : '—'}</td>
            <td>${esc(t.lastAt || '')}</td>
            <td class="num dim" title="${esc(utc(t.lastSeen))} via ${esc(t.lastCs || '')}">${ago(t.lastSeen)}</td>
            <td class="num ${t.share < 100 ? '' : 'dim'}">${n0(t.share)}%</td>
            <td class="dim">${esc((t.other || []).join(' '))}</td>
        </tr>`;
    }).join('') + '</tbody></table>';
    $('fleetCount').textContent = `${rows.length} of ${data.tails.length} tails${fType ? ' · ' + typeLabel(fType) : ''} · median ${n2(med)} air h/day`;
}

$('fleetIntel').addEventListener('click', e => {
    const tr = e.target.closest('tr[data-type]');
    if (!tr) return;
    fType = fType === tr.dataset.type ? null : tr.dataset.type;
    $('netType').value = fType || '';
    saveUrl();
    renderFleet();
});

$('types').addEventListener('click', e => {
    const c = e.target.closest('[data-type]');
    if (!c) return;
    fType = fType === c.dataset.type ? null : c.dataset.type;
    $('netType').value = fType || '';
    saveUrl();
    renderFleet();
});
let fleetTimer;
$('fleetQ').addEventListener('input', () => { clearTimeout(fleetTimer); fleetTimer = setTimeout(renderFleet, 120); });
$('fleetList').addEventListener('click', e => {
    const th = e.target.closest('th[data-k]');
    if (th) { toggleSort(fSort, th.dataset.k, ['reg', 'hex', 'type', 'lastAt', 'other']); renderFleet(); return; }
    const tr = e.target.closest('tr[data-key]');
    if (tr) openTail(tr.dataset.key);
});

// ── Tail drawer ─────────────────────────────────────────────────────────────────
let tailMap = null, tailLayer = null;

async function openTail(key) {
    openTailKey = key;
    saveUrl();
    $('drawer').classList.remove('collapsed');
    document.querySelectorAll('#fleetList tr.sel').forEach(r => r.classList.remove('sel'));
    const tr = document.querySelector(`#fleetList tr[data-key="${CSS.escape(key)}"]`);
    if (tr) tr.classList.add('sel');
    const row = data && data.tails.find(t => t.key === key);
    $('dReg').textContent = row && row.reg ? row.reg : key.replace(/^REG:/, '');
    $('dType').textContent = [row && row.type, row && row.hex].filter(Boolean).join(' · ');
    $('dLink').href = '/aircraft/' + encodeURIComponent((row && (row.hex || row.reg)) || key.replace(/^REG:/, ''));
    $('tailContent').innerHTML = '<div class="loading">Loading flights…</div>';
    setTimeout(() => { if (map) map.invalidateSize(); if (tailMap) tailMap.invalidateSize(); }, 30);
    let t;
    try {
        const r = await fetch(`/api/airlines/tails/${encodeURIComponent(key)}?days=${days}`);
        if (!r.ok) throw new Error(r.status);
        t = await r.json();
    } catch {
        if (openTailKey === key) $('tailContent').innerHTML = '<div class="loading">Tail unavailable</div>';
        return;
    }
    if (openTailKey !== key) return;
    if (!row) {
        $('dReg').textContent = t.reg || key.replace(/^REG:/, '');
        $('dType').textContent = [t.type, t.hex].filter(Boolean).join(' · ');
    }
    renderTail(t);
}

function closeTail() {
    openTailKey = null;
    $('drawer').classList.add('collapsed');
    document.querySelectorAll('#fleetList tr.sel').forEach(r => r.classList.remove('sel'));
    saveUrl();
    setTimeout(() => { if (map) map.invalidateSize(); }, 30);
}

function csClass(f) { return f.carrier === ICAO ? 'cs-mine' : f.carrier ? 'cs-other' : 'cs-nonrev'; }

function renderTail(t) {
    const aps = new Map(t.airports.map(a => [a.code, a]));
    const fl = t.flights.slice().sort((a, b) => bestT(a) - bestT(b));
    const turns = [], stops = [];
    for (let i = 1; i < fl.length; i++) {
        const p = fl[i - 1], f = fl[i];
        // Flag a leg whose origin doesn't match the previous leg's destination — a leg in between wasn't
        // captured (filtered out, flown VFR/no transponder, outside SWIM coverage, etc.), not just a normal turn.
        if (p.d && f.o && aptKey(p.d) !== aptKey(f.o)) { f._gap = true; f._prevD = p.d; }
        const g = bestT(f) - p.last;
        if (!(p.last > 0) || g <= 0) continue;
        p._after = g;
        if (g < 5 * 3600) turns.push(g); else stops.push({ at: p.d, secs: g, from: p.last });
    }
    const daySet = new Set();
    fl.forEach(f => { daySet.add(Math.floor(bestT(f) / 86400)); if (f.last) daySet.add(Math.floor(f.last / 86400)); });
    const d0 = fl.length ? Math.floor(bestT(fl[0]) / 86400) : 0;
    const d1 = fl.length ? Math.max(...fl.map(f => Math.floor((f.last || bestT(f)) / 86400))) : 0;
    const elapsedDays = fl.length ? d1 - d0 + 1 : 0;
    let idle = 0;
    for (let d = d0; d <= d1; d++) if (!daySet.has(d)) idle++;
    const air = fl.reduce((s, f) => s + (f.airMin || 0), 0);
    const mine = fl.filter(f => f.carrier === ICAO).length;
    const avgTurn = turns.length ? turns.reduce((s, g) => s + g, 0) / turns.length / 60 : null;
    const longest = stops.reduce((m, s) => Math.max(m, s.secs), 0);
    // Utilization: air hours ÷ hours in the elapsed window — the same "hours/day" metric as the fleet
    // table's HRS/DAY column, expressed as a % of a 24h day, the way real airline ops metrics report it.
    const hpd = elapsedDays > 0 ? (air / 60) / elapsedDays : null;
    const stat = (l, v) => `<div><div class="v">${v}</div><div class="l">${l}</div></div>`;

    const row0 = data && data.tails.find(x => x.key === t.key);
    let h = row0 && row0.sharedCode
        ? `<div class="sharednote">⧉ The feed files Mode S code <b>${esc(row0.hex || '')}</b> for more than one airframe, so this aircraft and at
           least one other were being counted as a single impossible tail. They're separated here by the registration filed with each
           flight — which the log only started recording recently, so this tail's earlier flights aren't shown.</div>`
        : '';
    h += `<div class="tstats">
        ${stat(`LEGS (${esc(ICAO)})`, `${n0(fl.length)} <span class="dim">(${n0(mine)})</span>`)}
        ${stat('AIR HOURS', n1(air / 60))}
        ${stat('UTILIZATION', hpd == null ? '—' : `${n2(hpd)}h/day <span class="pct">${n1(hpd / 24 * 100)}%</span>`)}
        ${stat('AVG TURN', hm(avgTurn))}
        ${stat('LONG STOPS', n0(stops.length))}
        ${stat('LONGEST STOP', longest ? n1(longest / 3600) + 'h' : '—')}
        ${stat('IDLE DAYS', n0(idle))}
        ${stat('FIRST', fl.length ? utc(bestT(fl[0])).slice(5) : '—')}
        ${stat('LAST', fl.length ? utc(fl[fl.length - 1].last || bestT(fl[fl.length - 1])).slice(5) : '—')}
    </div>`;
    // Swatches take their color from the bar palette, not the text classes, so the key always matches the chart.
    h += `<div class="dsec">DAY-BY-DAY (UTC) — <span style="color:${FCOL.MINE}">■</span> ${esc(ICAO)} &nbsp;<span style="color:${FCOL.OTHER}">■</span> other airline &nbsp;<span style="color:${FCOL.NONREV}">■</span> non-revenue`
        + ` &nbsp;· gaps between bars are ground time &nbsp;· <span class="gap-route" style="border-bottom-style:dashed">dashed border</span> = doesn't connect from the previous flight`
        + ` &nbsp;· hover a bar for details</div>`;
    h += timelineSvg(fl, d0, d1);
    if (stops.length) {
        h += `<div class="dsec">LONG STOPS (5 h+)</div><table class="mini"><thead><tr><th>WHERE</th><th>FROM</th><th class="num">DURATION</th></tr></thead><tbody>`
            + stops.slice().reverse().map(s => `<tr><td>${esc(s.at || '?')} <span class="dim">${esc((aps.get(s.at) || {}).city || '')}</span></td>`
                + `<td class="dim">${utc(s.from)}</td><td class="num">${n1(s.secs / 3600)}h</td></tr>`).join('') + '</tbody></table>';
    }
    h += `<div class="dsec">LEGS — newest first</div><table class="mini"><thead><tr><th>DATE</th><th>DEP</th><th>LAST SEEN</th><th class="num">AIR</th><th>CALLSIGN</th><th>ROUTE</th><th class="num">GROUND AFTER</th></tr></thead><tbody>`
        + fl.slice().reverse().map(f => {
            const s = bestT(f);
            const routeTip = f._gap ? `title="Doesn't connect from the previous flight's arrival (${esc(f._prevD)}) — a leg in between may not have been captured (filtered out, VFR, no SWIM coverage, etc.)"` : '';
            return `<tr><td class="dim">${utc(s).slice(0, 10)}</td>`
                + `<td${f.dep ? '' : ' class="dim" title="No departure time — first seen"'}>${hhmm(s)}</td>`
                + `<td class="dim">${hhmm(f.last)}</td><td class="num">${f.airMin ? hm(f.airMin) : '—'}</td>`
                + `<td class="${csClass(f)}">${esc(f.cs)}</td><td class="${f._gap ? 'gap-route' : ''}" ${routeTip}>${esc(f.o || '?')} → ${esc(f.d || '?')}</td>`
                + `<td class="num ${f._after >= 5 * 3600 ? 'warn' : 'dim'}">${f._after ? hm(f._after / 60) : ''}</td></tr>`;
        }).join('') + '</tbody></table>';
    $('tailContent').innerHTML = h;
    drawTailMap(fl, aps);
}

// Geometry + flight lookup for the timeline's hover tooltip (tlHover below) — rebuilt each time the
// timeline is drawn. A custom tooltip beats native SVG <title> here: it works no matter how thin a bar
// gets (a short flight can render down to a 1.5px sliver) and it can list every flight under the cursor
// when bars are packed close enough to touch, not just whichever one the browser happens to hit-test.
let tlGeom = null, tlSegs = [];

function timelineSvg(fl, d0, d1) {
    if (!fl.length) return '<div class="loading">No flights in this window</div>';
    const rows = d1 - d0 + 1;
    const LW = 76, W = 620, RH = 24, TOP = 16, H = TOP + rows * RH + 3;
    tlGeom = { LW, W, RH, TOP, d0, rows };
    tlSegs = [];
    const byDay = new Map();
    for (const f of fl) {
        const s = bestT(f), e = Math.max(f.last || s, s + 240);
        for (let a = s; a < e;) {
            const day = Math.floor(a / 86400), b = Math.min(e, (day + 1) * 86400);
            if (!byDay.has(day)) byDay.set(day, []);
            byDay.get(day).push({ x0: (a - day * 86400) / 86400, x1: (b - day * 86400) / 86400, f });
            a = b;
        }
    }
    let s = `<svg class="timeline" viewBox="0 0 ${LW + W + 4} ${H}" width="100%" style="display:block">`;
    for (const hr of [0, 3, 6, 9, 12, 15, 18, 21, 24]) {
        const x = LW + (hr / 24) * W;
        s += `<line x1="${x}" y1="${TOP - 3}" x2="${x}" y2="${H}" stroke="#1d1d1d"/>`
            + `<text x="${Math.min(x, LW + W - 12)}" y="11" fill="#555" font-size="9">${String(hr).padStart(2, '0')}</text>`;
    }
    for (let i = 0; i < rows; i++) {
        const day = d0 + i, y = TOP + i * RH;
        const date = new Date(day * 86400000);
        const segs = byDay.get(day) || [];
        const label = date.toISOString().slice(5, 10) + ' ' + 'SMTWTFS'[date.getUTCDay()];
        s += `<text x="0" y="${y + RH / 2 + 3}" fill="${segs.length ? '#888' : '#aa6633'}" font-size="10">${label}</text>`;
        if (i % 2) s += `<rect x="${LW}" y="${y}" width="${W}" height="${RH}" fill="#0b0b0b"/>`;
        for (const g of segs) {
            const col = flightColor(g.f);
            const bx = LW + g.x0 * W, bw = Math.max(1.5, (g.x1 - g.x0) * W);
            tlSegs.push({ day, bx, bw, y, f: g.f });
            // A thin dark seam on ordinary bars keeps back-to-back same-color legs from blending into one
            // block; a gap leg gets the attention-grabbing dashed outline instead (never both at once).
            const stroke = g.f._gap ? ` stroke="${FCOL.GAP}" stroke-width="1.5" stroke-dasharray="3,1.5"` : ' stroke="#050505" stroke-width="0.75"';
            s += `<rect x="${bx.toFixed(1)}" y="${y + 2}" width="${bw.toFixed(1)}" height="${RH - 4}" rx="1.5" fill="${col}" opacity="${g.f.dep ? 0.95 : 0.5}"${stroke}/>`;
            // The route on the bar itself when there's room; the hover tooltip has the full detail regardless.
            const o = g.f.o ? aptKey(g.f.o) : '', d = g.f.d ? aptKey(g.f.d) : '';
            if (o || d) {
                const full = `${o || '?'}→${d || '?'}`;
                const txt = bw >= full.length * 6.4 + 6 ? full : bw >= (o || d).length * 6.4 + 6 ? (o || d) : '';
                if (txt) s += `<text x="${(bx + 4).toFixed(1)}" y="${(y + RH / 2 + 3).toFixed(1)}" font-size="9.5" fill="#000" opacity="0.82" style="pointer-events:none">${esc(txt)}</text>`;
            }
        }
    }
    return `<div class="tl-wrap">${s}</svg></div>`;
}

// One mousemove listener for every timeline the page ever draws (tlGeom/tlSegs point at whichever tail's
// drawer is currently open). Position is computed from the SVG's own viewBox, not pixel hit-testing, so it
// finds the right flight(s) even for a sliver too thin to reliably point at, and lists every flight at that
// spot if bars are packed close enough to overlap.
function tlHover(e) {
    const svg = e.target.closest('svg.timeline');
    const tip = $('tlTip');
    if (!svg || !tlGeom) { tip.hidden = true; return; }
    const rect = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal;
    if (!rect.width || !rect.height) { tip.hidden = true; return; }
    const x = (e.clientX - rect.left) * (vb.width / rect.width), y = (e.clientY - rect.top) * (vb.height / rect.height);
    const hits = tlSegs.filter(s => x >= s.bx && x <= s.bx + s.bw && y >= s.y && y <= s.y + tlGeom.RH);
    if (!hits.length) { tip.hidden = true; return; }
    tip.innerHTML = hits.map(({ f }) => `<div class="row"><b class="${csClass(f)}">${esc(f.cs)}</b> ${esc(f.o || '?')} → ${esc(f.d || '?')}<br>`
        + `${hhmm(bestT(f))}–${hhmm(f.last)}${f.airMin ? ' · ' + hm(f.airMin) + ' air' : ''}${f.dep ? '' : ' · no departure time'}`
        + (f._gap ? `<div class="gapline">doesn't connect from the previous arrival (${esc(f._prevD)}) — a leg may be missing</div>` : '') + `</div>`).join('');
    tip.hidden = false;
    // Prefer below-right of the cursor; flip to the other side of the cursor (not just clamp to the
    // viewport edge) when that would run off-screen, so the box stays next to the pointer instead of
    // sliding away from it toward the edge.
    const pad = 14, tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = e.clientX + pad;
    if (left + tw > window.innerWidth - 8) left = e.clientX - pad - tw;
    let top = e.clientY + pad;
    if (top + th > window.innerHeight - 8) top = e.clientY - pad - th;
    tip.style.left = Math.max(8, left) + 'px';
    tip.style.top = Math.max(8, top) + 'px';
}
document.addEventListener('mousemove', tlHover);

function drawTailMap(fl, aps) {
    if (!tailMap) {
        tailMap = L.map('tailMap', { preferCanvas: true, zoomControl: false, attributionControl: false, worldCopyJump: true });
        L.tileLayer(OSM, { maxZoom: 10, className: 'darktiles' }).addTo(tailMap);
        tailLayer = L.layerGroup().addTo(tailMap);
        tailMap.setView([39, -97], 3);
    }
    tailMap.invalidateSize();
    tailLayer.clearLayers();
    const pts = [], visits = new Map();
    fl.forEach((f, i) => {
        const A = aps.get(f.o), B = aps.get(f.d);
        if (!A || !B || A.lat == null || B.lat == null) return;
        const rel = fl.length > 1 ? i / (fl.length - 1) : 1;   // older legs dim, newest bright
        const base = f.carrier === ICAO ? hexToRgb(FCOL.MINE) : f.carrier ? hexToRgb(FCOL.OTHER) : hexToRgb(FCOL.NONREV);
        const alphaFloor = f.carrier === ICAO ? 0.15 : f.carrier ? 0.2 : 0.25;
        const col = `rgba(${base.join(',')},${alphaFloor + (1 - alphaFloor) * rel})`;
        tailLayer.addLayer(L.polyline(gcPoints([A.lat, A.lon], [B.lat, B.lon], 500), { color: col, weight: 1 + 1.5 * rel })
            .bindTooltip(`${esc(f.cs)} ${esc(f.o)} → ${esc(f.d)}<br>${utc(bestT(f))}`, { sticky: true, className: 'tt' }));
        pts.push([A.lat, A.lon], [B.lat, B.lon]);
        visits.set(f.o, (visits.get(f.o) || 0) + 1);
        visits.set(f.d, (visits.get(f.d) || 0) + 1);
    });
    for (const [code, n] of visits) {
        const a = aps.get(code);
        tailLayer.addLayer(L.circleMarker([a.lat, a.lon], { radius: 2 + Math.min(8, Math.sqrt(n) * 1.5), color: '#39d2c0', weight: 1, fillOpacity: 0.5 })
            .bindTooltip(`<b>${esc(code)}</b> ${esc(a.city || a.name || '')} · ${n} visits`, { className: 'tt' }));
    }
    const last = fl.length ? aps.get(fl[fl.length - 1].d) : null;
    if (last && last.lat != null)
        tailLayer.addLayer(L.circleMarker([last.lat, last.lon], { radius: 6, color: '#ffffff', weight: 2, fill: false })
            .bindTooltip('Last arrival', { className: 'tt' }));
    if (pts.length) tailMap.fitBounds(pts, { padding: [20, 20], maxZoom: 7 });
}

$('dClose').addEventListener('click', closeTail);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && openTailKey) closeTail(); });

// ── INTEL ───────────────────────────────────────────────────────────────────────
function card(title, sub, body, wide) {
    return `<div class="card2 ${wide ? 'wide' : ''}"><h3>${title}</h3>${sub ? `<div class="sub">${sub}</div>` : ''}${body}</div>`;
}

function barChart(vals, labels, o = {}) {
    if (!vals.length) return '<div class="loading">No data</div>';
    const w = o.w || 430, h = o.h || 140, L0 = 34, R0 = 6, T0 = 8, B0 = 18;
    const max = Math.max(1, ...vals), n = vals.length, bw = (w - L0 - R0) / n;
    let s = `<svg viewBox="0 0 ${w} ${h}" width="100%" style="display:block">`;
    for (const frac of [0, 0.5, 1]) {
        const y = T0 + (h - T0 - B0) * (1 - frac);
        s += `<line x1="${L0}" y1="${y}" x2="${w - R0}" y2="${y}" stroke="#1a1a1a"/><text x="${L0 - 4}" y="${y + 3}" fill="#555" font-size="8" text-anchor="end">${n0(max * frac)}</text>`;
    }
    const every = Math.max(1, Math.ceil(n / (o.maxLabels || 14)));
    vals.forEach((v, i) => {
        const bh = (h - T0 - B0) * v / max, x = L0 + i * bw;
        s += `<rect x="${(x + 0.5).toFixed(1)}" y="${(T0 + (h - T0 - B0) - bh).toFixed(1)}" width="${Math.max(1, bw - 1).toFixed(1)}" height="${bh.toFixed(1)}" fill="${o.color || '#cccc44'}"><title>${esc(labels[i])}: ${n0(v)}</title></rect>`;
        if (i % every === 0) s += `<text x="${(x + bw / 2).toFixed(1)}" y="${h - 5}" fill="#666" font-size="8" text-anchor="middle">${esc(labels[i])}</text>`;
    });
    return s + '</svg>';
}

function hbars(items, color) {
    if (!items.length) return '<div class="loading">None in this window</div>';
    const max = Math.max(...items.map(x => x.v));
    return items.map(x => `<div class="hb"${x.apt ? ` data-apt="${esc(x.apt)}" title="Show on the network map"` : ''}><span class="hl">${esc(x.label)}</span>`
        + `<span class="hbar"><i style="width:${(100 * x.v / max).toFixed(1)}%;background:${color}"></i></span><span class="hv">${n0(x.v)}</span></div>`).join('');
}

function mini(headers, rows) {
    if (!rows.length) return '<div class="loading">None in this window</div>';
    return `<div class="scroll"><table class="mini"><thead><tr>${headers.map(h => `<th class="${h.num ? 'num' : ''}">${h.l}</th>`).join('')}</tr></thead><tbody>`
        + rows.map(r => `<tr${r.key ? ` data-key="${esc(r.key)}"` : ''}>${r.cells.map((c, i) => `<td class="${headers[i].num ? 'num' : ''} ${c.cls || ''}">${c.html ?? esc(c)}</td>`).join('')}</tr>`).join('')
        + '</tbody></table></div>';
}

function renderIntel() {
    const s = data.summary, it = data.intel;
    const out = [];
    const peak = data.daily.reduce((m, d) => d.n > (m ? m.n : -1) ? d : m, null);
    out.push(card('FLIGHTS PER DAY (UTC)', peak ? `peak ${n0(peak.n)} on ${peak.d} · ${n0(peak.tails)} tails flew that day` : '',
        barChart(data.daily.map(d => d.n), data.daily.map(d => d.d.slice(5)), { w: 900, h: 150, color: '#cccc44', maxLabels: 20 }), true));
    out.push(card('DEPARTURES BY HOUR (UTC)', 'Hub banks show up as spikes',
        barChart(data.hourly, [...Array(24).keys()].map(x => String(x).padStart(2, '0')), { color: '#39d2c0', maxLabels: 12 })));
    out.push(card('DEPARTURES BY WEEKDAY (UTC)', '',
        barChart(data.dow, ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'], { color: '#5588ff' })));
    const bases = data.airports.filter(a => a.stops > 0).sort((a, b) => b.stops - a.stops).slice(0, 15);
    out.push(card('OVERNIGHT / LONG-STOP BASES', 'Where tails sat 5 h or more — crew and maintenance bases stand out',
        hbars(bases.map(a => ({ label: `${a.code} ${a.city || a.name || ''}`, v: a.stops, apt: a.code })), '#ff8844')));
    out.push(card('BUSIEST AIRPORTS', 'Departures + arrivals',
        hbars(data.airports.slice(0, 15).map(a => ({ label: `${a.code} ${a.city || a.name || ''}`, v: a.dep + a.arr, apt: a.code })), '#39d2c0')));
    out.push(card('FLEET TYPES', 'Utilization by aircraft type',
        mini([{ l: 'TYPE' }, { l: 'TAILS', num: 1 }, { l: 'FLIGHTS', num: 1 }, { l: 'H/TAIL/DAY', num: 1 }, { l: 'LEGS/DAY', num: 1 }],
            data.types.map(t => ({ cells: [t.type, n0(t.tails), n0(t.flights), n2(t.hpd), n2(t.flightsPerDay)] })))));
    out.push(card('OPERATOR FIELD vs CALLSIGN', s.opMatchPct != null ? `${n1(s.opMatchPct)}% of flights file an operator that resolves to ${esc(ICAO)}` : 'No resolvable operator filed',
        mini([{ l: 'FILED OPERATOR' }, { l: 'FLIGHTS', num: 1 }, { l: 'RESOLVES TO' }, { l: '' }],
            data.ops.map(o => ({ cells: [o.op, n0(o.flights), o.resolved || '—',
                o.match ? { html: '<span class="good">✓</span>' }
                    : o.resolved ? { html: '<span class="warn">✗</span>' }
                    : { html: `<span class="dim" title="Not a designator or a name in the catalog — can't verify">?</span>` }] })))));
    const longest = data.routes.filter(r => r.nm != null).sort((a, b) => b.nm - a.nm).slice(0, 12);
    out.push(card('LONGEST ROUTES', '',
        mini([{ l: 'ROUTE' }, { l: 'NM', num: 1 }, { l: '/WK', num: 1 }, { l: 'AVG AIR', num: 1 }],
            longest.map(r => ({ cells: [`${r.a} ↔ ${r.b}`, n0(r.nm), n1(r.perWeek), hm(r.avgMin)] })))));
    if (it.newRoutes) {
        out.push(card('NEW ROUTES', 'Flown in the last 7 days, not earlier in the window',
            mini([{ l: 'ROUTE' }, { l: 'FLIGHTS (7D)', num: 1 }], it.newRoutes.map(r => ({ cells: [`${r.a} ↔ ${r.b}`, n0(r.recent)] })))));
        out.push(card('DROPPED ROUTES', 'Flown earlier in the window, not in the last 7 days',
            mini([{ l: 'ROUTE' }, { l: 'EARLIER FLIGHTS', num: 1 }], it.droppedRoutes.map(r => ({ cells: [`${r.a} ↔ ${r.b}`, n0(r.earlier)] })))));
    } else {
        out.push(card('NEW / DROPPED ROUTES', 'Needs a 30D or 90D window with at least 14 days of data', ''));
    }
    out.push(card('TAILS ALSO FLYING OTHER CALLSIGNS', 'Wet leases, brand swaps, or tails moving between carriers — click to open',
        mini([{ l: 'REG' }, { l: 'TYPE' }, { l: `${esc(ICAO)} FLTS`, num: 1 }, { l: 'OTHER PREFIXES' }],
            it.sharedTails.map(t => ({ key: t.key, cells: [t.reg || t.key, t.type, n0(t.flights), (t.other || []).join(' ')] })))));
    out.push(card('NON-REVENUE LEGS', `${n0(it.nonRevenue.count)} legs under a registration or non-airline callsign (ferry, test, positioning) — click to open`,
        mini([{ l: 'WHEN' }, { l: 'CALLSIGN' }, { l: 'ROUTE' }, { l: 'TAIL' }],
            it.nonRevenue.examples.map(x => ({ key: x.key, cells: [utc(x.t), { html: `<span class="cs-nonrev">${esc(x.cs)}</span>` }, `${x.o || '?'} → ${x.d || '?'}`, x.reg] })))));
    $('intel').innerHTML = out.join('');
}

$('intel').addEventListener('click', e => {
    const k = e.target.closest('[data-key]');
    if (k) { openTail(k.dataset.key); return; }
    const ap = e.target.closest('[data-apt]');
    if (ap) {
        tab = 'network';
        fType = null;   // bases are carrier-wide, so show the whole network around them
        $('netType').value = '';
        selApt = aptKey(ap.dataset.apt);
        saveUrl();
        renderTab();
        const a = aptByKey.get(selApt);
        if (a && a.lat != null) map.setView([a.lat, a.lon], 6);
    }
});

// ── Wiring ──────────────────────────────────────────────────────────────────────
document.querySelectorAll('.tabbar2 .tab').forEach(t => t.addEventListener('click', () => {
    tab = t.dataset.tab;
    saveUrl();
    renderTab();
}));
$('win').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    days = +b.dataset.d;
    saveUrl();
    load();
});

(function init() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (['network', 'fleet', 'intel'].includes(h.get('tab'))) tab = h.get('tab');
    fType = h.get('type') || null;
    openTailKey = h.get('tail');
    if (!/^[A-Z0-9]{2,4}$/.test(ICAO)) { notFound(); return; }
    $('title').textContent = ICAO;
    renderWindow();
    renderTab();
    saveUrl();
    load();
})();
