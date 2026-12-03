// Traffic heatmap: every recorded position at one facility over a window of hours, drawn as dots.
// Server: GET /api/heatmap/facilities?source=  and  GET /api/heatmap/{source}/{facility}.
// Points arrive flat as [lat*1e5, lon*1e5, altHundreds|-1, category] per point.
'use strict';

const CAT = [
    { name: 'Other',      color: '#8f96a0' },
    { name: 'Inbound',    color: '#e8b923' },
    { name: 'Outbound',   color: '#3d8bfd' },
    { name: 'Helicopter', color: '#e0453a' },
    { name: 'Vehicle',    color: '#4fb06d' },
];
// Draw order: the background class first so the interesting traffic sits on top, as in the
// reference picture where the helicopters read over everything.
const CAT_ORDER = [0, 4, 2, 1, 3];
// Altitude bands in hundreds of feet. Surface and approach get the finest bands.
const ALT_EDGES = [0, 10, 30, 60, 100, 180, 240, 300, 360];
const ALT_COLORS = ['#ffffff', '#ffe066', '#ffb020', '#ff7a1a', '#f0484e', '#d63aa8', '#8e5cf0', '#4f7dff', '#38c8f0'];
const ONE_COLOR = '#e8b923';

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
let alt = new Int16Array(0), cat = new Uint8Array(0);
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

// Index lists per drawing color, rebuilt when the data or the color mode changes.
let groupCache = { key: null, groups: [] };
function groupIndices(mode) {
    const key = mode + '|' + mx.length;
    if (groupCache.key === key) return groupCache.groups;
    let groups;
    if (mode === 'one') {
        const all = new Uint32Array(mx.length);
        for (let i = 0; i < all.length; i++) all[i] = i;
        groups = [{ color: ONE_COLOR, idx: all }];
    } else if (mode === 'alt') {
        const buckets = ALT_COLORS.map(() => []);
        const unknown = [];
        for (let i = 0; i < alt.length; i++) {
            const a = alt[i];
            if (a < 0) { unknown.push(i); continue; }
            let b = 0;
            while (b + 1 < ALT_EDGES.length && a >= ALT_EDGES[b + 1]) b++;
            buckets[b].push(i);
        }
        // High traffic first, low on top: the terminal picture is what this view is usually for.
        groups = [{ color: '#555b63', idx: unknown }]
            .concat(buckets.map((idx, b) => ({ color: ALT_COLORS[b], idx })).reverse());
    } else {
        const lists = CAT.map(() => []);
        for (let i = 0; i < cat.length; i++) lists[cat[i]]?.push(i);
        groups = CAT_ORDER.map(c => ({ color: CAT[c].color, idx: lists[c] }));
    }
    groupCache = { key, groups };
    return groups;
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
    if (!lastResp || !mx.length) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    const mode = $('color').value;
    el.replaceChildren();
    if (mode === 'cat') {
        const counts = lastResp.counts || [];
        const aptNote = lastResp.airport ? ` (${lastResp.airport})` : '';
        for (const c of [3, 1, 2, 4, 0]) {
            if (c === 4 && !counts[4]) continue;
            const row = document.createElement('div');
            row.className = 'row';
            const sw = document.createElement('span');
            sw.className = 'sw'; sw.style.background = CAT[c].color;
            const label = CAT[c].name + ((c === 1 || c === 2) ? aptNote : '');
            row.append(sw, document.createTextNode(`${label}  ${counts[c] ?? 0}`));
            el.append(row);
        }
        if (!lastResp.airport) {
            const n = document.createElement('div');
            n.className = 'ends';
            n.textContent = 'Set AIRPORT to split inbound/outbound';
            el.append(n);
        }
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
        ingest(resp);
        const secs = ((performance.now() - t0) / 1000).toFixed(1);
        const span = resp.from ? `${fmt(resp.from)} to ${fmt(resp.to)} UTC` : '';
        let s = `${(resp.points.length / 4).toLocaleString()} points, ${resp.tracks.toLocaleString()} tracks\n` +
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
    const p = resp.points || [], n = p.length / 4;
    mx = new Float32Array(n); my = new Float32Array(n);
    alt = new Int16Array(n); cat = new Uint8Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
        const lat = p[j] / 1e5, lon = p[j + 1] / 1e5;
        const s = Math.sin(lat * Math.PI / 180);
        mx[i] = (lon + 180) / 360;
        my[i] = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
        alt[i] = p[j + 2]; cat[i] = p[j + 3];
    }
    groupCache.key = null;
    const dl = $('aptList');
    dl.replaceChildren(...(resp.topAirports || []).map(a => Object.assign(document.createElement('option'), { value: a })));
    dots.redraw();
    renderLegend();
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
    history.replaceState(null, '', location.pathname + '?' + q);
}

// ── Wiring ────────────────────────────────────────────────────────────────────────────────
$('source').addEventListener('change', async () => {
    fittedFor = null;
    $('apt').value = '';
    await loadFacilities();
    load();
});
$('facility').addEventListener('change', () => { if ($('source').value === 'asdex') $('apt').value = ''; load(); });
$('load').addEventListener('click', () => load());
$('apt').addEventListener('keydown', e => { if (e.key === 'Enter') load(); });
$('color').addEventListener('change', () => { groupCache.key = null; dots.redraw(); renderLegend(); saveUrl(); });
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
    setBase();
    await loadFacilities(q.get('fac'));
    if (q.get('fac')) load();
})();
