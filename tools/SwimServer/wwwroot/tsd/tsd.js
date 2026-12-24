/* Traffic Situation Display (/tfm/tsd, /tfm/tsd/{apt}; /tfm/sectors opens the NAS Monitor).

   Modeled on the FAA TFMS TSD the way the STARS and ERAM scopes are modeled on theirs: a black
   Lambert conformal scope, a beige menu bar, beige dialogs, and nothing drawn until asked for.
   vTSD (github.com/Virtual-Traffic-Situation-Display/vtsd, CC BY-NC-SA 4.0) was read as a
   reference for how the display behaves. No code, geometry or assets were taken from it: this
   repo is GPLv3 and the two licenses do not mix.

   Data: flights from the fused NAS stream (/nas/ws, identified en-route and terminal traffic),
   boundaries from us-atlas / world-atlas, ARTCCs and sectors from vNAS, map items from NASR,
   weather from IEM's MRMS WMS, FEA/FCAs and sector load from TFMS. */
'use strict';

(() => {
// A dialog lifted into its own desktop window (shared/ws-embed.js) is no longer in this document.
const $ = id => document.getElementById(id) || (window.WsDetach ? WsDetach.find(id) : null);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

// ── Mode ──────────────────────────────────────────────────────────────────────
const PATH = location.pathname.replace(/\/+$/, '');
const SECTORS_PAGE = /^\/tfm\/sectors$/i.test(PATH);
const APT = (/^\/tfm\/tsd\/([A-Za-z0-9]+)$/i.exec(PATH) || [])[1]?.toUpperCase() || '';
// /tfm/rmt/map is the RMT Map: the Route Management Tool's own map window (RMT 1.50 User's
// Guide, "The RMT Map"). It reuses this scope with no flights; routes arrive from the RMT window.
const RMT_MAP = /^\/tfm\/rmt\/map$/i.test(PATH);
const KEY = RMT_MAP ? 'rmtmap.' : APT ? 'tsd2apt.' : 'tsd2.';
if (RMT_MAP) document.title = 'RMT Map';
const Ovl = window.TsdOverlays;

// ── Settings ──────────────────────────────────────────────────────────────────
const DEFAULT_COLORS = {
    background: '#000000', boundary: '#7FFF00', artcc: '#D60000', sector: '#00CCFF',
    airport: '#0000FF', vor: '#FF9900', fix: '#FFFFFF', jet: '#FF0000', victor: '#800080',
    dataBlock: '#00CCFF', mapLabel: '#00CCFF', ring: '#888888', flight: '#FFFFFF',
    found: '#FFFF00', fca: '#4F94CD', fea: '#C0C0C0', grid: '#666666', sua: '#B03060',
};
const DEFAULTS = {
    view: null,                       // {lat, lon, k}
    colors: { ...DEFAULT_COLORS },
    fonts: { block: 10, label: 9 },
    // Map Overlays (RM ch. 5): airports/nav/fix/sua values are false, 'on' or 'browse'; sectors is
    // the ARTCCs whose sectors are drawn for each checked stratum in sec. overlays.js normalizes.
    ov: { states: true, countries: true, artcc: true, jet: false, victor: false, grid: false, oceanic: false,
          airports: false, nav: { H: false, L: false, T: false, O: false }, fix: { D: false, A: false, E: false },
          sectors: [], sec: { LOW: false, HIGH: false, SUPERHIGH: false },
          sua: { A: false, MOA: false, NSA: false, P: false, R: false, W: false },
          fca: false, fea: false },
    lbl: { artcc: false, airports: true, jet: false, victor: false, grid: true, oceanic: false, fca: true, fea: true,
           navH: true, navL: true, navT: true, navO: true, fixD: true, fixA: true, fixE: true,
           secLOW: false, secHIGH: false, secSUPERHIGH: false,
           suaA: false, suaMOA: false, suaP: false, suaR: false, suaW: false },
    flights: true,
    fd: { dataBlocks: false, orgDest: false, routeText: false, drawRoutes: false,
          leadLines: false, leadMin: 5, collectHist: false, histMin: 5, drawHist: false },
    alt: { on: false, lo: 0, hi: 600 },
    filters: [],                      // Select Flights rows
    items: [],                        // Show Map Item entries
    rings: [],                        // Range rings sets: {loc, lat, lon, n, sep, show, label, color}
    ringDef: { n: 5, sep: 20, show: true, label: true, color: null },   // RM 5-30: five rings, 20 NM
    // Select Weather (RM 5-121..5-130): NOWRAD stands in as MRMS; tcf is the forecast index shown
    // (-1 off, else 0/1/2 for the 4/6/8 hour TCF, which replaced the manual's 2/4/6 hour CCFP).
    wx: { on: false, layer: 'mrms_a2m', opacity: 0.6, nowrad: true, tcf: -1, tcfLegend: false, tcfBlocks: false },
    rr: { on: false, labels: true, fixes: true, colorFlights: true, hidden: [], colors: {} },
    alerts: { on: false, map: 18, bin: -1, artccs: [], fill: true, apts: true },
    aptStatus: false,
    schedSua: { on: false, hidden: [], type: '', artcc: '', lo: 0, hi: 600, ahead: 0, sched: '' },
    times: { on: false, x: null, y: null },   // Display > Show/Hide Times
};
function loadSettings() {
    const s = store.get(KEY + 'settings', {});
    const out = structuredClone(DEFAULTS);
    for (const k of Object.keys(out)) {
        if (s[k] === undefined) continue;
        out[k] = (out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]))
            ? { ...out[k], ...s[k] } : s[k];
    }
    out.rings = (out.rings || []).map(normRing);
    normOverlays(out);
    return out;
}
function normOverlays(o) {
    const n = window.TsdOverlays.normalize(o.ov, o.lbl);
    o.ov = n.ov; o.lbl = { ...DEFAULTS.lbl, ...n.lbl };
}
// A range rings set as the Select Range Ring dialog defines it (TSD-C RM 5-29..5-33). Sets
// saved before 2026-12-20 were {id, int, dist}: an interval and a total distance.
function normRing(r) {
    if (r.int != null) return { loc: r.id || '', lat: r.lat, lon: r.lon, n: Math.max(1, Math.floor(r.dist / r.int)), sep: r.int, show: true, label: true, color: null };
    return { loc: '', lat: null, lon: null, n: 5, sep: 20, show: true, label: true, color: null, ...r };
}
const S = loadSettings();
if (APT && store.get(KEY + 'apt', '') !== APT) {
    // An airport link opens on that field's arrivals, whatever this browser last had.
    S.filters = [{ show: true, color: '#00FF00', arr: APT, dep: '', db: true, showRoute: false, drawRoute: false, filter: true }];
    S.view = null;
    store.set(KEY + 'apt', APT);
}
let saveTimer = null;
function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => store.set(KEY + 'settings', S), 300);
}

// ── Projection: Lambert conformal conic, standard parallels 33 and 45 ─────────
const D2R = Math.PI / 180, R2D = 180 / Math.PI, NM_PER_UNIT = 3440.065;
const PHI1 = 33 * D2R, PHI2 = 45 * D2R, LAT0 = 39 * D2R, LON0 = -96 * D2R;
const N = Math.log(Math.cos(PHI1) / Math.cos(PHI2))
        / Math.log(Math.tan(Math.PI / 4 + PHI2 / 2) / Math.tan(Math.PI / 4 + PHI1 / 2));
const F = Math.cos(PHI1) * Math.pow(Math.tan(Math.PI / 4 + PHI1 / 2), N) / N;
const RHO0 = F / Math.pow(Math.tan(Math.PI / 4 + LAT0 / 2), N);
function proj(lat, lon) {
    const rho = F / Math.pow(Math.tan(Math.PI / 4 + lat * D2R / 2), N);
    let dl = lon * D2R - LON0;
    if (dl > Math.PI) dl -= 2 * Math.PI; else if (dl < -Math.PI) dl += 2 * Math.PI;
    const th = N * dl;
    return [rho * Math.sin(th), RHO0 - rho * Math.cos(th)];
}
function unproj(x, y) {
    const dy = RHO0 - y;
    const rho = Math.sign(N) * Math.hypot(x, dy);
    const th = Math.atan2(x, dy);
    const lat = 2 * Math.atan(Math.pow(F / rho, 1 / N)) - Math.PI / 2;
    return [lat * R2D, (LON0 + th / N) * R2D];
}

// ── Canvas and view ───────────────────────────────────────────────────────────
const cv = $('cv'), g = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;
let cx = 0, cy = 0, k = 1;           // projected center, pixels per projected unit
let prevView = null;
function resize() {
    const r = cv.getBoundingClientRect();
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
    dirty = true; viewChanged();
}
function fitConus() {
    const a = proj(24, -125), b = proj(49.5, -66), c = proj(49.5, -125), d = proj(24, -66);
    const xs = [a[0], b[0], c[0], d[0]], ys = [a[1], b[1], c[1], d[1]];
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    cx = (x0 + x1) / 2; cy = (y0 + y1) / 2;
    k = Math.min(W / (x1 - x0), H / (y1 - y0)) * 0.98;
}
const toScreen = (lat, lon) => { const [x, y] = proj(lat, lon); return [W / 2 + (x - cx) * k, H / 2 - (y - cy) * k]; };
const fromScreen = (sx, sy) => unproj(cx + (sx - W / 2) / k, cy - (sy - H / 2) / k);
const onScreen = (p, m = 40) => p[0] > -m && p[0] < W + m && p[1] > -m && p[1] < H + m;
const rangeNm = () => Math.min(W, H) / 2 / k * NM_PER_UNIT;
function remember() { prevView = { cx, cy, k }; }
function centerOn(lat, lon, nm) {
    remember();
    [cx, cy] = proj(lat, lon);
    if (nm) k = Math.min(W, H) / 2 / (nm / NM_PER_UNIT);
    viewChanged();
}
function zoomBy(f, sx = W / 2, sy = H / 2) {
    const [ux, uy] = [cx + (sx - W / 2) / k, cy - (sy - H / 2) / k];
    k = Math.max(20, Math.min(400000, k * f));
    cx = ux - (sx - W / 2) / k; cy = uy + (sy - H / 2) / k;
    viewChanged();
}
let viewTimer = null;
function viewChanged() {
    dirty = true;
    S.view = { lat: fromScreen(W / 2, H / 2)[0], lon: fromScreen(W / 2, H / 2)[1], k };
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => { save(); sendView(); refreshWx(); loadSectorsInView(); }, 300);
}
function viewBox() {
    // Sample the edges: in a conic projection the corners are not the extremes.
    let s = 90, n = -90, w = 180, e = -180;
    for (let i = 0; i <= 8; i++) for (const [px, py] of [[i * W / 8, 0], [i * W / 8, H], [0, i * H / 8], [W, i * H / 8]]) {
        const [la, lo] = fromScreen(px, py);
        s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo);
    }
    return { s: Math.max(-89, s), n: Math.min(89, n), w: Math.max(-180, w), e: Math.min(180, e) };
}

// ── Geometry layers (built once, in projected units) ──────────────────────────
const layers = { states: null, countries: null, artcc: null, artccLbl: [], jet: null, victor: null, sectors: new Map() };
function polyToPath(path, coords) {
    let first = true;
    for (const [lon, lat] of coords) {
        const [x, y] = proj(lat, lon);
        if (first) { path.moveTo(x, y); first = false; } else path.lineTo(x, y);
    }
}
function geomToPath(path, geom, close) {
    if (!geom) return;
    const ring = r => { polyToPath(path, r); if (close) path.closePath(); };
    if (geom.type === 'LineString') polyToPath(path, geom.coordinates);
    else if (geom.type === 'MultiLineString') geom.coordinates.forEach(r => polyToPath(path, r));
    else if (geom.type === 'Polygon') geom.coordinates.forEach(ring);
    else if (geom.type === 'MultiPolygon') geom.coordinates.forEach(p => p.forEach(ring));
}
const inNA = ([lon, lat]) => lon > -175 && lon < -45 && lat > 5 && lat < 80;
async function loadBase() {
    try {
        const [st, wo] = await Promise.all([
            fetch('https://cdn.jsdelivr.net/npm/us-atlas@3.0.1/states-10m.json').then(r => r.json()),
            fetch('https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json').then(r => r.json()),
        ]);
        const p1 = new Path2D();
        geomToPath(p1, window.topojson.mesh(st, st.objects.states, (a, b) => a !== b), false);
        layers.states = p1;
        const p2 = new Path2D();
        const m = window.topojson.mesh(wo, wo.objects.countries);
        for (const line of m.coordinates) if (line.some(inNA)) polyToPath(p2, line);
        layers.countries = p2;
    } catch (e) { console.warn('[TSD] base map', e); }
    dirty = true;
}
async function loadArtcc() {
    try {
        const gj = await fetch('/api/airspace/artcc-boundaries').then(r => r.json());
        const p = new Path2D();
        for (const f of gj.features || []) {
            geomToPath(p, f.geometry, true);
            const ring = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates[0][0];
            let la = 0, lo = 0; ring.forEach(c => { lo += c[0]; la += c[1]; });
            layers.artccLbl.push({ id: f.properties?.id || '', lat: la / ring.length, lon: lo / ring.length });
        }
        layers.artcc = p;
    } catch (e) { console.warn('[TSD] artcc', e); }
    dirty = true;
}
const lazy = {};
function once(key, fn) { return lazy[key] || (lazy[key] = fn().catch(e => { delete lazy[key]; throw e; })); }
const getAirports = () => once('apt', () => fetch('/api/nasr/airports').then(r => r.json()));
const getVors = () => once('vor', () => fetch('/api/nasr/navaids').then(r => r.json()));
const getAirways = type => once('awy' + type, () => fetch('/api/nasr/airways?type=' + type).then(r => r.json()));
async function loadAirways(which) {
    if (layers[which]) return;
    try {
        const list = await getAirways(which === 'jet' ? 'HI' : 'LO');
        const p = new Path2D(); const labels = [];
        for (const a of list) {
            let first = true;
            for (const [la, lo] of a.points) { const [x, y] = proj(la, lo); if (first) { p.moveTo(x, y); first = false; } else p.lineTo(x, y); }
            const mid = a.points[a.points.length >> 1]; labels.push({ id: a.id, lat: mid[0], lon: mid[1] });
        }
        layers[which] = p; layers[which + 'Lbl'] = labels;
    } catch (e) { console.warn('[TSD] airways', e); }
    dirty = true;
}
const STRATA = { LOW: [0, 23000], HIGH: [24000, 34000], SUPERHIGH: [35000, 60000] };
async function loadSectors(artcc, strata) {
    const key = artcc + ':' + strata;
    if (layers.sectors.has(key)) return;
    layers.sectors.set(key, null);
    try {
        const [lo, hi] = STRATA[strata] || STRATA.HIGH;
        const gj = await fetch(`/api/airspace/favs/${artcc}?lowFt=${lo}&highFt=${hi}`).then(r => r.json());
        const p = new Path2D(); const lbl = new Map();
        for (const f of gj.features || []) {
            if (f.properties?.exclude) continue;
            geomToPath(p, f.geometry, true);
            const sec = String(+f.properties.sector || f.properties.sector);
            const ring = f.geometry.coordinates?.[0] || [];
            if (!lbl.has(sec) && ring.length) {
                let la = 0, lo2 = 0; ring.forEach(c => { lo2 += c[0]; la += c[1]; });
                lbl.set(sec, { id: sec.padStart(2, '0'), lat: la / ring.length, lon: lo2 / ring.length });
            }
        }
        layers.sectors.set(key, { path: p, labels: [...lbl.values()] });
    } catch (e) { console.warn('[TSD] sectors', e); }
    dirty = true;
}
function loadSectorsInView() {
    for (const st of Ovl.SEC) if (S.ov.sec[st]) { if (!S.ov.sectors.length) S.ov.sectors = artccsInView(); for (const a of S.ov.sectors) loadSectors(a, st); }
}

// FEA/FCA outlines
let fcas = [];
async function loadFca() {
    if (!S.ov.fca && !S.ov.fea) return;
    try { const r = await fetch('/api/tfms/fca').then(r => r.json()); fcas = r.areas || []; dirty = true; }
    catch (e) { console.warn('[TSD] fca', e); }
}
SwimLive.every(loadFca, 60000);

// ── Monitor/Alert on the map ──────────────────────────────────────────────────
// The rule and the worst-first list are ported from vatflow's alertLevel / alertList
// (shared/command-center.js, github.com/djbrombizzle/vatflow, by Matt, used with the author's
// permission): a sector is RED when its active (airborne) flights alone exceed the MAP and
// YELLOW when active plus proposed do, per 15-minute bin. Per the TSD-C Reference Manual 9.6 the
// counts compared are the PEAK one-minute counts (the most in the sector at any instant), and
// an interval once alerted stays alerted until its peak is at or below MAP Off; the NAS
// Monitor's alertState holds that memory for both. The counts are TFMS's own predicted sector
// crossings (/api/tfms/sector-load), not a trajectory model of ours. MAP values are local
// adaptation and not in SWIM: a sector's MAP On/Off is what is set for it (or its center) in the
// NAS Monitor, else the default in Select Alerts.
const ALERT_RGB = { red: '#FF0000', yellow: '#FFFF00' };
const ALERT_RANK = { red: 2, yellow: 1, green: 0 };
const zt = ms => new Date(ms).toISOString().slice(11, 16).replace(':', '');
function alertLevel(active, proposed, map) {
    if (active > map) return 'red';
    if (active + proposed > map) return 'yellow';
    return 'green';
}
const sectorNum = name => { const m = /^Z[A-Z]{2}(\d{1,3})$/.exec(name || ''); return m ? +m[1] : null; };
let alertLoad = null, alertRows = [], alertErr = '';
function alertLevels(name, artcc) {
    const lv = window.TsdMonitor?.levels?.(name, artcc);
    return lv?.on != null ? lv : { on: S.alerts.map, off: S.alerts.map };
}
// gr / gy: an alert turned green in the NAS Monitor (Turn Green): resolved, so not drawn.
const ALERT_WORD = { r: 'red', y: 'yellow', g: 'green', gr: 'green', gy: 'green' };
function computeAlerts() {
    const out = [];
    for (const r of alertLoad?.rows || []) {
        if (S.alerts.artccs.length && !S.alerts.artccs.includes(r.artcc)) continue;
        const lv = alertLevels(r.name, r.artcc), map = lv.on;
        const from = Date.parse(alertLoad.from), bin = (alertLoad.bin || 15) * 60000;
        const pk = r.peak || r.n, pa = r.peakAir || r.air || [];
        const bins = pk.map((n, i) => {
            const a = pa[i] || 0, p = Math.max(0, n - a);
            const st = window.TsdMonitor?.alertState;
            return { active: a, proposed: p,
                level: st ? ALERT_WORD[st(r.name, from + i * bin, n, a, lv)] : alertLevel(a, p, map) };
        });
        const level = bins.reduce((w, b) => (ALERT_RANK[b.level] > ALERT_RANK[w] ? b.level : w), 'green');
        if (level === 'green') continue;
        out.push({ name: r.name, artcc: r.artcc, map, bins, level,
            first: bins.findIndex(b => b.level !== 'green'),
            peak: Math.max(...bins.map(b => b.active + b.proposed)) });
    }
    alertRows = out.sort((a, b) => ALERT_RANK[b.level] - ALERT_RANK[a.level] || a.first - b.first || b.peak - a.peak);
    for (const a of new Set(alertRows.map(r => r.artcc))) loadAlertPolys(a);
}
// Airports (manual, "Show Alerts"): arrivals and departures alert independently, each on the
// count projected in the interval; the circle takes the worse of the two. Only airports with a
// MAP can alert: one set in the NAS Monitor, else the published AAR/ADR per quarter hour. The
// sector default MAP is not applied to airports, since it is a sector-sized number.
let aptLoad = null, aptAlertRows = [];
function computeAptAlerts() {
    const out = [];
    const mon = window.TsdMonitor;
    if (!aptLoad || !mon?.aptLevels) { aptAlertRows = out; return; }
    const from = Date.parse(aptLoad.from), bin = (aptLoad.bin || 15) * 60000;
    for (const r of aptLoad.rows || []) {
        const sides = {};
        for (const side of ['A', 'D']) {
            const lv = mon.aptLevels(r.apt, side, r);
            const tot = side === 'A' ? r.arr : r.dep, act = side === 'A' ? r.arrAct : r.depAct;
            sides[side] = { map: lv.on, bins: tot.map((n, i) => ({ active: act[i], proposed: n - act[i],
                level: lv.on == null ? 'green' : ALERT_WORD[mon.alertState(`APT:${r.apt}:${side}`, from + i * bin, n, act[i], lv)] })) };
        }
        const bins = sides.A.bins.map((b, i) => {
            const d = sides.D.bins[i];
            return ALERT_RANK[d.level] > ALERT_RANK[b.level] ? d.level : b.level;
        });
        const level = bins.reduce((w, l) => (ALERT_RANK[l] > ALERT_RANK[w] ? l : w), 'green');
        if (level === 'green') continue;
        out.push({ apt: r.apt, lat: r.lat, lon: r.lon, sides, bins, level, first: bins.findIndex(l => l !== 'green') });
    }
    aptAlertRows = out.sort((a, b) => ALERT_RANK[b.level] - ALERT_RANK[a.level] || a.first - b.first || a.apt.localeCompare(b.apt));
}
async function loadAlerts() {
    if (!S.alerts.on && !wins.has('exalert')) return;
    try {
        const r = await fetch('/api/tfms/sector-load?level=sector&hours=2');
        if (!r.ok) throw new Error('HTTP ' + r.status);
        alertLoad = await r.json(); alertErr = ''; alertsAt = Date.now();
        computeAlerts();
    } catch (e) { alertErr = 'Sector load unavailable (' + e.message + ').'; }
    if (S.alerts.apts !== false) {
        try {
            const extra = window.TsdMonitor?.airports?.() || [];
            const r = await fetch('/api/tfms/airport-load?hours=2&apts=' + encodeURIComponent(['*', ...extra].join(',')));
            if (!r.ok) throw new Error('HTTP ' + r.status);
            aptLoad = await r.json();
        } catch (e) { aptLoad = null; alertErr += ' Airport load unavailable (' + e.message + ').'; }
    } else aptLoad = null;
    computeAptAlerts();
    dirty = true;
    wins.get('exalert')?.render?.();
}
SwimLive.every(loadAlerts, 60000);
// Every slab of every sector, one path per sector number, so an alert fills the sector's whole
// lateral footprint whatever stratum the Overlays dialog shows.
const alertPolys = new Map();   // artcc -> Map(sector number -> {path, lat, lon}) | null while loading
async function loadAlertPolys(artcc) {
    if (alertPolys.has(artcc)) return;
    alertPolys.set(artcc, null);
    try {
        const gj = await fetch('/api/airspace/favs/' + artcc).then(r => r.json());
        const m = new Map();
        for (const f of gj.features || []) {
            if (f.properties?.exclude || f.properties?.sentinel) continue;
            const sec = +f.properties?.sector;
            if (!Number.isFinite(sec)) continue;
            let e = m.get(sec);
            if (!e) m.set(sec, e = { path: new Path2D(), la: 0, lo: 0, n: 0 });
            geomToPath(e.path, f.geometry, true);
            for (const c of f.geometry?.coordinates?.[0] || []) { e.lo += c[0]; e.la += c[1]; e.n++; }
        }
        for (const e of m.values()) { e.lat = e.n ? e.la / e.n : null; e.lon = e.n ? e.lo / e.n : null; }
        alertPolys.set(artcc, m);
    } catch (e) { console.warn('[TSD] alert sectors', e); alertPolys.delete(artcc); }
    dirty = true;
}
const alertPoly = r => { const n = sectorNum(r.name), m = alertPolys.get(r.artcc); return n != null && m ? m.get(n) : null; };
function alertAt(r) { return S.alerts.bin < 0 ? r.level : (r.bins[S.alerts.bin]?.level || 'green'); }
function fillLayer(path, color, alpha) {
    g.save();
    g.setTransform(DPR * k, 0, 0, -DPR * k, DPR * (W / 2 - cx * k), DPR * (H / 2 + cy * k));
    g.globalAlpha = alpha; g.fillStyle = color; g.fill(path);
    g.restore();
}
function drawAlerts() {
    if (!S.alerts.on) return;
    // Airports: a filled circle (the manual's airport alert icon; sectors are filled areas).
    for (const a of aptAlertRows) {
        const lv = S.alerts.bin < 0 ? a.level : (a.bins[S.alerts.bin] || 'green');
        if (lv === 'green' || a.lat == null) continue;
        const p = toScreen(a.lat, a.lon); if (!onScreen(p, 0)) continue;
        g.beginPath(); g.arc(p[0], p[1], 6, 0, 2 * Math.PI);
        g.fillStyle = ALERT_RGB[lv]; g.fill(); g.strokeStyle = '#000'; g.lineWidth = 1; g.stroke();
        label(a.apt, p[0] + 8, p[1], ALERT_RGB[lv], S.fonts.label);
    }
    for (const r of alertRows) {
        const lv = alertAt(r); if (lv === 'green') continue;
        const e = alertPoly(r); if (!e) continue;
        if (S.alerts.fill) fillLayer(e.path, ALERT_RGB[lv], 0.2);
        strokeLayer(e.path, ALERT_RGB[lv], 2);
        if (k > 700 && e.lat != null) {
            const p = toScreen(e.lat, e.lon);
            if (onScreen(p, 0)) label(r.name, p[0], p[1], ALERT_RGB[lv], S.fonts.label, 'center');
        }
    }
}

// ── Airport status (fly.faa.gov colors) ───────────────────────────────────────
// Colors and legend from vatflow's airportStatus (see AirportStatus.cs); the inputs are
// TBFM holding, EDCTs to the field and TFMS ground stops, computed by /api/tfm/airport-status.
const STATUS_RGB = { green: '#00C000', yellow: '#FFFF00', red: '#FF0000', orange: '#FF9900', blue: '#3399FF' };
const STATUS_RANK = { blue: 4, red: 3, orange: 2, yellow: 1, green: 0 };
let aptStatus = null, aptStatusErr = '';
async function loadAptStatus() {
    if (!S.aptStatus && !wins.has('aptstat')) return;
    try {
        const r = await fetch('/api/tfm/airport-status');
        if (!r.ok) throw new Error('HTTP ' + r.status);
        aptStatus = await r.json(); aptStatusErr = '';
    } catch (e) { aptStatusErr = 'Airport status unavailable (' + e.message + ').'; }
    dirty = true;
    wins.get('aptstat')?.render?.();
}
SwimLive.every(loadAptStatus, 60000);
function drawAptStatus() {
    if (!S.aptStatus || !aptStatus) return;
    for (const a of aptStatus.airports || []) {
        if (a.lat == null) continue;
        const p = toScreen(a.lat, a.lon); if (!onScreen(p, 0)) continue;
        const c = STATUS_RGB[a.color] || STATUS_RGB.green;
        g.beginPath(); g.arc(p[0], p[1], 4.5, 0, 2 * Math.PI);
        g.fillStyle = c; g.fill(); g.strokeStyle = '#000'; g.lineWidth = 1; g.stroke();
        if (a.color !== 'green' || k > 1500) label(a.apt, p[0] + 7, p[1], c, S.fonts.label);
    }
}

// ── Preset views (the CCSD's saved regions; list after vatflow's VIEWS) ──────
const VIEWS = [
    ['CONUS', null], ['Northeast', [40.6, -75.2, 520]], ['Southeast', [31.5, -84, 1000]],
    ['Midwest', [41.5, -88, 900]], ['West', [38, -117, 1200]], ['Alaska', [61, -152, 1500]],
    ['Hawaii', [20.8, -157.5, 450]], ['Caribbean', [21, -78, 1800]],
];
function goView(v) {
    if (!v) { remember(); fitConus(); viewChanged(); return; }
    const [lat, lon, widthNm] = v;
    // The width is across the screen; centerOn takes the half-range of the short side.
    centerOn(lat, lon, widthNm / 2 * Math.min(W, H) / W);
}

// ── Map items and range rings ─────────────────────────────────────────────────
const AWY_RE = /^[JQVT]\d{1,4}$/i;
async function resolveIdent(id) {
    id = id.toUpperCase();
    if (AWY_RE.test(id)) {
        const list = await getAirways(/^[JQ]/.test(id) ? 'HI' : 'LO').catch(() => []);
        const a = list.find(x => x.id.toUpperCase() === id);
        return a ? { id, type: 'Airway', points: a.points } : null;
    }
    const r = await fetch('/api/nasr/find/' + encodeURIComponent(id)).then(r => r.ok ? r.json() : null).catch(() => null);
    if (!r || r.lat == null) return null;
    let type = 'Fix';
    const [apts, vors] = await Promise.all([getAirports().catch(() => []), getVors().catch(() => [])]);
    const bare = id.length === 4 && id[0] === 'K' ? id.slice(1) : id;
    if (apts.some(a => a.lid === bare || a.icao === id)) type = 'Airport';
    else if (vors.some(v => v.id === id)) type = 'VOR';
    else if (/^K[A-Z0-9]{3}$/.test(id) || /^[A-Z]\d[A-Z0-9]$/.test(id)) type = 'Airport';
    return { id, type, lat: r.lat, lon: r.lon };
}

// Position only, for centering and ring centers: skips the airport and navaid lists that
// resolveIdent downloads to name the type, which makes a first lookup take seconds.
async function locate(id) {
    const r = await fetch('/api/nasr/find/' + encodeURIComponent(id.toUpperCase())).then(r => r.ok ? r.json() : null).catch(() => null);
    return r && r.lat != null ? r : null;
}

// ── Flights ───────────────────────────────────────────────────────────────────
const CLASS_NAMES = ['EnRoute', 'Terminal', 'Surface', 'Vehicle', 'Untagged', 'Primary'];
const flights = new Map();   // entity id -> flight
const perFlight = new Map(); // callsign -> {db, orgDest, route, drawRoute, color, hidden}
let shownN = 0, totalN = 0, truncated = false;
const normApt = s => { s = (s || '').toUpperCase(); return s.length === 4 && s[0] === 'K' ? s.slice(1) : s; };
function pf(cs) { let p = perFlight.get(cs); if (!p) perFlight.set(cs, p = {}); return p; }

// On the ground or flying, decided with a hold so one noisy sample cannot flip it.
//
// The TSD shows airborne traffic only, and the first version decided that per sample: under
// 40 kt hidden, else shown, and the stream was asked for EnRoute + Terminal only, so the server
// deleted a target the moment ASDE-X called it Surface and re-added it when it didn't. Every
// input to that test is noisy around the field: STARS ground speed on a slow target near the
// surface swings across 40 kt from one return to the next, ASDE-X's speed on a high-speed exit
// does the same (which flips Surface <-> Terminal on the server), and a source with no speed
// arrives as 0. Each crossing was a delete and an add, so landing, taxiing and departing traffic
// blinked in and out on the airport view.
//
// Now the stream includes Surface and the decision is made here: a flight is on the ground when
// it is Surface or slower than GND_KTS, and the state only changes after the new answer has held
// for GND_HOLD_MS. First sight takes the answer as it is, so nothing waits to appear on load.
const GND_KTS = 40, GND_HOLD_MS = 10000;
function groundStep(f, now) {
    const g = f.cls === 'Surface' || (f.gs != null && f.gs < GND_KTS);
    if (f.gnd === undefined) { f.gnd = g; f.gndSince = null; return; }
    if (g === f.gnd) { f.gndSince = null; return; }
    if (f.gndSince == null) f.gndSince = now;
    if (now - f.gndSince >= GND_HOLD_MS) { f.gnd = g; f.gndSince = null; }
}

function applyMsg(m) {
    if (m.type === 'snapshot') flights.clear();
    const now = Date.now();
    for (const r of m.add || []) {
        const [id, lat, lon, alt, trk, gs, cls, cs, type, org, dst] = r;
        if (!cs) continue;
        const prev = flights.get(id);
        const f = { id, lat, lon, alt, trk, gs, cls: CLASS_NAMES[cls], cs, type: type || '', org: org || '', dst: dst || '',
            hist: prev ? prev.hist : [], histT: prev ? prev.histT : 0, t: now,
            gnd: prev ? prev.gnd : undefined, gndSince: prev ? prev.gndSince : null };
        groundStep(f, now);
        flights.set(id, f);
    }
    for (const r of m.upd || []) {
        const [id, lat, lon, alt, trk, gs, cls] = r;
        const f = flights.get(id); if (!f) continue;
        Object.assign(f, { lat, lon, alt, trk, gs, t: now });
        if (cls != null) f.cls = CLASS_NAMES[cls];
        groundStep(f, now);
    }
    for (const id of m.del || []) flights.delete(id);
    if (S.fd.collectHist || [...perFlight.values()].some(p => p.hist)) {
        const iv = S.fd.histMin * 60000;
        for (const f of flights.values()) if ((S.fd.collectHist || perFlight.get(f.cs)?.hist) && now - f.histT >= iv) {
            f.hist.push([f.lat, f.lon]); if (f.hist.length > 60) f.hist.shift(); f.histT = now;
        }
    }
    shownN = m.shown ?? shownN; totalN = m.total ?? totalN; truncated = !!m.truncated;
    dirty = true;
}

const normList = l => (l || '').toUpperCase().split(/[\s,]+/).filter(Boolean).map(normApt).sort().join(' ');
function matchesList(val, list) {
    const toks = (list || '').toUpperCase().split(/[\s,]+/).filter(Boolean);
    if (!toks.length) return true;
    const v = normApt(val);
    const raw = (val || '').toUpperCase();
    // A prefix is matched against the code as sent too, or K* (every US airport) could never match.
    return toks.some(t => normApt(t) === v || (t.endsWith('*') && (raw.startsWith(t.slice(0, -1)) || v.startsWith(normApt(t.slice(0, -1))))));
}
function rowHit(f, r) {
    if (!r.arr && !r.dep) return false;
    // Both fields filled means "from Dep to Arr", as on the TSD. The same airport in both
    // would then mean a flight to itself, which never exists, so read it as "in or out of".
    const both = r.arr && r.dep && normList(r.arr) === normList(r.dep);
    return both ? (matchesList(f.dst, r.arr) || matchesList(f.org, r.dep))
                : (matchesList(f.dst, r.arr) && matchesList(f.org, r.dep));
}
// What a flight looks like: the first matching Select Flights row decides its color and
// options; any row marked Filter turns the rows into a whitelist.
function classify(f) {
    const rows = S.filters.filter(r => r.show);
    const anyFilter = rows.some(r => r.filter);
    let row = null;
    for (const r of rows) if (rowHit(f, r)) { row = r; break; }
    if (anyFilter && !(row && row.filter)) return null;
    return row;
}
// Show Examined Flights in the NAS Monitor: the flights of the examined element are drawn even
// with Show Flights off or a Select Flights filter hiding them (RM "Show/Hide Examined Flights":
// hiding them does not turn off other flights).
let examined = null;
function visibleFlights() {
    const out = [];
    if (!S.flights && !examined) return out;
    for (const f of flights.values()) {
        const ex = !!examined?.has(f.cs);
        if (!S.flights && !ex) continue;
        const p = perFlight.get(f.cs);
        if (p?.hidden) continue;
        // The TSD shows airborne traffic; landed arrivals otherwise pile up as a knot of blocks on
        // the field. Ground or not is held state (groundStep), never the raw sample, or ground
        // traffic blinks as its speed crosses the threshold.
        if (f.gnd) continue;
        if (S.alt.on && (f.alt == null || f.alt < S.alt.lo * 100 || f.alt > S.alt.hi * 100)) continue;
        const row = classify(f);
        if (row === null && !ex && S.filters.some(r => r.show && r.filter)) continue;
        f.row = row;
        out.push(f);
    }
    return out;
}

let foundCs = null;
function flightColor(f) {
    if (foundCs === f.cs) return S.colors.found;
    const p = perFlight.get(f.cs);
    if (p?.color) return p.color;
    const rc = rrFlights.get(f.cs); if (rc) return rc;
    return f.row?.color || S.colors.flight;
}

// Routes and flight details, fetched per callsign on demand.
const trackCache = new Map();  // cs -> {t, data}
async function getTrack(cs) {
    const c = trackCache.get(cs);
    if (c && Date.now() - c.t < 120000) return c.data;
    const data = await fetch('/api/track/' + encodeURIComponent(cs)).then(r => r.ok ? r.json() : null).catch(() => null);
    trackCache.set(cs, { t: Date.now(), data });
    return data;
}
const routeCache = new Map();  // cs -> {t, pts|null, text}
const routeWant = new Set();
async function fetchRoute(cs) {
    if (routeCache.has(cs)) return;
    routeCache.set(cs, { t: Date.now(), pts: null, text: '' });
    const d = await getTrack(cs);
    const sf = d?.sfdps?.[0];
    const text = sf?.route || d?.tfms?.route || '';
    let pts = null;
    if (sf?.gufi) {
        const r = await fetch('/api/route/' + encodeURIComponent(sf.gufi)).then(r => r.ok ? r.json() : null).catch(() => null);
        pts = r?.waypoints || null;
    }
    routeCache.set(cs, { t: Date.now(), pts, text });
    dirty = true;
}
let routeBusy = 0;
function pumpRoutes() {
    for (const cs of routeWant) {
        if (routeBusy >= 4) break;
        routeWant.delete(cs);
        if (routeCache.has(cs)) continue;
        routeBusy++;
        fetchRoute(cs).finally(() => { routeBusy--; });
    }
}
setInterval(() => {
    const now = Date.now();
    for (const [cs, r] of routeCache) if (now - r.t > 300000) routeCache.delete(cs);
    pumpRoutes();
}, 1000);
const ROUTE_ALL_CAP = 60;

// ── Weather (MRMS) ────────────────────────────────────────────────────────────
let wxImg = null, wxBox = null, wxTimer = null, wxReq = 0, wxAt = 0, alertsAt = 0;
function refreshWx() {
    clearTimeout(wxTimer);
    if (!S.wx.on || S.wx.nowrad === false || SECTORS_PAGE) { wxImg = null; dirty = true; return; }
    wxTimer = setTimeout(() => {
        const b = viewBox(); const id = ++wxReq;
        const w = Math.min(1600, Math.round(W)), h = Math.min(1200, Math.round(H));
        const url = 'https://mesonet.agron.iastate.edu/cgi-bin/wms/us/mrms.cgi?service=WMS&version=1.1.1&request=GetMap'
            + `&layers=${S.wx.layer}&styles=&srs=EPSG:4326&bbox=${b.w},${b.s},${b.e},${b.n}`
            + `&width=${w}&height=${h}&format=image/png&transparent=true&_=${Math.floor(Date.now() / 120000)}`;
        const img = new Image(); img.crossOrigin = 'anonymous';
        img.onload = () => {
            if (id !== wxReq) return;
            wxImg = precipOnly(img); wxBox = b; wxAt = Math.floor(Date.now() / 120000) * 120000; dirty = true;
            if (!wxImg) console.warn('[TSD] MRMS image could not be read; weather not drawn');
        };
        img.src = url;
    }, 500);
}
SwimLive.every(() => { if (S.wx.on) refreshWx(); }, 120000);

// ── TCF convective forecast (window.TsdTcf, tcf.js) ──────────────────────────────────
// The CCFP display of RM 5-124..5-130, fed by its successor, the TFM Convective Forecast.
const Tcf = window.TsdTcf;
let tcf = null, tcfBusy = false;
const tcfHidden = new Set();       // areas whose data block was toggled off (right-click)
const tcfMoved = new Map();        // area key -> [dx, dy] screen offset of a dragged data block
let tcfBoxes = [];                 // data blocks drawn last frame, for hit testing
const tcfOn = () => S.wx.on && S.wx.tcf >= 0 && !SECTORS_PAGE;
const tcfKey = a => a.valid + '|' + a.ring[0].join(',');
async function loadTcf() {
    if (!tcfOn() || tcfBusy) return;
    tcfBusy = true;
    try {
        const r = await fetch('/api/wx/tcf');
        if (r.ok) { tcf = await r.json(); dirty = true; }
    } catch { /* keep the last product; the Times box shows it aging */ }
    tcfBusy = false;
}
SwimLive.every(loadTcf, 300000);
const stipples2 = new Map();
function stippleAt(col, step) {
    const key = col + step;
    if (!stipples2.has(key)) {
        const c = document.createElement('canvas'); c.width = c.height = step;
        const x = c.getContext('2d'); x.fillStyle = col; x.fillRect(0, 0, 1.2, 1.2);
        stipples2.set(key, g.createPattern(c, 'repeat'));
    }
    return stipples2.get(key);
}
function tcfAreas() { return tcf ? Tcf.areasFor(tcf, S.wx.tcf) : []; }
function drawTcf() {
    tcfBoxes = [];
    if (!tcfOn()) return;
    for (const a of tcfAreas()) {
        const col = Tcf.color(a.confidence), step = Tcf.fillStep(a.coverage);
        g.beginPath();
        a.ring.forEach(([lo, la], i) => { const p = toScreen(la, lo); if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); });
        g.closePath();
        g.fillStyle = step ? stippleAt(col, step) : col;
        g.globalAlpha = step ? 1 : 0.55; g.fill(); g.globalAlpha = 1;
        g.strokeStyle = col; g.lineWidth = 1.5; g.stroke();
    }
    if (!S.wx.tcfBlocks) return;
    // RM 5-127: a data block per area with its echo tops, and a leader line to the polygon
    // unless the block sits inside it. The TCF carries no growth rate, so no arrow follows.
    g.font = `${S.fonts.block}px "Courier New", monospace`; g.textBaseline = 'middle'; g.textAlign = 'left';
    for (const a of tcfAreas()) {
        const key = tcfKey(a);
        const text = Tcf.topsText(a.tops);
        if (!text || tcfHidden.has(key)) continue;
        const [lo, la] = a.label || a.ring[0];
        const base = toScreen(la, lo), off = tcfMoved.get(key) || [0, 0];
        const w = g.measureText(text).width + 6, h = S.fonts.block + 4;
        const x = base[0] + off[0] - w / 2, y = base[1] + off[1] - h / 2;
        const [bla, blo] = fromScreen(x + w / 2, y + h / 2);
        if (!Tcf.inside(a.ring, blo, bla)) {
            let best = null, bd = Infinity;
            for (const [plo, pla] of a.ring) { const q = toScreen(pla, plo); const d = (q[0] - x - w / 2) ** 2 + (q[1] - y - h / 2) ** 2; if (d < bd) { bd = d; best = q; } }
            g.beginPath(); g.moveTo(x + w / 2, y + h); g.lineTo(best[0], best[1]); g.strokeStyle = '#FFFFFF'; g.lineWidth = 1; g.stroke();
        }
        g.fillStyle = '#FFFFFF'; g.fillRect(x, y, w, h);
        g.strokeStyle = '#000000'; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        g.fillStyle = '#000000'; g.fillText(text, x + 3, y + h / 2);
        tcfBoxes.push({ key, x, y, w, h });
    }
}
function tcfAreaAt(sx, sy) {
    if (!tcfOn()) return null;
    const [la, lo] = fromScreen(sx, sy);
    return tcfAreas().find(a => Tcf.inside(a.ring, lo, la)) || null;
}
function tcfBoxAt(sx, sy) { return tcfBoxes.find(b => sx >= b.x && sx <= b.x + b.w && sy >= b.y && sy <= b.y + b.h) || null; }
// RM 5-130: the legend's colors and codes for coverage and confidence.
function openTcfLegend() {
    const w = win('tcfLegend', 'TCF Legend', x => {
        const sw = (col, step) => `<span class="tcf-sw" style="background:${step ? `radial-gradient(${col} 0.8px, transparent 1px) 0 0/${step}px ${step}px` : col};background-color:${step ? '#000' : col};border-color:${col}"></span>`;
        x.body.innerHTML = `<table class="grid tcf-legend">
            <tr><th colspan="2">Coverage</th></tr>
            <tr><td class="l">High</td><td>${sw(Tcf.SLATE_BLUE, 0)}</td></tr>
            <tr><td class="l">Medium</td><td>${sw(Tcf.SLATE_BLUE, 3)}</td></tr>
            <tr><td class="l">Sparse</td><td>${sw(Tcf.SLATE_BLUE, 6)}</td></tr>
            <tr><th colspan="2">Confidence</th></tr>
            <tr><td class="l">High</td><td>${sw(Tcf.SLATE_BLUE, 0)}</td></tr>
            <tr><td class="l">Low</td><td>${sw(Tcf.GRAY, 0)}</td></tr>
            <tr><th colspan="2">Tops (data block)</th></tr>
            <tr><td class="l" colspan="2">290, 340, 390: maximum tops, hundreds of feet<br>400: 40,000 ft and above</td></tr></table>`;
        foot(x, [['Close', () => { S.wx.tcfLegend = false; save(); x.close(); }]]);
    });
    return w;
}
function syncTcfLegend() {
    const want = tcfOn() && S.wx.tcfLegend;
    if (want && !wins.has('tcfLegend')) openTcfLegend();
    else if (!want && wins.has('tcfLegend')) wins.get('tcfLegend').close();
}
// IEM paints "no coverage" gray and "no precipitation" black, both opaque, which would cover the
// map with a gray quilt. Precipitation is always a saturated color, so keep only those pixels.
function precipOnly(img) {
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    try {
        const d = x.getImageData(0, 0, c.width, c.height), a = d.data;
        for (let i = 0; i < a.length; i += 4) {
            const mx = Math.max(a[i], a[i + 1], a[i + 2]), mn = Math.min(a[i], a[i + 1], a[i + 2]);
            if (mx - mn < 40) a[i + 3] = 0;
        }
        x.putImageData(d, 0, 0);
    } catch { return null; }   // unreadable (no CORS): drawn as served it is the gray quilt, so draw nothing
    return c;
}
// The WMS image is equirectangular; the scope is conic. Drawing it as one rectangle bends the
// weather away from the boundaries at the edges of a wide view, so it is drawn as a grid of
// cells, each mapped by its own affine transform.
let wxLayer = null;
function drawWx() {
    if (!wxImg || !wxBox) return;
    // Cells overlap by a fraction of a pixel to hide gaps, so they are assembled at full opacity
    // on their own canvas and blended once; blending each cell would darken every seam.
    const cw = Math.round(W * DPR), ch = Math.round(H * DPR);
    if (!wxLayer || wxLayer.width !== cw || wxLayer.height !== ch) { wxLayer = document.createElement('canvas'); wxLayer.width = cw; wxLayer.height = ch; }
    const x = wxLayer.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, cw, ch);
    const b = wxBox, iw = wxImg.width, ih = wxImg.height, NX = 24, NY = 16;
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
        const lo0 = b.w + (b.e - b.w) * i / NX, lo1 = b.w + (b.e - b.w) * (i + 1) / NX;
        const la0 = b.n - (b.n - b.s) * j / NY, la1 = b.n - (b.n - b.s) * (j + 1) / NY;
        const p00 = toScreen(la0, lo0), p10 = toScreen(la0, lo1), p01 = toScreen(la1, lo0);
        const sx = iw * i / NX, sy = ih * j / NY, sw = iw / NX, sh = ih / NY;
        x.setTransform(DPR * (p10[0] - p00[0]) / sw, DPR * (p10[1] - p00[1]) / sw,
            DPR * (p01[0] - p00[0]) / sh, DPR * (p01[1] - p00[1]) / sh, DPR * p00[0], DPR * p00[1]);
        x.drawImage(wxImg, sx, sy, sw + 0.6, sh + 0.6, 0, 0, sw + 0.6, sh + 0.6);
    }
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = S.wx.opacity; g.drawImage(wxLayer, 0, 0); g.restore();
}

// ── Drawing ───────────────────────────────────────────────────────────────────
let dirty = true, hover = null, mouse = [0, 0];
function strokeLayer(path, color, width, dash) {
    if (!path) return;
    g.save();
    g.setTransform(DPR * k, 0, 0, -DPR * k, DPR * (W / 2 - cx * k), DPR * (H / 2 + cy * k));
    g.strokeStyle = color; g.lineWidth = width / k;
    if (dash) g.setLineDash(dash.map(d => d / k));
    g.stroke(path);
    g.restore();
}
function label(text, x, y, color, size, align = 'left') {
    g.font = `${size}px "Courier New", monospace`;
    g.fillStyle = color; g.textAlign = align; g.textBaseline = 'middle';
    g.fillText(text, x, y);
}
function labels(list, color, minK) {
    if (k < minK) return;
    for (const l of list) { const p = toScreen(l.lat, l.lon); if (onScreen(p, 0)) label(l.id, p[0], p[1], color, S.fonts.label, 'center'); }
}
// Our own airliner silhouette, nose up, about 16 units long; scaled to a few pixels.
const PLANE = [[0, -8], [1.2, -6], [1.2, -2.2], [7.5, 1.6], [7.5, 2.8], [1.2, 1], [1, 5.2], [3.2, 7], [3.2, 7.9],
    [0, 7.1], [-3.2, 7.9], [-3.2, 7], [-1, 5.2], [-1.2, 1], [-7.5, 2.8], [-7.5, 1.6], [-1.2, -2.2], [-1.2, -6]];
function drawPlane(x, y, hdg, color, s) {
    const r = (hdg || 0) * D2R, c = Math.cos(r), sn = Math.sin(r);
    g.beginPath();
    PLANE.forEach(([px, py], i) => {
        const X = x + (px * c - py * sn) * s, Y = y + (px * sn + py * c) * s;
        if (i) g.lineTo(X, Y); else g.moveTo(X, Y);
    });
    g.closePath(); g.fillStyle = color; g.fill();
}
const fmtAlt = a => a == null ? '---' : (a >= 18000 ? 'F' : '') + String(Math.round(a / 100)).padStart(3, '0');
// Minutes to arrival, a data block field in the RM glossary ("from the time in the time box
// until the flight is projected to land"). TFMS's ETA is not on the traffic stream, so it is
// the great-circle distance to the destination at the current ground speed.
let aptPos = null;
function minsToArr(f) {
    if (!f.dst || !(f.gs > 30)) return null;
    if (!aptPos) { aptPos = new Map(); getAirports().then(list => { for (const a of list) { aptPos.set(a.lid, a); if (a.icao) aptPos.set(a.icao, a); } dirty = true; }).catch(() => {}); return null; }
    const a = aptPos.get(f.dst) || aptPos.get(normApt(f.dst));
    if (!a) return null;
    const r = Math.PI / 180, dLa = (a.lat - f.lat) * r, dLo = (a.lon - f.lon) * r;
    const h = Math.sin(dLa / 2) ** 2 + Math.cos(f.lat * r) * Math.cos(a.lat * r) * Math.sin(dLo / 2) ** 2;
    const nm = 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
    return Math.round(nm / f.gs * 60);
}
function blockLines(f) {
    const p = perFlight.get(f.cs) || {};
    const mta = minsToArr(f);
    const lines = [f.cs, `${(f.type || '----').padEnd(4)} ${fmtAlt(f.alt)}`, (mta != null ? String(mta).padEnd(4) + ' ' : '') + String(f.gs ?? '')];
    lines.push((p.orgDest || S.fd.orgDest) ? `${f.org || '----'} ${f.dst || '----'}` : (f.dst || ''));
    if (p.routeText || S.fd.routeText || f.row?.showRoute) {
        const rc = routeCache.get(f.cs);
        if (!rc) routeWant.add(f.cs);
        let route = rc?.text || '';
        while (route.length) {
            if (route.length <= 30) { lines.push(route); break; }
            let at = route.lastIndexOf(' ', 30); if (at <= 0) at = 30;
            lines.push(route.slice(0, at).trim()); route = route.slice(at).trim();
        }
    }
    return lines;
}
function drawBlock(f, x, y) {
    const lines = blockLines(f), lh = S.fonts.block + 2;
    let by = y - (lines.length * lh) / 2 + lh / 2;
    for (const l of lines) { label(l, x + 10, by, S.colors.dataBlock, S.fonts.block); by += lh; }
}
function stepNm(lat, lon, brg, nm) {
    const d = nm / NM_PER_UNIT, b = brg * D2R, p1 = lat * D2R, l1 = lon * D2R;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
    const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return [p2 * R2D, l2 * R2D];
}

let visList = [], onScreenN = 0;   // the stream sends a padded box, so not all of visList is on screen
function draw() {
    dirty = false;
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    g.fillStyle = S.colors.background; g.fillRect(0, 0, W, H);
    if (SECTORS_PAGE) return;
    const C = S.colors;
    if (S.ov.states) strokeLayer(layers.states, C.boundary, 0.8);
    if (S.ov.countries) strokeLayer(layers.countries, C.boundary, 0.8);
    if (S.ov.grid) drawGrid();
    for (const st of Ovl.SEC) {
        if (!S.ov.sec[st]) continue;
        for (const a of S.ov.sectors) {
            const L = layers.sectors.get(a + ':' + st);
            if (L) { strokeLayer(L.path, C.sector, 1); if (S.lbl['sec' + st]) labels(L.labels, C.mapLabel, 900); }
        }
    }
    if (S.ov.oceanic && layers.oceanic) { strokeLayer(layers.oceanic.path, C.sector, 1); if (S.lbl.oceanic) labels(layers.oceanic.labels, C.mapLabel, 0); }
    drawSua();
    drawSchedSua();
    if (S.wx.on) drawWx();
    drawTcf();
    if (S.ov.artcc) { strokeLayer(layers.artcc, C.artcc, 1.5); if (S.lbl.artcc) labels(layers.artccLbl, C.artcc, 0); }
    if (S.ov.jet) { strokeLayer(layers.jet, C.jet, 0.8); if (S.lbl.jet) labels(layers.jetLbl || [], C.mapLabel, 1800); }
    if (S.ov.victor) { strokeLayer(layers.victor, C.victor, 0.8); if (S.lbl.victor) labels(layers.victorLbl || [], C.mapLabel, 2500); }
    drawAlerts();
    drawFca();
    drawReroutes();
    drawOverlayPoints();
    drawRings();
    drawItems();
    drawAptStatus();

    visList = visibleFlights();
    const C2 = S.fd;
    // Routes first, so aircraft draw over them.
    let routeN = 0;
    for (const f of visList) {
        const p = perFlight.get(f.cs) || {};
        const want = !p.noRoute && (p.drawRoute || f.row?.drawRoute || (C2.drawRoutes && routeN++ < ROUTE_ALL_CAP));
        if (!want) continue;
        const rc = routeCache.get(f.cs);
        if (!rc) { routeWant.add(f.cs); continue; }
        if (!rc.pts || rc.pts.length < 2) continue;
        let best = 0, bd = Infinity;
        rc.pts.forEach((q, i) => { const d = (q[0] - f.lat) ** 2 + (q[1] - f.lon) ** 2; if (d < bd) { bd = d; best = i; } });
        g.beginPath();
        const a = toScreen(f.lat, f.lon); g.moveTo(a[0], a[1]);
        for (let i = Math.min(best + 1, rc.pts.length - 1); i < rc.pts.length; i++) { const q = toScreen(rc.pts[i][0], rc.pts[i][1]); g.lineTo(q[0], q[1]); }
        g.strokeStyle = flightColor(f); g.lineWidth = 1; g.stroke();
    }
    const size = (Math.min(W, H) < 500 ? 2.6 : 4) / 6;   // a phone at CONUS scale would be solid white
    onScreenN = 0;
    for (const f of visList) {
        const pt = toScreen(f.lat, f.lon);
        if (!onScreen(pt)) continue;
        if (onScreen(pt, 0)) onScreenN++;
        const col = flightColor(f);
        const pp = perFlight.get(f.cs);
        if ((C2.drawHist || pp?.hist) && f.hist.length) {
            g.fillStyle = col;
            for (const h of f.hist) { const q = toScreen(h[0], h[1]); g.fillRect(q[0] - 1, q[1] - 1, 2, 2); }
        }
        if ((C2.leadLines || pp?.lead) && f.gs > 30) {
            // RM 3-8: a dotted line in the direction of flight, as long as the lead time.
            const [la, lo] = stepNm(f.lat, f.lon, f.trk || 0, f.gs * C2.leadMin / 60);
            const q = toScreen(la, lo);
            g.beginPath(); g.moveTo(pt[0], pt[1]); g.lineTo(q[0], q[1]); g.strokeStyle = col; g.lineWidth = 1;
            g.setLineDash([2, 3]); g.stroke(); g.setLineDash([]);
        }
        drawPlane(pt[0], pt[1], f.trk, col, size);
    }
    for (const f of visList) {
        const p = perFlight.get(f.cs) || {};
        if (!(C2.dataBlocks || p.db || f.row?.db || foundCs === f.cs || hover === f.id)) continue;
        const pt = toScreen(f.lat, f.lon);
        if (onScreen(pt)) drawBlock(f, pt[0], pt[1]);
    }
    statusMid();
}
// Airports, NAVAIDs and fixes (RM ch. 5 Map Overlays). A browse row shows only the points near
// the pointer. Airports thin out by airspace class as you zoom out, and fixes appear only when
// zoomed in, so a CONUS view stays readable (ours: the RM gives no thresholds).
const BROWSE_PX = 40;
const nearMouse = p => Math.hypot(p[0] - mouse[0], p[1] - mouse[1]) <= BROWSE_PX;
function drawOverlayPoints() {
    const C = S.colors;
    if (S.ov.airports && overlayApts) {
        const browse = S.ov.airports === 'browse';
        for (const a of overlayApts) {
            const minK = { B: 0, C: 1200, D: 3000 }[a.cls] ?? 6000;
            if (k < minK && !browse) continue;
            const p = toScreen(a.lat, a.lon); if (!onScreen(p, 0)) continue;
            if (browse && !nearMouse(p)) continue;
            g.fillStyle = C.airport; g.fillRect(p[0] - 2.5, p[1] - 2.5, 5, 5);
            const lblK = a.cls === 'B' ? 1500 : a.cls === 'C' ? 3000 : 6000;
            if (S.lbl.airports && (browse || k > lblK)) label(a.lid, p[0] + 5, p[1], C.airport, S.fonts.label);
        }
    }
    if (overlayNav && Ovl.NAV.some(c => S.ov.nav[c])) {
        for (const [id, la, lo, cls] of overlayNav) {
            const st = S.ov.nav[cls]; if (!st) continue;
            if (st === 'on' && k <= 1200) continue;
            const p = toScreen(la, lo); if (!onScreen(p, 0)) continue;
            if (st === 'browse' && !nearMouse(p)) continue;
            g.beginPath(); g.ellipse(p[0], p[1], 2.5, 4, 0, 0, 2 * Math.PI); g.strokeStyle = C.vor; g.lineWidth = 1; g.stroke();
            if (S.lbl['nav' + cls] && (st === 'browse' || k > 2500)) label(id, p[0] + 6, p[1], C.vor, S.fonts.label);
        }
    }
    if (overlayFix && Ovl.FIX.some(c => S.ov.fix[c])) {
        for (const [id, la, lo, cls] of overlayFix) {
            // A fix on several charts carries each letter; the first shown class wins.
            const c = [...cls].find(x => S.ov.fix[x]); if (!c) continue;
            const st = S.ov.fix[c];
            if (st === 'on' && k <= 2500) continue;
            const p = toScreen(la, lo); if (!onScreen(p, 0)) continue;
            if (st === 'browse' && !nearMouse(p)) continue;
            g.beginPath(); g.moveTo(p[0], p[1] - 4); g.lineTo(p[0] - 3.5, p[1] + 2); g.lineTo(p[0] + 3.5, p[1] + 2); g.closePath();
            g.strokeStyle = C.fix; g.lineWidth = 0.8; g.stroke();
            if (S.lbl['fix' + c] && (st === 'browse' || k > 5000)) label(id, p[0] + 6, p[1], C.fix, S.fonts.label);
        }
    }
}
// Lat/Long Grid (RM ch. 5, quick key [L). Spacing adapts to the zoom (ours: the RM gives none).
function drawGrid() {
    const [la0, lo0] = fromScreen(W / 2, H / 2);
    const pxPerDeg = Math.abs(toScreen(la0 + 1, lo0)[1] - toScreen(la0, lo0)[1]) || 1;
    const step = Ovl.gridStep(pxPerDeg);
    const C = S.colors;
    g.strokeStyle = C.grid; g.lineWidth = 0.6;
    const lab = [];
    for (let la = -80; la <= 85; la += step) {
        g.beginPath();
        for (let lo = -180; lo <= 180; lo += 1) { const p = toScreen(la, lo); if (lo === -180) g.moveTo(p[0], p[1]); else g.lineTo(p[0], p[1]); }
        g.stroke();
        lab.push([la, lo0, true]);
    }
    for (let lo = -180; lo < 180; lo += step) {
        g.beginPath();
        for (let la = -80; la <= 85; la += 1) { const p = toScreen(la, lo); if (la === -80) g.moveTo(p[0], p[1]); else g.lineTo(p[0], p[1]); }
        g.stroke();
        lab.push([la0, lo, false]);
    }
    if (!S.lbl.grid) return;
    for (const [la, lo, isLat] of lab) {
        const p = toScreen(isLat ? la : la0, isLat ? lo0 : lo);
        if (!onScreen(p, 0)) continue;
        label(Ovl.gridLabel(isLat ? la : lo, isLat), p[0] + 3, p[1] - 6, C.grid, S.fonts.label);
    }
}
// SUAs (RM ch. 5: Alert, MOA, NSA, Prohibited, Restricted, Warning) from the FAA ADDS Special Use
// Airspace layer. Browse shows only the areas under the pointer, with their name.
function drawSua() {
    if (!suaAreas || !Ovl.SUA.some(t => S.ov.sua[t])) return;
    const C = S.colors;
    const [mla, mlo] = fromScreen(mouse[0], mouse[1]);
    for (const a of suaAreas) {
        const st = S.ov.sua[a.type]; if (!st) continue;
        if (st === 'browse' && !Ovl.inside(mlo, mla, a.ring)) continue;
        if (!a.path) { a.path = new Path2D(); geomToPath(a.path, { type: 'Polygon', coordinates: [a.ring] }, true); }
        strokeLayer(a.path, C.sua, 0.8);
        if (S.lbl['sua' + a.type] || st === 'browse') {
            if (!a.c) { let x = 0, y = 0; a.ring.forEach(q => { x += q[0]; y += q[1]; }); a.c = [y / a.ring.length, x / a.ring.length]; }
            const p = toScreen(a.c[0], a.c[1]);
            if (onScreen(p, 0) && (st === 'browse' || k > 2500)) label(a.name, p[0], p[1], C.sua, S.fonts.label, 'center');
        }
    }
}
// Show Scheduled SUA (RM 5-57 to 5-72). The status is ERAM's own, from SFDPS: which areas are active
// now, their altitudes, and for some of them the scheduled periods. An area is filled during a
// scheduled period, as the manual says, and also while ERAM reports it active with no schedule.
const Sched = window.SuaSched;
const SUA_ORANGE = '#FFA500';
let suaStatus = null, suaStatusErr = false;
async function loadSuaStatus() {
    if (!S.schedSua.on && !wins.has('schedsua')) return;
    try {
        if (!suaAreas) suaAreas = (await once('sua', () => fetch('/api/airspace/sua').then(r => r.json()))).areas || [];
    } catch { /* the table still works without shapes */ }
    try {
        const r = await fetch('/api/airspace/sua-status', { cache: 'no-store' });
        if (!r.ok) throw new Error(r.status);
        suaStatus = Sched.rows((await r.json()).saas, suaAreas); suaStatusErr = false;
    } catch { suaStatusErr = true; }
    wins.get('schedsua')?.render?.();
    dirty = true;
}
SwimLive.every(loadSuaStatus, 60000);
function drawSchedSua() {
    if (!S.schedSua.on || !suaStatus) return;
    for (const r of Sched.shown(suaStatus, S.schedSua, Date.now())) {
        const ph = Sched.phase(r, Date.now());
        if (!ph) continue;
        for (const a of r.shapes) {
            if (!a.path) { a.path = new Path2D(); geomToPath(a.path, { type: 'Polygon', coordinates: [a.ring] }, true); }
            if (ph === 'active') {
                g.save();
                g.setTransform(DPR * k, 0, 0, -DPR * k, DPR * (W / 2 - cx * k), DPR * (H / 2 + cy * k));
                g.globalAlpha = 0.45; g.fillStyle = SUA_ORANGE; g.fill(a.path);
                g.restore();
            }
            strokeLayer(a.path, SUA_ORANGE, 1.4);
        }
        const a = r.shapes[0];
        if (!a) continue;
        let x = 0, y = 0; a.ring.forEach(q => { x += q[0]; y += q[1]; });
        const p = toScreen(y / a.ring.length, x / a.ring.length);
        if (onScreen(p, 0)) Sched.block(r).forEach((t, i) => label(t, p[0], p[1] + i * (S.fonts.label + 2), SUA_ORANGE, S.fonts.label, 'center'));
    }
}
let overlayApts = null, overlayNav = null, overlayFix = null, suaAreas = null;
const getOverlay = kind => once('ov' + kind, () => fetch('/api/nasr/overlay/' + kind).then(r => r.json()));
function loadOceanic() {
    once('oceanic', () => fetch('/tsd/oceanic.geojson').then(r => r.json())).then(gj => {
        if (layers.oceanic) return;
        const p = new Path2D(), lbl = [];
        for (const f of gj.features || []) {
            geomToPath(p, f.geometry, true);
            const ring = f.geometry.coordinates[0];
            let la = 0, lo = 0; ring.forEach(c => { lo += c[0]; la += c[1]; });
            lbl.push({ id: f.properties.id, lat: la / ring.length, lon: lo / ring.length });
        }
        layers.oceanic = { path: p, labels: lbl }; dirty = true;
    }).catch(e => console.warn('[TSD] oceanic', e));
}
function ensureOverlays() {
    if (S.ov.airports && !overlayApts) getAirports().then(a => { overlayApts = a; dirty = true; }).catch(() => {});
    if (!overlayNav && Ovl.NAV.some(c => S.ov.nav[c])) getOverlay('navaids').then(v => { overlayNav = Array.isArray(v) ? v : []; dirty = true; }).catch(() => {});
    if (!overlayFix && Ovl.FIX.some(c => S.ov.fix[c])) getOverlay('fixes').then(v => { overlayFix = Array.isArray(v) ? v : []; dirty = true; }).catch(() => {});
    if (!suaAreas && Ovl.SUA.some(t => S.ov.sua[t])) once('sua', () => fetch('/api/airspace/sua').then(r => r.json())).then(d => { suaAreas = d.areas || []; dirty = true; }).catch(() => {});
    if (S.ov.oceanic) loadOceanic();
    if (S.ov.jet) loadAirways('jet');
    if (S.ov.victor) loadAirways('victor');
    loadSectorsInView();
    loadFca();
    loadReroutes();
}
// A sparse dot pattern (one dot per 6 px) in the given color, cached per color.
const stipples = new Map();
function stipple(col) {
    if (!stipples.has(col)) {
        const c = document.createElement('canvas'); c.width = c.height = 6;
        const x = c.getContext('2d'); x.fillStyle = col; x.fillRect(2, 2, 1.5, 1.5);
        stipples.set(col, g.createPattern(c, 'repeat'));
    }
    return stipples.get(col);
}
function drawFca() {
    if (!S.ov.fca && !S.ov.fea) return;
    for (const a of fcas) {
        const isFca = a.type === 'FCA';
        if (isFca ? !S.ov.fca : !S.ov.fea) continue;
        if (!a.points || a.points.length < 2) continue;
        const col = isFca ? S.colors.fca : S.colors.fea;
        g.beginPath();
        a.points.forEach(([la, lo], i) => { const p = toScreen(la, lo); if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); });
        if (a.shape !== 'line') g.closePath();
        // An FCA area is stippled in its own color, as on the TFMS TSD; an FEA and a flow line are not.
        if (isFca && a.shape !== 'line') { g.fillStyle = stipple(col); g.fill(); }
        g.strokeStyle = col; g.lineWidth = isFca ? 1.5 : 1; g.setLineDash(isFca ? [] : [6, 4]); g.stroke(); g.setLineDash([]);
        if (S.lbl[isFca ? 'fca' : 'fea']) {
            let la = 0, lo = 0; a.points.forEach(q => { la += q[0]; lo += q[1]; });
            const p = toScreen(la / a.points.length, lo / a.points.length);
            if (onScreen(p, 0)) label(a.name, p[0], p[1], col, S.fonts.label, 'center');
        }
    }
}
function drawRings() {
    for (const r of S.rings) {
        if (!r.show || r.lat == null) continue;
        const col = r.color || S.colors.ring;
        g.strokeStyle = col; g.lineWidth = 0.8;
        for (let i = 1; i <= r.n; i++) {
            const nm = i * r.sep;
            g.beginPath();
            for (let s = 0; s <= 72; s++) {
                const [la, lo] = stepNm(r.lat, r.lon, s * 5, nm); const p = toScreen(la, lo);
                if (s) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]);
            }
            g.stroke();
            // RM 5-33: the labels give each ring's distance from the center (and so the spacing).
            const top = toScreen(...stepNm(r.lat, r.lon, 0, nm));
            if (r.label && onScreen(top, 0)) label(nm + 'nm', top[0], top[1] - 8, col, 12, 'center');
        }
        const c = toScreen(r.lat, r.lon);
        g.fillStyle = col; g.fillRect(c[0] - 2, c[1] - 2, 4, 4);
        if (r.label) label(r.loc, c[0] + 4, c[1], col, S.fonts.label);
    }
}
function drawItems() {
    const C = S.colors;
    for (const it of S.items) {
        if (it.type === 'Airway') {
            g.beginPath();
            it.points.forEach(([la, lo], i) => { const p = toScreen(la, lo); if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); });
            g.strokeStyle = /^[VT]/.test(it.id) ? C.victor : C.jet; g.lineWidth = 1; g.stroke();
            if (it.label !== false) { const m = it.points[it.points.length >> 1]; const p = toScreen(m[0], m[1]); label(it.id, p[0], p[1], C.mapLabel, S.fonts.label, 'center'); }
            continue;
        }
        const p = toScreen(it.lat, it.lon); if (!onScreen(p, 0)) continue;
        let col = C.fix, dx = 7;
        if (it.type === 'Airport') { col = C.airport; g.fillStyle = col; g.fillRect(p[0] - 2.5, p[1] - 2.5, 5, 5); dx = 5; }
        else if (it.type === 'VOR') { col = C.vor; g.beginPath(); g.ellipse(p[0], p[1], 2.5, 4, 0, 0, 2 * Math.PI); g.strokeStyle = col; g.lineWidth = 1; g.stroke(); dx = 6; }
        else {
            g.beginPath(); g.moveTo(p[0], p[1] - 5); g.lineTo(p[0] - 4.33, p[1] + 2.5); g.lineTo(p[0] + 4.33, p[1] + 2.5); g.closePath();
            g.strokeStyle = col; g.lineWidth = 0.8; g.stroke();
        }
        if (it.label !== false) label(it.id, p[0] + dx, p[1], col, S.fonts.label);
    }
}
function statusMid() {
    $('sbMid').textContent = SECTORS_PAGE ? 'NAS Monitor'
        : RMT_MAP ? `${drawnRoutes.length} route${drawnRoutes.length === 1 ? '' : 's'} on the map · range ${Math.round(rangeNm())} nm`
        : `${onScreenN.toLocaleString()} flights displayed` + (truncated ? ' (stream capped)' : '')
          + ` · range ${Math.round(rangeNm())} nm`;
}
function frame() { if (dirty) draw(); requestAnimationFrame(frame); }

// ── Stream ────────────────────────────────────────────────────────────────────
let ws = null, wsRetry = null, lastMsg = 0;
function connect() {
    if (SECTORS_PAGE || RMT_MAP) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/nas/ws`);
    ws.onopen = () => { setFeed('SWIM live', false); sendView(true); };
    ws.onmessage = ev => { lastMsg = Date.now(); let m; try { m = JSON.parse(ev.data); } catch { return; } applyMsg(m); };
    ws.onclose = () => { setFeed('SWIM reconnecting', true); clearTimeout(wsRetry); wsRetry = setTimeout(connect, 3000); };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
}
function setFeed(t, bad) { const e = $('sbFeed'); e.textContent = t; e.className = bad ? 'bad' : ''; }
let lastView = '';
function sendView(force) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const b = viewBox(), pad = 0.3, dLa = (b.n - b.s) * pad, dLo = (b.e - b.w) * pad;
    const msg = JSON.stringify({ cmd: 'view', bbox: [b.s - dLa, b.w - dLo, b.n + dLa, b.e + dLo], cap: 10000, dedupe: true, cls: ['EnRoute', 'Terminal', 'Surface'] });
    if (!force && msg === lastView) return;
    lastView = msg; ws.send(msg);
}
setInterval(() => { if (!SECTORS_PAGE && lastMsg && Date.now() - lastMsg > 20000) setFeed('SWIM stale', true); }, 5000);
// Times box (TSD-C RM 5-4/5-5): the current time and the last update of each overlay shown
// (flights, alerts, weather), red once out of date. Drag it anywhere on the display.
function drawTimes() {
    let el = $('timesBox');
    if (!S.times.on || SECTORS_PAGE) { el?.remove(); return; }
    if (!el) {
        el = document.createElement('div'); el.id = 'timesBox'; el.className = 'times-box';
        document.body.appendChild(el);
        el.addEventListener('pointerdown', e => {
            const r = el.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
            el.setPointerCapture(e.pointerId);
            const mv = ev => { el.style.left = (S.times.x = Math.max(0, Math.min(innerWidth - 40, ev.clientX - ox))) + 'px'; el.style.top = (S.times.y = Math.max(0, Math.min(innerHeight - 20, ev.clientY - oy))) + 'px'; el.style.right = 'auto'; };
            const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); save(); };
            el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
        });
        if (S.times.x != null) { el.style.left = S.times.x + 'px'; el.style.top = S.times.y + 'px'; el.style.right = 'auto'; }
    }
    const now = Date.now(), hm = t => t ? new Date(t).toISOString().slice(11, 16).replace(':', '') : 'N/A';
    const rows = [['Current', hm(now), false]];
    if (S.flights) rows.push(['Flights', hm(lastMsg), !lastMsg || now - lastMsg > 60000]);
    if (S.alerts.on) rows.push(['Alerts', hm(alertsAt), !alertsAt || now - alertsAt > 10 * 60000]);
    if (S.wx.on && S.wx.nowrad !== false) rows.push([S.wx.layer === 'mrms_p1h' ? 'Precip 1 hr' : 'Precip Rate', hm(wxAt), !wxAt || now - wxAt > 15 * 60000]);
    if (tcfOn()) {
        // RM 5-125: the issue time and the valid time; expired 2.5 hours after the last update.
        const old = !tcf?.issue || Tcf.expired(tcf.issue, now);
        rows.push(['TCF Issued', tcf?.issue ? Tcf.hhmm(tcf.issue) : 'N/A', old]);
        rows.push(['TCF Valid', tcf?.valid?.[S.wx.tcf] ? Tcf.hhmm(tcf.valid[S.wx.tcf]) : 'N/A', old]);
    }
    el.innerHTML = rows.map(([k, v, old]) => `<div${old ? ' class="old"' : ''}><span>${k}</span><span>${v}</span></div>`).join('');
}
setInterval(() => {
    drawTimes();
    const d = new Date();
    $('sbClock').textContent = d.toISOString().slice(11, 19) + 'Z' + (innerWidth > 600 ? '  ' + d.toISOString().slice(0, 10) : '');
}, 1000);

// ── Windows ───────────────────────────────────────────────────────────────────
const wins = new Map();
let zTop = 500, cascade = 0;
function win(id, title, build, opts = {}) {
    let w = wins.get(id);
    if (w) { front(w.el); w.ws?.focus(); if (opts.refresh !== false) w.render?.(); return w; }
    const el = document.createElement('div');
    el.className = 'win' + (opts.fill ? ' fill' : '');
    el.innerHTML = `<div class="win-title"><span>${esc(title)}</span><button type="button" title="Close" aria-label="Close">&times;</button></div><div class="win-body"></div>`;
    $('windows').appendChild(el);
    const body = el.querySelector('.win-body');
    w = {
        el, body,
        close() {
            if (w.ws) { const d = w.ws; w.ws = null; d.close(); return; }   // d.close() comes back here
            el.remove(); wins.delete(id); w.onClose?.();
        },
    };
    wins.set(id, w);
    el.querySelector('.win-title button').onclick = () => w.close();
    if (opts.fill) el.querySelector('.win-title button').hidden = true;
    if (!opts.fill) {
        const top = Math.max(30, 60 + (cascade % 6) * 24), left = Math.max(4, 80 + (cascade % 6) * 24);
        cascade++;
        el.style.top = top + 'px'; el.style.left = left + 'px';
        dragWin(el);
    } else {
        el.style.top = $('menubar').offsetHeight + 'px';
        el.style.bottom = document.querySelector('.statusbar').offsetHeight + 'px';
        el.style.height = 'auto';
    }
    el.addEventListener('pointerdown', () => front(el));
    build(w);
    front(el);
    // Inside the TMU workstation a dialog is its own X window, as on the real TSD (unless the
    // user keeps dialogs inside the tool: System > Preferences > Tool Dialogs).
    if (!opts.fill && window.WsDetach) {
        w.ws = WsDetach.open(el, {
            bar: '.win-title',
            stretch: el.classList.contains('mon-win') || el.classList.contains('cell-win'),
            onClose: () => { w.ws = null; w.close(); },
            onInline: () => { w.ws = null; front(el); fitIn(el); },
        });
        if (w.ws) return w;
    }
    if (!opts.fill) fitIn(el);
    return w;
}
// Keep a newly placed dialog on screen.
function fitIn(el) {
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth) el.style.left = Math.max(4, innerWidth - r.width - 8) + 'px';
    if (r.bottom > innerHeight) el.style.top = Math.max(30, innerHeight - r.height - 30) + 'px';
}
// The focused window takes the active (blue) title bar, as the Motif window manager draws it.
function front(el) {
    el.style.zIndex = ++zTop;
    for (const o of document.querySelectorAll('.win.active')) if (o !== el) o.classList.remove('active');
    el.classList.add('active');
}
// Keep a window on screen after its content changes size.
function fit(w) {
    if (!w?.el || w.ws || w.el.classList.contains('fill')) return;
    const r = w.el.getBoundingClientRect(), bottom = innerHeight - 24;
    if (r.bottom > bottom) w.el.style.top = Math.max(30, bottom - r.height) + 'px';
}
function dragWin(el) {
    const bar = el.querySelector('.win-title');
    bar.addEventListener('pointerdown', e => {
        if (e.target.tagName === 'BUTTON') return;
        const r = el.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
        bar.setPointerCapture(e.pointerId);
        const mv = ev => {
            el.style.left = Math.min(innerWidth - 40, Math.max(-r.width + 60, ev.clientX - ox)) + 'px';
            el.style.top = Math.min(innerHeight - 24, Math.max(0, ev.clientY - oy)) + 'px';
        };
        const up = () => { bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); };
        bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up);
    });
}
function foot(w, buttons, cls = '') {
    const f = document.createElement('div'); f.className = 'win-foot ' + cls;
    for (const [text, fn] of buttons) { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.onclick = fn; f.appendChild(b); }
    w.el.appendChild(f);
    return f;
}
const okApplyCancel = (w, apply) => foot(w, [['OK', () => { apply(); w.close(); }], ['Apply', apply], ['Cancel', () => w.close()]]);

// ── Menus ─────────────────────────────────────────────────────────────────────
// [label, action | submenu[], {check: () => bool, key, dis}] ; '-' is a separator.
// The RMT Map's menus (RMT 1.50 User's Guide, "The RMT Map": View > Clear Routes, Settings >
// Display Options, range rings, reset). Overlays and range rings reuse the TSD's dialogs.
const RMT_MENUS = () => [
    ['View', [
        ['Clear Routes', clearDrawn],
        ['Reset Map', () => { fitConus(); S.view = null; save(); dirty = true; sendView(true); }],
        ['Move/Zoom...', openMoveZoom],
        ['Show Map Item...', openMapItems],
    ]],
    ['Settings', [
        ['Display Options...', openOverlays],
        ['Range Rings...', openRings],
        ['Save Settings', null, { dis: true }],
    ]],
];
const MENUS = () => RMT_MAP ? RMT_MENUS() : TSD_MENUS();
const TSD_MENUS = () => [
    // Menu order and items follow TSD-C Reference Manual 9.6 ch. 4 (TSD Menu Structures).
    // Every deviation is listed in docs/fidelity/tsd.md with its reason.
    ['Display', [
        // A browser tab cannot minimize itself; inside the workstation this is the window's own.
        ['Minimize', () => window.WsHost?.minimize?.(window), { dis: !window.WsHost?.minimize }],
        [S.times.on ? 'Hide Times' : 'Show Times', () => { S.times.on = !S.times.on; save(); drawTimes(); }],
        ['Adapt', [
            ['Recall', null, { dis: true }], ['Save', null, { dis: true }], ['Delete', null, { dis: true }],
            ['Initialize', () => { if (confirm('Restore default colors and fonts?')) { S.colors = { ...DEFAULT_COLORS }; S.fonts = { block: 10, label: 9 }; save(); dirty = true; } }],
            ['Change Colors and Fonts...', openAdapt],
        ]],
        // Profiles and Filters follow vTSD's Display menu (not in RM 9.6; docs/fidelity/tsd.md).
        ['Profiles', [['Save', () => saveSet('profile', current.profile)], ['Save As...', () => saveSet('profile', null)], ['Load...', () => openLoadSets('profile')]]],
        ['Filters', [['Save', () => saveSet('filter', current.filter)], ['Save As...', () => saveSet('filter', null)], ['Load...', () => openLoadSets('filter')]]],
        ['Redraw', redraw, { key: 'D' }],
        ['Legend', openLegend],
        ['RVSM...', openRvsm],
        '-',
        ['Quit', () => { if (window.WsHost) window.WsHost.close(window); else location.href = '/'; }],
    ]],
    ['Maps', [
        ['Move/Zoom...', openMoveZoom],
        ['Views', VIEWS.map(([n, v]) => [n, () => goView(v)])],
        ['Show Map Item...', openMapItems, { key: '#' }],
        ['Range Rings...', openRings],
        ['Overlays...', openOverlays],
        '-',
        ['Runway Layout...', openRunwayLayout], ['DME...', null, { dis: true }], ['Projection...', null, { dis: true }],
    ]],
    ['Flights', [
        ['Show Flights', () => { S.flights = !S.flights; save(); dirty = true; }, { check: () => S.flights, key: 'F' }],
        ['Select Flights...', openSelectFlights],
        ['Show Flight Count', openFlightCount],
        ['Find Flight...', openFindFlight, { key: '@' }],
        '-',
        ['View Departures', null, { dis: true }],
        ['Customize', [
            ['Flight Display...', openFlightDisplay],
            ['Altitude Filter...', openAltFilter],
        ]],
        ['Restore Hidden Flights', () => { for (const p of perFlight.values()) p.hidden = false; dirty = true; }],
    ]],
    ['Alerts', [
        ['Show Alerts', toggleAlerts, { check: () => S.alerts.on, key: '%' }],
        ['Select Alerts...', openSelectAlerts], ['Examine Alerts...', openExamineAlerts],
        '-',
        ['Airport Status...', openAptStatus],
        ['Show Airport Status', () => { S.aptStatus = !S.aptStatus; save(); loadAptStatus(); dirty = true; }, { check: () => S.aptStatus }],
        '-',
        // Alarms is crossed out (inactive) in the manual's own Alerts menu diagram.
        ['Alarms...', null, { dis: true }],
        ['Show Scheduled SUA', () => { S.schedSua.on = !S.schedSua.on; save(); loadSuaStatus(); dirty = true; }, { check: () => S.schedSua.on }],
        ['Select Scheduled SUA...', openSchedSua],
        ['Show NAS Monitor', [
            ['Custom', () => TsdMonitor.open({ view: 'sector' })],
            ['ARTCC', () => TsdMonitor.open({ view: 'sector' })],
            // TFMS sector names on our feed do not say which sectors are Canadian.
            ['Canadian', null, { dis: true }],
            ['System Summary', () => TsdMonitor.open({ view: 'summary' })],
        ]],
        ['Preferences...', null, { dis: true }],
    ]],
    ['Weather', [
        ['Show/Hide Weather', toggleWx, { check: () => S.wx.on, key: 'W' }],
        ['Select Weather...', openWeather],
        '-',
        ['WX Report...', openWxReport],
        ['RVR Report...', openRvrReport],
    ]],
    // The manual names this menu but not its items (they are grayed for the TSD-C role), so the one
    // item is ours: the departure route table TFMS sends.
    ['RAPT', [['Departure Routes...', openRapt]]],
    ['Reroute', [
        ['Show Reroutes', () => { S.rr.on = !S.rr.on; save(); rebuildRrFlights(); loadReroutes(true); dirty = true; }, { check: () => S.rr.on }],
        ['Select Reroutes...', openSelectReroutes],
        ['Monitor All Reroutes...', openExamineReroutes],
        ['Create Reroute', null, { dis: true }],
        ['Preferences...', null, { dis: true }],
    ]],
    ['FEA/FCA', [
        ['Show FEA/FCAs', () => { const on = !(S.ov.fca || S.ov.fea); S.ov.fca = on; S.ov.fea = on; save(); loadFca(); dirty = true; }, { check: () => S.ov.fca || S.ov.fea }],
        ['Select FEA/FCA...', openSelectFca],
        ['Create FEA/FCA', null, { dis: true }], ['Recall FEA/FCA File', null, { dis: true }],
        ['Examine FEA/FCA', openExamineFca],
        '-',
        ['Preferences...', null, { dis: true }],
    ]],
    // CTOP is on the real menubar. TFMS on our feed carries no CTOP trajectory options, so its
    // items are shown and grayed, as the real menus gray what a position cannot do.
    ['CTOP', [
        ['Show CTOPs', null, { dis: true }], ['Select CTOP...', null, { dis: true }],
        ['Create CTOP...', null, { dis: true }],
    ]],
    ['Tools', [
        ['Snapshot', [['Capture', snapshot], ['View', null, { dis: true }], ['Print', null, { dis: true }]]],
        '-',
        // The rest of the real Tools menu sends to or reads from the TFMS hub, which a
        // read-only SWIM consumer has no access to.
        ['Network Utilities', null, { dis: true }],
        ['Replay', null, { dis: true }], ['Database Commands', null, { dis: true }],
        ['EDCT Commands', null, { dis: true }], ['Command Line', null, { dis: true }],
        ['Report Manager', null, { dis: true }], ['Script', null, { dis: true }],
        ['Version', openAbout],
        '-',
        ['Identifier Lookup...', openLookup],
    ]],
    ['Help', [
        ['Keyboard Shortcuts', openKeys],
    ]],
];
// Inside the TMU workstation a link opens that application in its own window (ws-embed.js);
// on its own the TSD navigates as before.
let openMenus = [];
function closeMenus() { openMenus.forEach(m => m.remove()); openMenus = []; document.querySelectorAll('.menubar > button.open').forEach(b => b.classList.remove('open')); }
function buildMenu(items, x, y, depth = 0) {
    while (openMenus.length > depth) openMenus.pop().remove();
    const m = document.createElement('div'); m.className = 'menu'; m.setAttribute('role', 'menu');
    for (const it of items) {
        if (it === '-') { const s = document.createElement('div'); s.className = 'sep'; m.appendChild(s); continue; }
        const [text, act, o = {}] = it;
        const d = document.createElement('div');
        const dis = o.dis || (!act);
        d.className = 'mi' + (dis ? ' dis' : '');
        d.setAttribute('role', 'menuitem');
        if (o.title) d.title = o.title;
        d.innerHTML = (o.check ? `<span class="chk">${o.check() ? '&#10003;' : ''}</span>` : '') + `<span>${esc(text)}</span>`
            + (o.key ? `<span class="key">${o.key}</span>` : '') + (Array.isArray(act) ? '<span class="sub">&#9656;</span>' : '');
        if (Array.isArray(act)) {
            const openSub = () => {
                m.querySelectorAll('.mi.open').forEach(e => e.classList.remove('open'));
                d.classList.add('open');
                const r = d.getBoundingClientRect();
                buildMenu(act, r.right - 2, r.top - 3, depth + 1);
            };
            d.addEventListener('pointerenter', openSub);
            d.addEventListener('click', openSub);
        } else {
            d.addEventListener('pointerenter', () => { while (openMenus.length > depth + 1) openMenus.pop().remove(); m.querySelectorAll('.mi.open').forEach(e => e.classList.remove('open')); });
            if (!dis) d.addEventListener('click', () => { closeMenus(); hideCtx(); act(); });
        }
        m.appendChild(d);
    }
    document.body.appendChild(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.max(0, Math.min(x, innerWidth - r.width - 2)) + 'px';
    m.style.top = Math.max(0, Math.min(y, innerHeight - r.height - 2)) + 'px';
    openMenus.push(m);
    return m;
}
// A pull-down menu inside a dialog, drawn in the dialog's own document (a dialog is its own
// desktop window in the workstation). Shared with the NAS Monitor.
function dlgMenu(items, x, y, doc = document, depth = 0, cls = 'dlg-menu') {
    const all = doc.querySelectorAll('.' + cls);
    if (depth === 0) all.forEach(m => m.remove()); else [...all].filter(m => +m.dataset.depth >= depth).forEach(m => m.remove());
    const m = doc.createElement('div'); m.className = 'menu ' + cls; m.dataset.depth = depth;
    for (const it of items) {
        if (it === '-') { const s2 = doc.createElement('div'); s2.className = 'sep'; m.appendChild(s2); continue; }
        const [text, act, o = {}] = it;
        const d = doc.createElement('div');
        const dis = o.dis || !act;
        d.className = 'mi' + (dis ? ' dis' : '');
        if (o.title) d.title = o.title;
        d.innerHTML = (o.check ? `<span class="chk">${o.check() ? '&#10003;' : ''}</span>` : '') + `<span>${esc(text)}</span>`
            + (o.key ? `<span class="key">${esc(o.key)}</span>` : '') + (Array.isArray(act) ? '<span class="sub">&#9656;</span>' : '');
        if (Array.isArray(act)) {
            const sub = () => { const r = d.getBoundingClientRect(); dlgMenu(act, r.right - 2, r.top - 3, doc, depth + 1, cls); };
            d.addEventListener('pointerenter', sub); d.addEventListener('click', sub);
        } else {
            d.addEventListener('pointerenter', () => [...doc.querySelectorAll('.' + cls)].filter(x => +x.dataset.depth > depth).forEach(x => x.remove()));
            if (!dis) d.addEventListener('click', () => { doc.querySelectorAll('.' + cls).forEach(x => x.remove()); act(); });
        }
        m.appendChild(d);
    }
    m.style.zIndex = 2000;
    doc.body.appendChild(m);
    const vw = doc.defaultView?.innerWidth || innerWidth, vh = doc.defaultView?.innerHeight || innerHeight;
    const r = m.getBoundingClientRect();
    m.style.left = Math.max(0, Math.min(x, vw - r.width - 2)) + 'px';
    m.style.top = Math.max(0, Math.min(y, vh - r.height - 2)) + 'px';
    if (depth === 0) setTimeout(() => doc.addEventListener('pointerdown', function off(e) {
        if (!e.target.closest('.' + cls)) { doc.querySelectorAll('.' + cls).forEach(x => x.remove()); doc.removeEventListener('pointerdown', off, true); }
    }, true));
    return m;
}
function buildMenubar() {
    const bar = $('menubar'); bar.innerHTML = '';
    for (const [name, items, o = {}] of MENUS()) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = name;
        if (name === 'Help') b.classList.add('help');
        if (o.dis || !items) { b.disabled = true; bar.appendChild(b); continue; }
        const open = () => {
            closeMenus(); hideCtx(); b.classList.add('open');
            const r = b.getBoundingClientRect(); buildMenu(MENUS().find(x => x[0] === name)[1], r.left, r.bottom);
        };
        b.addEventListener('click', e => { e.stopPropagation(); if (b.classList.contains('open')) closeMenus(); else open(); });
        b.addEventListener('pointerenter', () => { if (openMenus.length && !b.classList.contains('open')) open(); });
        bar.appendChild(b);
        if (name === 'Tools' && !RMT_MAP) {
            // The boxed RVSM status icon after Tools (real TSD screen); it opens the RVSM options.
            const r = document.createElement('button'); r.type = 'button'; r.className = 'rvsm-icon'; r.textContent = 'RVSM';
            r.title = 'RVSM display options: all off (no RVSM data on our feed)';
            r.onclick = e => { e.stopPropagation(); closeMenus(); openRvsm(); };
            bar.appendChild(r);
        }
    }
}
// Display > RVSM (TSD-C RM 5-18/5-19). Each option needs RVSM data the traffic stream does not
// carry (equipment and conformance), so all three are shown and grayed.
function openRvsm() {
    win('rvsm', 'Select RVSM Display Options', w => {
        const why = 'Needs per-flight RVSM equipment and conformance, which our traffic stream does not carry';
        w.body.innerHTML = ['RVSM Non-Conformant indicators for Drawn flights', 'RVSM Counts (Timelines, Center Monitor)', 'RVSM Sector Alerts']
            .map(t => `<div class="row"><label class="dis" title="${esc(why)}"><input type="checkbox" disabled> ${esc(t)}</label></div>`).join('');
        okApplyCancel(w, () => {});
    });
}
document.addEventListener('pointerdown', e => {
    if (!e.target.closest('.menu') && !e.target.closest('.menubar')) { closeMenus(); hideCtx(); }
});

// Context menus on the scope
function hideCtx() { const c = $('ctx'); c.hidden = true; c.innerHTML = ''; }
function showCtx(items, x, y) { closeMenus(); hideCtx(); buildMenu(items, x, y, 0); }
const COLORS = [['White', '#FFFFFF'], ['Cyan', '#00FFFF'], ['Green', '#00FF00'], ['Yellow', '#FFFF00'], ['Orange', '#FFA500'], ['Red', '#FF0000'], ['Magenta', '#FF00FF'], ['Reset', '']];
// Flight icon right-click menu, in the RM's order (TSD-C RM 3-8).
function flightCtx(f) {
    const p = pf(f.cs);
    const routeOn = p.drawRoute || (!p.noRoute && (S.fd.drawRoutes || f.row?.drawRoute));
    return [
        [`${f.cs}  ${f.type || ''}`, null, { dis: true }], '-',
        ['Toggle Data Block', () => { p.db = !p.db; dirty = true; }, { check: () => !!p.db }],
        ['Toggle Org/Dest', () => { p.orgDest = !p.orgDest; if (p.orgDest) p.db = true; dirty = true; }, { check: () => !!p.orgDest }],
        ['Toggle Route', () => { p.routeText = !p.routeText; if (p.routeText) { p.db = true; routeWant.add(f.cs); } dirty = true; }, { check: () => !!p.routeText }],
        ['Toggle Draw Route', () => { if (routeOn) { p.drawRoute = false; p.noRoute = true; } else { p.drawRoute = true; p.noRoute = false; routeWant.add(f.cs); } dirty = true; }, { check: () => routeOn }],
        ['History', () => { p.hist = !p.hist; dirty = true; }, { check: () => !!p.hist }],
        ['Last TZ', null, { dis: true, title: 'The icon is already at the last reported position: the fused feed sends no separate TZ track message' }],
        ['Delete Aircraft Icon', () => { p.hidden = true; dirty = true; }],
        ['Lead Lines', () => { p.lead = !p.lead; dirty = true; }, { check: () => !!p.lead }],
        '-',
        ['Change Color', COLORS.map(([n, hex]) => [n, () => { p.color = hex || null; dirty = true; }])],
    ];
}
function itemCtx(it) {
    return [
        [it.label === false ? 'Show Label' : 'Hide Label', () => { it.label = it.label === false; save(); dirty = true; }],
        ['Center On', () => centerOn(it.lat ?? it.points[0][0], it.lon ?? it.points[0][1])],
        ['Remove Item', () => { S.items = S.items.filter(x => x !== it); save(); dirty = true; }],
    ];
}
function emptyCtx(sx, sy) {
    return [
        ['Center Here', () => { const [la, lo] = fromScreen(sx, sy); centerOn(la, lo); }],
        ['Undo Move/Zoom', undoView, { dis: !prevView }],
        '-',
        ['Select Flights...', openSelectFlights],
        ['Show Map Item...', openMapItems],
        ['Range Rings...', openRings],
    ];
}

// ── Input ─────────────────────────────────────────────────────────────────────
function pick(sx, sy, r = 10) {
    let best = null, bd = r * r;
    for (const f of visList) {
        const p = toScreen(f.lat, f.lon); const d = (p[0] - sx) ** 2 + (p[1] - sy) ** 2;
        if (d < bd) { bd = d; best = f; }
    }
    return best;
}
function pickItem(sx, sy) {
    for (const it of S.items) {
        if (it.type === 'Airway') continue;
        const p = toScreen(it.lat, it.lon); if ((p[0] - sx) ** 2 + (p[1] - sy) ** 2 < 64) return it;
    }
    return null;
}
const pointers = new Map();
let drag = null, pinch = null, moved = false, longPress = null;
cv.addEventListener('pointerdown', e => {
    cv.focus();
    cv.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    moved = false;
    if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), k, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
        drag = null; clearTimeout(longPress); return;
    }
    if (e.button === 0) {
        // RM 5-129: a TCF data block can be dragged to a new place.
        const box = tcfBoxAt(e.offsetX, e.offsetY);
        if (box) { const o = tcfMoved.get(box.key) || [0, 0]; drag = { box, x: e.offsetX, y: e.offsetY, ox: o[0], oy: o[1] }; return; }
        drag = { x: e.offsetX, y: e.offsetY, cx, cy };
        if (e.pointerType === 'touch') {
            longPress = setTimeout(() => { if (!moved) { drag = null; context(e.offsetX, e.offsetY, e.clientX, e.clientY); } }, 550);
        }
    }
});
cv.addEventListener('pointermove', e => {
    mouse = [e.offsetX, e.offsetY];
    if (anyBrowse()) dirty = true;
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
    if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const f = (pinch.k * d / pinch.d) / k;
        if (Math.abs(f - 1) > 0.01) zoomBy(f, pinch.mid[0], pinch.mid[1]);
        moved = true; return;
    }
    if (drag?.box) { moved = true; tcfMoved.set(drag.box.key, [drag.ox + e.offsetX - drag.x, drag.oy + e.offsetY - drag.y]); dirty = true; return; }
    if (drag) {
        const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
        if (!moved && Math.hypot(dx, dy) > 4) { moved = true; clearTimeout(longPress); remember(); }
        if (moved) { cx = drag.cx - dx / k; cy = drag.cy + dy / k; viewChanged(); }
        return;
    }
    const f = e.pointerType === 'mouse' ? pick(e.offsetX, e.offsetY) : null;
    const id = f ? f.id : null;
    if (id !== hover) { hover = id; dirty = true; }
    cv.style.cursor = f ? 'pointer' : 'default';
});
cv.addEventListener('pointerup', e => {
    clearTimeout(longPress);
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (drag && !moved && e.button === 0) {
        const f = pick(e.offsetX, e.offsetY, e.pointerType === 'touch' ? 22 : 10);
        if (f) openFlightDetail(f.cs);
    }
    drag = null;
});
cv.addEventListener('pointerleave', () => { if (hover) { hover = null; dirty = true; } });
cv.addEventListener('wheel', e => { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.offsetX, e.offsetY); }, { passive: false });
cv.addEventListener('contextmenu', e => { e.preventDefault(); context(e.offsetX, e.offsetY, e.clientX, e.clientY); });
function context(sx, sy, clx, cly) {
    const f = pick(sx, sy, 12);
    if (f) return showCtx(flightCtx(f), clx, cly);
    const it = pickItem(sx, sy);
    if (it) return showCtx(itemCtx(it), clx, cly);
    // RM 5-129: right-click a forecast polygon (or its block) to toggle that one data block.
    const box = tcfBoxAt(sx, sy), area = box ? null : tcfAreaAt(sx, sy);
    const key = box ? box.key : area ? tcfKey(area) : null;
    if (key && S.wx.tcfBlocks) return showCtx([['TCF', null, { dis: true }], ['Toggle Label', () => { if (tcfHidden.has(key)) tcfHidden.delete(key); else tcfHidden.add(key); dirty = true; }]], clx, cly);
    showCtx(emptyCtx(sx, sy), clx, cly);
}
function undoView() {
    if (!prevView) return;
    const cur = { cx, cy, k };
    ({ cx, cy, k } = prevView); prevView = cur; viewChanged();
}
function redraw() {
    layers.sectors.clear(); loadSectorsInView(); dirty = true;
}
function toggleWx() { S.wx.on = !S.wx.on; save(); refreshWx(); loadTcf(); syncTcfLegend(); dirty = true; }
// Quick keys follow the TSD-C Reference Manual 9.6 ch. 7 ("By Quick Key Order" and the per-menu
// tables). Keys whose function this TSD has no data or window for are not bound; docs/fidelity/tsd.md
// lists each one with its reason. Ctrl plus an overlay key toggles that overlay's labels.
let preZoom = null;
// The ARTCCs whose label point is on screen, else the one nearest the center.
function artccsInView() {
    const pts = layers.artccLbl.map(l => ({ id: l.id, p: toScreen(l.lat, l.lon) }));
    let list = pts.filter(x => onScreen(x.p, 0)).map(x => x.id);
    if (!list.length && pts.length) {
        pts.sort((u, v) => Math.hypot(u.p[0] - W / 2, u.p[1] - H / 2) - Math.hypot(v.p[0] - W / 2, v.p[1] - H / 2));
        list = [pts[0].id];
    }
    return list.filter(x => ARTCCS.includes(x));
}
function sectorKey(strata) {
    S.ov.sec[strata] = !S.ov.sec[strata];
    if (S.ov.sec[strata] && !S.ov.sectors.length) S.ov.sectors = artccsInView();
}
// A quick key on a three-state row steps it like its state button.
function cycleOv(group, c, browsable = true) { S.ov[group][c] = Ovl.cycle(S.ov[group][c], browsable); }
const anyBrowse = () => S.ov.airports === 'browse' || Ovl.NAV.some(c => S.ov.nav[c] === 'browse')
    || Ovl.FIX.some(c => S.ov.fix[c] === 'browse') || Ovl.SUA.some(t => S.ov.sua[t] === 'browse');
let suaPrefix = false;   // '[' was pressed: the next key picks the SUA row (RM ch. 7)
function initializeTsd() {
    if (!confirm('Initialize the TSD to its default state?')) return;
    for (const k2 of Object.keys(DEFAULTS)) S[k2] = structuredClone(DEFAULTS[k2]);
    remember(); fitConus(); viewChanged();
}
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeMenus(); hideCtx(); foundCs = null; dirty = true; return; }
    if (e.target.closest('input, textarea, select') || e.metaKey || e.altKey || SECTORS_PAGE) return;
    const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (key === '[' && !e.ctrlKey) { suaPrefix = true; e.preventDefault(); return; }
    if (e.ctrlKey && key === '[') { suaPrefix = 'lbl'; e.preventDefault(); return; }
    if (suaPrefix) {
        const lblOnly = suaPrefix === 'lbl'; suaPrefix = false;
        if (key === 'Shift' || key === 'Control') { suaPrefix = lblOnly ? 'lbl' : true; return; }
        const t = Ovl.SUA_KEYS[key];
        if (key === 'L' && !lblOnly) S.ov.grid = !S.ov.grid;
        else if (key === 'L') S.lbl.grid = !S.lbl.grid;
        else if (t && lblOnly) S.lbl['sua' + t] = !S.lbl['sua' + t];
        else if (t) cycleOv('sua', t);
        else if (key === '+' && !lblOnly) for (const x of Ovl.SUA) { if (x !== 'NSA') S.ov.sua[x] = 'on'; }
        else if (key === "'" && !lblOnly) for (const x of Ovl.SUA) S.ov.sua[x] = false;
        else return;
        e.preventDefault(); save(); ensureOverlays(); dirty = true; return;
    }
    const fk = Ovl.KEYS[key];
    if (fk) {
        if (e.ctrlKey) S.lbl[fk[0] + fk[1]] = !S.lbl[fk[0] + fk[1]]; else cycleOv(fk[0], fk[1]);
        e.preventDefault(); save(); ensureOverlays(); dirty = true; return;
    }
    if (e.ctrlKey) {
        // Labels: <Ctrl> + the overlay's key.
        if (key === 'Insert') { const on = !S.rings.some(r => r.label); S.rings.forEach(r => r.label = on); wins.get('rings')?.render?.(); }   // RM 7-8: range ring labels
        else {
            const lb = { A: 'artcc', J: 'jet', V: 'victor', Y: 'airports', L: 'secLOW', H: 'secHIGH', S: 'secSUPERHIGH', O: 'oceanic' }[key];
            if (!lb) return;
            S.lbl[lb] = !S.lbl[lb];
        }
    } else switch (key) {
        case 'A': S.ov.artcc = !S.ov.artcc; break;
        case 'B': { const on = S.ov.states || S.ov.countries; S.ov.states = !on; S.ov.countries = !on; break; }
        case 'D': redraw(); break;
        case 'E': openExamineAlerts(); break;
        case 'F': S.flights = !S.flights; break;
        case 'H': sectorKey('HIGH'); break;
        case 'I': initializeTsd(); break;
        case 'J': S.ov.jet = !S.ov.jet; break;
        case 'L': sectorKey('LOW'); break;
        case 'M': { const [la, lo] = fromScreen(mouse[0], mouse[1]); centerOn(la, lo); break; }
        case 'Q': if (confirm('Quit the TSD?')) { if (window.WsHost) window.WsHost.close(window); else location.href = '/'; } break;
        case 'S': sectorKey('SUPERHIGH'); break;
        case 'U': if (preZoom) { ({ cx, cy, k } = preZoom); preZoom = null; viewChanged(); } break;
        case 'V': S.ov.victor = !S.ov.victor; break;
        case 'W': toggleWx(); break;
        case 'X': undoView(); break;
        case 'Y': S.ov.airports = Ovl.cycle(S.ov.airports, true); break;
        case 'O': S.ov.oceanic = !S.ov.oceanic; break;
        case 'Z': { const [la, lo] = fromScreen(mouse[0], mouse[1]); preZoom = { cx, cy, k }; remember(); [cx, cy] = proj(la, lo); zoomBy(2); break; }
        case '%': toggleAlerts(); break;
        case '@': openFindFlight(); break;
        case '#': openMapItems(); break;
        case '|': S.fd.dataBlocks = !S.fd.dataBlocks; break;
        case '+': S.fd.orgDest = !S.fd.orgDest; break;
        case '&': S.fd.routeText = !S.fd.routeText; break;
        case '-': S.fd.drawRoutes = !S.fd.drawRoutes; break;
        case '_': S.fd.drawHist = !S.fd.drawHist; if (S.fd.drawHist) S.fd.collectHist = true; break;
        case '/': S.fd.leadLines = !S.fd.leadLines; break;
        case '\\': { const f = hover != null && flights.get(hover); if (!f) return; pf(f.cs).hidden = true; hover = null; break; }   // RM 7-10: Delete Flight Icon under the pointer
        case 'Insert': {
            // RM 7-8: rings around the pointer, with the Range Rings Defaults.
            const [la, lo] = fromScreen(mouse[0], mouse[1]);
            S.rings.push({ ...newRing(), loc: fmtLatLon(la, lo), lat: la, lon: lo });
            wins.get('rings')?.render?.(); break;
        }
        case 'Delete': ringUndo = { sets: S.rings.map((r, i) => [i, r]) }; S.rings = []; wins.get('rings')?.render?.(); break;
        case 'F1': openKeys(); break;
        default: return;
    }
    e.preventDefault(); save(); ensureOverlays(); loadSectorsInView(); dirty = true;
});

// ── Dialogs ───────────────────────────────────────────────────────────────────

function openMoveZoom() {
    win('movezoom', 'Move/Zoom', w => {
        const render = () => {
            const [la, lo] = fromScreen(W / 2, H / 2);
            w.body.innerHTML = `
              <div class="row"><span class="lbl">Lat:</span><input type="text" id="mzLat" value="${la.toFixed(4)}"></div>
              <div class="row"><span class="lbl">Lon:</span><input type="text" id="mzLon" value="${lo.toFixed(4)}"></div>
              <div class="row"><span class="lbl">Center on:</span><input class="id" type="text" id="mzId" placeholder="DCA"><button type="button" id="mzGo">Go</button></div>
              <div class="row"><span class="lbl">Range:</span><input type="number" id="mzR" value="${Math.round(rangeNm())}" min="5" max="4000"> NM</div>
              <div class="note" id="mzMsg"></div>`;
            w.body.querySelector('#mzGo').onclick = async () => {
                const id = w.body.querySelector('#mzId').value.trim(); if (!id) return;
                const r = await locate(id);
                if (!r) { w.body.querySelector('#mzMsg').textContent = id.toUpperCase() + ' not found'; return; }
                centerOn(r.lat, r.lon); render();
            };
        };
        w.render = render; render();
        foot(w, [['Apply', () => {
            const la = parseFloat(w.body.querySelector('#mzLat').value), lo = parseFloat(w.body.querySelector('#mzLon').value);
            const r = parseFloat(w.body.querySelector('#mzR').value);
            if (isFinite(la) && isFinite(lo)) centerOn(la, lo, isFinite(r) && r > 0 ? r : null);
        }], ['Reset', () => { remember(); fitConus(); viewChanged(); render(); }], ['Close', () => w.close()]]);
    });
}

function openMapItems() {
    win('mapitems', 'Show Map Item', w => {
        let sel = new Set();
        const render = () => {
            w.body.innerHTML = `
              <div>Enter identifiers (space separated):</div>
              <div class="row"><input type="text" id="miIn" style="width:230px;text-transform:uppercase" placeholder="DCA BWI J80 SWANN"></div>
              <div class="row"><button type="button" id="miAdd">Add Typed Items to List</button></div>
              <div>Map items to be shown:</div>
              <div class="list" id="miList">${S.items.map((it, i) => `<div data-i="${i}" class="${sel.has(i) ? 'sel' : ''}">${esc(it.id.padEnd(8))} ${esc(it.type)}</div>`).join('')}</div>
              <div class="row"><button type="button" id="miRm">Remove Selected</button></div>
              <div class="note" id="miMsg"></div>`;
            w.body.querySelector('#miList').onclick = e => { const d = e.target.closest('[data-i]'); if (!d) return; const i = +d.dataset.i; sel.has(i) ? sel.delete(i) : sel.add(i); render(); };
            w.body.querySelector('#miRm').onclick = () => { S.items = S.items.filter((_, i) => !sel.has(i)); sel = new Set(); save(); dirty = true; render(); };
            const add = async () => {
                const ids = w.body.querySelector('#miIn').value.toUpperCase().split(/[\s,]+/).filter(Boolean);
                const miss = [];
                for (const id of ids) {
                    if (S.items.some(x => x.id === id)) continue;
                    const r = await resolveIdent(id);
                    if (r) S.items.push(r); else miss.push(id);
                }
                save(); dirty = true; render();
                if (miss.length) w.body.querySelector('#miMsg').textContent = 'Not found: ' + miss.join(' ');
            };
            w.body.querySelector('#miAdd').onclick = add;
            w.body.querySelector('#miIn').onkeydown = e => { if (e.key === 'Enter') add(); };
        };
        w.render = render; render();
        foot(w, [['Close', () => w.close()]]);
    });
}

// Select Range Ring dialog (TSD-C RM 5-29..5-33): one row per set with Show, Label, Color,
// Location, Number (1-200, default 5) and Distance (1-3000 NM, default 20); File and Functions
// menus; row numbers select (Shift a range, Ctrl toggles); OK / Apply / Cancel.
let ringUndo = null;
const newRing = () => ({ loc: '', lat: null, lon: null, n: S.ringDef.n, sep: S.ringDef.sep, show: S.ringDef.show, label: S.ringDef.label, color: S.ringDef.color });
const fmtLatLon = (la, lo) => {
    const dm = (v, w) => { const t = Math.round(Math.abs(v) * 60); return String(Math.floor(t / 60)).padStart(w, '0') + String(t % 60).padStart(2, '0'); };
    return dm(la, 2) + '/' + dm(lo, 3);
};
// Location: an airport, fix, navaid, lat/lon (3545/14059, north and west) or fix-radial-
// distance (DCA360010). The radial is taken as true, since no variation is held for fixes.
async function locateRing(loc) {
    loc = loc.trim().toUpperCase();
    let m = loc.match(/^(\d{2})(\d{2})\/(\d{2,3})(\d{2})$/);
    if (m) return { lat: +m[1] + +m[2] / 60, lon: -(+m[3] + +m[4] / 60) };
    m = loc.match(/^([A-Z0-9]{2,5}?)(\d{3})(\d{3})$/);
    if (m) {
        const c = await locate(m[1]);
        if (!c) return null;
        const [lat, lon] = stepNm(c.lat, c.lon, +m[2] % 360, +m[3]);
        return { lat, lon };
    }
    const r = await locate(loc);
    return r ? { lat: r.lat, lon: r.lon } : null;
}
function openRings() {
    let rows = S.rings.map(r => ({ ...r }));
    let sel = [];                              // selected row indexes, in the order selected
    let anchor = null;
    win('rings', 'Select Range Ring', w => {
        const doc = () => w.el.ownerDocument;
        const commit = () => { S.rings = rows.map(r => ({ ...r })); save(); dirty = true; };
        const render = () => {
            w.body.innerHTML = `<div class="mon-menubar"><button type="button" class="rf"><u>F</u>ile</button><button type="button" class="rn">F<u>u</u>nctions</button></div>
              <div class="rr-scroll"><table class="grid rr-grid"><tr><th></th><th>Show</th><th>Label</th><th>Color</th><th>Location</th><th>Number</th><th>Distance</th></tr>
              ${rows.map((r, i) => `<tr class="${sel.includes(i) ? 'rr-sel' : ''}"><td class="rr-num" data-i="${i}">${i + 1}</td>
                <td><input type="checkbox" data-f="show" data-i="${i}" ${r.show ? 'checked' : ''}></td>
                <td><input type="checkbox" data-f="label" data-i="${i}" ${r.label ? 'checked' : ''}></td>
                <td><input type="color" data-f="color" data-i="${i}" value="${esc(r.color || S.colors.ring)}"></td>
                <td><input type="text" class="rr-loc" data-f="loc" data-i="${i}" value="${esc(r.loc)}" spellcheck="false"></td>
                <td><input type="number" data-f="n" data-i="${i}" min="1" max="200" value="${r.n}"></td>
                <td><input type="number" data-f="sep" data-i="${i}" min="1" max="3000" step="10" value="${r.sep}"></td></tr>`).join('')}</table></div>
              <div class="note" id="rrMsg"></div>`;
            w.body.querySelectorAll('[data-f]').forEach(inp => inp.onchange = () => {
                const r = rows[+inp.dataset.i], f = inp.dataset.f;
                if (f === 'show' || f === 'label') r[f] = inp.checked;
                else if (f === 'color') r.color = inp.value;
                else if (f === 'loc') { const v = inp.value.trim().toUpperCase(); if (v !== r.loc) { r.loc = v; r.lat = r.lon = null; } inp.value = v; }
                else if (f === 'n') r.n = Math.min(200, Math.max(1, Math.round(+inp.value) || 5));
                else r.sep = Math.min(3000, Math.max(1, Math.round(+inp.value) || 20));
            });
            w.body.querySelectorAll('.rr-num').forEach(td => td.onclick = e => {
                const i = +td.dataset.i;
                if (e.shiftKey && anchor != null) { sel = []; for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) sel.push(k); }
                else if (e.ctrlKey || e.metaKey) { sel = sel.includes(i) ? sel.filter(k => k !== i) : [...sel, i]; anchor = i; }
                else { sel = [i]; anchor = i; }
                render();
            });
            const near = b => { const r = b.getBoundingClientRect(); return [r.left, r.bottom]; };
            const saved = () => store.get(KEY + 'ringSets', {});
            w.body.querySelector('.rf').onclick = e => {
                const names = Object.keys(saved()).sort();
                dlgMenu([
                    ['Save...', () => {
                        const name = (doc().defaultView || window).prompt('Save range rings as:'); if (!name) return;
                        const all = saved(); all[name.trim()] = rows.map(r => ({ ...r })); store.set(KEY + 'ringSets', all);
                    }],
                    ['Recall', names.length ? names.map(n => [n, () => { rows = saved()[n].map(normRing); sel = []; commit(); render(); }]) : null],
                    ['Delete', names.length ? names.map(n => [n, () => { const all = saved(); delete all[n]; store.set(KEY + 'ringSets', all); }]) : null],
                ], ...near(e.currentTarget), doc());
            };
            w.body.querySelector('.rn').onclick = e => dlgMenu([
                ['Add', () => { rows.push(newRing()); render(); w.body.querySelectorAll('.rr-loc')[rows.length - 1]?.focus(); }],
                ['Copy', sel.length ? () => { rows = [...sel.map(i => ({ ...rows[i] })), ...rows]; sel = []; commit(); render(); } : null],
                ['Delete', sel.length ? () => { ringUndo = { sets: sel.map(i => [i, rows[i]]).sort((a, b) => a[0] - b[0]) }; rows = rows.filter((_, i) => !sel.includes(i)); sel = []; commit(); render(); } : null],
                ['Delete All', rows.length ? () => { ringUndo = { sets: rows.map((r, i) => [i, r]) }; rows = []; sel = []; commit(); render(); } : null],
                ['Undo Delete', ringUndo ? () => { for (const [i, r] of ringUndo.sets) rows.splice(Math.min(i, rows.length), 0, r); ringUndo = null; sel = []; commit(); render(); } : null],
                '-',
                ['Defaults...', openRingDefaults],
            ], ...near(e.currentTarget), doc());
        };
        w.render = () => { rows = S.rings.map(r => ({ ...r })); sel = []; render(); };
        render();
        const apply = async () => {
            const bad = [];
            for (const r of rows) {
                if (!r.loc || r.lat != null) continue;
                const p = await locateRing(r.loc);
                if (p) Object.assign(r, p); else bad.push(r.loc);
            }
            commit(); render();
            if (bad.length) { ringError(bad); return false; }
            return true;
        };
        foot(w, [['OK', async () => { if (await apply()) w.close(); }], ['Apply', apply], ['Cancel', () => w.close()]]);
    });
}
function ringError(bad) {
    win('rrErr', 'Error', w => {
        w.body.innerHTML = `<div class="fd">Location not recognized: ${esc(bad.join(', '))}<br>Enter an airport, fix, navaid, lat/lon (3545/14059) or fix-radial-distance (DCA360010).</div>`;
        foot(w, [['OK', () => w.close()]]);
        w.el.addEventListener('keydown', e => { if (e.key === 'Escape') w.close(); });
    }, { refresh: false });
}
function openRingDefaults() {
    win('rrDef', 'Range Rings Defaults', w => {
        const d = S.ringDef;
        w.body.innerHTML = `<div class="row"><label><input type="checkbox" id="rdShow" ${d.show ? 'checked' : ''}> Show</label>
            <label><input type="checkbox" id="rdLbl" ${d.label ? 'checked' : ''}> Label</label>
            <span class="lbl">Color:</span><input type="color" id="rdCol" value="${esc(d.color || S.colors.ring)}"></div>
          <div class="row"><span class="lbl">Number:</span><input type="number" id="rdN" min="1" max="200" value="${d.n}">
            <span class="lbl">Distance:</span><input type="number" id="rdS" min="1" max="3000" step="10" value="${d.sep}"></div>`;
        const q = id => w.body.querySelector('#' + id);
        okApplyCancel(w, () => {
            S.ringDef = { show: q('rdShow').checked, label: q('rdLbl').checked, color: q('rdCol').value,
                n: Math.min(200, Math.max(1, Math.round(+q('rdN').value) || 5)), sep: Math.min(3000, Math.max(1, Math.round(+q('rdS').value) || 20)) };
            save();
        });
    });
}

const ARTCCS = ['ZAB', 'ZAU', 'ZBW', 'ZDC', 'ZDV', 'ZFW', 'ZHU', 'ZID', 'ZJX', 'ZKC', 'ZLA', 'ZLC', 'ZMA', 'ZME', 'ZMP', 'ZNY', 'ZOA', 'ZOB', 'ZSE', 'ZTL'];
// Map Overlays dialog, laid out as the RM ch. 5 figure: groups in two columns, each row a state
// button (Show, Show on Browse, Deselected) and a Label box, then OK / Apply / Cancel. Grayed rows
// have no data source here (docs/fidelity/tsd.md). The ARTCC picker under Sectors is ours: the
// real TSD draws its adapted sectors without one.
function openOverlays() {
    win('overlays', 'Map Overlays', w => {
        let ov = structuredClone(S.ov), lbl = structuredClone(S.lbl);
        const get = path => path.split('.').reduce((o, x) => o?.[x], ov);
        const set = (path, v) => { const ks = path.split('.'); const last = ks.pop(); ks.reduce((o, x) => o[x], ov)[last] = v; };
        // [name, state path, label key, browse?, disabled?]
        const L = [
            ['Airports', [['Pacing', null, null, true, true], ['All', 'airports', 'airports', true]]],
            ['NAVAIDs', [['High', 'nav.H', 'navH', true], ['Low', 'nav.L', 'navL', true], ['Terminal', 'nav.T', 'navT', true], ['Other', 'nav.O', 'navO', true]]],
            ['Fixes', [['Departure', 'fix.D', 'fixD', true], ['Arrival', 'fix.A', 'fixA', true], ['Enroute', 'fix.E', 'fixE', true]]],
            ['Airways', [['Jet', 'jet', 'jet'], ['Victor', 'victor', 'victor']]],
            ['Misc', [['Boundaries', 'states', null], ['Lat/Long Grid', 'grid', 'grid']]],
        ];
        const R = [
            ['ARTCCs', [['All', 'artcc', 'artcc']]],
            ['Sectors', [['Low', 'sec.LOW', 'secLOW'], ['High', 'sec.HIGH', 'secHIGH'], ['Superhigh', 'sec.SUPERHIGH', 'secSUPERHIGH'], ['Oceanic', 'oceanic', 'oceanic']]],
            ['TRACONs', [['All', null, null, false, true]]],
            ['SUAs', Ovl.SUA.map(t => [Ovl.SUA_NAMES[t], 'sua.' + t, 'sua' + t, true, t === 'NSA'])],
        ];
        const mark = v => v === 'browse' ? '\u2192' : v ? '\u2713' : '';
        const row = ([n, path, lb, , dis]) => `<tr class="${dis ? 'dis' : ''}"><td><button type="button" class="ovst" ${dis || !path ? 'disabled' : `data-st="${path}"`}>${path ? mark(get(path)) : ''}</button></td>
            <td class="l">${n}</td><td><input type="checkbox" ${dis || !lb ? 'disabled' : `data-lb="${lb}"`} ${lb && lbl[lb] ? 'checked' : ''}> Label</td></tr>`;
        const col = groups => groups.map(([g2, rows]) => `<fieldset><legend>${g2}</legend><table class="ovtab">${rows.map(row).join('')}</table>
            ${g2 === 'Sectors' ? `<div class="row ovart">${ARTCCS.map(x => `<label><input type="checkbox" data-sec="${x}" ${ov.sectors.includes(x) ? 'checked' : ''}>${x}</label>`).join('')}</div>` : ''}</fieldset>
            ${g2 === 'TRACONs' ? `<fieldset><legend>Sector Overlays Drawn</legend><label><input type="radio" name="ovDrawn" checked> Current</label>
              <label class="dis"><input type="radio" name="ovDrawn" disabled> Baseline</label></fieldset>` : ''}`).join('');
        const browsable = path => [...L, ...R].some(([, rows]) => rows.some(r => r[1] === path && r[3]));
        const render = () => {
            w.body.innerHTML = `<div class="ovcols"><div>${col(L)}</div><div>${col(R)}</div></div>`;
            w.body.querySelectorAll('[data-st]').forEach(b2 => b2.onclick = () => {
                const path = b2.dataset.st;
                const v = Ovl.cycle(get(path), browsable(path));
                set(path, browsable(path) ? v : !!v);
                if (path === 'states') ov.countries = ov.states;
                b2.textContent = mark(get(path));
            });
            w.body.querySelectorAll('[data-lb]').forEach(c => c.onchange = () => { lbl[c.dataset.lb] = c.checked; });
            w.body.querySelectorAll('[data-sec]').forEach(c => c.onchange = () => {
                ov.sectors = c.checked ? [...new Set([...ov.sectors, c.dataset.sec])] : ov.sectors.filter(x => x !== c.dataset.sec);
            });
        };
        w.render = null; render();
        okApplyCancel(w, () => {
            if (Ovl.SEC.some(x => ov.sec[x]) && !ov.sectors.length) ov.sectors = artccsInView();
            S.ov = structuredClone(ov); S.lbl = structuredClone(lbl); save(); ensureOverlays(); dirty = true;
            ov = structuredClone(S.ov); render();
        });
    });
}

function openSelectFlights() {
    win('select', 'Select Flights', w => {
        let rows = structuredClone(S.filters);
        const blank = () => ({ show: true, color: '#00FF00', arr: '', dep: '', db: false, showRoute: false, drawRoute: false, filter: false });
        if (!rows.length) rows.push(blank());
        const render = () => {
            w.body.innerHTML = `<table class="grid"><tr><th></th><th>Show</th><th>Color</th><th>Arrival</th><th>Departure</th><th>Data Block</th><th>Show Route</th><th>Draw Route</th><th>Filter</th><th></th></tr>
              ${rows.map((r, i) => `<tr data-i="${i}"><td>${i + 1}</td>
                <td><input type="checkbox" data-f="show" ${r.show ? 'checked' : ''}></td>
                <td><input type="color" data-f="color" value="${esc(r.color)}"></td>
                <td><input type="text" data-f="arr" value="${esc(r.arr)}" placeholder="any"></td>
                <td><input type="text" data-f="dep" value="${esc(r.dep)}" placeholder="any"></td>
                <td><input type="checkbox" data-f="db" ${r.db ? 'checked' : ''}></td>
                <td><input type="checkbox" data-f="showRoute" ${r.showRoute ? 'checked' : ''}></td>
                <td><input type="checkbox" data-f="drawRoute" ${r.drawRoute ? 'checked' : ''}></td>
                <td><input type="checkbox" data-f="filter" ${r.filter ? 'checked' : ''}></td>
                <td><button type="button" data-rm="${i}">&#10005;</button></td></tr>`).join('')}</table>
              <div class="row"><button type="button" id="sfAdd">+ Add Row</button></div>
              <div class="note">Arrival and Departure take airports, space separated (ATL DFW, or KATL); a trailing * matches a prefix. With both filled, a row matches flights from Departure to Arrival; the same airport in both matches its arrivals and departures. The first matching row sets a flight's color. When any row has Filter checked, only flights matching a filter row are displayed.</div>`;
            w.body.querySelectorAll('tr[data-i]').forEach(tr => {
                const r = rows[+tr.dataset.i];
                tr.querySelectorAll('[data-f]').forEach(inp => inp.oninput = () => {
                    r[inp.dataset.f] = inp.type === 'checkbox' ? inp.checked : inp.type === 'text' ? inp.value.toUpperCase().trim() : inp.value;
                });
            });
            w.body.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { rows.splice(+b.dataset.rm, 1); render(); });
            w.body.querySelector('#sfAdd').onclick = () => { rows.push(blank()); render(); };
        };
        render();
        okApplyCancel(w, () => {
            S.filters = rows.filter(r => r.arr || r.dep).map(r => ({ ...r }));
            for (const r of S.filters) if (r.drawRoute || r.showRoute) for (const f of flights.values()) if (!f.gnd && classify(f) === r) routeWant.add(f.cs);
            save(); dirty = true;
        });
    });
}

// Typed filters follow vatflow's Flight Count (parseFilterSpec in its shared/command-center.js,
// used with the author's permission): "ARR EWR", "DEP JFK", "FROM BOS TO DCA", or a bare
// airport for both directions. Each becomes a Select Flights row with its own color. Actv counts
// the airborne flights the stream holds (the view plus its margin), Visib the ones on screen.
const COUNT_COLORS = ['#FF0000', '#00FFFF', '#FF00FF', '#00FF00', '#FF9900', '#FFFF00', '#6699FF', '#FFFFFF'];
function parseCountSpec(text) {
    const t = String(text || '').trim().toUpperCase().split(/\s+/).filter(Boolean);
    if (!t.length) return { err: '' };
    if (t[0] === 'MIL') return { err: 'MIL is not available: the feed does not say which flights are military.' };
    let arr = '', dep = '';
    if (t[0] === 'ARR' && t[1]) arr = t.slice(1).join(' ');
    else if (t[0] === 'DEP' && t[1]) dep = t.slice(1).join(' ');
    else if (t[0] === 'FROM' && t[1]) { dep = t[1]; if (t[2] === 'TO' && t[3]) arr = t[3]; }
    else arr = dep = t.join(' ');
    if (/(^|\s)Z[A-Z]{2}(\s|$)/.test(arr + ' ' + dep)) return { err: 'Centers are not available here yet; use airports (K* for every US field).' };
    return { arr, dep };
}
function openFlightCount() {
    win('count', 'Flight Count', w => {
        w.body.innerHTML = `<div class="row"><span class="lbl">Add:</span><input type="text" id="fcIn" placeholder="ARR EWR, DEP JFK, FROM BOS TO DCA" style="width:16em"><button type="button" id="fcAdd">Add</button></div>
            <div class="note" id="fcMsg"></div><div id="fcTbl"></div>`;
        const render = () => {
            const air = [...flights.values()].filter(f => !(f.gs != null && f.gs < 40) && !perFlight.get(f.cs)?.hidden);
            const vis = visibleFlights().filter(f => onScreen(toScreen(f.lat, f.lon), 0));
            const rows = S.filters.filter(r => r.show && (r.arr || r.dep));
            w.body.querySelector('#fcTbl').innerHTML = `<table class="grid"><tr><th>Dep</th><th>Arr</th><th>Actv</th><th>Visib</th><th></th></tr>
              <tr><td class="l">ALL</td><td class="l">ALL</td><td>${air.length.toLocaleString()}</td><td>${vis.length.toLocaleString()}</td><td></td></tr>
              ${rows.map(r => `<tr><td class="l"><span style="color:${esc(r.color)};background:#000;padding:0 3px">&#9632;</span> ${esc(r.dep || 'ALL')}</td><td class="l">${esc(r.arr || 'ALL')}</td>
                <td>${air.filter(f => rowHit(f, r)).length}</td><td>${vis.filter(f => f.row === r).length}</td>
                <td><button type="button" data-del="${S.filters.indexOf(r)}" title="Remove this row">&times;</button></td></tr>`).join('')}
              <tr><td class="l" colspan="2">In stream (view)</td><td colspan="3">${shownN.toLocaleString()}</td></tr>
              <tr><td class="l" colspan="2">NAS total</td><td colspan="3">${totalN.toLocaleString()}</td></tr></table>`;
            w.body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { S.filters.splice(+b.dataset.del, 1); save(); dirty = true; render(); });
        };
        const add = () => {
            const inp = w.body.querySelector('#fcIn'), msg = w.body.querySelector('#fcMsg');
            const spec = parseCountSpec(inp.value);
            if (spec.err !== undefined) { msg.textContent = spec.err; return; }
            const n = S.filters.length;
            S.filters.push({ show: true, color: COUNT_COLORS[n % COUNT_COLORS.length], arr: spec.arr, dep: spec.dep,
                db: false, showRoute: false, drawRoute: false, filter: false });
            save(); dirty = true; inp.value = ''; msg.textContent = ''; render();
        };
        w.body.querySelector('#fcAdd').onclick = add;
        w.body.querySelector('#fcIn').onkeydown = e => { if (e.key === 'Enter') add(); };
        w.render = render; render();
        const t = setInterval(render, 2000); w.onClose = () => clearInterval(t);
        foot(w, [['Close', () => w.close()]]);
    });
}

function toggleAlerts() { S.alerts.on = !S.alerts.on; save(); loadAlerts(); dirty = true; }
function openSelectAlerts() {
    win('selalert', 'Select Alerts', w => {
        const a = structuredClone(S.alerts);
        const from = alertLoad ? Date.parse(alertLoad.from) : null, nb = alertLoad?.bins || 9;
        let bins = `<option value="-1">Worst in the next 2 hours</option>`;
        for (let i = 0; i < nb; i++) bins += `<option value="${i}" ${a.bin === i ? 'selected' : ''}>${from ? zt(from + i * 900000) + 'Z' : '+' + i * 15 + ' min'}</option>`;
        w.body.innerHTML = `
          <div class="row"><label><input type="checkbox" id="saOn" ${a.on ? 'checked' : ''}> Show sector alerts on the map</label></div>
          <div class="row"><span class="lbl">Time:</span><select id="saBin">${bins}</select></div>
          <div class="row"><span class="lbl">Default MAP:</span><input type="number" id="saMap" min="1" max="99" value="${a.map}" style="width:4em"></div>
          <div class="row"><label><input type="checkbox" id="saFill" ${a.fill ? 'checked' : ''}> Fill alerted sectors</label></div>
          <div class="row"><label><input type="checkbox" id="saApts" ${a.apts !== false ? 'checked' : ''}> Airports: All</label></div>
          <div class="lbl">ARTCCs (none checked = all):</div>
          <div class="row" style="max-width:330px">${ARTCCS.map(c => `<label><input type="checkbox" data-ac="${c}" ${a.artccs.includes(c) ? 'checked' : ''}>${c}</label>`).join('')}</div>
          <div class="note" style="max-width:330px">Red: the airborne flights TFMS predicts in a sector exceed its MAP. Yellow: airborne plus proposed do. MAP values are local adaptation and are not in the SWIM feed: a sector uses the MAP set for it (or its center) in the NAS Monitor, else the default above.</div>
          <div class="note" style="max-width:330px">Airports alert on arrivals and departures separately, on the flights projected in each quarter hour: red when the active ones exceed the MAP, yellow when all do. An airport's MAP is the one set in the NAS Monitor, else its published AAR/ADR per quarter hour; airports with neither cannot alert.</div>`;
        okApplyCancel(w, () => {
            const b = w.body;
            S.alerts = { on: b.querySelector('#saOn').checked, bin: +b.querySelector('#saBin').value,
                map: Math.max(1, Math.min(99, +b.querySelector('#saMap').value || 18)), fill: b.querySelector('#saFill').checked,
                artccs: [...b.querySelectorAll('[data-ac]:checked')].map(c => c.dataset.ac),
                apts: b.querySelector('#saApts').checked };
            save(); computeAlerts(); loadAlerts(); dirty = true;
        });
    });
}
function openExamineAlerts() {
    win('exalert', 'Examine Alerts', w => {
        const render = () => {
            if (!alertLoad) { w.body.innerHTML = `<div class="note">${esc(alertErr || 'Loading...')}</div>`; return; }
            const from = Date.parse(alertLoad.from), nb = alertLoad.bins;
            const hdr = Array.from({ length: nb }, (_, i) => `<th>${zt(from + i * 900000)}</th>`).join('');
            const body = alertRows.map((r, i) => `<tr data-i="${i}" class="click"><td class="l al-${r.level}">${esc(r.name)}</td><td>${r.map}</td>${
                r.bins.map(b => `<td class="al-${b.level}" title="Peak ${b.active + b.proposed} in the sector at once, ${b.active} of them airborne (peak one-minute counts)">${b.active}/${b.active + b.proposed}</td>`).join('')}</tr>`).join('');
            const abody = aptAlertRows.map((a, i) => ['A', 'D'].map(side => {
                const sd = a.sides[side];
                return `<tr data-a="${i}" class="click"><td class="l al-${sd.bins.some(b => b.level !== 'green') ? sd.bins.reduce((w, b) => ALERT_RANK[b.level] > ALERT_RANK[w] ? b.level : w, 'green') : 'green'}">${esc(a.apt)}(${side})</td><td>${sd.map ?? ''}</td>${
                    sd.bins.map(b => `<td class="al-${b.level}" title="${b.active + b.proposed} ${side === 'A' ? 'arrivals' : 'departures'} projected in the quarter hour, ${b.active} active">${b.active}/${b.active + b.proposed}</td>`).join('')}</tr>`;
            }).join('')).join('');
            w.body.innerHTML = (body
                ? `<table class="grid"><tr><th>Sector</th><th>MAP</th>${hdr}</tr>${body}</table>
                   <div class="note">Cells are the peak one-minute counts in each quarter hour (Z), airborne/all flights. Click a row to center on the sector.</div>`
                : `<div class="note">No sector is over its MAP in the next 2 hours${S.alerts.artccs.length ? ' in ' + esc(S.alerts.artccs.join(' ')) : ''}.</div>`)
                + (S.alerts.apts === false ? '' : abody
                    ? `<table class="grid"><tr><th>Airport</th><th>MAP</th>${hdr}</tr>${abody}</table>
                       <div class="note">Arrivals (A) and departures (D) projected in each quarter hour, active/all.</div>`
                    : `<div class="note">No airport is over its MAP in the next 2 hours.</div>`)
                + (alertErr ? `<div class="note">${esc(alertErr)}</div>` : '');
            w.body.querySelectorAll('tr[data-a]').forEach(tr => tr.onclick = () => {
                const a = aptAlertRows[+tr.dataset.a];
                if (a?.lat != null) centerOn(a.lat, a.lon, 60);
            });
            w.body.querySelectorAll('tr[data-i]').forEach(tr => tr.onclick = () => {
                const e = alertPoly(alertRows[+tr.dataset.i]);
                if (e?.lat != null) centerOn(e.lat, e.lon, 120);
            });
            fit(w);
        };
        w.render = render; render(); loadAlerts();
        foot(w, [['Refresh', () => loadAlerts()], ['Close', () => w.close()]]);
    });
}
function openAptStatus() {
    win('aptstat', 'Airport Status', w => {
        const render = () => {
            if (!aptStatus) { w.body.innerHTML = `<div class="note">${esc(aptStatusErr || 'Loading...')}</div>`; return; }
            const rows = [...(aptStatus.airports || [])].sort((a, b) => STATUS_RANK[b.color] - STATUS_RANK[a.color] || a.apt.localeCompare(b.apt));
            const bad = rows.filter(a => a.color !== 'green');
            const sw = c => `<span style="color:${STATUS_RGB[c]};background:#000;padding:0 3px">&#9632;</span>`;
            w.body.innerHTML = `<div class="row"><label><input type="checkbox" id="asMap" ${S.aptStatus ? 'checked' : ''}> Show on map</label>
                <label><input type="checkbox" id="asAll" ${w.all ? 'checked' : ''}> List normal airports too</label></div>
              <table class="grid"><tr><th>Airport</th><th>Status</th><th>Avg hold</th><th>Max</th><th>Held</th><th>EDCTs</th></tr>
              ${(w.all ? rows : bad).map(a => `<tr data-a="${esc(a.apt)}" class="click"><td class="l">${sw(a.color)} ${esc(a.apt)}</td><td class="l">${esc(a.reason)}</td>
                <td>${a.avgHoldMin ? a.avgHoldMin.toFixed(1) : ''}</td><td>${a.maxHoldMin ? Math.round(a.maxHoldMin) : ''}</td>
                <td>${a.metered ? a.held + '/' + a.metered : ''}</td><td>${a.edcts || ''}</td></tr>`).join('')}</table>
              ${bad.length ? '' : `<div class="note">All ${rows.length} airports with metering, EDCTs or a ground stop read normal.</div>`}
              <div class="note" style="max-width:420px">${(aptStatus.legend || []).map(l => `${sw(l.color)} ${esc(l.text)}`).join('<br>')}</div>
              <div class="note" style="max-width:420px">From TBFM airborne holding (average of flights held a minute or more), EDCTs to the field still on the ground (3 or more), and TFMS ground stops. Taxi delays and closures are not in the feed yet.</div>`;
            w.body.querySelector('#asMap').onchange = e => { S.aptStatus = e.target.checked; save(); dirty = true; };
            w.body.querySelector('#asAll').onchange = e => { w.all = e.target.checked; render(); };
            w.body.querySelectorAll('tr[data-a]').forEach(tr => tr.onclick = () => {
                const a = rows.find(x => x.apt === tr.dataset.a); if (a?.lat != null) centerOn(a.lat, a.lon, 150);
            });
            fit(w);
        };
        w.render = render; render(); loadAptStatus();
        foot(w, [['Refresh', () => loadAptStatus()], ['Close', () => w.close()]]);
    });
}

// The RAPT table (see tsd/rapt.js for its sources). TFMS sends it for the RAPT metroplexes only.
function openRapt() {
    win('rapt', 'RAPT Departure Routes', w => {
        const R = window.TsdRapt;
        let routes = null, err = '', apt = '';
        const cell = (r, t) => {
            const c = (r.cells || []).find(x => x.time === t), k = c && R.status(c.status);
            if (!c) return '<td></td>';
            if (!k) return `<td title="status ${esc(c.status || 'not sent')}">--</td>`;
            const [name, bg, why] = R.STATUS[k];
            return `<td style="background:${bg};color:${k === 'YELLOW' ? '#000' : '#fff'};min-width:44px;text-align:center" title="${esc(name + ': ' + why)}">${esc(R.cellText(c))}</td>`;
        };
        const hm = t => { const d = new Date(t); return isNaN(d) ? esc(String(t).replace(':', '')) : d.toISOString().slice(11, 16).replace(':', ''); };
        const render = () => {
            if (!routes) { w.body.innerHTML = `<div class="note">${esc(err || 'Loading...')}</div>`; return; }
            const ms = R.metroplexes(routes);
            if (!ms.includes(apt)) apt = ms[0] || '';
            const rows = routes.filter(r => r.metroplex === apt), cols = R.columns(rows);
            w.body.innerHTML = !rows.length ? '<div class="note">TFMS has sent no RAPT timelines in the last 30 minutes.</div>'
                : `<div class="row"><span class="lbl">City:</span><select id="rpApt">${ms.map(m => `<option${m === apt ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select>
                    <span class="note">CIWS ${rows[0].productTime ? hm(rows[0].productTime) + 'Z' : 'time not sent'}</span></div>
                  <table class="grid"><tr><th>Route</th><th>Trend</th><th title="Post-impact green timer">PIG</th>${cols.map(t => `<th>${hm(t)}</th>`).join('')}</tr>
                  ${rows.map(r => `<tr><td class="l">${esc(r.route)}</td><td class="l">${esc(r.trend || '')}</td><td>${+r.pig >= 0 ? esc(r.pig || '') : ''}</td>${cols.map(t => cell(r, t)).join('')}</tr>`).join('')}</table>
                  <div class="note">${Object.values(R.STATUS).map(([n, c]) => `<span style="color:${c};background:#000;padding:0 3px">&#9632;</span> ${n}`).join(' &nbsp; ')}. Yellow and red cells give the echo top and where the blockage is met.</div>`;
            const sel = w.body.querySelector('#rpApt');
            if (sel) sel.onchange = () => { apt = sel.value; render(); };
            fit(w);
        };
        const load = () => fetch('/api/tfms/rapt', { cache: 'no-store' }).then(r => r.json())
            .then(d => { routes = d.routes || []; render(); }).catch(() => { err = 'RAPT data is not available.'; render(); });
        w.render = render; render(); load();
        const timer = SwimLive.every(load, 60000);
        w.onClose = () => clearInterval(timer);
        foot(w, [['Refresh', load], ['Close', () => w.close()]]);
    });
}

function openSchedSua() {
    win('schedsua', 'Select Scheduled SUA', w => {
        const F = S.schedSua, hid = new Set(F.hidden);
        const f = { type: F.type, artcc: F.artcc, lo: F.lo, hi: F.hi, ahead: F.ahead || 0, sched: F.sched || '' };
        const render = () => {
            const list = suaStatus && Sched.filter(suaStatus, f, Date.now());
            const fac = [...new Set((suaStatus || []).map(r => r.artcc).filter(Boolean))].sort();
            const opt = (vals, cur) => vals.map(([v, n]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(n)}</option>`).join('');
            w.body.innerHTML = `<div class="row"><span class="lbl">Look Ahead:</span><select id="ssK">${opt([['0', 'All'], ...[2, 4, 6, 12, 24, 36, 48].map(h => [String(h), h + ' hours'])], String(f.ahead))}</select>
                <span class="lbl">Type:</span><select id="ssT">${opt([['', 'All'], ...Object.entries(Sched.TYPES)], f.type)}</select>
                <span class="lbl">ARTCC:</span><select id="ssA">${opt([['', 'All'], ...fac.map(x => [x, x])], f.artcc)}</select>
                <span class="lbl">Altitude:</span><input class="id" type="text" id="ssL" size="3" value="${String(f.lo).padStart(3, '0')}"><input class="id" type="text" id="ssH" size="3" value="${String(f.hi).padStart(3, '0')}">
                <span class="lbl">Schedule:</span><select id="ssS">${opt([['', 'All'], ['S', 'Static'], ['D', 'Dynamic']], f.sched)}</select></div>` +
                (!list ? `<div class="note">${suaStatusErr ? 'SUA status is not available.' : 'Loading...'}</div>`
                    : !list.length ? `<div class="note">${suaStatus.length ? 'No SUA matches the filters.' : 'ERAM has sent no SUA status in the last 24 hours.'}</div>`
                        : `<table class="grid"><tr><th>Show</th><th>Name</th><th>Type</th><th>Start Time</th><th>End Time</th><th>ARTCC</th><th>Floor</th><th>Ceiling</th><th>Schedule</th><th>Controlling Agency</th><th>Last Update</th></tr>
                    ${Sched.lines(list).map(({ r, s }) => `<tr><td><input type="checkbox" data-n="${esc(Sched.group(r, s))}"${hid.has(Sched.group(r, s)) ? '' : ' checked'}></td><td class="l">${esc(r.name)}</td><td title="${esc(Sched.TYPES[r.type] || '')}">${esc(r.type)}</td><td>${s ? Sched.ddhhmm(s.from) : ''}</td><td>${s ? Sched.ddhhmm(s.to) : ''}</td><td>${esc(r.artcc)}</td><td>${esc(s && s.lo ? Sched.fl(s.lo) : r.floor)}</td><td>${esc(s && s.hi ? Sched.fl(s.hi) : r.ceiling)}</td><td title="${esc('ERAM status: ' + (r.status || 'not sent'))}">${s ? { S: 'STATIC', D: 'DYNAMIC' }[s.type] || esc(s.type || '') : r.state === 'ON' ? 'ACTIVE' : ''}</td><td></td><td>${Sched.ddhhmm(r.seen)}</td></tr>`).join('')}</table>`) +
                `<div class="note">Areas ERAM has reported in the last 24 hours. Controlling agency is not on the feed, and some areas come with no schedule.${list && list.some(r => !r.shapes.length) ? ' An area with no type has no matching shape and is not drawn.' : ''}</div>`;
            const on = (id, fn) => { w.body.querySelector(id).onchange = e => { fn(e.target.value); render(); }; };
            const alt = (v, old) => /^\d{1,3}$/.test(v.trim()) && +v <= 600 ? +v : old;
            on('#ssK', v => { f.ahead = +v; }); on('#ssS', v => { f.sched = v; });
            on('#ssT', v => { f.type = v; }); on('#ssA', v => { f.artcc = v; });
            on('#ssL', v => { f.lo = alt(v, f.lo); }); on('#ssH', v => { f.hi = alt(v, f.hi); });
            w.body.querySelectorAll('[data-n]').forEach(c => { c.onchange = () => { if (c.checked) hid.delete(c.dataset.n); else hid.add(c.dataset.n); render(); }; });
            fit(w);
        };
        const apply = () => { Object.assign(F, f, { hidden: [...hid] }); save(); dirty = true; };
        w.render = render; render(); setTimeout(loadSuaStatus);
        foot(w, [['OK', () => { apply(); w.close(); }], ['Apply', apply], ['Cancel', () => w.close()]]);
    });
}

function openFindFlight() {
    win('find', 'Find Flight', w => {
        w.body.innerHTML = `<div class="row"><span class="lbl">Callsign:</span><input class="id" type="text" id="ffCs"><button type="button" id="ffGo">Find</button></div>
            <div class="row"><label><input type="checkbox" id="ffCenter" checked> Center on flight</label></div><div class="note" id="ffMsg"></div>`;
        const go = () => {
            const q = w.body.querySelector('#ffCs').value.trim().toUpperCase(); if (!q) return;
            const f = [...flights.values()].find(x => x.cs === q) || [...flights.values()].find(x => x.cs.startsWith(q));
            if (!f) { w.body.querySelector('#ffMsg').textContent = q + ' is not in the current view. Zoom out (I) and try again.'; return; }
            foundCs = f.cs; dirty = true;
            if (w.body.querySelector('#ffCenter').checked) centerOn(f.lat, f.lon);
            w.body.querySelector('#ffMsg').textContent = `${f.cs} found, highlighted until Clear or Esc.`;
        };
        w.body.querySelector('#ffGo').onclick = go;
        w.body.querySelector('#ffCs').onkeydown = e => { if (e.key === 'Enter') go(); };
        foot(w, [['Clear', () => { foundCs = null; dirty = true; }], ['Close', () => w.close()]]);
        setTimeout(() => w.body.querySelector('#ffCs').focus(), 0);
    });
}

function openFlightDisplay() {
    win('fdisp', 'Customize Flight Display', w => {
        const d = structuredClone(S.fd);
        w.body.innerHTML = `
          <fieldset><legend>Show</legend>
            <div><label><input type="checkbox" data-f="dataBlocks"> Data Blocks (all flights)</label></div>
            <div><label><input type="checkbox" data-f="orgDest"> Origin / Destination</label></div>
            <div><label><input type="checkbox" data-f="routeText"> Route Text</label></div></fieldset>
          <fieldset><legend>Draw</legend>
            <div><label><input type="checkbox" data-f="drawRoutes"> Draw Routes (all flights, first ${ROUTE_ALL_CAP})</label></div>
            <div class="row"><label><input type="checkbox" data-f="leadLines"> Lead Lines</label> Lead time: <input type="number" data-n="leadMin" min="1" max="60"> min</div></fieldset>
          <fieldset><legend>History</legend>
            <div class="row"><label><input type="checkbox" data-f="collectHist"> Collect History</label> Interval: <input type="number" data-n="histMin" min="1" max="30"> min</div>
            <div><label><input type="checkbox" data-f="drawHist"> Draw History</label></div></fieldset>`;
        w.body.querySelectorAll('[data-f]').forEach(c => { c.checked = !!d[c.dataset.f]; c.onchange = () => { d[c.dataset.f] = c.checked; }; });
        w.body.querySelectorAll('[data-n]').forEach(c => { c.value = d[c.dataset.n]; c.oninput = () => { const v = parseInt(c.value, 10); if (v > 0) d[c.dataset.n] = v; }; });
        okApplyCancel(w, () => { S.fd = structuredClone(d); save(); dirty = true; });
    });
}

function openAltFilter() {
    win('alt', 'Altitude Filter', w => {
        w.body.innerHTML = `<div><label><input type="checkbox" id="afOn" ${S.alt.on ? 'checked' : ''}> Filter by altitude</label></div>
          <div class="row"><span class="lbl">Low (FL):</span><input type="number" id="afLo" value="${S.alt.lo}" min="0" max="999"></div>
          <div class="row"><span class="lbl">High (FL):</span><input type="number" id="afHi" value="${S.alt.hi}" min="0" max="999"></div>`;
        okApplyCancel(w, () => {
            S.alt = { on: w.body.querySelector('#afOn').checked, lo: +w.body.querySelector('#afLo').value || 0, hi: +w.body.querySelector('#afHi').value || 600 };
            save(); dirty = true;
        });
    });
}

// Select Weather, Legacy version (RM 5-121..5-130, figure p. 5-122). NOWRAD is drawn from NOAA
// MRMS (the NOWRAD mosaic is not public); Canadian and San Juan NOWRAD, the NOWRAD legend, NCWF,
// lightning, TOPS and the jet stream have no feed here and are grayed. The CCFP section is the
// TCF, its successor, with the TCF's own 4, 6 and 8 hour forecasts.
function openWeather() {
    win('wx', 'Select Weather', w => {
        const wx = structuredClone(S.wx);
        const dis = why => `class="dis" title="${esc(why)}"`;
        const lead = tcf ? Tcf.leadHours(tcf.issue, tcf.valid) : [];
        const hrs = [0, 1, 2].map(i => lead[i] != null ? lead[i] + 'hr' : [4, 6, 8][i] + 'hr');
        w.body.innerHTML = `<div class="row"><span class="lbl">Select</span>
            <label ${dis('CIWS is not public')}><input type="radio" name="wxSet" disabled> CIWS</label>
            <label><input type="radio" name="wxSet" checked> Legacy</label></div>
          <fieldset><legend>NOWRAD</legend>
            <div class="row">Show</div>
            <div class="row"><label><input type="checkbox" id="wxNow" ${wx.nowrad !== false ? 'checked' : ''}> CONUS Nowrad</label></div>
            <div class="row"><label ${dis('No Canadian radar mosaic here')}><input type="checkbox" disabled> CANADIAN Nowrad</label></div>
            <div class="row"><label ${dis('No San Juan radar mosaic here')}><input type="checkbox" disabled> SAN JUAN Nowrad</label></div>
            <div class="row"><span class="lbl">Product:</span><select id="wxL">
              <option value="mrms_a2m" ${wx.layer === 'mrms_a2m' ? 'selected' : ''}>Precipitation rate (2 min)</option>
              <option value="mrms_p1h" ${wx.layer === 'mrms_p1h' ? 'selected' : ''}>Precipitation, 1 hour total</option></select></div>
            <div class="row"><span class="lbl">Opacity:</span><input type="range" id="wxO" min="10" max="100" value="${Math.round(wx.opacity * 100)}"><span id="wxOv">${Math.round(wx.opacity * 100)}%</span></div>
          </fieldset>
          <fieldset><legend>Legend</legend>
            <div class="row"><label ${dis('MRMS has no six NOWRAD levels to select')}><input type="checkbox" disabled> Show NOWRAD Legend</label></div>
          </fieldset>
          <fieldset><legend>TCF</legend>
            <div class="row"><span class="lbl">Forecast:</span>
              <label><input type="radio" name="tcfF" value="-1" ${wx.tcf < 0 ? 'checked' : ''}> Off</label>
              ${hrs.map((h, i) => `<label><input type="radio" name="tcfF" value="${i}" ${wx.tcf === i ? 'checked' : ''}> ${h}</label>`).join('')}</div>
            <div class="row"><span class="lbl">Show:</span>
              <label><input type="checkbox" id="tcfLeg" ${wx.tcfLegend ? 'checked' : ''}> Legend</label>
              <label><input type="checkbox" id="tcfDb" ${wx.tcfBlocks ? 'checked' : ''}> Data Blocks</label></div>
            <div class="note" id="tcfNote"></div>
          </fieldset>
          <fieldset><legend>Other Weather Overlays</legend>
            ${['NCWF', 'Lightning', 'TOPS', 'Jet Stream'].map(n => `<div class="row"><label ${dis('No ' + n + ' feed here')}><input type="checkbox" disabled> ${n}</label></div>`).join('')}
          </fieldset>`;
        const note = () => {
            const el = w.body.querySelector('#tcfNote');
            if (!tcf) { el.textContent = ''; return; }
            el.textContent = tcf.areas?.length ? `Issued ${Tcf.hhmm(tcf.issue)}Z` + (tcf.stale ? ' (stale)' : '')
                : 'No TCF areas in this issuance (the TCF runs in the convective season).';
        };
        note();
        if (!tcf) fetch('/api/wx/tcf').then(r => r.ok ? r.json() : null).then(j => { if (j) { tcf = j; note(); } }).catch(() => {});
        w.body.querySelector('#wxO').oninput = e => { w.body.querySelector('#wxOv').textContent = e.target.value + '%'; };
        okApplyCancel(w, () => {
            const q = sel => w.body.querySelector(sel);
            S.wx = {
                ...S.wx, nowrad: q('#wxNow').checked, layer: q('#wxL').value, opacity: +q('#wxO').value / 100,
                tcf: +(q('input[name=tcfF]:checked')?.value ?? -1), tcfLegend: q('#tcfLeg').checked, tcfBlocks: q('#tcfDb').checked,
            };
            // Choosing a product shows the weather; Show/Hide Weather (W) still toggles it all.
            if (S.wx.nowrad || S.wx.tcf >= 0) S.wx.on = true;
            save(); refreshWx(); loadTcf(); syncTcfLegend(); dirty = true;
        });
    });
}

// WX Report (TSD-C RM 5-139..5-141): the Weather Report Prompts dialog takes a 3- or 4-letter
// location (LID or KLID); the report opens in its own window, METAR first and TAF second,
// with a Print button.
function openWxReport() {
    win('wxr', 'Weather Report Prompts', w => {
        w.body.innerHTML = `<div class="row"><span class="lbl">Location:</span><input class="id" type="text" id="wrId" maxlength="4" spellcheck="false"></div>
          <div class="note" id="wrMsg"></div>`;
        const q = w.body.querySelector('#wrId');
        const apply = () => {
            const id = q.value.trim().toUpperCase();
            if (!/^[A-Z0-9]{3,4}$/.test(id)) { w.body.querySelector('#wrMsg').textContent = 'Enter a 3- or 4-character location identifier.'; return false; }
            showWxReport(id); return true;
        };
        q.onkeydown = e => { if (e.key === 'Enter' && apply()) w.close(); };
        foot(w, [['OK', () => { if (apply()) w.close(); }], ['Apply', apply], ['Cancel', () => w.close()]]);
        setTimeout(() => q.focus());
    });
}
async function showWxReport(id) {
    const w = win('wxrep:' + id, 'Weather Report: ' + id, x => {
        x.body.innerHTML = '<div class="mono wx-rep">...</div>';
        foot(x, [['Print', () => {
            const pw = window.open('', '_blank'); if (!pw) return;
            pw.document.write(`<pre style="font:12px monospace;white-space:pre-wrap">${esc(x.body.querySelector('.wx-rep').textContent)}</pre>`);
            pw.document.close(); pw.print();
        }], ['Close', () => x.close()]]);
    }, { refresh: false });
    const get = kind => fetch(`/api/${kind}/` + encodeURIComponent(id)).then(r => r.ok ? r.text() : '').catch(() => '');
    const [metar, taf] = await Promise.all([get('metar'), get('taf')]);
    const out = w.body.querySelector('.wx-rep');
    if (out) out.textContent = `METAR\n${metar.trim() || 'No METAR for ' + id + '.'}\n\nTAF\n${taf.trim() || 'No TAF for ' + id + '.'}`;
    fit(w);
}

// Weather > RVR Report (TSD-C RM 9.6 p. 5-142/5-143): the RVR PROMPTS dialog takes an airport,
// then a Reply window lists each runway's touchdown / midpoint / rollout RVR in hundreds of feet
// with its trend, and the edge (E) and centerline (C) light settings. Data is APDS from STDDS.
function openRvrReport() {
    win('rvrp', 'RVR PROMPTS', w => {
        w.body.innerHTML = `<div class="row"><span class="lbl">Airport:</span><input class="id" type="text" id="rvId"></div>`;
        const apply = () => {
            const id = w.body.querySelector('#rvId').value.trim().toUpperCase();
            if (/^[A-Z0-9]{3,4}$/.test(id)) rvrReply(id);
        };
        w.body.querySelector('#rvId').onkeydown = e => { if (e.key === 'Enter') { apply(); w.close(); } };
        okApplyCancel(w, apply);
    });
}
async function rvrReply(id) {
    const r = await fetch('/api/rvr/' + encodeURIComponent(id)).then(x => x.ok ? x.json() : null).catch(() => null);
    const rwys = (r?.runways || []).filter(x => !x.stale);
    const pad = (v, n) => String(v).padEnd(n);
    const val = (ft, trend, code) => code ? 'FFF' : ft == null ? '' : String(Math.round(ft / 100)).padStart(2, '0') + (trend === '+' || trend === '-' ? trend : '');
    const lit = v => v == null ? '' : String(v);
    let text;
    if (!rwys.length) text = `${id}: Data Not Available`;
    else {
        const now = new Date();
        const z = n => String(n).padStart(2, '0');
        const key = id.length === 3 ? 'K' + id : id;
        text = `${key}: ${z(now.getUTCHours())}:${z(now.getUTCMinutes())}:${z(now.getUTCSeconds())}  ${z(now.getUTCMonth() + 1)}/${z(now.getUTCDate())}/${now.getUTCFullYear()}\n\n`
            + '  ' + pad('RWY', 6) + pad('TD', 6) + pad('MP', 6) + pad('RO', 6) + pad('E', 3) + 'C\n'
            + rwys.map(x => '  ' + pad(x.runway, 6) + pad(val(x.touchdownFt, x.touchdownTrend, x.touchdownCode), 6)
                + pad(val(x.midpointFt, x.midpointTrend, x.midpointCode), 6) + pad(val(x.rolloutFt, x.rolloutTrend, x.rolloutCode), 6)
                + pad(lit(x.edgeLights), 3) + lit(x.centerlineLights)).join('\n');
    }
    win('rvr-' + id, 'Reply', w => {
        w.body.innerHTML = `<div class="fd"><pre class="mono" style="margin:0;min-width:260px"></pre></div>`;
        w.body.querySelector('pre').textContent = text;
        foot(w, [['OK', () => w.close()]]);
    });
}

function openSelectFca() {
    win('selfca', 'Select FEA/FCA', w => {
        w.body.innerHTML = `<div><label><input type="checkbox" id="sfFca" ${S.ov.fca ? 'checked' : ''}> Show FCAs (flow constrained areas)</label></div>
          <div><label><input type="checkbox" id="sfFea" ${S.ov.fea ? 'checked' : ''}> Show FEAs (flow evaluation areas)</label></div>
          <div><label><input type="checkbox" id="sfLbl" ${S.lbl.fca ? 'checked' : ''}> Labels</label></div>
          <div class="note">Areas currently active in TFMS. An FEA is a volume being watched; an FCA is a real constraint.</div>`;
        okApplyCancel(w, () => {
            S.ov.fca = w.body.querySelector('#sfFca').checked; S.ov.fea = w.body.querySelector('#sfFea').checked;
            S.lbl.fca = S.lbl.fea = w.body.querySelector('#sfLbl').checked;
            save(); loadFca(); dirty = true;
        });
    });
}
function openExamineFca() {
    win('exfca', 'Examine FEA/FCA', w => {
        const render = async () => {
            const r = await fetch('/api/tfms/fca').then(r => r.json()).catch(() => null);
            const areas = (r?.areas || []).slice().sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'FCA' ? -1 : 1));
            const t = s => s ? s.slice(5, 16).replace('T', ' ') : '';
            w.body.innerHTML = `<table class="grid"><tr><th>Type</th><th>Name</th><th>Reason</th><th>Floor</th><th>Ceiling</th><th>Start</th><th>End</th><th>Flights</th><th></th></tr>
              ${areas.map((a, i) => `<tr><td>${a.type}</td><td class="l">${esc(a.name)}</td><td class="l">${esc(a.reason || '')}</td>
                <td>${a.floorFt != null ? Math.round(a.floorFt / 100) : ''}</td><td>${a.ceilingFt != null ? Math.round(a.ceilingFt / 100) : ''}</td>
                <td>${t(a.start)}</td><td>${t(a.end)}</td><td>${a.flights ?? ''}</td>
                <td>${a.points?.length ? `<button type="button" data-go="${i}">Center</button>` : ''}</td></tr>`).join('')}</table>`;
            w.body.querySelectorAll('[data-go]').forEach(b => b.onclick = () => {
                const a = areas[+b.dataset.go]; let la = 0, lo = 0; a.points.forEach(q => { la += q[0]; lo += q[1]; });
                if (a.type === 'FCA') S.ov.fca = true; else S.ov.fea = true; save(); loadFca();
                centerOn(la / a.points.length, lo / a.points.length, 250);
            });
        };
        w.render = render; render();
        foot(w, [['Refresh', render], ['Close', () => w.close()]]);
    });
}

// Maps > Runway Layout (RM 5-38..5-40): the Runway Layout prompt takes an airport, then the
// Runway Layout Display window draws its runways on green, labeled and colored by surface
// (window.TsdRunways, runway-layout.js), with Legend and Close.
const Rwy = window.TsdRunways;
function openRunwayLayout() {
    win('rwyPrompt', 'Runway Layout', w => {
        w.body.innerHTML = `<div class="row"><span class="lbl">Airport:</span><input class="id" type="text" id="rlApt" maxlength="4" autocomplete="off"></div><div class="note" id="rlErr"></div>`;
        const inp = w.body.querySelector('#rlApt');
        const go = async () => {
            const id = inp.value.trim().toUpperCase(); if (!id) return false;
            const r = await fetch('/api/nasr/runways/' + encodeURIComponent(id)).catch(() => null);
            if (!r?.ok) { w.body.querySelector('#rlErr').textContent = r?.status === 503 ? 'NASR data is still loading.' : `${id}: airport not found.`; return false; }
            w.body.querySelector('#rlErr').textContent = '';
            showRunwayLayout(await r.json());
            return true;
        };
        inp.onkeydown = e => { if (e.key === 'Enter') go().then(ok => { if (ok) w.close(); }); };
        foot(w, [['OK', () => go().then(ok => { if (ok) w.close(); })], ['Apply', go], ['Cancel', () => w.close()]]);
        setTimeout(() => inp.focus(), 0);
    });
}
function showRunwayLayout(apt) {
    const W0 = Math.min(720, innerWidth - 40), H0 = Math.min(760, innerHeight - 140);
    const w = win('rwyLayout', 'Runway Layout Display', x => {
        x.body.innerHTML = `<canvas class="rwy-cv" width="${W0}" height="${H0}"></canvas>`;
        foot(x, [['Legend', openRunwayLegend], ['Close', () => x.close()]]);
    }, { refresh: false });
    const cv2 = w.body.querySelector('canvas'), c = cv2.getContext('2d');
    c.fillStyle = Rwy.BACKGROUND; c.fillRect(0, 0, cv2.width, cv2.height);
    c.font = 'bold 11px "Courier New", monospace'; c.fillStyle = '#000'; c.textBaseline = 'top'; c.textAlign = 'left';
    c.fillText(Rwy.header(apt), 6, 6);
    const segs = Rwy.layout(apt, cv2.width, cv2.height);
    c.lineCap = 'butt';
    for (const s2 of segs) {
        c.beginPath(); c.moveTo(s2.x1, s2.y1); c.lineTo(s2.x2, s2.y2);
        c.strokeStyle = s2.color; c.lineWidth = s2.px; c.stroke();
    }
    c.font = 'bold 11px "Courier New", monospace'; c.fillStyle = '#000'; c.textAlign = 'center'; c.textBaseline = 'middle';
    // Labeled as painted: two digits, so 9 is 09 and 4L is 04L.
    const lbl = id => /^\d[LCR]?$/.test(id) ? '0' + id : id;
    for (const s2 of segs) for (const e of s2.ends) c.fillText(lbl(e.id), e.x + e.dx * 14, e.y + e.dy * 14);
}
function openRunwayLegend() {
    win('rwyLegend', 'Runway Legend', w => {
        w.body.innerHTML = `<table class="rwy-legend">${Rwy.LEGEND.map(([n, col]) => `<tr><td>${n}</td><td><span style="background:${col}"></span></td></tr>`).join('')}</table>`;
        foot(w, [['Close', () => w.close()]], 'center');
    });
}

function openLookup() {
    win('lookup', 'Identifier Lookup', w => {
        w.body.innerHTML = `<div class="row"><span class="lbl">Identifier:</span><input class="id" type="text" id="ilId"><button type="button" id="ilGo">Look Up</button></div><div id="ilOut" class="note"></div>`;
        const go = async () => {
            const id = w.body.querySelector('#ilId').value.trim(); if (!id) return;
            const r = await resolveIdent(id); const out = w.body.querySelector('#ilOut');
            if (!r) { out.textContent = id.toUpperCase() + ': not found in NASR.'; return; }
            if (r.type === 'Airway') { out.textContent = `${r.id}: airway, ${r.points.length} points.`; return; }
            out.innerHTML = `${esc(r.id)}: ${esc(r.type)} at ${r.lat.toFixed(4)}, ${r.lon.toFixed(4)} <button type="button" id="ilC">Center</button> <button type="button" id="ilS">Show</button>`;
            out.querySelector('#ilC').onclick = () => centerOn(r.lat, r.lon);
            out.querySelector('#ilS').onclick = () => { if (!S.items.some(x => x.id === r.id)) { S.items.push(r); save(); dirty = true; } };
        };
        w.body.querySelector('#ilGo').onclick = go;
        w.body.querySelector('#ilId').onkeydown = e => { if (e.key === 'Enter') go(); };
        foot(w, [['Close', () => w.close()]]);
    });
}

function openAdapt() {
    win('adapt', 'Adapt: Colors and Fonts', w => {
        const c = { ...S.colors }, fn = { ...S.fonts };
        const names = { background: 'Background', boundary: 'State/Country', artcc: 'ARTCC', sector: 'Sectors', airport: 'Airports',
            vor: 'VORs', fix: 'Fixes', jet: 'Jet Routes', victor: 'Victor Routes', dataBlock: 'Data Blocks', mapLabel: 'Map Labels',
            ring: 'Range Rings', flight: 'Flights (default)', found: 'Found Flight', fca: 'FCAs', fea: 'FEAs', grid: 'Lat/Long Grid', sua: 'SUAs' };
        w.body.innerHTML = `<table class="grid"><tr><th>Item</th><th>Color</th></tr>
            ${Object.entries(names).map(([k2, n]) => `<tr><td class="l">${n}</td><td><input type="color" data-c="${k2}" value="${esc(c[k2])}"></td></tr>`).join('')}</table>
          <div class="row"><span class="lbl">Data block font:</span><input type="number" id="adB" value="${fn.block}" min="8" max="18"> px</div>
          <div class="row"><span class="lbl">Map label font:</span><input type="number" id="adL" value="${fn.label}" min="7" max="18"> px</div>`;
        w.body.querySelectorAll('[data-c]').forEach(i => i.oninput = () => { c[i.dataset.c] = i.value.toUpperCase(); });
        okApplyCancel(w, () => {
            S.colors = { ...c };
            S.fonts = { block: Math.min(18, Math.max(8, +w.body.querySelector('#adB').value || 10)), label: Math.min(18, Math.max(7, +w.body.querySelector('#adL').value || 9)) };
            save(); dirty = true;
        });
    });
}

function openLegend() {
    win('legend', 'Legend', w => {
        const sw = (c, t) => `<div class="row"><span style="display:inline-block;width:22px;height:10px;background:${c};border:1px solid #555"></span>${t}</div>`;
        const C = S.colors;
        w.body.innerHTML = `<fieldset><legend>Map</legend>${sw(C.boundary, 'States and countries')}${sw(C.artcc, 'ARTCC boundaries')}${sw(C.sector, 'ARTCC sectors')}
            ${sw(C.airport, 'Airports')}${sw(C.vor, 'VORs')}${sw(C.jet, 'Jet routes')}${sw(C.victor, 'Victor routes')}${sw(C.fca, 'FCA')}${sw(C.fea, 'FEA (dashed)')}${sw(C.fix, 'Fixes')}${sw(C.grid, 'Lat/long grid')}${sw(C.sua, 'SUAs')}</fieldset>
          ${S.rr.on && reroutes.length ? `<fieldset><legend>Reroutes (dashed)</legend>${reroutes.filter(rrShown).map(r => sw(rrColor(r), esc(r.name))).join('')}</fieldset>` : ''}
          <fieldset><legend>Flights</legend>${sw(C.flight, 'Not selected by a row')}
            ${S.filters.map(r => sw(r.color, `${esc(r.dep || 'any')} to ${esc(r.arr || 'any')}`)).join('')}${sw(C.found, 'Found flight')}</fieldset>
`;
        foot(w, [['Close', () => w.close()]]);
    });
}

function openKeys() {
    win('keys', 'Keyboard Shortcuts', w => {
        const k2 = [['A', 'ARTCCs (Ctrl+A labels)'], ['B', 'Boundaries'], ['D', 'Redraw'], ['E', 'Examine Alerts'], ['F', 'Flights'],
            ['H / L / S', 'High / low / superhigh sectors (Ctrl for labels)'], ['I', 'Initialize'], ['J / V', 'Jet / Victor airways (Ctrl for labels)'],
            ['M', 'Move center to the pointer'], ['Q', 'Quit'], ['U', 'Unzoom'], ['W', 'Weather'], ['X', 'Undo Move/Zoom'],
            ['Y', 'All airports: show, browse, off (Ctrl+Y labels)'], ['O', 'Oceanic sectors (Ctrl+O labels)'],
            ['F4 / F5 / F6 / F7', 'High / low / terminal / other NAVAIDs (Ctrl for labels)'], ['F3 / F2 / F8', 'Departure / arrival / enroute fixes (Ctrl for labels)'],
            ['[ L', 'Lat/long grid (Ctrl+[ L labels)'], ['[ A / M / P / R / W', 'Alert / MOA / prohibited / restricted / warning SUAs (Ctrl+[ for labels)'], ["[ + / [ '", 'All SUAs on / off'], ['Z', 'Zoom on the pointer, factor 2'], ['%', 'Alerts'], ['@', 'Find flight'], ['#', 'Show Map Item'],
            ['|', 'Data blocks'], ['+', 'Org/Dest on data blocks'], ['&', 'Route on data blocks'], ['-', 'Draw routes'], ['_', 'History'],
            ['/', 'Lead lines'], ['\\', 'Delete the flight icon under the pointer'], ['Insert / Delete', 'Range rings at the pointer / remove them'], ['Ctrl+Insert', 'Range ring labels'], ['F1', 'This list'],
            ['Esc', 'Close menus, clear Find'], ['Wheel / drag', 'Zoom / pan'],
            ['Left-click', 'Flight detail'], ['Right-click', 'Flight, map item or map menu']];
        w.body.innerHTML = `<table class="grid">${k2.map(([a, b]) => `<tr><td>${a}</td><td class="l">${b}</td></tr>`).join('')}</table>`;
        foot(w, [['Close', () => w.close()]]);
    });
}
function openAbout() {
    win('about', 'About', w => {
        w.body.innerHTML = `<div class="note" style="max-width:52ch"><b>Traffic Situation Display</b><br><br>
            A browser rendition of the FAA TFMS Traffic Situation Display, drawn from live SWIM data
            (SFDPS, STARS, ASDE-X fused, plus TFMS for flow areas and sector load).<br><br>
            The layout and behavior follow the real TSD, using vTSD
            (Virtual Traffic Situation Display, CC BY-NC-SA 4.0) as a behavioral reference. No vTSD code is used.<br><br>
            Personal use only. Not for operational use.</div>`;
        foot(w, [['Close', () => w.close()]]);
    });
}


// Saved sets (vTSD's Display > Profiles and Display > Filters). A filter set is the Select
// Flights rows plus how they are displayed and where; a profile is every setting.
const SETS = {
    filter: { title: 'Filters', key: 'sets', snap: () => ({ filters: S.filters, fd: S.fd, alt: S.alt, ov: S.ov, lbl: S.lbl, view: S.view, items: S.items, rings: S.rings }) },
    profile: { title: 'Profiles', key: 'profiles', snap: () => { const o = structuredClone(S); return o; } },
};
const current = { filter: store.get(KEY + 'currentSet', null), profile: store.get(KEY + 'currentProfile', null) };
const curKey = kind => KEY + (kind === 'filter' ? 'currentSet' : 'currentProfile');
function saveSet(kind, name) {
    const d = SETS[kind];
    if (!name) { name = prompt(`Save ${d.title.toLowerCase()} as:`, current[kind] || ''); if (!name) return; name = name.trim(); }
    const sets = store.get(KEY + d.key, {}); sets[name] = d.snap(); store.set(KEY + d.key, sets);
    current[kind] = name; store.set(curKey(kind), name);
}
function openLoadSets(kind) {
    const d = SETS[kind];
    win('load' + kind, 'Load ' + d.title, w => {
        const render = () => {
            const sets = store.get(KEY + d.key, {}); const names = Object.keys(sets).sort();
            w.body.innerHTML = names.length ? `<table class="grid">${names.map(n => `<tr><td class="l">${esc(n)}${n === current[kind] ? ' (current)' : ''}</td>
                <td><button type="button" data-ld="${esc(n)}">Load</button></td><td><button type="button" data-del="${esc(n)}">Delete</button></td></tr>`).join('')}</table>`
                : `<div class="note">Nothing saved. Use Display &gt; ${d.title} &gt; Save As.</div>`;
            w.body.querySelectorAll('[data-ld]').forEach(b => b.onclick = () => {
                const v = store.get(KEY + d.key, {})[b.dataset.ld]; if (!v) return;
                Object.assign(S, structuredClone(v)); S.rings = (S.rings || []).map(normRing); normOverlays(S); current[kind] = b.dataset.ld; store.set(curKey(kind), current[kind]);
                save(); applyView(); ensureOverlays(); dirty = true; w.close();
            });
            w.body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
                const sets = store.get(KEY + d.key, {}); delete sets[b.dataset.del]; store.set(KEY + d.key, sets); render();
            });
        };
        render();
        foot(w, [['Close', () => w.close()]]);
    });
}

// Flight detail
async function openFlightDetail(cs) {
    const w = win('fd:' + cs, 'Flight Detail: ' + cs, w2 => { w2.body.innerHTML = '<div class="fd">Loading...</div>'; foot(w2, [['Close', () => w2.close()]]); }, { refresh: false });
    trackCache.delete(cs);
    const d = await getTrack(cs);
    const f = [...flights.values()].find(x => x.cs === cs);
    const sf = d?.sfdps?.[0] || {}, tf = d?.tfms || {};
    const kv = rows => `<div class="kv">${rows.filter(r => r[1] != null && r[1] !== '').map(([a, b]) => `<b>${a}</b><span>${esc(b)}</span>`).join('')}</div>`;
    const t = s => s ? String(s).slice(11, 16) + 'Z' : null;
    w.body.innerHTML = `<div class="fd">
      ${kv([['Callsign', cs], ['Registration', sf.registration], ['CID', sf.computerId]])}
      <div class="sec">FLIGHT PLAN</div>
      ${kv([['Rules', sf.rules], ['Aircraft', sf.acType || f?.type], ['Departure', sf.origin || f?.org || tf.dep], ['Arrival', sf.dest || f?.dst || tf.arr],
            ['Filed Alt', sf.assignedAlt ? fmtAlt(sf.assignedAlt) : null], ['Status', sf.status || tf.status]])}
      <div class="sec">POSITION</div>
      ${kv([['Altitude', f ? fmtAlt(f.alt) : null], ['Heading', f?.trk != null ? Math.round(f.trk) + '°' : null], ['Speed', f?.gs ? f.gs + ' kts' : null],
            ['Position', f ? `${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}` : null],
            ['Controller', sf.controllingFacility ? sf.controllingFacility + (sf.controllingSector ? '/' + sf.controllingSector : '') : null]])}
      <div class="sec">TRANSPONDER</div>
      ${kv([['Squawk', sf.squawk], ['Assigned', sf.assignedSquawk]])}
      <div class="sec">TIMES</div>
      ${kv([['ETD', t(tf.etd)], ['ETA', t(tf.eta)], ['EDCT', d?.edct?.edct ? t(d.edct.edct) : null]])}
      <div class="sec">ROUTE</div><div class="mono">${esc(sf.route || tf.route || 'none on file')}</div>
      ${sf.remarks ? `<div class="sec">REMARKS</div><div class="mono">${esc(sf.remarks)}</div>` : ''}
      <div class="row" style="margin-top:8px">
        <button type="button" id="fdRoute">Draw Route</button><button type="button" id="fdDb">Data Block</button>
        <button type="button" id="fdTrack">Track a Flight</button></div></div>`;
    w.body.querySelector('#fdRoute').onclick = () => { const p = pf(cs); p.drawRoute = !p.drawRoute; p.noRoute = !p.drawRoute; routeWant.add(cs); dirty = true; };
    w.body.querySelector('#fdDb').onclick = () => { const p = pf(cs); p.db = !p.db; dirty = true; };
    w.body.querySelector('#fdTrack').onclick = () => window.open('/track/' + encodeURIComponent(cs), '_blank');
}

function snapshot() {
    cv.toBlob(b => {
        if (!b) return;
        const a = document.createElement('a'); a.href = URL.createObjectURL(b);
        a.download = 'tsd-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '') + 'Z.png';
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
}

// ── Reroutes, and routes sent from the RMT ─────────────────────────────────
// Reroutes are the ATCSCC's route advisories (fly.faa.gov), which TFMS's SWIM feed does not
// carry; the server parses them and resolves each route through NASR. Each reroute draws in its
// own color, dashed, with its fixes labeled and "NAME ddhhmm" (the end of its valid time) beside
// it, and the live flights in its INCLUDE TRAFFIC are drawn in the same color.
// The first five are the reroute colors on a real TSD screen (X11 orange, dark sea green, light sea
// green, violet red 1, yellow); the rest only extend the cycle.
const RR_PALETTE = ['#FFA500', '#8FBC8F', '#20B2AA', '#FF3E96', '#FFFF00', '#FF00FF', '#00FFFF', '#8C8CFF', '#A0FFA0', '#C0C000'];
let reroutes = [], rrInfo = {}, rrFlights = new Map();
// Routes the RMT window sent to the map (RMT_MAP only; localStorage 'rmt.map.v1').
const drawnRoutes = [];
function hashStr(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }
function rrColor(r) { return S.rr.colors[r.id] || RR_PALETTE[hashStr(r.id) % RR_PALETTE.length]; }
const rrShown = r => !S.rr.hidden.includes(r.id);
function rebuildRrFlights() {
    rrFlights = new Map();
    if (!S.rr.on || !S.rr.colorFlights) return;
    for (const r of reroutes) if (rrShown(r)) for (const cs of r.flights || []) if (!rrFlights.has(cs)) rrFlights.set(cs, rrColor(r));
}
async function loadReroutes(force) {
    if (!force && !S.rr.on && !wins.has('selrr') && !wins.has('exrr')) return;
    try {
        const r = await fetch('/api/tfm/reroutes').then(r => r.json());
        reroutes = r.reroutes || []; rrInfo = r; rebuildRrFlights(); dirty = true;
    } catch (e) { console.warn('[TSD] reroutes', e); }
}
SwimLive.every(loadReroutes, 60000);
const ddhhmm = iso => iso ? iso.slice(8, 10) + iso.slice(11, 13) + iso.slice(14, 16) : '';
function strokePts(pts, color, width, dash) {
    g.beginPath();
    pts.forEach((q, i) => { const p = toScreen(q[0], q[1]); if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); });
    g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash || []); g.stroke(); g.setLineDash([]);
}
function labelFixes(pts, color, seen) {
    if (k < 2500) return;
    for (const q of pts) {
        if (!q[2]) continue;
        const key = q[2] + '@' + q[0].toFixed(2) + ',' + q[1].toFixed(2);
        if (seen.has(key)) continue; seen.add(key);
        const p = toScreen(q[0], q[1]); if (!onScreen(p, 0)) continue;
        g.fillStyle = color; g.fillRect(p[0] - 1.5, p[1] - 1.5, 3, 3);
        label(q[2], p[0] + 4, p[1] - 5, color, S.fonts.label);
    }
}
function drawReroutes() {
    const seen = new Set();
    if (S.rr.on) {
        for (const r of reroutes) {
            if (!rrShown(r)) continue;
            const col = rrColor(r);
            let lblAt = null;
            for (const rt of r.routes || []) {
                if (!rt.pts || rt.pts.length < 2) continue;
                strokePts(rt.pts, col, 1.5, [8, 5]);
                if (S.rr.fixes) labelFixes(rt.pts, col, seen);
                if (!lblAt) lblAt = rt.pts[Math.floor(rt.pts.length / 2)];
            }
            if (lblAt && S.rr.labels) {
                const p = toScreen(lblAt[0], lblAt[1]);
                if (onScreen(p, 0)) label(`${r.name} ${ddhhmm(r.end)}`, p[0] + 6, p[1] + 10, col, S.fonts.label);
            }
        }
    }
    for (const d of drawnRoutes) {
        if (!d.pts || d.pts.length < 2) continue;
        strokePts(d.pts, d.color, 1.5);
        if (S.rr.fixes) labelFixes(d.pts, d.color, seen);
        const m = d.pts[Math.floor(d.pts.length / 2)], p = toScreen(m[0], m[1]);
        if (onScreen(p, 0)) label(d.label, p[0] + 6, p[1] + 10, d.color, S.fonts.label);
    }
}
function centerOnPts(pts) {
    if (!pts?.length) return;
    let s = Infinity, n = -Infinity, w = Infinity, e = -Infinity;
    for (const q of pts) { s = Math.min(s, q[0]); n = Math.max(n, q[0]); w = Math.min(w, q[1]); e = Math.max(e, q[1]); }
    const nm = Math.max(120, Math.hypot(n - s, (e - w) * Math.cos((n + s) / 2 * D2R)) * 60 * 0.6);
    centerOn((n + s) / 2, (w + e) / 2, nm);
}
const t16 = s => s ? s.slice(5, 16).replace('T', ' ') + 'Z' : '';

function openSelectReroutes() {
    win('selrr', 'Select Reroutes', w => {
        const render = async () => {
            if (!rrInfo.ts) await loadReroutes(true);
            const hidden = new Set(S.rr.hidden), colors = { ...S.rr.colors };
            w.body.innerHTML = `
              <div><label><input type="checkbox" id="srOn" ${S.rr.on ? 'checked' : ''}> Show reroutes</label>
                <label><input type="checkbox" id="srLbl" ${S.rr.labels ? 'checked' : ''}> Reroute labels</label>
                <label><input type="checkbox" id="srFix" ${S.rr.fixes ? 'checked' : ''}> Fix labels</label>
                <label><input type="checkbox" id="srFl" ${S.rr.colorFlights ? 'checked' : ''}> Color included flights</label></div>
              ${reroutes.length ? `<table class="grid"><tr><th>Show</th><th>Color</th><th>Name</th><th>Advzy</th><th>Valid (ETD)</th><th>Routes</th><th>Flights</th><th></th></tr>
                ${reroutes.map((r, i) => `<tr><td><input type="checkbox" data-i="${i}" ${hidden.has(r.id) ? '' : 'checked'}></td>
                  <td><input type="color" data-c="${i}" value="${rrColor(r)}"></td><td class="l">${esc(r.name)}</td><td>${esc(r.adv)}</td>
                  <td>${t16(r.start)} - ${t16(r.end)}</td><td>${(r.routes || []).length}</td><td>${(r.flights || []).length}</td>
                  <td><button type="button" data-go="${i}">Center</button></td></tr>`).join('')}</table>`
                : `<div class="note">No reroute advisory is in force${rrInfo.error ? ` (advisory database: ${esc(rrInfo.error)})` : ''}.</div>`}
              <div class="note">ATCSCC route advisories from the FAA advisory database${rrInfo.updated ? `, checked ${t16(rrInfo.updated)}` : ''}. Flights are matched on INCLUDE TRAFFIC by origin and destination airport or center only, not by route or altitude.</div>`;
            w.body.querySelectorAll('[data-i]').forEach(b => b.onchange = () => { const id = reroutes[+b.dataset.i].id; if (b.checked) hidden.delete(id); else hidden.add(id); });
            w.body.querySelectorAll('[data-c]').forEach(b => b.oninput = () => { colors[reroutes[+b.dataset.c].id] = b.value.toUpperCase(); });
            w.body.querySelectorAll('[data-go]').forEach(b => b.onclick = () => {
                const r = reroutes[+b.dataset.go]; S.rr.on = true; hidden.delete(r.id); apply();
                centerOnPts((r.routes || []).flatMap(x => x.pts || []));
            });
            const apply = () => {
                S.rr.on = w.body.querySelector('#srOn').checked; S.rr.labels = w.body.querySelector('#srLbl').checked;
                S.rr.fixes = w.body.querySelector('#srFix').checked; S.rr.colorFlights = w.body.querySelector('#srFl').checked;
                const ids = new Set(reroutes.map(r => r.id));
                S.rr.hidden = [...hidden].filter(id => ids.has(id));
                S.rr.colors = Object.fromEntries(Object.entries(colors).filter(([id]) => ids.has(id)));
                save(); rebuildRrFlights(); dirty = true;
            };
            w.apply = apply;
            fit(w);
        };
        w.render = render; render();
        foot(w, [['OK', () => { w.apply?.(); w.close(); }], ['Apply', () => w.apply?.()], ['Refresh', () => loadReroutes(true).then(render)], ['Cancel', () => w.close()]]);
    });
}

function routeTable(routes) {
    return `<table class="grid"><tr><th>Orig</th><th>Dest</th><th class="l">Route</th></tr>
      ${routes.map(rt => `<tr><td class="l">${esc(rt.orig || '')}</td><td class="l">${esc(rt.dest || '')}</td>
        <td class="l" style="max-width:60ch">${esc(rt.text)}${rt.pts?.length < 2 ? ' <i>(not drawn)</i>' : ''}</td></tr>`).join('')}</table>`;
}
function openExamineReroutes() {
    win('exrr', 'Examine Reroutes', w => {
        let sel = 0;
        const render = async () => {
            if (!rrInfo.ts) await loadReroutes(true);
            if (!reroutes.length) { w.body.innerHTML = '<div class="note">No reroute advisory is in force.</div>'; return; }
            sel = Math.min(sel, reroutes.length - 1);
            const r = reroutes[sel];
            const f = (n, v) => v ? `<div class="row"><span class="lbl">${n}:</span><span style="max-width:70ch;white-space:pre-wrap">${esc(v)}</span></div>` : '';
            w.body.innerHTML = `<div class="row"><span class="lbl">Reroute:</span><select id="erSel">${reroutes.map((x, i) => `<option value="${i}" ${i === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
              <div style="max-height:60vh;overflow:auto">
              ${f('Advisory', `${r.adv} ${r.advDate?.slice(0, 2)}/${r.advDate?.slice(2, 4)}/${r.advDate?.slice(4)} ${r.action || ''}`)}${f('TMI ID', r.tmiId)}
              ${f('Valid', `${r.validKind || ''} ${t16(r.start)} to ${t16(r.end)}`)}${f('Constrained area', r.area)}${f('Reason', r.reason)}
              ${f('Include traffic', r.include)}${f('Facilities', r.facilities)}${f('Flight status', r.flightStatus)}
              ${f('Restrictions', r.restrictions)}${f('Remarks', r.remarks)}
              ${routeTable(r.routes || [])}
              <div class="row"><span class="lbl">Flights (${(r.flights || []).length}):</span></div>
              <div>${(r.flights || []).map(cs => `<button type="button" data-cs="${esc(cs)}">${esc(cs)}</button>`).join(' ')}</div></div>`;
            w.body.querySelector('#erSel').onchange = e => { sel = +e.target.value; render(); };
            w.body.querySelectorAll('[data-cs]').forEach(b => b.onclick = () => findCallsign(b.dataset.cs));
            fit(w);
        };
        w.render = render; render();
        foot(w, [['Show on Map', () => {
            const r = reroutes[sel]; if (!r) return;
            S.rr.on = true; S.rr.hidden = S.rr.hidden.filter(x => x !== r.id); save(); rebuildRrFlights();
            centerOnPts((r.routes || []).flatMap(x => x.pts || []));
        }], ['Refresh', () => loadReroutes(true).then(render)], ['Close', () => w.close()]]);
    });
}

// Highlight a callsign and center on it, from the stream if it is in view, else from /api/track.
async function findCallsign(cs) {
    foundCs = cs; dirty = true;
    const f = [...flights.values()].find(x => x.cs === cs);
    if (f) { centerOn(f.lat, f.lon); return; }
    const s0 = (await getTrack(cs))?.sfdps?.[0];
    if (s0?.lat != null) centerOn(s0.lat, s0.lon);
}
function clearDrawn() { drawnRoutes.length = 0; dirty = true; if (RMT_MAP) store.set(RMT_ROUTES, []); }
// The RMT window writes the routes it sends to the map here; the map redraws on the storage event.
const RMT_ROUTES = 'rmt.map.v1';
function loadRmtRoutes(fitNew) {
    const list = store.get(RMT_ROUTES, []), before = drawnRoutes.length;
    drawnRoutes.length = 0;
    for (const r of Array.isArray(list) ? list : []) if (r?.pts?.length >= 2) drawnRoutes.push({ label: r.label || '', pts: r.pts, color: r.color || RR_PALETTE[drawnRoutes.length % RR_PALETTE.length] });
    if (fitNew && drawnRoutes.length > before) centerOnPts(drawnRoutes.slice(before).flatMap(d => d.pts));
    dirty = true;
}


// ── Startup ───────────────────────────────────────────────────────────────────
function applyView() {
    if (S.view && isFinite(S.view.lat) && isFinite(S.view.k) && S.view.k > 0) { [cx, cy] = proj(S.view.lat, S.view.lon); k = S.view.k; }
    else fitConus();
    dirty = true; sendView(true);
}
window.TSD = { dlgMenu, win, fit, foot, okApplyCancel, esc, store, centerOn, sectorsPage: SECTORS_PAGE, apt: APT,
    examine: set => { examined = set && set.size ? set : null; dirty = true; } };
buildMenubar();
new ResizeObserver(resize).observe(cv);
{
    const r = cv.getBoundingClientRect(); W = Math.max(1, r.width); H = Math.max(1, r.height);
    cv.width = Math.round(W * (DPR = Math.min(devicePixelRatio || 1, 2))); cv.height = Math.round(H * DPR);
}
applyView();
if (SECTORS_PAGE) {
    setFeed('TFMS', false);
    TsdMonitor.open({ fill: true });
} else {
    loadBase(); loadArtcc(); ensureOverlays(); refreshWx(); loadTcf(); syncTcfLegend(); loadAlerts(); loadAptStatus(); connect();
    if (RMT_MAP) {
        setFeed('RMT Map', false); loadRmtRoutes(true);
        addEventListener('storage', e => { if (e.key === RMT_ROUTES) loadRmtRoutes(true); });
    }
    if (APT && !S.view) locate(APT).then(r => { if (r?.lat != null) centerOn(r.lat, r.lon, 180); });
}
requestAnimationFrame(frame);
})();
