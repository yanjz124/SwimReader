'use strict';
// POET Search Results Map (POET v2.2 User Guide, "Analysis Using the Map", pp. 120-146, and
// Figures 8, 128-135, 145-148). The window's own File/View/Settings menu, the cursor position
// readout, the Routes Legend, rubber-band zoom (down-right in, up-left out), Zoom to Fit Tracks,
// Undo Zoom (Ctrl+U), Reset Zoom (Ctrl+R) and Show/Hide Overlays. Flown tracks are the ERAM replay
// recording (/api/tfm/postops/tracks); filed routes are the SFDPS filed route resolved through
// NASR (/api/tfm/postops/routes). Sources and
// deviations: docs/fidelity/postops.md. Colors are measured from Figure 8.
(function (root) {
    const D2R = Math.PI / 180;
    // Lambert conformal conic, standard parallels 33N and 45N, origin 39N 96W: the bent CONUS of
    // Figures 8 and 129. y grows north.
    const P1 = 33 * D2R, P2 = 45 * D2R, LAT0 = 39 * D2R, LON0 = -96 * D2R;
    const N = Math.log(Math.cos(P1) / Math.cos(P2)) / Math.log(Math.tan(Math.PI / 4 + P2 / 2) / Math.tan(Math.PI / 4 + P1 / 2));
    const F = Math.cos(P1) * Math.pow(Math.tan(Math.PI / 4 + P1 / 2), N) / N;
    const RHO0 = F / Math.pow(Math.tan(Math.PI / 4 + LAT0 / 2), N);
    function project(lat, lon) {
        const rho = F / Math.pow(Math.tan(Math.PI / 4 + lat * D2R / 2), N), th = N * (lon * D2R - LON0);
        return [rho * Math.sin(th), RHO0 - rho * Math.cos(th)];
    }
    function unproject(x, y) {
        const dy = RHO0 - y, rho = Math.sign(N) * Math.hypot(x, dy), th = Math.atan2(x, dy);
        return [(2 * Math.atan(Math.pow(F / rho, 1 / N)) - Math.PI / 2) / D2R, (th / N + LON0) / D2R];
    }
    // "By default, the POET Map opens with a map of the contiguous United States in the center."
    const HOME_LL = [[24, -125], [24, -67], [49.5, -125], [49.5, -67], [49.5, -96], [24, -96]];
    function bboxOf(xy) {
        let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
        for (const [x, y] of xy) { if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y; }
        return [a, b, c, d];
    }
    // A view is its center in projected units and its scale in pixels per unit.
    function fit(bb, W, H, pad = 0.04) {
        const w = Math.max(bb[2] - bb[0], 1e-4), h = Math.max(bb[3] - bb[1], 1e-4);
        return { cx: (bb[0] + bb[2]) / 2, cy: (bb[1] + bb[3]) / 2, s: Math.min(W / w, H / h) * (1 - 2 * pad) };
    }
    const homeView = (W, H) => fit(bboxOf(HOME_LL.map(([la, lo]) => project(la, lo))), W, H, 0.01);
    const toScreen = (v, W, H, x, y) => [W / 2 + (x - v.cx) * v.s, H / 2 - (y - v.cy) * v.s];
    const fromScreen = (v, W, H, px, py) => [v.cx + (px - W / 2) / v.s, v.cy - (py - H / 2) / v.s];
    // Guide p. 135-137: a box dragged down and right zooms in on it; a box dragged up and left
    // zooms out, fitting the whole current view into the box.
    function zoomRect(v, W, H, x0, y0, x1, y1) {
        const rw = Math.abs(x1 - x0), rh = Math.abs(y1 - y0);
        if (rw < 4 || rh < 4) return null;
        const bx = (x0 + x1) / 2, by = (y0 + y1) / 2;
        if (x1 > x0 && y1 > y0) {
            const [cx, cy] = fromScreen(v, W, H, bx, by);
            return { cx, cy, s: v.s * Math.min(W / rw, H / rh) };
        }
        const s = v.s * Math.min(rw / W, rh / H);
        return { cx: v.cx - (bx - W / 2) / s, cy: v.cy + (by - H / 2) / s, s };
    }
    // Projected [x, y, ...] per track's point array, computed once: projecting every point on every
    // redraw cost a Math.pow and a tan per point, per frame.
    const XY = new WeakMap();
    function xyOf(p) {
        let a = XY.get(p);
        if (!a) {
            a = new Float64Array((p.length / 3 | 0) * 2);
            for (let i = 0, k = 0; i + 2 < p.length; i += 3, k += 2) { const q = project(p[i] / 1e5, p[i + 1] / 1e5); a[k] = q[0]; a[k + 1] = q[1]; }
            XY.set(p, a);
        }
        return a;
    }
    function tracksBox(tracks) {
        let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
        for (const t of tracks) for (const p of [t.p, t.f]) {
            if (!p) continue;
            const q = xyOf(p);
            for (let k = 0; k < q.length; k += 2) { if (q[k] < a) a = q[k]; if (q[k + 1] < b) b = q[k + 1]; if (q[k] > c) c = q[k]; if (q[k + 1] > d) d = q[k + 1]; }
        }
        return a === Infinity ? null : [a, b, c, d];
    }
    // Distance from a point to a segment, pixels.
    function segDist(px, py, ax, ay, bx, by) {
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
        return Math.hypot(px - ax - t * dx, py - ay - t * dy);
    }
    // Where a flown track is at time sec (epoch seconds), its offset applied (minutes, the "What
    // If" window): lat, lon, altitude (hundreds of feet), ground speed (knots, from the two points
    // around it) and heading (degrees true). Null before the first point or after the last.
    function posAt(t, sec, offMin = 0) {
        if (!t || !t.p || !t.t || t.t0 == null) return null;
        const n = t.t.length, rel = sec - t.t0 - offMin * 60;
        if (!n || rel < t.t[0] || rel > t.t[n - 1]) return null;
        let lo = 0, hi = n - 1;
        while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t.t[m] <= rel) lo = m; else hi = m; }
        const a = lo, b = Math.min(n - 1, lo + 1), dt = t.t[b] - t.t[a], f = dt > 0 ? (rel - t.t[a]) / dt : 0;
        const la1 = t.p[a * 3] / 1e5, lo1 = t.p[a * 3 + 1] / 1e5, la2 = t.p[b * 3] / 1e5, lo2 = t.p[b * 3 + 1] / 1e5;
        const D2 = Math.PI / 180, dLo = (lo2 - lo1) * D2;
        const nm = 3440.065 * 2 * Math.asin(Math.sqrt(Math.sin((la2 - la1) * D2 / 2) ** 2 + Math.cos(la1 * D2) * Math.cos(la2 * D2) * Math.sin(dLo / 2) ** 2));
        const hdg = (Math.atan2(Math.sin(dLo) * Math.cos(la2 * D2), Math.cos(la1 * D2) * Math.sin(la2 * D2) - Math.sin(la1 * D2) * Math.cos(la2 * D2) * Math.cos(dLo)) / D2 + 360) % 360;
        return { lat: la1 + (la2 - la1) * f, lon: lo1 + (lo2 - lo1) * f, alt: Math.round(t.p[a * 3 + 2] + (t.p[b * 3 + 2] - t.p[a * 3 + 2]) * f),
            gs: dt > 0 ? Math.round(nm / (dt / 3600)) : null, hdg: a === b ? null : hdg };
    }
    // The animation's span: first to last recorded point over the tracks, offsets applied.
    function animSpan(tracks, offsets = {}) {
        let a = Infinity, b = -Infinity;
        for (const t of tracks) {
            if (!t.t || !t.t.length || t.t0 == null) continue;
            const o = (offsets[t.key] || 0) * 60;
            a = Math.min(a, t.t0 + t.t[0] + o); b = Math.max(b, t.t0 + t.t[t.t.length - 1] + o);
        }
        return a === Infinity ? null : [a, b];
    }
    // Figure 144's clock: Thu Apr 15 2004 21:17:00Z.
    function clockText(sec) {
        const d = new Date(sec * 1000), p2 = n => String(n).padStart(2, '0');
        const D = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], Mo = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        return `${D[d.getUTCDay()]} ${Mo[d.getUTCMonth()]} ${p2(d.getUTCDate())} ${d.getUTCFullYear()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}Z`;
    }
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const RAINBOW = ['#ff0000', '#ff8000', '#c0c000', '#00a000', '#00a0a0', '#0000ff', '#8000ff', '#ff00ff', '#804000', '#008080'];

    // ---- Base map data (fetched once per page) ----
    let geo = null;
    function loadGeo() {
        if (geo) return geo;
        const rings = f => {
            const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
            return polys.flatMap(p => p.map(r => { const a = new Float64Array(r.length * 2); r.forEach(([lo, la], i) => { const [x, y] = project(la, lo); a[2 * i] = x; a[2 * i + 1] = y; }); return a; }));
        };
        geo = Promise.all([
            fetch('/STATE_BOUND.json').then(r => r.json()).catch(() => null),
            fetch('/ARTCC_BOUND.geojson').then(r => r.json()).catch(() => null),
        ]).then(([st, ar]) => {
            const states = st ? st.features.filter(f => !/Alaska|Hawaii|Puerto Rico/.test(f.properties.NAME)).map(f => ({ name: f.properties.NAME, rings: rings(f) })) : [];
            let feats = ar ? ar.features.filter(f => f.properties.LOCAL_TYPE === 'ARTCC_H') : [];
            if (!feats.length && ar) feats = ar.features;
            const centers = feats.map(f => {
                const r = rings(f);
                let sx = 0, sy = 0, n = 0;
                for (const a of r) for (let i = 0; i < a.length; i += 2) { sx += a[i]; sy += a[i + 1]; n++; }
                return { id: f.properties.IDENT, rings: r, lx: n ? sx / n : 0, ly: n ? sy / n : 0 };
            });
            return { states, centers };
        });
        return geo;
    }

    // Figure 147's rows, in its order. on: whether this replica can draw it; def: checked by default.
    const OVERLAYS = [
        ['airports', 'Airports', 1, 1], ['ccfp', 'CCFP Weather', 1, 0], ['cdr', 'CDR Routes', 1, 0],
        ['cancen', 'Canadian Centers', 1, 1], ['canprov', 'Canadian Provinces', 1, 1], ['carib', 'Caribbean Islands', 1, 1],
        ['centers', 'Centers', 1, 1, true, true], ['country', 'Country Map', 1, 1, true, true], ['etms', 'ETMS Sectors', 1, 1],
        ['fca', 'FCA/FEA', 1, 0], ['fixes', 'Fixes', 1, 1], ['jet', 'Jet Routes', 1, 1], ['grid', 'Latitude Longitude Grid', 1, 0, true, false],
        ['mexico', 'Mexico States', 1, 1], ['ncwd', 'NCWD Weather', 0, 0], ['navaids', 'Navaids', 1, 1], ['playbooks', 'Playbooks', 1, 0],
        ['pref', 'Pref Routes', 1, 1], ['rings', 'Range Rings', 1, 0], ['routes', 'Routes', 0, 0, true, true],
        ['shigh', 'Sectors - High', 1, 1], ['slow', 'Sectors - Low', 1, 1], ['ssuper', 'Sectors - Superhigh', 1, 1],
        ['tracons', 'Tracons', 1, 1], ['victor', 'Victor Routes', 1, 1],
    ].map(([k, t, lab, filt, on = false, def = false]) => ({ k, t, lab: !!lab, filt: !!filt, on, def }));

    /**
     * Builds the map into a child window body. host: { popup(items, x, y), dialog(id, title, rect)
     * returning a body element, close(id), pick(key, additive) }.
     */
    function create(body, host) {
        body.innerHTML = `<div class="pm"><div class="pm-menubar"><span data-m="file">File</span><span data-m="view">View</span><span data-m="settings">Settings</span></div>
            <div class="pm-area" tabindex="0"><canvas></canvas><div class="pm-rubber" hidden></div>
            <div class="pm-legend"><div class="pm-lt"><span class="pm-li"></span>Routes Legend<button>&#10005;</button></div><div class="pm-lb"></div></div></div>
            <div class="pm-anim" hidden><div class="pm-ab"><input type="range" class="pm-scr" min="0" max="1000" value="0"></div>
                <div class="pm-ab pm-btns"><button data-a="play" title="Play">&#9654;</button><button data-a="stop" title="Stop">&#9632;</button><button data-a="pause" title="Pause">&#10074;&#10074;</button>
                <button data-a="rew" title="Rewind">&#9664;&#10074;</button><button data-a="fwd" title="Forward">&#10074;&#9654;</button>
                <span class="pm-sl">SLOW</span><input type="range" class="pm-spd" min="1" max="20" value="10"><span class="pm-sl">FAST</span></div>
                <div class="pm-ab"><button class="pt-btn" data-a="opts">Animation Options</button></div></div>
            <div class="pm-coord"><span class="xy"></span><span class="hist"></span></div></div>`;
        const area = body.querySelector('.pm-area'), cv = body.querySelector('canvas'), rubber = body.querySelector('.pm-rubber');
        const legend = body.querySelector('.pm-legend'), xyEl = body.querySelector('.xy'), histEl = body.querySelector('.hist');
        const M = {
            tracks: [], view: null, undo: [], legend: true, autoZoom: true, fitted: '', poly: [], polyDone: false,
            layers: Object.fromEntries(OVERLAYS.map(o => [o.k, o.def])), labels: { centers: false, grid: false },
            filter: { on: false, text: '' },
            route: { flown: { show: true, width: 1, color: '#000000' }, filed: { show: true, width: 2, color: '#048204' } },
            // Animation (guide pp 125-134, Figures 136-144); defaults as the figures show them.
            anim: {
                on: false, controls: true, t: null, dir: 0, ff: false, speed: 10, frame: 60, custom: false, start: '', end: '',
                vert: 'Bottom', horiz: 'Left', clockFont: 12, show: true, gray: false, icon: 'Aircraft Shape', size: 1,
                tags: 'all', tagFont: 10, tagBg: 'Transparent', fields: {}, offsets: {}, fca: true, fcaText: true,
            },
            fcas: null,
        };
        let g = null, base = null, baseKey = '';
        // Window-level listeners belong to this map only; a new map in the same window body
        // (a new search) aborts the old one's, which would otherwise keep running.
        if (body._pmAbort) body._pmAbort.abort();
        const ac = new AbortController();
        body._pmAbort = ac;
        loadGeo().then(d => { g = d; base = null; draw(); });

        function size() { return [cv.clientWidth, cv.clientHeight]; }
        function view() { const [W, H] = size(); if (!M.view) M.view = homeView(W, H); return M.view; }
        function setView(v) { if (!v) return; M.undo.push(M.view); if (M.undo.length > 30) M.undo.shift(); M.view = v; draw(); }

        function centerMatch(id) {
            if (!M.filter.on || !M.filter.text.trim()) return true;
            return M.filter.text.toUpperCase().split(/[\s,]+/).filter(Boolean)
                .some(p => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(id));
        }
        function paintBase(W, H, dpr) {
            const key = [W, H, dpr, M.view.cx, M.view.cy, M.view.s, JSON.stringify(M.layers), JSON.stringify(M.labels), JSON.stringify(M.filter), !!g].join('|');
            if (base && key === baseKey) return base;
            base = base || document.createElement('canvas');
            base.width = W * dpr; base.height = H * dpr;
            const c = base.getContext('2d');
            c.setTransform(dpr, 0, 0, dpr, 0, 0);
            c.fillStyle = '#94cafc'; c.fillRect(0, 0, W, H);
            const v = M.view;
            const path = rings => {
                c.beginPath();
                for (const a of rings) for (let i = 0; i < a.length; i += 2) {
                    const x = W / 2 + (a[i] - v.cx) * v.s, y = H / 2 - (a[i + 1] - v.cy) * v.s;
                    if (i) c.lineTo(x, y); else c.moveTo(x, y);
                }
            };
            if (g && M.layers.country) {
                c.fillStyle = '#c4c2c4';
                for (const s of g.states) { path(s.rings); c.fill('evenodd'); }
                c.strokeStyle = '#acaeac'; c.lineWidth = 1;
                for (const s of g.states) { path(s.rings); c.stroke(); }
            }
            if (M.layers.grid) {
                c.strokeStyle = '#808080'; c.lineWidth = 0.5; c.fillStyle = '#404040'; c.font = '10px Tahoma, sans-serif';
                for (let lo = -180; lo <= -40; lo += 5) {
                    c.beginPath();
                    for (let la = 10; la <= 75; la += 1) { const [x, y] = toScreen(v, W, H, ...project(la, lo)); if (la === 10) c.moveTo(x, y); else c.lineTo(x, y); }
                    c.stroke();
                }
                for (let la = 10; la <= 75; la += 5) {
                    c.beginPath();
                    for (let lo = -180; lo <= -40; lo += 1) { const [x, y] = toScreen(v, W, H, ...project(la, lo)); if (lo === -180) c.moveTo(x, y); else c.lineTo(x, y); }
                    c.stroke();
                    if (M.labels.grid) { const [x, y] = toScreen(v, W, H, ...project(la, -96)); c.fillText(la + 'N', x + 2, y - 2); }
                }
            }
            if (g && M.layers.centers) {
                c.strokeStyle = '#049acc'; c.lineWidth = 1.5;
                for (const z of g.centers) if (centerMatch(z.id)) { path(z.rings); c.stroke(); }
                if (M.labels.centers) {
                    c.fillStyle = '#04628c'; c.font = 'bold 11px Tahoma, sans-serif'; c.textAlign = 'center';
                    for (const z of g.centers) if (centerMatch(z.id)) { const [x, y] = toScreen(v, W, H, z.lx, z.ly); c.fillText(z.id, x, y); }
                    c.textAlign = 'left';
                }
            }
            baseKey = key;
            return base;
        }
        function color(t, i) { return M.route.flown.color === 'rainbow' ? RAINBOW[i % RAINBOW.length] : M.route.flown.color; }
        function draw() {
            const [W, H] = size();
            if (!W || !H) return;
            const dpr = devicePixelRatio || 1;
            if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
            const v = view();
            const c = cv.getContext('2d');
            c.setTransform(1, 0, 0, 1, 0, 0);
            c.drawImage(paintBase(W, H, dpr), 0, 0);
            c.setTransform(dpr, 0, 0, dpr, 0, 0);
            const line = p => {
                c.beginPath();
                const a = xyOf(p), hw = W / 2, hh = H / 2;
                for (let k = 0; k < a.length; k += 2) {
                    const x = hw + (a[k] - v.cx) * v.s, y = hh - (a[k + 1] - v.cy) * v.s;
                    if (k) c.lineTo(x, y); else c.moveTo(x, y);
                }
                c.stroke();
            };
            const order = M.tracks.map((t, i) => [t, i]).sort((a, b) => (a[0].sel ? 1 : 0) - (b[0].sel ? 1 : 0));
            c.lineJoin = 'round';
            // Filed routes under the flown ones (Figure 129: green filed, black actual). A route the
            // Routing Information tab highlights is drawn wider.
            if (M.layers.routes && M.route.filed.show)
                for (const [t] of order) {
                    if (!t.f) continue;
                    c.strokeStyle = M.route.filed.color === 'rainbow' ? '#048204' : M.route.filed.color;
                    c.lineWidth = M.route.filed.width + (t.sel ? 1 : 0) + (t.hl === 'filed' ? 3 : 0);
                    line(t.f);
                    if (t.a && t.hl === 'amended') { c.lineWidth = M.route.filed.width + 3; c.setLineDash([6, 4]); line(t.a); c.setLineDash([]); }
                }
            if (M.layers.routes && M.route.flown.show)
                for (const [t, i] of order) {
                    if (!t.p) continue;
                    c.strokeStyle = color(t, i); c.lineWidth = M.route.flown.width + (t.sel ? 2 : 0) + (t.hl === 'flown' ? 3 : 0);
                    line(t.p);
                }
            if (M.anim.on && M.anim.t != null) drawAnim(c, W, H, v);
            if (M.poly.length) {
                c.strokeStyle = '#ff0000'; c.fillStyle = 'rgba(255,0,0,0.12)'; c.lineWidth = 2;
                c.beginPath();
                M.poly.forEach(([la, lo], i) => { const [x, y] = toScreen(v, W, H, ...project(la, lo)); if (i) c.lineTo(x, y); else c.moveTo(x, y); });
                if (M.polyDone) { c.closePath(); c.fill(); }
                c.stroke();
                c.fillStyle = '#ff0000';
                for (const [la, lo] of M.poly) { const [x, y] = toScreen(v, W, H, ...project(la, lo)); c.fillRect(x - 3, y - 3, 6, 6); }
            }
            drawLegend();
        }
        function drawLegend() {
            legend.hidden = !M.legend;
            const r = M.route;
            const line = (col, w) => `<i style="border-top:${Math.max(1, w)}px solid ${col}"></i>`;
            let h = `<div class="pm-lrow${r.filed.show ? '' : ' off'}"><span>Filed Route(s)</span>${line(r.filed.color, r.filed.width)}</div>`;
            if (r.flown.color === 'rainbow') M.tracks.filter(t => t.p).slice(0, 12).forEach((t, i) => { h += `<div class="pm-lrow"><span>${esc(t.label)}</span>${line(color(t, i), r.flown.width)}</div>`; });
            else h += `<div class="pm-lrow"><span>Actual Route(s)</span>${line(r.flown.color, r.flown.width)}</div>`;
            legend.querySelector('.pm-lb').innerHTML = h;
        }
        legend.querySelector('button').onclick = () => { M.legend = false; drawLegend(); };

        // ---- Animation (guide pp 125-134) ----
        const animEl = body.querySelector('.pm-anim'), scr = body.querySelector('.pm-scr'), spd = body.querySelector('.pm-spd');
        const TAGBG = { Transparent: null, White: '#ffffff', Yellow: '#ffff80', Gray: '#c0c0c0', Black: '#000000' };
        function span() {
            const A = M.anim;
            if (A.custom) {
                const p = s => { const m = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)$/.exec(String(s).trim()); return m ? Date.UTC(+m[3], +m[1] - 1, +m[2], +m[4], +m[5]) / 1000 : null; };
                const a = p(A.start), b = p(A.end);
                if (a != null && b != null && b > a) return [a, b];
            }
            return animSpan(M.tracks, A.offsets);
        }
        function drawAnim(c, W, H, v) {
            const A = M.anim, T = A.t;
            // FCAs and FEAs in force at the animation time (FCA/FEA tab).
            if (A.fca && M.fcas) {
                c.lineWidth = 2; c.strokeStyle = '#ff00ff'; c.fillStyle = '#ff00ff'; c.font = '11px Tahoma, sans-serif';
                for (const f of M.fcas) {
                    const s0 = Date.parse(f.start) / 1000, e0 = f.end ? Date.parse(f.end) / 1000 : Infinity;
                    if (!(T >= s0 && T < e0) || !f.points || f.points.length < 2) continue;
                    c.beginPath();
                    f.points.forEach(([la, lo], i) => { const [x, y] = toScreen(v, W, H, ...project(la, lo)); if (i) c.lineTo(x, y); else c.moveTo(x, y); });
                    if (String(f.shape).toLowerCase() !== 'line') c.closePath();
                    c.stroke();
                    if (A.fcaText) { const [x, y] = toScreen(v, W, H, ...project(...f.points[0])); c.fillText(f.name || f.id, x + 3, y - 3); }
                }
            }
            if (A.show) {
                const sz = 4 + A.size * 2, bg = TAGBG[A.tagBg];
                c.font = `${A.tagFont}px Tahoma, sans-serif`;
                for (const t of M.tracks) {
                    const q = posAt(t, T, A.offsets[t.key] || 0);
                    if (!q) continue;
                    const [x, y] = toScreen(v, W, H, ...project(q.lat, q.lon));
                    const col = A.gray ? '#808080' : '#000000';
                    c.fillStyle = col; c.strokeStyle = col; c.lineWidth = 1;
                    if (A.icon === 'Triangle') {
                        c.beginPath(); c.moveTo(x, y - sz); c.lineTo(x + sz * 0.87, y + sz / 2); c.lineTo(x - sz * 0.87, y + sz / 2); c.closePath(); c.fill();
                    } else if (A.icon === 'Sphere') {
                        const g = c.createRadialGradient(x - sz / 3, y - sz / 3, 1, x, y, sz);
                        g.addColorStop(0, A.gray ? '#e0e0e0' : '#8080ff'); g.addColorStop(1, A.gray ? '#606060' : '#000080');
                        c.fillStyle = g; c.beginPath(); c.arc(x, y, sz * 0.8, 0, 2 * Math.PI); c.fill();
                    } else {
                        // Aircraft shape pointed along the track; north up on this projection is
                        // close enough at this size.
                        c.save(); c.translate(x, y); c.rotate(((q.hdg ?? 0) * Math.PI) / 180);
                        const k = sz / 6;
                        c.beginPath();
                        c.moveTo(0, -6 * k); c.lineTo(0.8 * k, -1 * k); c.lineTo(6 * k, 1 * k); c.lineTo(6 * k, 2 * k); c.lineTo(0.8 * k, 1 * k);
                        c.lineTo(0.6 * k, 4.5 * k); c.lineTo(2.2 * k, 5.6 * k); c.lineTo(2.2 * k, 6.2 * k); c.lineTo(0, 5.6 * k);
                        c.lineTo(-2.2 * k, 6.2 * k); c.lineTo(-2.2 * k, 5.6 * k); c.lineTo(-0.6 * k, 4.5 * k); c.lineTo(-0.8 * k, 1 * k);
                        c.lineTo(-6 * k, 2 * k); c.lineTo(-6 * k, 1 * k); c.lineTo(-0.8 * k, -1 * k); c.closePath(); c.fill();
                        c.restore();
                    }
                    if (A.tags === 'none' || (A.tags === 'sel' && !t.sel)) continue;
                    const F = A.fields, lines = [t.aid || t.label];
                    const l2 = [];
                    if (F.alt) l2.push(String(q.alt).padStart(3, '0'));
                    if (F.gs && q.gs != null) l2.push(q.gs + 'K');
                    if (F.dep && t.dep) l2.push(t.dep);
                    if (F.arr && t.arr) l2.push(t.arr);
                    if (F.type && t.type) l2.push(t.type);
                    if (l2.length) lines.push(l2.join(' '));
                    const lh = A.tagFont + 2, tw = Math.max(...lines.map(s => c.measureText(s).width)) + 6, th = lines.length * lh + 2;
                    const bx = x + sz + 4, by = y - sz - th;
                    if (bg) { c.fillStyle = bg; c.fillRect(bx, by, tw, th); }
                    c.strokeStyle = '#000000'; c.strokeRect(bx + 0.5, by + 0.5, tw, th);
                    c.fillStyle = bg === '#000000' ? '#ffffff' : '#000000';
                    lines.forEach((s, i) => c.fillText(s, bx + 3, by + (i + 1) * lh - 2));
                }
            }
            // The date and time indicator (Time Display Placement, Time Font Size).
            const txt = clockText(T);
            c.font = `${A.clockFont}px Tahoma, sans-serif`;
            const w = c.measureText(txt).width + 10, h = A.clockFont + 8;
            const x0 = A.horiz === 'Left' ? 2 : A.horiz === 'Right' ? W - w - 2 : (W - w) / 2;
            const y0 = A.vert === 'Top' ? 2 : A.vert === 'Bottom' ? H - h - 2 : (H - h) / 2;
            c.fillStyle = '#000000'; c.fillRect(x0, y0, w, h);
            c.fillStyle = '#00ff00'; c.fillText(txt, x0 + 5, y0 + h - 5);
        }
        function syncScroll() {
            const sp = span();
            if (!sp || M.anim.t == null) return;
            scr.value = Math.round(1000 * (M.anim.t - sp[0]) / Math.max(1, sp[1] - sp[0]));
        }
        let raf = 0, lastTick = 0;
        function tick(now) {
            raf = 0;
            const A = M.anim, sp = span();
            if (!A.on || !A.dir || !sp) return;
            // Speed: frames per second, 1 (slow) to 20 (fast); Rewind and Forward run four times as fast.
            const fps = A.speed * (A.ff ? 4 : 1);
            if (now - lastTick >= 1000 / fps) {
                lastTick = now;
                A.t = (A.t ?? sp[0]) + A.dir * A.frame;
                if (A.t >= sp[1]) { A.t = sp[1]; A.dir = 0; }
                if (A.t <= sp[0]) { A.t = sp[0]; A.dir = 0; }
                syncScroll(); draw();
            }
            if (A.dir) raf = requestAnimationFrame(tick);
        }
        function run(dir, ff) {
            const A = M.anim, sp = span();
            if (!sp) return;
            if (A.t == null) A.t = sp[0];
            A.dir = dir; A.ff = ff;
            if (!raf) raf = requestAnimationFrame(tick);
        }
        function loadFcas() {
            const sp = span();
            if (!sp || !M.anim.fca) return;
            const a = new Date(sp[0] * 1000).toISOString(), b = new Date(Math.min(sp[1], sp[0] + 30 * 86400) * 1000).toISOString();
            if (M.fcasFor === a + b) return;
            M.fcasFor = a + b;
            fetch(`/api/tfm/postops/fca?from=${encodeURIComponent(a)}&to=${encodeURIComponent(b)}`).then(r => r.json())
                .then(d => { M.fcas = d.rows || []; draw(); }).catch(() => { M.fcas = []; });
        }
        function setAnim(on) {
            const A = M.anim;
            A.on = on;
            animEl.hidden = !(on && A.controls);
            if (!on) { A.dir = 0; A.t = null; }
            else { const sp = span(); A.t = sp ? sp[0] : null; loadFcas(); syncScroll(); }
            draw();
        }
        scr.addEventListener('input', () => {
            const sp = span();
            if (!sp) return;
            M.anim.t = Math.round(sp[0] + (sp[1] - sp[0]) * scr.value / 1000);
            draw();
        });
        spd.addEventListener('input', () => { M.anim.speed = +spd.value; });
        animEl.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', () => {
            const a = b.dataset.a, A = M.anim;
            if (a === 'play') run(1, false);
            else if (a === 'pause') A.dir = 0;
            else if (a === 'stop') { A.dir = 0; const sp = span(); A.t = sp ? sp[0] : null; syncScroll(); draw(); }
            else if (a === 'rew') run(-1, true);
            else if (a === 'fwd') run(1, true);
            else if (a === 'opts') animOptions();
        }));

        // Animation Options window (Figures 136, 138-142).
        function animOptions() {
            const b = host.dialog('animopts', 'Animation Options', [0.3, 0.08, 0.36, 0.62]);
            const A = M.anim, w = JSON.parse(JSON.stringify(A));
            let tab = 'routes';
            const sel = (id, opts, cur) => `<select id="${id}">${opts.map(o => `<option${String(o) === String(cur) ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
            const chk = (k, t, off) => `<label class="${off ? 'off' : ''}"><input type="checkbox" data-f="${k}"${w.fields[k] && !off ? ' checked' : ''}${off ? ' disabled' : ''}> ${t}</label>`;
            const pane = () => {
                if (tab === 'routes') return `<fieldset class="pt-fs"><legend>Route Options</legend><div class="pm-ao-row">
                        <label><input type="checkbox" id="aoShow"${w.show ? ' checked' : ''}> Show</label><label><input type="checkbox" id="aoGray"${w.gray ? ' checked' : ''}> Gray</label>
                        <button class="pt-btn" id="aoOff">Time Offsets</button></div></fieldset>
                    <fieldset class="pt-fs"><legend>Icon Attributes</legend><div class="pm-ao-grid"><span>Icon Type:</span>${sel('aoIcon', ['Aircraft Shape', 'Triangle', 'Sphere'], w.icon)}
                        <span>Icon Size:</span>${sel('aoSize', [1, 2, 3, 4, 5, 6], w.size)}</div></fieldset>
                    <fieldset class="pt-fs"><legend>Tag Options</legend><div class="pm-ao-row"><span>Tags On:</span>
                        ${[['all', 'All Routes'], ['sel', 'Selected Routes'], ['none', 'No Routes']].map(([k, t]) => `<label><input type="radio" name="aoTags" value="${k}"${w.tags === k ? ' checked' : ''}> ${t}</label>`).join('')}</div>
                        <div class="pm-ao-grid"><span>Font Size:</span>${sel('aoTf', [8, 9, 10, 11, 12, 14, 16], w.tagFont)}<span>Tag Background:</span>${sel('aoBg', Object.keys(TAGBG), w.tagBg)}</div>
                        <div class="pm-ao-chk">${chk('alt', 'Altitude')}${chk('eta', 'ETA', true)}${chk('gs', 'Ground Speed')}${chk('dep', 'Departure Airport')}${chk('arr', 'Arrival Airport')}
                        ${chk('pre', 'Aircraft Equipment Prefix', true)}${chk('type', 'Aircraft Type')}${chk('suf', 'Aircraft Equipment Suffix', true)}${chk('uc', 'User Class', true)}${chk('pc', 'Physical Class', true)}</div></fieldset>`;
                if (tab === 'ccfp') return `<div class="pm-ao-row off"><label><input type="checkbox" disabled> Show CCFP</label><label><input type="checkbox" disabled> Show Coverage Text</label></div><p class="pm-ao-note">No CCFP forecasts are archived here.</p>`;
                if (tab === 'ncwd') return `<div class="pm-ao-row off"><label><input type="checkbox" disabled> Show NCWD Weather</label></div><p class="pm-ao-note">No NCWD weather is archived here.</p>`;
                if (tab === 'fca') return `<div class="pm-ao-row" style="justify-content:center"><label><input type="checkbox" id="aoFca"${w.fca ? ' checked' : ''}> Show FCAs/FEAs</label><label><input type="checkbox" id="aoFcaT"${w.fcaText ? ' checked' : ''}> Show Text</label></div>`;
                if (tab === 'etms') return `<div class="pm-ao-row off"><label><input type="checkbox" disabled> Show Sectors</label><label><input type="checkbox" disabled> Show Labels</label><label><input type="checkbox" checked disabled> Show All Altitudes</label></div>
                    <p class="pm-ao-note">ETMS dynamic sectors are not recorded here.</p>`;
                return `<fieldset class="pt-fs"><legend>Animation Control</legend><div class="pm-ao-grid"><span>Frame Interval</span><span><input id="aoFr" value="${w.frame}" size="10"> (seconds)</span></div>
                        <p>The Frame Interval is the difference in time<br>between successive frames in the animation</p>
                        <label><input type="checkbox" id="aoCu"${w.custom ? ' checked' : ''}> Use Custom Date Range</label>
                        <div class="pm-ao-grid"><span>Start:</span><span><input id="aoS" value="${esc(w.start)}" placeholder="-none-"${w.custom ? '' : ' disabled'}> (mm/dd/yyyy hh:mm)</span>
                        <span>End:</span><span><input id="aoE" value="${esc(w.end)}" placeholder="-none-"${w.custom ? '' : ' disabled'}> (mm/dd/yyyy hh:mm)</span></div></fieldset>
                    <fieldset class="pt-fs"><legend>Time Display Placement</legend><div class="pm-ao-grid"><span>Vertical:</span>${sel('aoV', ['Top', 'Middle', 'Bottom'], w.vert)}
                        <span>Horizontal:</span>${sel('aoH', ['Left', 'Center', 'Right'], w.horiz)}</div></fieldset>
                    <div class="pm-ao-grid"><span>Time Font Size:</span>${sel('aoCf', [8, 10, 12, 14, 16, 18, 24], w.clockFont)}</div>`;
            };
            const read = () => {
                const q = id => b.querySelector('#' + id);
                if (q('aoShow')) {
                    w.show = q('aoShow').checked; w.gray = q('aoGray').checked; w.icon = q('aoIcon').value; w.size = +q('aoSize').value;
                    w.tags = (b.querySelector('[name=aoTags]:checked') || {}).value || 'all'; w.tagFont = +q('aoTf').value; w.tagBg = q('aoBg').value;
                    b.querySelectorAll('[data-f]').forEach(i => { if (!i.disabled) w.fields[i.dataset.f] = i.checked; });
                }
                if (q('aoFca')) { w.fca = q('aoFca').checked; w.fcaText = q('aoFcaT').checked; }
                if (q('aoFr')) {
                    w.frame = Math.max(1, Math.min(3600, +q('aoFr').value || 60)); w.custom = q('aoCu').checked; w.start = q('aoS').value; w.end = q('aoE').value;
                    w.vert = q('aoV').value; w.horiz = q('aoH').value; w.clockFont = +q('aoCf').value;
                }
            };
            const TABS = [['fca', 'FCA/FEA'], ['etms', 'ETMS Sectors'], ['time', 'Animation Time Control'], ['routes', 'Routes'], ['ccfp', 'CCFP Weather'], ['ncwd', 'NCWD Weather']];
            const paint = () => {
                b.innerHTML = `<div class="pt-dlg"><div class="pm-ao-tabs">${TABS.map(([k, t]) => `<span data-t="${k}" class="${k === tab ? 'cur' : ''}">${t}</span>`).join('')}</div>
                    <div class="pm-ao">${pane()}</div><div class="btns" style="justify-content:center"><button class="pt-btn def" data-b="ok">OK</button></div></div>`;
                b.querySelectorAll('.pm-ao-tabs span').forEach(s => s.addEventListener('click', () => { read(); tab = s.dataset.t; paint(); }));
                const cu = b.querySelector('#aoCu');
                if (cu) cu.onchange = () => { b.querySelector('#aoS').disabled = b.querySelector('#aoE').disabled = !cu.checked; };
                const off = b.querySelector('#aoOff');
                if (off) off.onclick = () => { read(); whatIf(w); };
                b.querySelector('[data-b=ok]').onclick = () => {
                    read();
                    const keep = { on: A.on, controls: A.controls, t: A.t, dir: A.dir, ff: A.ff, speed: A.speed };
                    Object.assign(A, w, keep);
                    host.close('animopts');
                    if (A.on) { const sp = span(); if (sp && (A.t == null || A.t < sp[0] || A.t > sp[1])) A.t = sp[0]; loadFcas(); syncScroll(); }
                    draw();
                };
            };
            paint();
        }
        // Routes Animation - "What If" window (Figure 137): per-flight departure offsets in minutes.
        function whatIf(w) {
            const b = host.dialog('whatif', 'Routes Animation - "What If"', [0.33, 0.2, 0.28, 0.46]);
            const off = { ...w.offsets }, picked = new Set();
            const paint = () => {
                b.innerHTML = `<div class="pt-dlg"><div class="pm-ao-row"><span>Offset</span><input id="wiOff" value="0" size="8"><span>(mins)</span>
                    <button class="pt-btn" data-b="set">Set</button><button class="pt-btn" data-b="all">Set All</button></div>
                    <fieldset class="pt-fs" style="flex:1;min-height:0;display:flex;flex-direction:column"><legend>Animation Routes</legend>
                    <div class="pm-wi"><table><thead><tr><th>ACID</th><th>Origin</th><th>Destination</th><th>Time Offset...</th></tr></thead><tbody>
                    ${M.tracks.filter(t => t.t).map(t => `<tr data-k="${esc(t.key)}" class="${picked.has(t.key) ? 'sel' : ''}"><td>${esc(t.aid || t.label)}</td><td>${esc(t.dep || '')}</td><td>${esc(t.arr || '')}</td><td>${off[t.key] || 0}</td></tr>`).join('')}
                    </tbody></table></div></fieldset>
                    <div class="btns" style="justify-content:center"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
                b.querySelectorAll('tr[data-k]').forEach(tr => tr.addEventListener('click', e => {
                    const k = tr.dataset.k;
                    if (!(e.ctrlKey || e.metaKey)) picked.clear();
                    if (picked.has(k)) picked.delete(k); else picked.add(k);
                    b.querySelectorAll('tr[data-k]').forEach(x => x.classList.toggle('sel', picked.has(x.dataset.k)));
                }));
                const val = () => Math.round(+b.querySelector('#wiOff').value || 0);
                b.querySelector('[data-b=set]').onclick = () => { const v = val(); for (const k of picked) off[k] = v; paint(); };
                b.querySelector('[data-b=all]').onclick = () => { const v = val(); for (const t of M.tracks) off[t.key] = v; paint(); };
                b.querySelector('[data-b=ok]').onclick = () => { w.offsets = off; host.close('whatif'); };
                b.querySelector('[data-b=cancel]').onclick = () => host.close('whatif');
            };
            paint();
        }

        // ---- File > Export Map as GIF (guide pp 87, 157) ----
        function exportGif() {
            if (!root.PoetGif) return;
            const W = cv.width, H = cv.height;
            const px = cv.getContext('2d').getImageData(0, 0, W, H).data;
            const blob = new Blob([root.PoetGif.encode(W, H, px)], { type: 'image/gif' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = (host.title ? host.title() : 'POET Map').replace(/[^\w .-]+/g, '_') + '.gif';
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        }

        // ---- Zoom ----
        function fitTracks() {
            const bb = tracksBox(M.tracks);
            if (!bb) return;
            const [W, H] = size();
            const v = fit(bb, W, H, 0.06);
            const home = homeView(W, H);
            v.s = Math.min(v.s, home.s * 60);
            setView(v);
        }
        function undoZoom() { if (M.undo.length) { M.view = M.undo.pop(); draw(); } }
        function resetZoom() { const [W, H] = size(); setView(homeView(W, H)); }

        let drag = null;
        area.addEventListener('mousedown', e => {
            if (e.button !== 0) return;
            area.focus();
            const r = cv.getBoundingClientRect();
            drag = { x: e.clientX - r.left, y: e.clientY - r.top, moved: false };
        });
        area.addEventListener('mousemove', e => {
            if (!M.view) return;
            const r = cv.getBoundingClientRect();
            const [la, lo] = unproject(...fromScreen(M.view, r.width, r.height, e.clientX - r.left, e.clientY - r.top));
            xyEl.textContent = `${la.toFixed(5)}, ${lo.toFixed(4)}`;
        });
        addEventListener('mousemove', e => {
            if (!drag || !body.isConnected) return;
            const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
            if (Math.abs(px - drag.x) + Math.abs(py - drag.y) > 3) drag.moved = true;
            if (!drag.moved) return;
            Object.assign(rubber.style, { left: Math.min(px, drag.x) + 'px', top: Math.min(py, drag.y) + 'px', width: Math.abs(px - drag.x) + 'px', height: Math.abs(py - drag.y) + 'px' });
            rubber.hidden = false;
        }, { signal: ac.signal });
        addEventListener('mouseup', e => {
            if (!drag || !body.isConnected) { drag = null; return; }
            const d = drag; drag = null; rubber.hidden = true;
            const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
            if (d.moved) return setView(zoomRect(view(), r.width, r.height, d.x, d.y, px, py));
            if (host.polygon) return addVertex(px, py);
            pickAt(px, py, e.ctrlKey || e.metaKey);
        }, { signal: ac.signal });
        // Airspace-Based Search area (guide p 65, Figures 68-69): a click sets a vertex, a
        // double-click completes the polygon and hands it to the host.
        function addVertex(px, py) {
            if (M.polyDone) M.poly = [];
            const [W, H] = size(), q = fromScreen(view(), W, H, px, py), last = M.poly[M.poly.length - 1];
            if (last) { const [lx, ly] = toScreen(view(), W, H, ...project(last[0], last[1])); if (Math.hypot(lx - px, ly - py) < 4) return; }
            M.poly.push(unproject(q[0], q[1]));
            M.polyDone = false;
            draw();
        }
        area.addEventListener('dblclick', () => {
            if (!host.polygon || M.poly.length < 3) return;
            M.polyDone = true; draw();
            host.polygon(M.poly.map(p => p.slice()));
        });
        // "Clicking on a particular flight track on the Map will highlight the corresponding flight."
        function pickAt(px, py, additive) {
            const [W, H] = size(), v = view();
            let best = null, bd = 6;
            M.tracks.forEach(t => [M.route.flown.show && t.p, M.route.filed.show && t.f].forEach(p => {
                if (!p) return;
                const a = xyOf(p);
                let px0 = 0, py0 = 0;
                for (let k = 0; k < a.length; k += 2) {
                    const qx = W / 2 + (a[k] - v.cx) * v.s, qy = H / 2 - (a[k + 1] - v.cy) * v.s;
                    if (k) { const dd = segDist(px, py, px0, py0, qx, qy); if (dd < bd) { bd = dd; best = t; } }
                    px0 = qx; py0 = qy;
                }
            }));
            if (best) host.pick(best.key, additive);
        }
        area.addEventListener('keydown', e => {
            if (!e.ctrlKey) return;
            const k = e.key.toLowerCase();
            if (k === 'u') { e.preventDefault(); undoZoom(); }
            else if (k === 'r') { e.preventDefault(); resetZoom(); }
            else if (k === 'o') { e.preventDefault(); overlays(); }
        });
        area.addEventListener('contextmenu', e => {
            e.preventDefault();
            host.popup([['Zoom to Fit Tracks', M.tracks.length ? fitTracks : null], ['Undo Zoom', M.undo.length ? undoZoom : null],
                ['Reset Zoom', resetZoom], '-', ['Show/Hide Overlays...', overlays]], e.clientX, e.clientY);
        });

        // ---- The map window's own menu ----
        const MENUS = {
            file: () => [['Export Map as GIF...', exportGif]],
            view: () => [['Zoom to Fit Tracks', M.tracks.length ? fitTracks : null], ['Undo Zoom\tCtrl+U', M.undo.length ? undoZoom : null],
                ['Reset Zoom\tCtrl+R', resetZoom], '-', ['Legend', () => { M.legend = !M.legend; drawLegend(); }, M.legend], '-',
                ['Enable Animation Mode', () => setAnim(!M.anim.on), M.anim.on],
                ['Show Animation Controls', M.anim.on ? () => { M.anim.controls = !M.anim.controls; animEl.hidden = !M.anim.controls; draw(); } : null, M.anim.on && M.anim.controls],
                ['Playbook Routes...', null]],
            settings: () => [['Show/Hide Overlays...\tCtrl+O', overlays], ['Animation Options...', animOptions]],
        };
        body.querySelectorAll('.pm-menubar span').forEach(s => s.addEventListener('mousedown', e => {
            e.stopPropagation();
            const r = s.getBoundingClientRect();
            host.popup(MENUS[s.dataset.m](), r.left, r.bottom, s);
        }));

        // ---- Show/Hide Overlays (Figure 147) ----
        function overlays() {
            const b = host.dialog('overlays', 'Show/Hide Overlays', [0.3, 0.04, 0.34, 0.9]);
            const was = JSON.stringify([M.layers, M.labels, M.filter]);
            const row = o => {
                const dis = o.on ? '' : ' disabled';
                const lab = o.lab ? `<input type="checkbox" data-l="${o.k}"${o.k in M.labels ? (M.labels[o.k] ? ' checked' : '') : ' disabled'}>` : '';
                const flt = o.filt ? (o.k === 'centers'
                    ? `<input type="checkbox" id="ovFon"${M.filter.on ? ' checked' : ''}><input id="ovFtx" value="${M.filter.text.replace(/"/g, '&quot;')}">`
                    : '<input type="checkbox" disabled><input disabled>') : '';
                return `<tr class="${o.on ? '' : 'off'}"><td><label><input type="checkbox" data-k="${o.k}"${M.layers[o.k] ? ' checked' : ''}${dis}>${o.t}</label></td><td>${lab}</td><td class="f">${flt}</td></tr>`;
            };
            b.innerHTML = `<div class="pt-dlg"><div class="pm-ov"><table><thead><tr><th>LAYER</th><th>LABELS</th><th>Use filters? (unchecked or blank shows all)</th></tr></thead>
                <tbody>${OVERLAYS.map(row).join('')}</tbody></table></div>
                <div class="btns"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="pv">Preview</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
            const read = () => {
                b.querySelectorAll('[data-k]').forEach(i => { if (!i.disabled) M.layers[i.dataset.k] = i.checked; });
                b.querySelectorAll('[data-l]').forEach(i => { if (!i.disabled) M.labels[i.dataset.l] = i.checked; });
                M.filter = { on: b.querySelector('#ovFon').checked, text: b.querySelector('#ovFtx').value };
                draw();
            };
            b.querySelector('[data-b=ok]').onclick = () => { read(); host.close('overlays'); };
            b.querySelector('[data-b=pv]').onclick = read;
            b.querySelector('[data-b=cancel]').onclick = () => {
                [M.layers, M.labels, M.filter] = JSON.parse(was);
                draw(); host.close('overlays');
            };
        }

        new ResizeObserver(() => draw()).observe(cv);
        return {
            M,
            setTracks(list) {
                M.tracks = list;
                // POET Properties "Auto Zoom to Fit Tracks": zoom whenever the set of tracks changes.
                const sig = list.map(t => t.key).sort().join(';');
                if (M.autoZoom && list.length && sig !== M.fitted) { M.fitted = sig; fitTracks(); }
                if (!list.length) M.fitted = '';
                draw();
            },
            setHistory(text) { histEl.textContent = text; },
            setPolygon(pts) { M.poly = pts.map(p => p.slice()); M.polyDone = true; draw(); },
            clearPolygon() { M.poly = []; M.polyDone = false; draw(); },
            draw, fitTracks, resetZoom, undoZoom, overlays, setAnim, animOptions, exportGif,
        };
    }

    root.PoetMap = { posAt, animSpan, clockText, project, unproject, fit, homeView, toScreen, fromScreen, zoomRect, tracksBox, segDist, create, OVERLAYS, RAINBOW };
})(typeof window !== 'undefined' ? window : globalThis);
