// Traffic heatmap: every recorded position at one facility over a window of hours, drawn as dots.
// Server: GET /api/heatmap/facilities?source=  and  GET /api/heatmap/{source}/{facility}.
// Points arrive flat as [lat*1e5, lon*1e5, altHundreds|-1, trackIndex] per point, with a track table
// [callsign, type, origin, dest, wake, rules, flags] the index points into.
'use strict';

// Two independent ways to sort a track, both derived here from the raw identity the server sends,
// so changing the airport or a filter recolors instantly instead of re-reading recordings.
//
// DIRECTION is against the chosen airport; helicopters and ground vehicles override it, as in the
// reference picture where helicopters read red over everything.
const DIR = [
    { name: 'Other',      color: '#8f96a0' },
    { name: 'Inbound',    color: '#e8b923' },
    { name: 'Outbound',   color: '#3d8bfd' },
    { name: 'Helicopter', color: '#e0453a' },
    { name: 'Vehicle',    color: '#4fb06d' },
];
const DIR_ORDER = [0, 4, 2, 1, 3];      // background first, interesting traffic on top
// TRAFFIC CLASS comes from the callsign shape and the type. No feed says "airline" or "general
// aviation", so this is a reading of the callsign: three letters and a digit is an operator
// callsign (airline, cargo, charter, fractional, many military), N and a digit is a US
// registration. It is a good split, not a certain one.
const CLS = [
    { id: 'air',  name: 'Operator callsign', color: '#e8b923' },
    { id: 'ga',   name: 'N-number (GA)',     color: '#3dd6c4' },
    { id: 'heli', name: 'Helicopter',        color: '#e0453a' },
    { id: 'oth',  name: 'Other identified',  color: '#b07cf0' },
    { id: 'unk',  name: 'Untagged',          color: '#6c737d' },
    { id: 'veh',  name: 'Vehicle',           color: '#4fb06d' },
];
const CLS_ORDER = [4, 5, 3, 1, 0, 2];
// Altitude bands in hundreds of feet. Surface and approach get the finest bands.
const ALT_EDGES = [0, 10, 30, 60, 100, 180, 240, 300, 360];
const ALT_COLORS = ['#ffffff', '#ffe066', '#ffb020', '#ff7a1a', '#f0484e', '#d63aa8', '#8e5cf0', '#4f7dff', '#38c8f0'];
const ONE_COLOR = '#e8b923';
// Owners (STARS TCP / ERAM sector) get distinct colors by how much of the picture they hold; the
// long tail shares one gray, since fourteen hues is about where they stop being told apart.
const OWN_COLORS = ['#e8b923', '#3d8bfd', '#e0453a', '#3dd6c4', '#b07cf0', '#4fb06d', '#ff7a1a',
                    '#f06292', '#9ccc65', '#4dd0e1', '#ffd54f', '#7986cb', '#a1887f', '#ffffff'];
const OWN_OTHER = '#6c737d', OWN_NONE = '#3a4048';
// Density ramps for the warm-vs-cold comparison. Each runs dark to bright with the traffic count;
// where both groups share ground the two blend by their share, so a cell that is mostly A reads
// warm, mostly B reads cold, and an even mix reads pale.
const WARM = [[0, [90, 0, 0]], [0.35, [200, 30, 0]], [0.65, [255, 140, 0]], [0.85, [255, 215, 70]], [1, [255, 250, 215]]];
const COOL = [[0, [0, 12, 90]], [0.35, [0, 70, 215]], [0.65, [0, 165, 255]], [0.85, [100, 230, 255]], [1, [225, 255, 255]]];

const CARTO = n => `/basemap/${n}/{z}/{x}/{y}{r}.png`;
const BASEMAPS = {
    dark: { url: CARTO('dark_all'), opacity: 1 },
    light: { url: CARTO('light_all'), opacity: 0.85 },
    voyager: { url: CARTO('rastertiles/voyager'), opacity: 0.85 },
    none: null,
};

const $ = id => document.getElementById(id);
const map = L.map('map', { zoomControl: true, attributionControl: false, preferCanvas: true })
    .setView([38.9, -77.0], 9);
let baseLayer = null;

// ── State ─────────────────────────────────────────────────────────────────────────────────
let mx = new Float32Array(0), my = new Float32Array(0);   // Web Mercator, 0..1
let alt = new Int16Array(0), ptTrk = new Uint32Array(0);
let tracks = [];                // [callsign, type, origin, dest, wake, rules, flags] per track
let owners = [], ptOwn = new Int32Array(0), ownerKeep = new Uint8Array(0), ownerColor = [];
let trkCls = new Uint8Array(0), trkDir = new Uint8Array(0), trkKeep = new Uint8Array(0);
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
        if (!mx.length) return;

        const scale = 256 * Math.pow(2, m.getZoom());
        const origin = m.getPixelBounds().min;
        const d = +$('dot').value || 2, h = d / 2;
        ctx.globalAlpha = (+$('alpha').value || 55) / 100;
        const mode = $('color').value;
        if (mode === 'heat') { drawHeat(ctx, size, scale, origin); return; }
        const groups = groupIndices(mode);
        for (const g of groups) {
            ctx.fillStyle = g.color;
            const idx = g.idx;
            for (let k = 0; k < idx.length; k++) {
                const i = idx[k];
                const x = mx[i] * scale - origin.x, y = my[i] * scale - origin.y;
                if (x < -4 || y < -4 || x > size.x + 4 || y > size.y + 4) continue;
                ctx.fillRect(x - h, y - h, d, d);
            }
        }
    },
});
const dots = new Dots().addTo(map);

// Index lists per drawing color, rebuilt when the data, a filter or the color mode changes.
let groupCache = { key: null, groups: [] };
let filterGen = 0;
function groupIndices(mode) {
    const key = mode + '|' + mx.length + '|' + filterGen;
    if (groupCache.key === key) return groupCache.groups;
    const keep = keepFn();
    let groups;
    if (mode === 'one') {
        const all = [];
        for (let i = 0; i < mx.length; i++) if (keep(i)) all.push(i);
        groups = [{ color: ONE_COLOR, idx: all }];
    } else if (mode === 'alt') {
        const buckets = ALT_COLORS.map(() => []);
        const unknown = [];
        for (let i = 0; i < alt.length; i++) {
            if (!keep(i)) continue;
            const a = alt[i];
            if (a < 0) { unknown.push(i); continue; }
            let b = 0;
            while (b + 1 < ALT_EDGES.length && a >= ALT_EDGES[b + 1]) b++;
            buckets[b].push(i);
        }
        // High traffic first, low on top: the terminal picture is what this view is usually for.
        groups = [{ color: '#555b63', idx: unknown }]
            .concat(buckets.map((idx, b) => ({ color: ALT_COLORS[b], idx })).reverse());
    } else if (mode === 'own') {
        const lists = new Map();
        const push = (c, i) => { let l = lists.get(c); if (!l) lists.set(c, l = []); l.push(i); };
        for (let i = 0; i < mx.length; i++) {
            if (!keep(i)) continue;
            const o = ptOwn[i];
            push(o < 0 ? OWN_NONE : (ownerColor[o] || OWN_OTHER), i);
        }
        // Unowned and the long tail underneath, the named owners on top.
        const order = [OWN_NONE, OWN_OTHER, ...OWN_COLORS.slice().reverse()];
        groups = order.filter(c => lists.has(c)).map(c => ({ color: c, idx: lists.get(c) }));
    } else {
        const table = mode === 'cls' ? CLS : DIR, order = mode === 'cls' ? CLS_ORDER : DIR_ORDER;
        const of = mode === 'cls' ? trkCls : trkDir;
        const lists = table.map(() => []);
        for (let i = 0; i < mx.length; i++) if (keep(i)) lists[of[ptTrk[i]]].push(i);
        groups = order.map(c => ({ color: table[c].color, idx: lists[c] }));
    }
    groupCache = { key, groups };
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
function drawHeat(ctx, size, scale, origin) {
    const cell = +$('dot').value || 2;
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
        const w = ramp(WARM, t), k = ramp(COOL, t);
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
    $('hA').value = has('hA', keepA) ? keepA : (apt ? 'dir:1' : 'cls:0');
    $('hB').value = has('hB', keepB) ? keepB : (apt ? 'dir:2' : 'cls:1');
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
    ownerRank().slice(0, OWN_COLORS.length).forEach((o, k) => { ownerColor[o] = OWN_COLORS[k]; });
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
function currentAirport() {
    const a = lid($('apt').value);
    if (a) return a;
    return $('source').value === 'asdex' ? lid($('facility').value) : '';
}
function direction(t, apt) {
    const flags = t[6];
    if (flags & 1) return 4;
    if (flags & 2) return 3;
    if (apt && t[3] === apt) return 1;
    if (apt && t[2] === apt) return 2;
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
    if (trkCls.length !== n) { trkCls = new Uint8Array(n); trkDir = new Uint8Array(n); trkKeep = new Uint8Array(n); }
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
    lastStats = { apt, kept, shown, shownDir };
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
    $('aptList').replaceChildren(...[...aps].sort((a, b) => b[1] - a[1]).slice(0, 15)
        .map(([v]) => Object.assign(document.createElement('option'), { value: v })));
}

// ── Basemap ───────────────────────────────────────────────────────────────────────────────
function setBase() {
    if (baseLayer) { map.removeLayer(baseLayer); baseLayer = null; }
    const b = BASEMAPS[$('base').value];
    if (b) baseLayer = L.tileLayer(b.url, { maxZoom: 19, opacity: b.opacity, subdomains: 'abcd' }).addTo(map);
}

// ── Legend ────────────────────────────────────────────────────────────────────────────────
function renderLegend() {
    const el = $('legend');
    if (!lastResp || !mx.length || !lastStats) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    const mode = $('color').value;
    el.replaceChildren();
    const row = (color, label) => {
        const r = document.createElement('div'); r.className = 'row';
        const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = color;
        r.append(sw, document.createTextNode(label));
        el.append(r);
    };
    if (mode === 'dir') {
        const aptNote = lastStats.apt ? ` (${lastStats.apt})` : '';
        for (const c of [3, 1, 2, 4, 0]) {
            if (c === 4 && !lastStats.shownDir[4]) continue;
            row(DIR[c].color, `${DIR[c].name}${(c === 1 || c === 2) ? aptNote : ''}  ${lastStats.shownDir[c]}`);
        }
        if (!lastStats.apt) {
            const n = document.createElement('div'); n.className = 'ends';
            n.textContent = 'Set AIRPORT to split inbound/outbound';
            el.append(n);
        }
    } else if (mode === 'cls') {
        for (const c of [2, 0, 1, 3, 4, 5]) {
            if (c === 5 && !lastStats.shown[5]) continue;
            row(CLS[c].color, `${CLS[c].name}  ${lastStats.shown[c]}`);
        }
    } else if (mode === 'own') {
        const t = document.createElement('div'); t.textContent = $('source').value === 'eram' ? 'Controlling sector' : 'Owning position (TCP)';
        el.append(t);
        if (!owners.length) {
            const n = document.createElement('div'); n.className = 'ends';
            n.textContent = $('source').value === 'asdex' ? 'ASDE-X carries no ownership' : 'No ownership in these hours';
            el.append(n);
        }
        const rank = ownerRank();
        rank.slice(0, OWN_COLORS.length).forEach(o => row(ownerColor[o], ownerLabel(owners[o])));
        if (rank.length > OWN_COLORS.length) row(OWN_OTHER, `${rank.length - OWN_COLORS.length} others`);
        row(OWN_NONE, 'unowned');
    } else if (mode === 'heat') {
        const rampRow = (stops, label) => {
            const t = document.createElement('div'); t.textContent = label;
            const r = document.createElement('div'); r.className = 'ramp';
            r.style.background = `linear-gradient(90deg, ${stops.map(([p, c]) => `rgb(${c.join(',')}) ${p * 100}%`).join(',')})`;
            el.append(t, r);
        };
        rampRow(WARM, specName($('hA').value));
        if ($('hB').value !== 'none') {
            rampRow(COOL, specName($('hB').value));
            const n = document.createElement('div'); n.className = 'ends';
            n.textContent = 'Pale where both share the airspace';
            el.append(n);
        }
        const ends = document.createElement('div'); ends.className = 'ends';
        ends.innerHTML = '<span>light traffic</span><span>heavy</span>';
        el.append(ends);
    } else if (mode === 'alt') {
        const t = document.createElement('div'); t.textContent = 'Altitude (ft)';
        const ramp = document.createElement('div'); ramp.className = 'ramp';
        ramp.style.background = `linear-gradient(90deg, ${ALT_COLORS.join(',')})`;
        const ends = document.createElement('div'); ends.className = 'ends';
        ends.innerHTML = '<span>0</span><span>6,000</span><span>FL240</span><span>FL360+</span>';
        el.append(t, ramp, ends);
    } else {
        el.style.display = 'none';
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
        let s = `${(resp.points.length / 5).toLocaleString()} points, ${resp.tracks.toLocaleString()} tracks\n` +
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
    const p = resp.points || [], n = p.length / 5;
    tracks = resp.trackTable || [];
    owners = resp.owners || [];
    mx = new Float32Array(n); my = new Float32Array(n);
    alt = new Int16Array(n); ptTrk = new Uint32Array(n); ptOwn = new Int32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 5) {
        const lat = p[j] / 1e5, lon = p[j + 1] / 1e5;
        const s = Math.sin(lat * Math.PI / 180);
        mx[i] = (lon + 180) / 360;
        my[i] = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
        alt[i] = p[j + 2]; ptTrk[i] = p[j + 3]; ptOwn[i] = p[j + 4];
    }
    assignOwnerColors();
    fillSuggestions();
    fillHeatGroups();
    applyFilters();
}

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
    for (const id of FILTER_TEXT) if ($(id).value.trim()) q.set(id, $(id).value.trim());
    if ($('fRules').value) q.set('fRules', $('fRules').value);
    if ($('color').value === 'heat') { q.set('hA', $('hA').value); q.set('hB', $('hB').value); q.set('sm', $('smooth').value); }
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
    let home = null, artccs = [], browsing = null, catalog = [], airportHint = null, lastError = null;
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
        lastError = null; home = null; airportHint = null;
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
            lastError = e.message;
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
    return {
        load,
        // URL form: "ZDC:id" per map (a bare id is read as the facility's own center).
        selectedIds: () => [...selected.values()].map(s => s.artcc + ':' + s.id),
        resetBrowse: () => { browsing = null; $('vbFac').dataset.touched = ''; },
    };
})();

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
function onColor() {
    document.body.classList.toggle('heat-mode', $('color').value === 'heat');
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
$('alpha').addEventListener('input', () => dots.redraw());
$('base').addEventListener('change', () => { setBase(); saveUrl(); });

(async function init() {
    const q = new URLSearchParams(location.search);
    const pick = (id, v) => { if (v != null && [...$(id).options].some(o => o.value === v)) $(id).value = v; };
    pick('source', q.get('src'));
    pick('hours', q.get('h'));
    pick('color', q.get('color'));
    pick('base', q.get('base'));
    if (q.get('end')) $('end').value = q.get('end');
    if (q.get('apt')) $('apt').value = q.get('apt');
    for (const id of FILTER_TEXT) if (q.get(id)) $(id).value = q.get(id);
    pick('fRules', q.get('fRules'));
    pick('smooth', q.get('sm'));
    // The heat groups' options depend on the loaded data; remember the request until then.
    if (q.get('hA')) $('hA').append(Object.assign(document.createElement('option'), { value: q.get('hA') })), $('hA').value = q.get('hA');
    if (q.get('hB')) $('hB').append(Object.assign(document.createElement('option'), { value: q.get('hB') })), $('hB').value = q.get('hB');
    document.body.classList.toggle('heat-mode', $('color').value === 'heat');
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
