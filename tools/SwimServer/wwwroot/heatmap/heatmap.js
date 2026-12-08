// Traffic heatmap: every recorded position at one facility over a window of hours, drawn as dots.
// Server: GET /api/heatmap/facilities?source=  and  GET /api/heatmap/{source}/{facility}.
// Points arrive flat as [lat*1e5, lon*1e5, altHundreds|-1, trackIndex, ownerIndex|-1, gsKt|-1] per
// point (STRIDE ints), with a track table
// [callsign, type, origin, dest, wake, rules, flags] the index points into.
'use strict';

// Two independent ways to sort a track, both derived here from the raw identity the server sends,
// so changing the airport or a filter recolors instantly instead of re-reading recordings.
//
// DIRECTION is against the chosen airport; helicopters and ground vehicles override it, as in the
// reference picture where helicopters read red over everything.
const DIR = [
    { name: 'Other' }, { name: 'Inbound' }, { name: 'Outbound' }, { name: 'Helicopter' }, { name: 'Vehicle' },
];
const DIR_ORDER = [0, 4, 2, 1, 3];      // background first, interesting traffic on top
// TRAFFIC CLASS comes from the callsign shape and the type. No feed says "airline" or "general
// aviation", so this is a reading of the callsign: three letters and a digit is an operator
// callsign (airline, cargo, charter, fractional, many military), N and a digit is a US
// registration. It is a good split, not a certain one.
const CLS = [
    { id: 'air',  name: 'Operator callsign' },
    { id: 'ga',   name: 'N-number (GA)' },
    { id: 'heli', name: 'Helicopter' },
    { id: 'oth',  name: 'Other identified' },
    { id: 'unk',  name: 'Untagged' },
    { id: 'veh',  name: 'Vehicle' },
];
const CLS_ORDER = [4, 5, 3, 1, 0, 2];
// Altitude bands in hundreds of feet. Surface and approach get the finest bands.
const ALT_EDGES = [0, 10, 30, 60, 100, 180, 240, 300, 360];
// Energy bands: specific energy height h + v^2/2g, in hundreds of feet. It puts altitude and speed
// on one scale, so a fast low aircraft and a slow high one compare: the speed term alone is about
// 9,000 ft at 450 kt and 1,400 ft at 180 kt. Shares the altitude palette.
const ENERGY_EDGES = [0, 20, 50, 100, 150, 250, 320, 400, 480];
const KT_FPS = 1.68781, G2 = 2 * 32.174;
const energyHundreds = (altH, kt) => altH + (kt * KT_FPS) ** 2 / G2 / 100;
const STRIDE = 6;
const OWN_OTHER = '#6c737d', OWN_NONE = '#3a4048';

// ── Color schemes ─────────────────────────────────────────────────────────────────────────
// Every color the picture uses comes from the active scheme. Owners (STARS TCP / ERAM sector)
// get distinct colors by how much of the picture they hold; the long tail shares one gray, since
// fourteen hues is about where they stop being told apart. Density ramps run dark to bright with
// the traffic count; where both groups share ground the two blend by their share. A scheme names
// each ramp by its main color and the ramp is built from it, except the default's hand-tuned pair.
const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
function rampFrom(hex) {
    const c = hexRgb(hex), mul = f => c.map(v => v * f), mix = f => c.map(v => v + (255 - v) * f);
    return [[0, mul(0.3)], [0.35, mul(0.65)], [0.65, c], [0.85, mix(0.45)], [1, mix(0.85)]];
}
const OWN_DEFAULT = ['#e8b923', '#3d8bfd', '#e0453a', '#3dd6c4', '#b07cf0', '#4fb06d', '#ff7a1a',
                     '#f06292', '#9ccc65', '#4dd0e1', '#ffd54f', '#7986cb', '#a1887f', '#ffffff'];
const SCHEMES = {
    default: {
        dir: ['#8f96a0', '#e8b923', '#3d8bfd', '#e0453a', '#4fb06d'],
        cls: ['#e8b923', '#3dd6c4', '#e0453a', '#b07cf0', '#6c737d', '#4fb06d'],
        alt: ['#ffffff', '#ffe066', '#ffb020', '#ff7a1a', '#f0484e', '#d63aa8', '#8e5cf0', '#4f7dff', '#38c8f0'],
        own: OWN_DEFAULT, one: '#e8b923', warmHex: '#ff8c00', coolHex: '#00a5ff',
        warm: [[0, [90, 0, 0]], [0.35, [200, 30, 0]], [0.65, [255, 140, 0]], [0.85, [255, 215, 70]], [1, [255, 250, 215]]],
        cool: [[0, [0, 12, 90]], [0.35, [0, 70, 215]], [0.65, [0, 165, 255]], [0.85, [100, 230, 255]], [1, [225, 255, 255]]],
    },
    neon: {
        dir: ['#55596a', '#ff2bd6', '#00e5ff', '#ffea00', '#39ff14'],
        cls: ['#ff2bd6', '#00e5ff', '#ffea00', '#b14dff', '#55596a', '#39ff14'],
        alt: ['#ffffff', '#fff200', '#ffb000', '#ff5e00', '#ff1e56', '#ff2bd6', '#b14dff', '#5c6cff', '#00e5ff'],
        own: ['#ff2bd6', '#00e5ff', '#ffea00', '#39ff14', '#b14dff', '#ff5e00', '#5c6cff',
              '#ff1e56', '#7dffb0', '#00ffd0', '#fff200', '#ff8ff0', '#a0a8ff', '#ffffff'],
        one: '#00e5ff', warmHex: '#ff2bd6', coolHex: '#00e5ff',
    },
    sunset: {
        dir: ['#6b5f5f', '#ffb347', '#ff5f6d', '#ffe08a', '#9fdf7a'],
        cls: ['#ffb347', '#ff5f6d', '#ffe08a', '#c38dff', '#6b5f5f', '#9fdf7a'],
        alt: ['#fff3c4', '#ffe08a', '#ffc15e', '#ff9a3c', '#ff6f4a', '#ff4f6d', '#e0428f', '#a948b8', '#6a4fc8'],
        own: ['#ffb347', '#ff5f6d', '#ffe08a', '#c38dff', '#ff8a3d', '#e0428f', '#fff3c4',
              '#a948b8', '#ffc15e', '#ff4f6d', '#f7a8b8', '#6a4fc8', '#d98f5f', '#ffffff'],
        one: '#ff9a3c', warmHex: '#ff6a2e', coolHex: '#9b4dff',
    },
    ice: {
        dir: ['#4b5663', '#ffffff', '#5fb7ff', '#ff6b6b', '#7fe0c4'],
        cls: ['#ffffff', '#5fb7ff', '#ff6b6b', '#a3b8ff', '#4b5663', '#7fe0c4'],
        alt: ['#ffffff', '#e3f6ff', '#c2ebff', '#9fdcff', '#7cc8ff', '#5fb0ff', '#4a90f0', '#3a6fd8', '#2e50b8'],
        own: ['#ffffff', '#5fb7ff', '#7fe0c4', '#a3b8ff', '#2e7dd8', '#c2ebff', '#4fd1e8',
              '#8f9cff', '#b8fff0', '#3a6fd8', '#e3f6ff', '#6fa8c8', '#9fdcff', '#5c7fa8'],
        one: '#9fd8ff', warmHex: '#ff8a5c', coolHex: '#4fc3ff',
    },
    mono: {
        dir: ['#5c5c5c', '#ffffff', '#b8b8b8', '#ffffff', '#858585'],
        cls: ['#ffffff', '#cfcfcf', '#ffffff', '#a0a0a0', '#5c5c5c', '#858585'],
        alt: ['#ffffff', '#ececec', '#d9d9d9', '#c6c6c6', '#b3b3b3', '#a0a0a0', '#8d8d8d', '#7a7a7a', '#676767'],
        own: ['#ffffff', '#d6d6d6', '#adadad', '#ffffff', '#d6d6d6', '#adadad', '#ffffff',
              '#d6d6d6', '#adadad', '#ffffff', '#d6d6d6', '#adadad', '#ffffff', '#d6d6d6'],
        one: '#ffffff', warmHex: '#ffffff', coolHex: '#8c8c8c',
    },
};
const CUSTOM_KEY = 'heatmap.customScheme';
// Edits made by clicking a legend swatch go into "custom", which starts as a copy of whatever
// scheme was showing. It is kept in this browser and, while selected, in the URL.
let customScheme = null;
try { customScheme = JSON.parse(localStorage.getItem(CUSTOM_KEY) || 'null'); } catch { customScheme = null; }
let P = SCHEMES.default;
let paletteGen = 0;
function withRamps(s) {
    return { ...s, warm: s.warm || rampFrom(s.warmHex), cool: s.cool || rampFrom(s.coolHex) };
}
function setScheme(name) {
    const base = name === 'custom' ? (customScheme || SCHEMES.default) : (SCHEMES[name] || SCHEMES.default);
    P = withRamps(base);
    paletteGen++;
}
const SLOT_LISTS = ['dir', 'cls', 'alt', 'own'];
// "dir:1", "own:3", "one", "warm", "cool": one editable color.
function slotColor(slot) {
    const [k, i] = slot.split(':');
    if (k === 'apt') { const s = aptRanked.findIndex(([a]) => a === i); return aptColors[i] || (s >= 0 && s < P.own.length ? P.own[s] : OWN_OTHER); }
    if (k === 'warm') return P.warmHex;
    if (k === 'cool') return P.coolHex;
    return i == null ? P[k] : P[k][+i];
}
function setSlot(slot, hex) {
    if (slot.startsWith('apt:')) {
        // Per-airport colors leave the scheme alone.
        aptColors[slot.slice(4)] = hex.toLowerCase();
        try { localStorage.setItem(APT_COLORS_KEY, JSON.stringify(aptColors)); } catch { /* private mode */ }
        paletteGen++;
        groupCache.key = null; dots.redraw(); renderLegend(); saveUrl();
        return;
    }
    if ($('scheme').value !== 'custom') {
        const cur = $('scheme').value;
        customScheme = JSON.parse(JSON.stringify(SCHEMES[cur] || SCHEMES.default));
        $('scheme').value = 'custom';
    }
    $('scheme').querySelector('option[value=custom]').disabled = false;
    const [k, i] = slot.split(':');
    if (k === 'warm' || k === 'cool') { customScheme[k + 'Hex'] = hex; delete customScheme[k]; }
    else if (i == null) customScheme[k] = hex;
    else { customScheme[k] = customScheme[k].slice(); customScheme[k][+i] = hex; }
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(customScheme)); } catch { /* private mode */ }
    setScheme('custom');
    assignOwnerColors();
    groupCache.key = null; dots.redraw(); renderLegend(); saveUrl();
}
// URL form of a custom scheme: every color in a fixed order, without '#', dot-separated.
function schemeToUrl(s) {
    return [...SLOT_LISTS.flatMap(k => s[k]), s.one, s.warmHex, s.coolHex].map(h => h.slice(1)).join('.');
}
function schemeFromUrl(v) {
    const a = (v || '').split('.');
    const lens = SLOT_LISTS.map(k => SCHEMES.default[k].length), need = lens.reduce((x, y) => x + y, 0) + 3;
    if (a.length !== need || !a.every(h => /^[0-9a-f]{6}$/i.test(h))) return null;
    const hx = a.map(h => '#' + h.toLowerCase()), out = {};
    let o = 0;
    SLOT_LISTS.forEach((k, j) => { out[k] = hx.slice(o, o + lens[j]); o += lens[j]; });
    out.one = hx[o]; out.warmHex = hx[o + 1]; out.coolHex = hx[o + 2];
    return out;
}

const CARTO = n => `/basemap/${n}/{z}/{x}/{y}{r}.png`;
const FAA = n => `https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/${n}/MapServer/tile/{z}/{y}/{x}`;
const BASEMAPS = {
    dark: { url: CARTO('dark_all'), opacity: 1 },
    light: { url: CARTO('light_all'), opacity: 0.85 },
    voyager: { url: CARTO('rastertiles/voyager'), opacity: 0.85 },
    // FAA Aeronautical Information Services' own chart tiles. Fetched straight from ArcGIS, not
    // through /basemap/: proxying tiles is what once rebooted the Pi, and these answer CORS, so
    // the PNG export can still draw them. Each service exists only over its own zoom range;
    // below it the layer shows nothing, since scaling z8 tiles down to a CONUS view would be
    // thousands of requests. Above it the deepest level is scaled up.
    sectional: { url: FAA('VFR_Sectional'), opacity: 0.6, faa: true, minZoom: 8, maxNative: 12 },
    ifrlo: { url: FAA('IFR_AreaLow'), opacity: 0.6, faa: true, minZoom: 7, maxNative: 12 },
    ifrhi: { url: FAA('IFR_High'), opacity: 0.6, faa: true, minZoom: 5, maxNative: 9 },
    none: null,
};

const $ = id => document.getElementById(id);
const map = L.map('map', { zoomControl: true, attributionControl: false, preferCanvas: true })
    .setView([38.9, -77.0], 9);
let baseLayer = null;

// ── State ─────────────────────────────────────────────────────────────────────────────────
let mx = new Float32Array(0), my = new Float32Array(0);   // Web Mercator, 0..1
let alt = new Int16Array(0), ptTrk = new Uint32Array(0), spd = new Int16Array(0);   // spd: knots, -1 unknown
let joinPrev = new Uint8Array(0);      // 1 where a point continues the previous point's leg
let tracks = [];                // [callsign, type, origin, dest, wake, rules, flags] per track
let owners = [], ptOwn = new Int32Array(0), ownerKeep = new Uint8Array(0), ownerColor = [];
let trkCls = new Uint8Array(0), trkDir = new Uint8Array(0), trkKeep = new Uint8Array(0);
// Density by airport: each track's color slot (index into P.own by the airport's rank, P.own.length
// for the long tail, -1 when it belongs to no chosen airport), and the ranked airports themselves.
let trkAptSlot = new Int16Array(0), aptRanked = [], aptOther = 0;
let lastResp = null;
let fittedFor = null;          // "source/facility" the view was last fitted to
let retryTimer = null, retries = 0;

// ── Dot layer ─────────────────────────────────────────────────────────────────────────────
// Positions are projected to Mercator once; a redraw is then two multiply-adds per point, which
// keeps 750k points to a few tens of milliseconds. The canvas sits in the overlay pane, so a drag
// carries it for free and it is repainted only when the view settles.
const Dots = L.Layer.extend({
    onAdd(m) {
        this._c = L.DomUtil.create('canvas', 'dots leaflet-zoom-animated');
        m.getPanes().overlayPane.appendChild(this._c);
        m.on('moveend zoomend resize viewreset', this.redraw, this);
        this.redraw();
    },
    onRemove(m) {
        m.off('moveend zoomend resize viewreset', this.redraw, this);
        this._c.remove();
    },
    redraw() {
        const m = this._map, c = this._c;
        if (!m) return;
        const size = m.getSize(), dpr = window.devicePixelRatio || 1;
        L.DomUtil.setPosition(c, m.containerPointToLayerPoint([0, 0]));
        c.width = Math.round(size.x * dpr); c.height = Math.round(size.y * dpr);
        c.style.width = size.x + 'px'; c.style.height = size.y + 'px';
        const ctx = c.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, size.x, size.y);
        drawScene(ctx, size, 256 * Math.pow(2, m.getZoom()), m.getPixelBounds().min, 1);
    },
});
const dots = new Dots().addTo(map);

// Draws the traffic into any 2D context: the live overlay (k = 1) or an export canvas, where
// `scale` and `origin` are already multiplied by k and k scales dot size and line width.
function drawScene(ctx, size, scale, origin, k) {
    if (!mx.length) return;
    ctx.save();
    ctx.globalAlpha = (+$('alpha').value || 55) / 100;
    const mode = $('color').value;
    if (mode === 'heat') drawHeat(ctx, size, scale, origin, k);
    else if (mode === 'aptheat') drawAptHeat(ctx, size, scale, origin, k);
    else if ($('draw').value === 'dots') drawDots(ctx, size, scale, origin, k, groupIndices(mode));
    else drawTrails(ctx, size, scale, origin, k, groupIndices(mode), $('draw').value === 'glow');
    ctx.restore();
}
function drawDots(ctx, size, scale, origin, k, groups) {
    const d = (+$('dot').value || 2) * k, h = d / 2;
    for (const g of groups) {
        ctx.fillStyle = g.color;
        const idx = g.idx;
        for (let n = 0; n < idx.length; n++) {
            const i = idx[n];
            const x = mx[i] * scale - origin.x, y = my[i] * scale - origin.y;
            if (x < -4 || y < -4 || x > size.x + 4 || y > size.y + 4) continue;
            ctx.fillRect(x - h, y - h, d, d);
        }
    }
}
// Trails join each point to the one before it on the same track when the two are close enough
// to be one leg (joinPrev, worked out at ingest). A segment takes the color of its later point, so
// a trail changes color where the aircraft changes altitude band or owner. Glow adds the strokes
// together, so a runway's final approach, flown hundreds of times, burns brightest.
function drawTrails(ctx, size, scale, origin, k, groups, glow) {
    const kept = groupCache.kept;
    ctx.lineWidth = Math.max(0.4, (+$('dot').value || 2) * 0.5) * k;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (glow) ctx.globalCompositeOperation = 'lighter';
    const pad = 8 * k, W = size.x + pad, H = size.y + pad;
    for (const g of groups) {
        ctx.strokeStyle = g.color;
        ctx.beginPath();
        let last = -2, n = 0;
        for (const i of g.idx) {
            if (!joinPrev[i] || !kept[i - 1]) continue;
            const x1 = mx[i] * scale - origin.x, y1 = my[i] * scale - origin.y;
            const x0 = mx[i - 1] * scale - origin.x, y0 = my[i - 1] * scale - origin.y;
            if ((x0 < -pad && x1 < -pad) || (y0 < -pad && y1 < -pad) || (x0 > W && x1 > W) || (y0 > H && y1 > H)) { last = -2; continue; }
            if (last !== i - 1) {
                if (n > 4000) { ctx.stroke(); ctx.beginPath(); n = 0; }
                ctx.moveTo(x0, y0);
            }
            ctx.lineTo(x1, y1);
            last = i; n++;
        }
        ctx.stroke();
    }
}

// Index lists per drawing color, rebuilt when the data, a filter or the color mode changes.
let groupCache = { key: null, groups: [], kept: new Uint8Array(0) };
let filterGen = 0;
function groupIndices(mode) {
    const key = mode + '|' + mx.length + '|' + filterGen + '|' + paletteGen;
    if (groupCache.key === key) return groupCache.groups;
    const keep = keepFn();
    // Which points pass at all, so a trail is only drawn between two visible points.
    const kept = new Uint8Array(mx.length);
    for (let i = 0; i < mx.length; i++) kept[i] = keep(i) ? 1 : 0;
    let groups;
    if (mode === 'one') {
        const all = [];
        for (let i = 0; i < mx.length; i++) if (keep(i)) all.push(i);
        groups = [{ color: P.one, idx: all }];
    } else if (mode === 'alt' || mode === 'energy') {
        const buckets = P.alt.map(() => []);
        const unknown = [];
        const energy = mode === 'energy', edges = energy ? ENERGY_EDGES : ALT_EDGES;
        for (let i = 0; i < alt.length; i++) {
            if (!keep(i)) continue;
            const a = alt[i];
            // Energy needs both terms: a point missing either is unknown, not low energy.
            if (a < 0 || (energy && spd[i] < 0)) { unknown.push(i); continue; }
            const v = energy ? energyHundreds(a, spd[i]) : a;
            let b = 0;
            while (b + 1 < edges.length && v >= edges[b + 1]) b++;
            buckets[b].push(i);
        }
        // High traffic first, low on top: the terminal picture is what this view is usually for.
        groups = [{ color: '#555b63', idx: unknown }]
            .concat(buckets.map((idx, b) => ({ color: P.alt[b], idx })).reverse());
    } else if (mode === 'apt') {
        // Each airport's color, from the same ranking the density mode uses. Traffic bound for or
        // from none of the chosen fields stays on the map, dim and underneath, for context; the
        // DIRECTION "neither" box hides it.
        const lists = Array.from({ length: P.own.length + 1 }, () => []), other = [];
        for (let i = 0; i < mx.length; i++) {
            if (!keep(i)) continue;
            const s = trkAptSlot[ptTrk[i]];
            (s < 0 ? other : lists[s]).push(i);
        }
        groups = [{ color: OWN_NONE, idx: other }]
            .concat(lists.map((idx, s) => ({ color: aptHex(s), idx })).reverse());
    } else if (mode === 'own') {
        const lists = new Map();
        const push = (c, i) => { let l = lists.get(c); if (!l) lists.set(c, l = []); l.push(i); };
        for (let i = 0; i < mx.length; i++) {
            if (!keep(i)) continue;
            const o = ptOwn[i];
            push(o < 0 ? OWN_NONE : (ownerColor[o] || OWN_OTHER), i);
        }
        // Unowned and the long tail underneath, the named owners on top.
        const order = [...new Set([OWN_NONE, OWN_OTHER, ...P.own.slice().reverse()])];
        groups = order.filter(c => lists.has(c)).map(c => ({ color: c, idx: lists.get(c) }));
    } else {
        const colors = mode === 'cls' ? P.cls : P.dir, order = mode === 'cls' ? CLS_ORDER : DIR_ORDER;
        const of = mode === 'cls' ? trkCls : trkDir;
        const lists = colors.map(() => []);
        for (let i = 0; i < mx.length; i++) if (keep(i)) lists[of[ptTrk[i]]].push(i);
        groups = order.map(c => ({ color: colors[c], idx: lists[c] }));
    }
    groupCache = { key, groups, kept };
    return groups;
}

// A point is drawn when its track passes the filters, its altitude is in the band, and its owner
// passes the owner filter (ownership is per point: one track changes hands at each handoff).
function keepFn() {
    const [aLo, aHi] = altRange();
    const ownFiltered = $('fOwn').value.trim() !== '';
    return i => {
        if (!trkKeep[ptTrk[i]]) return false;
        if (ownFiltered) { const o = ptOwn[i]; if (o < 0 || !ownerKeep[o]) return false; }
        const a = alt[i];
        if (a < 0) return aLo === -Infinity;    // unknown altitude only when no floor is set
        return a >= aLo && a <= aHi;
    };
}

// ── Warm vs cold density ──────────────────────────────────────────────────────────────────
// "dir:1", "cls:0", "own:<index>" or "all". Group B may be "none", which is a single warm ramp.
function memberFn(spec) {
    if (!spec || spec === 'none') return null;
    if (spec === 'all') return () => true;
    const [k, v] = [spec.slice(0, spec.indexOf(':')), spec.slice(spec.indexOf(':') + 1)];
    if (k === 'dir') { const n = +v; return i => trkDir[ptTrk[i]] === n; }
    if (k === 'cls') { const n = +v; return i => trkCls[ptTrk[i]] === n; }
    if (k === 'own') { const n = owners.indexOf(v); return i => ptOwn[i] === n; }
    return null;
}
function specName(spec) {
    if (spec === 'all') return 'All traffic';
    const o = [...$('hA').options].find(x => x.value === spec);
    return o ? o.textContent : spec;
}
function ramp(stops, t) {
    for (let k = 1; k < stops.length; k++) {
        if (t <= stops[k][0]) {
            const [t0, c0] = stops[k - 1], [t1, c1] = stops[k], f = (t - t0) / (t1 - t0 || 1);
            return [c0[0] + (c1[0] - c0[0]) * f, c0[1] + (c1[1] - c0[1]) * f, c0[2] + (c1[2] - c0[2]) * f];
        }
    }
    return stops[stops.length - 1][1];
}
function boxBlur(src, w, h, r) {
    if (r < 1) return src;
    const tmp = new Float32Array(src.length), out = new Float32Array(src.length), n = 2 * r + 1;
    for (let y = 0; y < h; y++) {               // horizontal, running sum
        let acc = 0; const row = y * w;
        for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
        for (let x = 0; x < w; x++) {
            tmp[row + x] = acc / n;
            acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
        }
    }
    for (let x = 0; x < w; x++) {               // vertical
        let acc = 0;
        for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
        for (let y = 0; y < h; y++) {
            out[y * w + x] = acc / n;
            acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
        }
    }
    return out;
}
let heatScratch = null;
function drawHeat(ctx, size, scale, origin, k = 1) {
    const cell = (+$('dot').value || 2) * k;
    const gw = Math.ceil(size.x / cell), gh = Math.ceil(size.y / cell);
    let A = new Float32Array(gw * gh), B = new Float32Array(gw * gh);
    const inA = memberFn($('hA').value), inB = memberFn($('hB').value);
    if (!inA && !inB) return;
    const keep = keepFn();
    for (let i = 0; i < mx.length; i++) {
        const x = mx[i] * scale - origin.x, y = my[i] * scale - origin.y;
        if (x < 0 || y < 0 || x >= size.x || y >= size.y || !keep(i)) continue;
        const c = ((y / cell) | 0) * gw + ((x / cell) | 0);
        if (inA && inA(i)) A[c]++;
        if (inB && inB(i)) B[c]++;
    }
    const r = +$('smooth').value;
    // Two box passes are close to a gaussian and cost the same at any radius.
    A = boxBlur(boxBlur(A, gw, gh, r), gw, gh, r);
    if (inB) B = boxBlur(boxBlur(B, gw, gh, r), gw, gh, r);
    // Scale to the 99th percentile of occupied cells, so one hot spot (a ramp, a holding fix)
    // does not wash everything else to black.
    const sample = [];
    const step = Math.max(1, Math.floor(A.length / 40000));
    for (let c = 0; c < A.length; c += step) { const v = A[c] + B[c]; if (v > 0.01) sample.push(v); }
    if (!sample.length) return;
    sample.sort((a, b) => a - b);
    const ref = Math.log1p(sample[Math.floor(sample.length * 0.99)] || 1);
    const opacity = (+$('alpha').value || 55) / 100;
    if (!heatScratch) heatScratch = document.createElement('canvas');
    heatScratch.width = gw; heatScratch.height = gh;
    const sctx = heatScratch.getContext('2d');
    const img = sctx.createImageData(gw, gh), d = img.data;
    for (let c = 0; c < A.length; c++) {
        const a = A[c], b = B[c], tot = a + b;
        if (tot < 0.02) continue;
        const t = Math.min(1, Math.log1p(tot) / ref);
        const share = inB ? a / tot : 1;
        const w = ramp(P.warm, t), k = ramp(P.cool, t);
        const o = c * 4;
        d[o] = w[0] * share + k[0] * (1 - share);
        d[o + 1] = w[1] * share + k[1] * (1 - share);
        d[o + 2] = w[2] * share + k[2] * (1 - share);
        d[o + 3] = 255 * Math.min(1, (0.2 + 0.8 * t)) * opacity;
    }
    sctx.putImageData(img, 0, 0);
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;           // the blend between cells is the point here
    ctx.drawImage(heatScratch, 0, 0, gw * cell, gh * cell);
    ctx.restore();
}

// Density by airport. Each point adds its airport's color to four running sums (R, G, B and a
// count); blurring is linear, so after the blur sum/count is the share-weighted mix of every
// airport flying that cell, and the count alone sets how bright it is. Traffic bound for or from
// none of the chosen airports is not drawn.
// A color picked for one airport sticks to that airport (by name, not rank), so it survives a
// reload, a different window and a shared link (?ac=DCA:e8b923.IAD:3d8bfd). Unpicked airports
// take the owner palette by rank.
const APT_COLORS_KEY = 'heatmap.aptColors';
let aptColors = {};
try { aptColors = JSON.parse(localStorage.getItem(APT_COLORS_KEY) || '{}') || {}; } catch { aptColors = {}; }
const aptHex = s => s < P.own.length ? (aptColors[aptRanked[s] && aptRanked[s][0]] || P.own[s]) : OWN_OTHER;
const aptColorsToUrl = () => Object.keys(aptColors).sort().map(a => a + ':' + aptColors[a].slice(1)).join('.');
function aptColorsFromUrl(v) {
    const out = {};
    for (const part of (v || '').split('.')) {
        const m = /^([A-Z0-9]{2,5}):([0-9a-f]{6})$/i.exec(part);
        if (m) out[m[1].toUpperCase()] = '#' + m[2].toLowerCase();
    }
    return out;
}
function shade(c, t) {
    // Same shape as rampFrom(): dark at light traffic, the color itself, then toward white.
    if (t < 0.65) { const f = 0.3 + 0.7 * t / 0.65; return c.map(v => v * f); }
    const f = Math.min(1, (t - 0.65) / 0.35) * 0.85;
    return c.map(v => v + (255 - v) * f);
}
function drawAptHeat(ctx, size, scale, origin, k = 1) {
    if (!aptRanked.length) return;
    const cell = (+$('dot').value || 2) * k;
    const gw = Math.ceil(size.x / cell), gh = Math.ceil(size.y / cell), n = gw * gh;
    let R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), N = new Float32Array(n);
    const rgb = Array.from({ length: P.own.length + 1 }, (_, s) => hexRgb(aptHex(s)));
    const keep = keepFn();
    for (let i = 0; i < mx.length; i++) {
        const s = trkAptSlot[ptTrk[i]];
        if (s < 0) continue;
        const x = mx[i] * scale - origin.x, y = my[i] * scale - origin.y;
        if (x < 0 || y < 0 || x >= size.x || y >= size.y || !keep(i)) continue;
        const c = ((y / cell) | 0) * gw + ((x / cell) | 0), col = rgb[s];
        R[c] += col[0]; G[c] += col[1]; B[c] += col[2]; N[c]++;
    }
    const r = +$('smooth').value, blur = a => boxBlur(boxBlur(a, gw, gh, r), gw, gh, r);
    R = blur(R); G = blur(G); B = blur(B); N = blur(N);
    const sample = [], step = Math.max(1, Math.floor(n / 40000));
    for (let c = 0; c < n; c += step) if (N[c] > 0.01) sample.push(N[c]);
    if (!sample.length) return;
    sample.sort((a, b) => a - b);
    const ref = Math.log1p(sample[Math.floor(sample.length * 0.99)] || 1);
    const opacity = (+$('alpha').value || 55) / 100;
    if (!heatScratch) heatScratch = document.createElement('canvas');
    heatScratch.width = gw; heatScratch.height = gh;
    const sctx = heatScratch.getContext('2d');
    const img = sctx.createImageData(gw, gh), d = img.data;
    for (let c = 0; c < n; c++) {
        const tot = N[c];
        if (tot < 0.02) continue;
        const t = Math.min(1, Math.log1p(tot) / ref);
        const col = shade([R[c] / tot, G[c] / tot, B[c] / tot], t), o = c * 4;
        d[o] = col[0]; d[o + 1] = col[1]; d[o + 2] = col[2];
        d[o + 3] = 255 * Math.min(1, 0.2 + 0.8 * t) * opacity;
    }
    sctx.putImageData(img, 0, 0);
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(heatScratch, 0, 0, gw * cell, gh * cell);
    ctx.restore();
}

// Choices for the two heat groups: direction, traffic class, and the busiest owners.
function fillHeatGroups() {
    const keepA = $('hA').value, keepB = $('hB').value;
    const opts = [['all', 'All traffic']]
        .concat([[1, 'Inbound'], [2, 'Outbound'], [3, 'Helicopter'], [0, 'Neither in nor out']].map(([v, n]) => ['dir:' + v, n]))
        .concat(CLS.map((c, i) => ['cls:' + i, c.name]))
        .concat(ownerRank().slice(0, 30).map(o => ['own:' + owners[o], 'Owner ' + ownerLabel(owners[o])]));
    for (const id of ['hA', 'hB']) {
        const sel = $(id);
        sel.replaceChildren(...(id === 'hB' ? [['none', '(none: one color)']] : []).concat(opts)
            .map(([v, n]) => Object.assign(document.createElement('option'), { value: v, textContent: n })));
    }
    const has = (id, v) => [...$(id).options].some(o => o.value === v);
    const apt = currentAirport();
    $('hA').value = has('hA', keepA) ? keepA : (apt.size ? 'dir:1' : 'cls:0');
    $('hB').value = has('hB', keepB) ? keepB : (apt.size ? 'dir:2' : 'cls:1');
}

// Owners ranked by how many points they hold, for colors and suggestion lists.
function ownerRank() {
    const n = new Uint32Array(owners.length);
    for (let i = 0; i < ptOwn.length; i++) if (ptOwn[i] >= 0) n[ptOwn[i]]++;
    return [...owners.keys()].filter(o => n[o] > 0).sort((a, b) => n[b] - n[a]);
}
// ERAM owners are "ZDC/32"; inside ZDC's own heatmap the center prefix says nothing.
function ownerLabel(o) {
    const fac = $('source').value === 'eram' ? $('facility').value + '/' : null;
    return fac && o.startsWith(fac) ? o.slice(fac.length) : o;
}
function assignOwnerColors() {
    ownerColor = new Array(owners.length).fill(null);
    ownerRank().slice(0, P.own.length).forEach((o, k) => { ownerColor[o] = P.own[k]; });
}

// ── Classification and filters ────────────────────────────────────────────────────────────
const AIRLINE_RE = /^[A-Z]{3}\d/, NREG_RE = /^N\d/;
function classify(t) {
    const [cs, ty, o, d, , , flags] = t;
    if (flags & 1) return 5;
    if (flags & 2) return 2;
    if (cs && NREG_RE.test(cs)) return 1;
    if (cs && AIRLINE_RE.test(cs)) return 0;
    if (cs || ty || o || d) return 3;
    return 4;
}
const lid = s => { s = (s || '').trim().toUpperCase(); return s.length === 4 && s[0] === 'K' ? s.slice(1) : s; };
// AIRPORT takes one field, a list ("DFW DAL ADS"), or ALL for every field this facility works
// (the server's localAirports: an overflight's destination a thousand miles away is not one).
// Returns a Set, empty when inbound/outbound cannot be judged.
const ALL_RE = /^(ALL|\*)$/;
function currentAirport() {
    const toks = $('apt').value.toUpperCase().split(/[\s,]+/).filter(Boolean);
    if (toks.some(x => ALL_RE.test(x))) return new Set((lastResp && lastResp.localAirports) || []);
    if (toks.length) return new Set(toks.map(lid));
    return new Set($('source').value === 'asdex' ? [lid($('facility').value)] : []);
}
function airportLabel(set) {
    if (ALL_RE.test($('apt').value.trim().toUpperCase())) return `all ${set.size}`;
    const a = [...set];
    return a.length > 3 ? a.slice(0, 3).join(' ') + ` +${a.length - 3}` : a.join(' ');
}
// A hop between two chosen fields (DAL to DFW) ends at one of them, so it counts as inbound.
function direction(t, apt) {
    const flags = t[6];
    if (flags & 1) return 4;
    if (flags & 2) return 3;
    if (apt.has(t[3])) return 1;
    if (apt.has(t[2])) return 2;
    return 0;
}

// "B73*, A32?" : comma or space separated, * and ? wildcards, case-insensitive. Empty = anything.
function matcher(text) {
    const parts = (text || '').toUpperCase().split(/[\s,]+/).filter(Boolean);
    if (!parts.length) return null;
    const res = parts.map(p => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$'));
    return v => !!v && res.some(r => r.test(v));
}
function altRange() {
    const lo = $('altLo').value.trim(), hi = $('altHi').value.trim();
    // Entered as feet or as hundreds ("50" and "5000" both mean 5,000 ft); compared in hundreds.
    const h = v => { const n = +v; return n >= 1000 ? n / 100 : n; };
    return [lo === '' || isNaN(+lo) ? -Infinity : h(lo), hi === '' || isNaN(+hi) ? Infinity : h(hi)];
}
function checked(name) {
    return new Set([...document.querySelectorAll(`input[name=${name}]:checked`)].map(e => +e.value));
}

// Recompute every track's class, direction and visibility, then redraw.
function applyFilters() {
    const apt = currentAirport();
    const n = tracks.length;
    if (trkCls.length !== n) { trkCls = new Uint8Array(n); trkDir = new Uint8Array(n); trkKeep = new Uint8Array(n); trkAptSlot = new Int16Array(n); }
    const clsOn = checked('fcls'), dirOn = checked('fdir');
    const rules = $('fRules').value;
    const mType = matcher($('fType').value), mCs = matcher($('fCs').value);
    const mOrig = matcher([...$('fOrig').value.toUpperCase().split(/[\s,]+/)].map(lid).join(' '));
    const mDest = matcher([...$('fDest').value.toUpperCase().split(/[\s,]+/)].map(lid).join(' '));
    // Owner filter matches the stored form and the short ERAM form ("32" inside ZDC).
    const mOwn = matcher($('fOwn').value);
    if (ownerKeep.length !== owners.length) ownerKeep = new Uint8Array(owners.length);
    for (let o = 0; o < owners.length; o++) ownerKeep[o] = !mOwn || mOwn(owners[o]) || mOwn(ownerLabel(owners[o])) ? 1 : 0;
    const shown = new Array(CLS.length).fill(0), shownDir = new Array(DIR.length).fill(0);
    let kept = 0;
    for (let i = 0; i < n; i++) {
        const t = tracks[i];
        const c = classify(t), d = direction(t, apt);
        trkCls[i] = c; trkDir[i] = d;
        let ok = clsOn.has(c) && dirOn.has(d);
        if (ok && rules) ok = rules === '?' ? !t[5] : t[5] === rules;
        if (ok && mType) ok = mType(t[1]);
        if (ok && mCs) ok = mCs(t[0]);
        if (ok && mOrig) ok = mOrig(t[2]);
        if (ok && mDest) ok = mDest(t[3]);
        trkKeep[i] = ok ? 1 : 0;
        if (ok) { kept++; shown[c]++; shownDir[d]++; }
    }
    // An airport for each track: its destination when that is a chosen field, else its origin.
    // Ranked by shown tracks, so the busiest fields take the first (most distinct) colors.
    const aptOf = t => apt.has(t[3]) ? t[3] : apt.has(t[2]) ? t[2] : null;
    const aptCount = new Map();
    for (let i = 0; i < n; i++) {
        if (!trkKeep[i]) continue;
        const a = aptOf(tracks[i]);
        if (a) aptCount.set(a, (aptCount.get(a) || 0) + 1);
    }
    aptRanked = [...aptCount].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const slotOf = new Map(aptRanked.map(([a], r) => [a, Math.min(r, P.own.length)]));
    aptOther = 0;
    for (let i = 0; i < n; i++) {
        const a = aptOf(tracks[i]);
        trkAptSlot[i] = a ? slotOf.get(a) : -1;
        if (!a && trkKeep[i]) aptOther++;
    }
    lastStats = { apt: apt.size ? airportLabel(apt) : '', kept, shown, shownDir };
    filterGen++;
    dots.redraw();
    renderLegend();
    $('filterNote').textContent = n ? `${kept.toLocaleString()} of ${n.toLocaleString()} tracks shown` : '';
}
let lastStats = null;

// Most common values, for the filter boxes' suggestion lists.
function fillSuggestions() {
    const top = (pick, id, k = 25) => {
        const m = new Map();
        for (const t of tracks) { const v = pick(t); if (v) m.set(v, (m.get(v) || 0) + 1); }
        const list = [...m].sort((a, b) => b[1] - a[1]).slice(0, k);
        $(id).replaceChildren(...list.map(([v, c]) => Object.assign(document.createElement('option'), { value: v, label: `${c} tracks` })));
    };
    top(t => t[1], 'typeList');
    top(t => (t[0] && AIRLINE_RE.test(t[0])) ? t[0].slice(0, 3) + '*' : null, 'csList');
    top(t => t[2], 'origList');
    top(t => t[3], 'destList');
    $('ownList').replaceChildren(...ownerRank().slice(0, 40)
        .map(o => Object.assign(document.createElement('option'), { value: ownerLabel(owners[o]) })));
    const aps = new Map();
    for (const t of tracks) for (const a of [t[2], t[3]]) if (a) aps.set(a, (aps.get(a) || 0) + 1);
    $('aptList').replaceChildren(...['ALL', ...[...aps].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([v]) => v)]
        .map(v => Object.assign(document.createElement('option'), { value: v })));
}

// ── Basemap ───────────────────────────────────────────────────────────────────────────────
function setBase() {
    if (baseLayer) { map.removeLayer(baseLayer); baseLayer = null; }
    const b = BASEMAPS[$('base').value];
    if (!b) return;
    const opt = { maxZoom: 19, opacity: b.opacity, subdomains: 'abcd' };
    if (b.faa) Object.assign(opt, { crossOrigin: 'anonymous', minZoom: b.minZoom, maxNativeZoom: b.maxNative });
    baseLayer = L.tileLayer(b.url, opt).addTo(map);
}

// ── Legend ────────────────────────────────────────────────────────────────────────────────
// One model drives both the on-page legend and the one drawn into an exported image. A swatch
// with a slot is a color picker: changing it switches the scheme to "custom".
function legendModel() {
    if (!lastResp || !mx.length || !lastStats) return null;
    const mode = $('color').value, items = [];
    const row = (slot, color, label) => items.push({ t: 'row', slot, color, label });
    const note = text => items.push({ t: 'note', text });
    const title = text => items.push({ t: 'title', text });
    if (mode === 'dir') {
        const aptNote = lastStats.apt ? ` (${lastStats.apt})` : '';
        for (const c of [3, 1, 2, 4, 0]) {
            if (c === 4 && !lastStats.shownDir[4]) continue;
            row('dir:' + c, P.dir[c], `${DIR[c].name}${(c === 1 || c === 2) ? aptNote : ''}  ${lastStats.shownDir[c]}`);
        }
        if (!lastStats.apt) note('Set AIRPORT to split inbound/outbound');
    } else if (mode === 'cls') {
        for (const c of [2, 0, 1, 3, 4, 5]) {
            if (c === 5 && !lastStats.shown[5]) continue;
            row('cls:' + c, P.cls[c], `${CLS[c].name}  ${lastStats.shown[c]}`);
        }
    } else if (mode === 'own') {
        title($('source').value === 'eram' ? 'Controlling sector' : 'Owning position (TCP)');
        if (!owners.length) note($('source').value === 'asdex' ? 'ASDE-X carries no ownership' : 'No ownership in these hours');
        const rank = ownerRank();
        rank.slice(0, P.own.length).forEach((o, k) => row('own:' + k, ownerColor[o], ownerLabel(owners[o])));
        if (rank.length > P.own.length) row(null, OWN_OTHER, `${rank.length - P.own.length} others`);
        row(null, OWN_NONE, 'unowned');
    } else if (mode === 'aptheat' || mode === 'apt') {
        title('Traffic by airport (inbound or outbound)');
        if (!aptRanked.length) note('Set AIRPORT to a list (DFW DAL ADS) or ALL');
        aptRanked.slice(0, P.own.length).forEach(([a, c], s) => row('apt:' + a, aptHex(s), `${a}  ${c}`));
        if (aptRanked.length > P.own.length) {
            const rest = aptRanked.slice(P.own.length);
            row(null, OWN_OTHER, `${rest.length} others  ${rest.reduce((x, [, c]) => x + c, 0)}`);
        }
        if (mode === 'apt') {
            if (aptRanked.length) row(null, OWN_NONE, `other traffic  ${aptOther}`);
            if (aptRanked.length) note('Click a swatch to give that airport its own color. Hide other traffic with DIRECTION: neither.');
        } else if (aptRanked.length) note('Brighter is busier; colors blend where airports share airspace. Click a swatch to give that airport its own color.');
    } else if (mode === 'heat') {
        items.push({ t: 'ramp', slot: 'warm', label: specName($('hA').value), stops: P.warm });
        if ($('hB').value !== 'none') {
            items.push({ t: 'ramp', slot: 'cool', label: specName($('hB').value), stops: P.cool });
            note('Pale where both share the airspace');
        }
        items.push({ t: 'ends', parts: ['light traffic', 'heavy'] });
    } else if (mode === 'alt') {
        title('Altitude (ft)');
        items.push({ t: 'segs', colors: P.alt, slots: P.alt.map((_, i) => 'alt:' + i) });
        items.push({ t: 'ends', parts: ['0', '6,000', 'FL240', 'FL360+'] });
    } else if (mode === 'energy') {
        title('Energy height, altitude + speed (ft)');
        items.push({ t: 'segs', colors: P.alt, slots: P.alt.map((_, i) => 'alt:' + i) });
        items.push({ t: 'ends', parts: ['0', '10,000', '32,000', '48,000+'] });
        note('h + v\u00b2/2g: 450 kt adds ~9,000 ft. Shares the altitude colors.');
    } else {
        row('one', P.one, 'All traffic');
    }
    return items;
}
const rgbCss = c => `rgb(${c.map(Math.round).join(',')})`;
function swatch(slot, color) {
    if (!slot) {
        const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = color;
        return sw;
    }
    const sw = document.createElement('input');
    sw.type = 'color'; sw.className = 'sw pick'; sw.value = color; sw.title = 'Change this color';
    sw.addEventListener('input', () => setSlot(slot, sw.value));
    return sw;
}
function renderLegend() {
    const el = $('legend'), items = legendModel();
    if (!items) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    el.replaceChildren();
    for (const it of items) {
        const r = document.createElement('div');
        if (it.t === 'row') { r.className = 'row'; r.append(swatch(it.slot, it.color), document.createTextNode(it.label)); }
        else if (it.t === 'title') r.textContent = it.text;
        else if (it.t === 'note') { r.className = 'ends'; r.textContent = it.text; }
        else if (it.t === 'ends') { r.className = 'ends'; r.replaceChildren(...it.parts.map(p => Object.assign(document.createElement('span'), { textContent: p }))); }
        else if (it.t === 'ramp') {
            r.className = 'row';
            r.append(swatch(it.slot, slotColor(it.slot)), document.createTextNode(it.label));
            const bar = document.createElement('div'); bar.className = 'ramp';
            bar.style.background = `linear-gradient(90deg, ${it.stops.map(([p, c]) => `${rgbCss(c)} ${p * 100}%`).join(',')})`;
            el.append(r); r.after(bar); continue;
        } else if (it.t === 'segs') {
            r.className = 'segs';
            it.colors.forEach((c, i) => r.append(swatch(it.slots[i], c)));
        }
        el.append(r);
    }
}

// ── Facilities ────────────────────────────────────────────────────────────────────────────
async function loadFacilities(preferred) {
    const sel = $('facility');
    sel.replaceChildren();
    let list = [];
    try {
        const r = await fetch(`/api/heatmap/facilities?source=${$('source').value}`);
        if (r.ok) list = await r.json();
    } catch { /* leave the list empty and say so */ }
    if (!list.length) {
        $('status').textContent = 'No recordings for this source.';
        return;
    }
    for (const f of list) {
        const o = document.createElement('option');
        o.value = f.id;
        o.textContent = `${f.id}  (${f.hours} h)`;
        o.dataset.last = f.last;
        sel.append(o);
    }
    if (preferred && list.some(f => f.id === preferred)) sel.value = preferred;
    $('status').textContent = `${list.length} facilities with recordings.`;
}

// ── Load ──────────────────────────────────────────────────────────────────────────────────
async function load(isRetry = false) {
    clearTimeout(retryTimer);
    if (!isRetry) retries = 0;
    const source = $('source').value, fac = $('facility').value;
    if (!fac) return;
    const q = new URLSearchParams({ hours: $('hours').value });
    if ($('end').value) q.set('end', $('end').value + ':00Z');
    const apt = $('apt').value.trim().toUpperCase();
    if (apt) q.set('apt', apt);
    $('load').disabled = true;
    $('status').textContent = isRetry ? 'Preparing more hours…' : 'Loading (the first look at an hour is slower)…';
    const t0 = performance.now();
    try {
        const r = await fetch(`/api/heatmap/${source}/${encodeURIComponent(fac)}?${q}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const resp = await r.json();
        // No airport yet (a TRACON like PCT has no single one): use the busiest in the data.
        if (!$('apt').value.trim() && source !== 'eram' && resp.topAirports && resp.topAirports[0]) {
            $('apt').value = resp.topAirports[0]; aptPrefilled = true;
        }
        ingest(resp);
        const secs = ((performance.now() - t0) / 1000).toFixed(1);
        const span = resp.from ? `${fmt(resp.from)} to ${fmt(resp.to)} UTC` : '';
        let s = `${(resp.points.length / STRIDE).toLocaleString()} points, ${resp.tracks.toLocaleString()} tracks\n` +
                `${resp.hours} h  ${span}\nloaded in ${secs}s`;
        if (resp.pendingHours > 0) {
            s += `\n${resp.pendingHours} more hour(s) still being prepared; reloading…`;
            if (retries++ < 20) retryTimer = setTimeout(() => load(true), 800);
        }
        if (resp.note) s += `\n${resp.note}`;
        $('status').textContent = s;
        const key = source + '/' + fac;
        if (fittedFor !== key) { fitToData(); fittedFor = key; }
        saveUrl();
    } catch (e) {
        $('status').textContent = `Load failed: ${e.message}`;
    } finally {
        $('load').disabled = false;
    }
}

function ingest(resp) {
    lastResp = resp;
    const p = resp.points || [], n = p.length / STRIDE;
    tracks = resp.trackTable || [];
    owners = resp.owners || [];
    mx = new Float32Array(n); my = new Float32Array(n);
    alt = new Int16Array(n); ptTrk = new Uint32Array(n); ptOwn = new Int32Array(n); spd = new Int16Array(n);
    for (let i = 0, j = 0; i < n; i++, j += STRIDE) {
        const lat = p[j] / 1e5, lon = p[j + 1] / 1e5;
        const s = Math.sin(lat * Math.PI / 180);
        mx[i] = (lon + 180) / 360;
        my[i] = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
        alt[i] = p[j + 2]; ptTrk[i] = p[j + 3]; ptOwn[i] = p[j + 4]; spd[i] = p[j + 5];
    }
    computeJoins(resp.stepSec);
    assignOwnerColors();
    fillSuggestions();
    fillHeatGroups();
    applyFilters();
}

// Two consecutive points of one track are one leg when the hop between them is no longer than
// three sample steps at the fastest speed that source sees; anything longer is a gap (the target
// dropped and came back, or the track spans two recorded hours) and is left open rather than drawn
// as a straight line across the map.
const MAX_KT = { stars: 350, asdex: 200, eram: 650 };
const NM_PER_MERC = 40075.017 / 1.852;
function computeJoins(stepSec) {
    const n = mx.length;
    joinPrev = new Uint8Array(n);
    const src = $('source').value;
    const step = stepSec || { stars: 5, asdex: 3, eram: 12 }[src] || 5;
    const maxNm = Math.max(0.3, (MAX_KT[src] || 400) / 3600 * step * 3);
    for (let i = 1; i < n; i++) {
        if (ptTrk[i] !== ptTrk[i - 1]) continue;
        const cosLat = 1 / Math.cosh(Math.PI * (1 - 2 * my[i]));
        const nm = Math.hypot(mx[i] - mx[i - 1], my[i] - my[i - 1]) * NM_PER_MERC * cosLat;
        if (nm <= maxNm) joinPrev[i] = 1;
    }
    // A hop that doubles back on the one before it is radar jitter or two returns sharing a track,
    // not a turn: an aircraft cannot reverse in one sample. Left joined, a parked target or a noisy
    // primary return draws a hairball of short spikes.
    for (let i = 2; i < n; i++) {
        if (!joinPrev[i] || !joinPrev[i - 1]) continue;
        const ax = mx[i - 1] - mx[i - 2], ay = my[i - 1] - my[i - 2];
        const bx = mx[i] - mx[i - 1], by = my[i] - my[i - 1];
        const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
        if (la && lb && (ax * bx + ay * by) / (la * lb) < REVERSAL_COS) joinPrev[i] = 0;
    }
    // A run of only a few joined points is a fragment, not a flown path, and one that never gets
    // further than half a hop from where it started is a target milling about in its own noise.
    // Both stay dots.
    const minSpread = maxNm / 2;
    let start = 0;
    for (let i = 1; i <= n; i++) {
        if (i < n && joinPrev[i]) continue;
        let drop = i - start < MIN_RUN;
        if (!drop) {
            let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
            for (let j = start; j < i; j++) {
                if (mx[j] < x0) x0 = mx[j]; if (mx[j] > x1) x1 = mx[j];
                if (my[j] < y0) y0 = my[j]; if (my[j] > y1) y1 = my[j];
            }
            const cosLat = 1 / Math.cosh(Math.PI * (1 - 2 * (y0 + y1) / 2));
            drop = Math.hypot(x1 - x0, y1 - y0) * NM_PER_MERC * cosLat < minSpread;
        }
        if (drop) for (let j = start + 1; j < i; j++) joinPrev[j] = 0;
        start = i;
    }
}
const REVERSAL_COS = -0.5;   // a turn sharper than 120 degrees between consecutive hops
const MIN_RUN = 4;           // points

// Fit to where the traffic is, ignoring the few percent of strays (an ERAM center's handoff
// partners, a TRACON's long-range edge returns) so the picture is not mostly empty map.
function fitToData() {
    const n = mx.length;
    if (!n) return;
    const step = Math.max(1, Math.floor(n / 20000));
    const xs = [], ys = [];
    for (let i = 0; i < n; i += step) { xs.push(mx[i]); ys.push(my[i]); }
    xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
    const q = (a, f) => a[Math.min(a.length - 1, Math.floor(a.length * f))];
    const toLatLng = (x, y) => {
        const lon = x * 360 - 180;
        const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
        return L.latLng(lat, lon);
    };
    map.fitBounds(L.latLngBounds(toLatLng(q(xs, 0.02), q(ys, 0.98)), toLatLng(q(xs, 0.98), q(ys, 0.02))), { padding: [20, 20] });
}

const fmt = iso => new Date(iso).toISOString().slice(5, 16).replace('T', ' ');

// ── URL state ─────────────────────────────────────────────────────────────────────────────
function saveUrl() {
    const q = new URLSearchParams();
    q.set('src', $('source').value);
    if ($('facility').value) q.set('fac', $('facility').value);
    q.set('h', $('hours').value);
    if ($('end').value) q.set('end', $('end').value);
    if ($('apt').value.trim()) q.set('apt', $('apt').value.trim().toUpperCase());
    q.set('color', $('color').value);
    q.set('base', $('base').value);
    if ($('draw').value !== 'dots') q.set('draw', $('draw').value);
    if ($('scheme').value !== 'default') q.set('scheme', $('scheme').value);
    if ($('scheme').value === 'custom' && customScheme) q.set('cc', schemeToUrl(customScheme));
    if (Object.keys(aptColors).length) q.set('ac', aptColorsToUrl());
    if (bgColor().toLowerCase() !== '#05070a') q.set('bg', bgColor().slice(1));
    for (const id of FILTER_TEXT) if ($(id).value.trim()) q.set(id, $(id).value.trim());
    if ($('fRules').value) q.set('fRules', $('fRules').value);
    if ($('color').value === 'heat') { q.set('hA', $('hA').value); q.set('hB', $('hB').value); q.set('sm', $('smooth').value); }
    if ($('color').value === 'aptheat') q.set('sm', $('smooth').value);
    const vm = VideoMaps.selectedIds();
    if (vm.length) q.set('vm', vm.join('.'));
    for (const name of ['fcls', 'fdir']) {
        const all = document.querySelectorAll(`input[name=${name}]`);
        const on = [...all].filter(e => e.checked).map(e => e.value);
        if (on.length !== all.length) q.set(name, on.join('.') || 'none');
    }
    history.replaceState(null, '', location.pathname + '?' + q);
}

const FILTER_TEXT = ['fType', 'fCs', 'fOrig', 'fDest', 'fOwn', 'altLo', 'altHi'];
function onFilter() { applyFilters(); saveUrl(); }

// ── Video maps ────────────────────────────────────────────────────────────────────────────
// The vNAS video maps the STARS scope draws, any number at once and from any center, picked in a
// browser that filters by center, facility and type (vNAS tags each map: STARS / ERAM / TOWER /
// IAP / SID / STAR / MVA ... plus the facilities it belongs to). Lines go in their own pane under
// the dots, on one shared canvas renderer, and are not interactive so they never take the pointer.
const VideoMaps = (() => {
    map.createPane('vmaps').style.zIndex = 350;
    const renderer = L.canvas({ pane: 'vmaps', padding: 0.3 });
    // Map tags that say what a map IS; any other short tag names a facility or airport.
    const TYPE_TAGS = new Set(['STARS', 'ERAM', 'TOWER', 'CAB', 'IAP', 'SID', 'STAR', 'MVA', 'ASDEX', 'ASDE-X',
        'SECTOR', 'RESTRICTIVE', 'VFR', 'ASSC', 'FE', 'GEO', 'MIA', 'MEA', 'AIRWAY', 'AIRWAYS', 'BOUNDARY',
        'SUA', 'MOA', 'TRSA', 'CLASS B', 'CLASS C', 'RUNWAY', 'RUNWAYS', 'TAXIWAY', 'VIDEO']);
    const isType = t => TYPE_TAGS.has(t) || t.length > 4 || t.includes(' ');
    let home = null, artccs = [], browsing = null, catalog = [], airportHint = null;
    const selected = new Map();                 // "ZDC/id" -> {artcc, id, name}
    const layers = new Map(), cache = new Map(), catalogs = new Map();
    const key = (artcc, id) => artcc + '/' + id;
    const style = () => ({ color: $('vmColor').value, weight: 1, opacity: (+$('vmAlpha').value || 70) / 100 });

    async function fetchCatalog(source, facility, artcc) {
        const q = new URLSearchParams({ source, facility });
        if (artcc) q.set('artcc', artcc);
        const r = await fetch(`/api/heatmap/videomaps?${q}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
    }

    // The facility changed: learn its home center and airport, restore any maps the URL named.
    async function load(source, facility, wanted) {
        home = null; airportHint = null;
        $('vmNote').textContent = 'Loading map list…';
        try {
            const resp = await fetchCatalog(source, facility);
            home = resp.artcc; artccs = resp.artccs || artccs; airportHint = resp.airport || null;
            if (home) catalogs.set(home + '|' + source + '|' + facility, resp.maps || []);
            for (const w of wanted || []) {
                const [c, id] = w.includes(':') ? w.split(':') : [home, w];
                if (c && id) add(c, id, nameFor(resp.maps, id));
            }
            $('vmNote').textContent = home ? `${facility} is in ${home}; ${(resp.maps || []).length} maps there` : (resp.note || 'No video maps for this facility');
        } catch (e) {
            $('vmNote').textContent = `Map list failed to load (${e.message}). BROWSE retries.`;
        }
        renderSelected();
        return airportHint;
    }
    const nameFor = (maps, id) => { const m = (maps || []).find(x => x.id === id); return m ? label(m) : id; };
    const label = m => (m.starsId != null ? m.starsId + ' ' : '') + (m.name || m.shortName || m.id);

    function renderSelected() {
        const el = $('vmList');
        el.replaceChildren(...[...selected.values()].map(s => {
            const row = document.createElement('div'); row.className = 'vmsel';
            const x = Object.assign(document.createElement('button'), { type: 'button', className: 'mini', textContent: 'X', title: 'Remove' });
            x.addEventListener('click', () => { remove(s.artcc, s.id); renderSelected(); saveUrl(); });
            const t = document.createElement('span'); t.textContent = `${s.artcc}  ${s.name}`; t.title = t.textContent;
            row.append(x, t);
            return row;
        }));
        $('vmCount').textContent = selected.size ? `${selected.size} on` : '';
    }

    // ── The browser ──
    async function openBrowser() {
        $('vmModal').hidden = false;
        const sel = $('vbArtcc');
        if (!sel.options.length || sel.dataset.home !== home) {
            sel.replaceChildren(...(artccs.length ? artccs : [home].filter(Boolean)).map(a =>
                Object.assign(document.createElement('option'), { value: a, textContent: a === home ? `${a} (this facility)` : a })));
            sel.dataset.home = home || '';
        }
        if (!browsing) browsing = home || sel.value;
        if (browsing) sel.value = browsing;
        await showCenter(sel.value);
        $('vbSearch').focus();
    }
    async function showCenter(artcc) {
        browsing = artcc;
        const source = $('source').value, facility = $('facility').value;
        const ck = artcc + '|' + source + '|' + facility;
        $('vbNote').textContent = 'Loading…';
        catalog = [];
        renderBrowser();
        try {
            if (!catalogs.has(ck)) {
                const resp = await fetchCatalog(source, facility, artcc);
                if (!artccs.length && resp.artccs) artccs = resp.artccs;
                catalogs.set(ck, resp.maps || []);
            }
            catalog = catalogs.get(ck);
        } catch (e) {
            $('vbNote').textContent = `Failed to load ${artcc}'s maps (${e.message}). Pick the center again to retry.`;
            return;
        }
        if (browsing !== artcc) return;   // the user moved on while this loaded
        fillFacets();
        renderBrowser();
    }
    function fillFacets() {
        const facs = new Map(), types = new Map();
        for (const m of catalog) {
            for (const f of m.facilities || []) facs.set(f, (facs.get(f) || 0) + 1);
            for (const t of m.tags || []) (isType(t) ? types : facs).set(t, ((isType(t) ? types : facs).get(t) || 0) + 1);
        }
        const fill = (id, entries, first) => {
            const el = $(id), keep = el.value;
            el.replaceChildren(...first.map(([v, t]) => Object.assign(document.createElement('option'), { value: v, textContent: t })),
                ...[...entries].sort((a, b) => a[0].localeCompare(b[0]))
                    .map(([v, n]) => Object.assign(document.createElement('option'), { value: v, textContent: `${v} (${n})` })));
            el.value = [...el.options].some(o => o.value === keep) ? keep : el.options[0].value;
        };
        const own = catalog.some(m => m.facility);
        fill('vbFac', facs, own ? [['', 'all facilities'], ['@own', `${$('facility').value}'s own`]] : [['', 'all facilities']]);
        fill('vbType', types, [['', 'all types']]);
        if (own && !$('vbFac').dataset.touched) $('vbFac').value = '@own';
    }
    function renderBrowser() {
        const fac = $('vbFac').value, type = $('vbType').value, onlySel = $('vbSel').checked;
        const words = $('vbSearch').value.trim().toUpperCase().split(/\s+/).filter(Boolean);
        const rows = catalog.filter(m => {
            if (onlySel && !selected.has(key(browsing, m.id))) return false;
            if (fac === '@own' && !m.facility) return false;
            if (fac && fac !== '@own' && !(m.facilities || []).includes(fac) && !(m.tags || []).includes(fac)) return false;
            if (type && !(m.tags || []).includes(type)) return false;
            if (words.length) {
                const t = `${m.name || ''} ${m.shortName || ''} ${m.starsId ?? ''} ${(m.tags || []).join(' ')}`.toUpperCase();
                if (!words.every(w => t.includes(w))) return false;
            }
            return true;
        }).sort((a, b) => (b.facility - a.facility) || (a.name || '').localeCompare(b.name || ''));
        const shown = rows.slice(0, 400);
        $('vbList').replaceChildren(...shown.map(m => {
            const lab = document.createElement('label'); lab.className = 'vbrow' + (m.facility ? ' own' : '');
            const k = key(browsing, m.id);
            const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: selected.has(k) });
            cb.addEventListener('change', () => { cb.checked ? add(browsing, m.id, label(m)) : remove(browsing, m.id); renderSelected(); saveUrl(); vbCount(); });
            const name = document.createElement('span'); name.className = 'nm'; name.textContent = label(m);
            const meta = document.createElement('span'); meta.className = 'tags';
            meta.textContent = [...(m.tags || []), ...(m.facilities || []).filter(f => !(m.tags || []).includes(f))].join(' ');
            lab.title = `${label(m)}\ntags: ${(m.tags || []).join(', ') || 'none'}\nbound by: ${(m.facilities || []).join(', ') || 'no STARS facility'}`;
            lab.append(cb, name, meta);
            return lab;
        }));
        $('vbNote').textContent = catalog.length
            ? `${rows.length} of ${catalog.length} maps in ${browsing}` + (rows.length > shown.length ? `; showing ${shown.length}, narrow the filters for the rest` : '')
            : (browsing ? `${browsing} publishes no video maps` : 'No center for this facility');
        vbCount();
    }
    const vbCount = () => { $('vbCount').textContent = `${selected.size} selected`; };
    const closeBrowser = () => { $('vmModal').hidden = true; };

    async function add(artcc, id, name) {
        const k = key(artcc, id);
        if (selected.has(k)) return;
        selected.set(k, { artcc, id, name: name || id });
        let gj = cache.get(k);
        if (!gj) {
            try {
                const r = await fetch(`/api/stars/videoMap/${encodeURIComponent(artcc)}/${encodeURIComponent(id)}`);
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                gj = await r.json();
                cache.set(k, gj);
            } catch (e) {
                $('vmNote').textContent = `${name || id} failed to load: ${e.message}`;
                selected.delete(k); renderSelected(); if (!$('vmModal').hidden) renderBrowser(); return;
            }
        }
        if (!selected.has(k) || layers.has(k)) return;   // turned off while loading
        const layer = L.geoJSON(gj, {
            renderer, pane: 'vmaps', interactive: false, style,
            filter: f => !!f.geometry && !/Point/.test(f.geometry.type),   // text markers, not lines
        }).addTo(map);
        layers.set(k, layer);
        // With no traffic on screen yet, show where the map is rather than leave it off-screen.
        if (!tracks.length) { const bb = layer.getBounds(); if (bb.isValid() && !map.getBounds().intersects(bb)) map.fitBounds(bb, { padding: [20, 20] }); }
    }
    function remove(artcc, id) {
        const k = key(artcc, id);
        selected.delete(k);
        const l = layers.get(k);
        if (l) { map.removeLayer(l); layers.delete(k); }
    }
    function restyle() { for (const l of layers.values()) l.setStyle(style()); }
    function clear() { for (const s of [...selected.values()]) remove(s.artcc, s.id); renderSelected(); if (!$('vmModal').hidden) renderBrowser(); saveUrl(); }

    $('vmBrowse').addEventListener('click', openBrowser);
    $('vmClear').addEventListener('click', clear);
    $('vmColor').addEventListener('input', restyle);
    $('vmAlpha').addEventListener('input', restyle);
    $('vbArtcc').addEventListener('change', e => showCenter(e.target.value));
    $('vbFac').addEventListener('change', () => { $('vbFac').dataset.touched = '1'; renderBrowser(); });
    $('vbType').addEventListener('change', renderBrowser);
    $('vbSel').addEventListener('change', renderBrowser);
    $('vbSearch').addEventListener('input', debounce(renderBrowser, 120));
    $('vbClose').addEventListener('click', closeBrowser);
    $('vbDone').addEventListener('click', closeBrowser);
    $('vmModal').addEventListener('click', e => { if (e.target === $('vmModal')) closeBrowser(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('vmModal').hidden) closeBrowser(); });
    // Redraws the selected maps as vectors into an export canvas, so they stay sharp when the
    // image is larger than the screen. proj(lat, lon) gives canvas pixels.
    function drawOn(ctx, proj, k) {
        if (!layers.size) return;
        const st = style();
        ctx.save();
        ctx.strokeStyle = st.color; ctx.globalAlpha = st.opacity; ctx.lineWidth = Math.max(1, k);
        ctx.beginPath();
        const walk = (a, closed) => {
            if (!a || !a.length) return;
            if (a[0] instanceof L.LatLng) {
                a.forEach((ll, i) => { const [x, y] = proj(ll.lat, ll.lng); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
                if (closed) ctx.closePath();
            } else a.forEach(sub => walk(sub, closed));
        };
        for (const layer of layers.values()) {
            layer.eachLayer(l => { if (l.getLatLngs) walk(l.getLatLngs(), l instanceof L.Polygon); });
        }
        ctx.stroke();
        ctx.restore();
    }
    return {
        load, drawOn,
        // URL form: "ZDC:id" per map (a bare id is read as the facility's own center).
        selectedIds: () => [...selected.values()].map(s => s.artcc + ':' + s.id),
        resetBrowse: () => { browsing = null; $('vbFac').dataset.touched = ''; },
    };
})();

// ── Export ────────────────────────────────────────────────────────────────────────────────
// What is on screen, as a PNG: background, basemap tiles, video maps and traffic. No page UI goes
// in unless asked for: the legend and caption are opt-in. At 2x or 4x the traffic and video maps are redrawn at that resolution (the
// basemap tiles are only scaled, so they soften). Capped at 16 million pixels, which is about
// where phone browsers refuse to make a canvas at all.
const EXPORT_MAX_PX = 16e6;
function mercY(lat) {
    const s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180);
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}
function bgColor() { return $('bg').value || '#05070a'; }
function composeExport(k, withTiles) {
    const size = map.getSize();
    const W = Math.round(size.x * k), H = Math.round(size.y * k);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = bgColor(); ctx.fillRect(0, 0, W, H);
    if (withTiles && baseLayer) {
        const box = map.getContainer().getBoundingClientRect();
        ctx.save();
        ctx.globalAlpha = baseLayer.options.opacity ?? 1;
        ctx.imageSmoothingEnabled = true;
        for (const img of map.getPane('tilePane').querySelectorAll('img.leaflet-tile-loaded')) {
            const r = img.getBoundingClientRect();
            ctx.drawImage(img, (r.left - box.left) * k, (r.top - box.top) * k, r.width * k, r.height * k);
        }
        ctx.restore();
    }
    const scale = 256 * Math.pow(2, map.getZoom()) * k;
    const o = map.getPixelBounds().min, origin = { x: o.x * k, y: o.y * k };
    VideoMaps.drawOn(ctx, (lat, lon) => [(lon + 180) / 360 * scale - origin.x, mercY(lat) * scale - origin.y], k);
    drawScene(ctx, { x: W, y: H }, scale, origin, k);
    if ($('xLegend').checked) drawLegendOn(ctx, k, H);
    if ($('xCaption').checked) drawCaptionOn(ctx, k, W, H);
    return c;
}
function exportFont(k, px = 12) { return `${px * k}px Consolas, ui-monospace, monospace`; }
function panelBox(ctx, x, y, w, h) {
    ctx.save();
    ctx.globalAlpha = 0.82; ctx.fillStyle = '#111';
    ctx.fillRect(x, y, w, h);
    ctx.restore();
}
function drawLegendOn(ctx, k, H) {
    const items = legendModel();
    if (!items) return;
    const lh = 17 * k, pad = 10 * k, rampW = 160 * k;
    ctx.save();
    ctx.font = exportFont(k);
    const textW = t => ctx.measureText(t).width;
    let w = rampW, h = 0;
    for (const it of items) {
        if (it.t === 'row' || it.t === 'ramp') w = Math.max(w, 18 * k + textW(it.label));
        else if (it.t === 'title' || it.t === 'note') w = Math.max(w, textW(it.text));
        h += it.t === 'ramp' ? lh + 12 * k : lh;
    }
    const x0 = 12 * k, y0 = H - 12 * k - h - 2 * pad;
    panelBox(ctx, x0, y0, w + 2 * pad, h + 2 * pad);
    let y = y0 + pad;
    ctx.textBaseline = 'middle';
    const bar = (stops, yy) => {
        const g = ctx.createLinearGradient(x0 + pad, 0, x0 + pad + rampW, 0);
        for (const [p, c] of stops) g.addColorStop(p, typeof c === 'string' ? c : rgbCss(c));
        ctx.fillStyle = g; ctx.fillRect(x0 + pad, yy, rampW, 8 * k);
    };
    for (const it of items) {
        const cy = y + lh / 2;
        if (it.t === 'row' || it.t === 'ramp') {
            ctx.fillStyle = it.t === 'ramp' ? slotColor(it.slot) : it.color;
            ctx.beginPath(); ctx.arc(x0 + pad + 5 * k, cy, 5 * k, 0, 2 * Math.PI); ctx.fill();
            ctx.fillStyle = '#cccc44'; ctx.fillText(it.label, x0 + pad + 18 * k, cy);
            if (it.t === 'ramp') { bar(it.stops, y + lh + 2 * k); y += 12 * k; }
        } else if (it.t === 'segs') {
            bar(it.colors.map((c, i) => [i / (it.colors.length - 1), c]), cy - 4 * k);
        } else if (it.t === 'ends') {
            ctx.fillStyle = '#8a8a6a';
            it.parts.forEach((p, i) => {
                const f = it.parts.length === 1 ? 0 : i / (it.parts.length - 1);
                ctx.textAlign = f === 0 ? 'left' : f === 1 ? 'right' : 'center';
                ctx.fillText(p, x0 + pad + rampW * f, cy);
            });
            ctx.textAlign = 'left';
        } else {
            ctx.fillStyle = it.t === 'note' ? '#8a8a6a' : '#cccc44';
            ctx.fillText(it.text, x0 + pad, cy);
        }
        y += lh;
    }
    ctx.restore();
}
function captionText() {
    const r = lastResp || {};
    const src = { stars: 'STARS', asdex: 'ASDE-X', eram: 'ERAM' }[$('source').value] || '';
    const span = r.from ? `${fmt(r.from)} to ${fmt(r.to)} UTC` : '';
    return [`${$('facility').value} ${src}`.trim(), span, r.tracks ? `${r.tracks.toLocaleString()} tracks` : '']
        .filter(Boolean).join('  ·  ');
}
function drawCaptionOn(ctx, k, W, H) {
    const t = captionText();
    if (!t) return;
    ctx.save();
    ctx.font = exportFont(k, 13);
    const pad = 8 * k, w = ctx.measureText(t).width;
    const x = W - 12 * k - w - 2 * pad, y = H - 12 * k - 26 * k;
    panelBox(ctx, x, y, w + 2 * pad, 26 * k);
    ctx.fillStyle = '#cccc44'; ctx.textBaseline = 'middle';
    ctx.fillText(t, x + pad, y + 13 * k);
    ctx.restore();
}
async function exportImage() {
    const btn = $('xGo');
    btn.disabled = true;
    try {
        const size = map.getSize();
        const want = +$('xRes').value || 2;
        const k = Math.min(want, Math.sqrt(EXPORT_MAX_PX / (size.x * size.y)));
        const toBlob = c => new Promise((res, rej) => {
            try { c.toBlob(b => b ? res(b) : rej(new Error('the browser could not encode the image')), 'image/png'); }
            catch (e) { rej(e); }
        });
        let blob, note = '';
        try { blob = await toBlob(composeExport(k, true)); }
        catch (e) {
            // A basemap tile the browser will not let a page read back taints the canvas.
            if (e.name !== 'SecurityError') throw e;
            blob = await toBlob(composeExport(k, false));
            note = ' (without the basemap: the browser would not allow its tiles in an image)';
        }
        const stamp = (lastResp && lastResp.to ? lastResp.to : new Date().toISOString()).slice(0, 13).replace(/[-:T]/g, '');
        const name = `heatmap-${$('source').value}-${$('facility').value || 'map'}-${stamp}.png`;
        const url = URL.createObjectURL(blob);
        const a = Object.assign(document.createElement('a'), { href: url, download: name });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        $('xNote').textContent = `${Math.round(size.x * k)} x ${Math.round(size.y * k)} px` +
            (k < want - 0.01 ? `, reduced from ${want}x to stay under the size browsers allow` : '') + note;
    } catch (e) {
        $('xNote').textContent = `Export failed: ${e.message}`;
    } finally {
        btn.disabled = false;
    }
}

// ── Wiring ────────────────────────────────────────────────────────────────────────────────
// Nothing loads until LOAD is pressed: a busy facility's hours are tens of MB to reduce, and
// picking a facility just to look at its video maps should not pay for that.
async function facilityChanged(wanted) {
    showEmpty();
    VideoMaps.resetBrowse();
    const hint = await VideoMaps.load($('source').value, $('facility').value, wanted || VideoMaps.selectedIds());
    // Prefill the airport inbound/outbound is judged against, unless one was already given.
    if (!$('apt').value.trim()) {
        const src = $('source').value, fac = $('facility').value;
        const guess = src === 'asdex' ? (fac.length === 4 && fac[0] === 'K' ? fac.slice(1) : fac) : (src === 'stars' ? hint : null);
        if (guess) { $('apt').value = guess; aptPrefilled = true; }
    }
    saveUrl();
}
let aptPrefilled = false;
function showEmpty() {
    ingest({ points: [], trackTable: [], owners: [] });
    fittedFor = null;
    $('status').textContent = `${$('facility').value || 'No facility'} selected. Choose HOURS and ENDING, then press LOAD.`;
}
$('source').addEventListener('change', async () => {
    $('apt').value = ''; aptPrefilled = false;
    await loadFacilities();
    facilityChanged();
});
$('facility').addEventListener('change', () => { if (aptPrefilled) { $('apt').value = ''; aptPrefilled = false; } facilityChanged(); });
$('load').addEventListener('click', () => load());
// The airport only changes how tracks are classified, which happens here: no reload.
$('apt').addEventListener('input', () => { aptPrefilled = false; onFilter(); });
function modeClasses() {
    const m = $('color').value;
    document.body.classList.toggle('heat-mode', m === 'heat' || m === 'aptheat');
    document.body.classList.toggle('apt-heat', m === 'aptheat');
}
function onColor() {
    modeClasses();
    groupCache.key = null; dots.redraw(); renderLegend(); saveUrl();
}
$('color').addEventListener('change', onColor);
for (const id of ['hA', 'hB', 'smooth']) $(id).addEventListener('change', onColor);
for (const id of FILTER_TEXT) $(id).addEventListener('input', debounce(onFilter, 200));
$('fRules').addEventListener('change', onFilter);
document.querySelectorAll('input[name=fcls], input[name=fdir]').forEach(e => e.addEventListener('change', onFilter));
$('fReset').addEventListener('click', () => {
    for (const id of FILTER_TEXT) $(id).value = '';
    $('fRules').value = '';
    document.querySelectorAll('input[name=fcls], input[name=fdir]').forEach(e => { e.checked = true; });
    onFilter();
});
function debounce(fn, ms) { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }
$('dot').addEventListener('change', () => dots.redraw());
$('draw').addEventListener('change', () => { dots.redraw(); saveUrl(); });
$('scheme').addEventListener('change', () => {
    setScheme($('scheme').value); assignOwnerColors();
    groupCache.key = null; dots.redraw(); renderLegend(); saveUrl();
});
function applyBg() { document.documentElement.style.setProperty('--bg', bgColor()); }
$('bg').addEventListener('input', () => { applyBg(); saveUrl(); });
$('xGo').addEventListener('click', exportImage);
$('alpha').addEventListener('input', () => dots.redraw());
$('base').addEventListener('change', () => { setBase(); saveUrl(); });

(async function init() {
    const q = new URLSearchParams(location.search);
    const pick = (id, v) => { if (v != null && [...$(id).options].some(o => o.value === v)) $(id).value = v; };
    pick('source', q.get('src'));
    pick('hours', q.get('h'));
    pick('color', q.get('color'));
    pick('base', q.get('base'));
    pick('draw', q.get('draw'));
    // A shared custom scheme travels in the URL and replaces this browser's own.
    const cc = schemeFromUrl(q.get('cc'));
    if (cc && (!customScheme || schemeToUrl(customScheme) !== q.get('cc').toLowerCase())) { customScheme = cc; try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(cc)); } catch { /* private mode */ } }
    // Shared airport colors likewise replace this browser's own.
    if (q.get('ac')) { aptColors = aptColorsFromUrl(q.get('ac')); try { localStorage.setItem(APT_COLORS_KEY, JSON.stringify(aptColors)); } catch { /* private mode */ } }
    if (!customScheme) $('scheme').querySelector('option[value=custom]').disabled = true;
    pick('scheme', q.get('scheme'));
    if ($('scheme').value === 'custom' && !customScheme) $('scheme').value = 'default';
    setScheme($('scheme').value);
    if (/^[0-9a-f]{6}$/i.test(q.get('bg') || '')) $('bg').value = '#' + q.get('bg');
    applyBg();
    if (q.get('end')) $('end').value = q.get('end');
    if (q.get('apt')) $('apt').value = q.get('apt');
    for (const id of FILTER_TEXT) if (q.get(id)) $(id).value = q.get(id);
    pick('fRules', q.get('fRules'));
    pick('smooth', q.get('sm'));
    // The heat groups' options depend on the loaded data; remember the request until then.
    if (q.get('hA')) $('hA').append(Object.assign(document.createElement('option'), { value: q.get('hA') })), $('hA').value = q.get('hA');
    if (q.get('hB')) $('hB').append(Object.assign(document.createElement('option'), { value: q.get('hB') })), $('hB').value = q.get('hB');
    modeClasses();
    for (const name of ['fcls', 'fdir']) {
        const v = q.get(name);
        if (v == null) continue;
        const on = new Set(v.split('.'));
        document.querySelectorAll(`input[name=${name}]`).forEach(e => { e.checked = on.has(e.value); });
    }
    setBase();
    await loadFacilities(q.get('fac'));
    if ($('facility').value) await facilityChanged((q.get('vm') || '').split('.').filter(Boolean));
})();
