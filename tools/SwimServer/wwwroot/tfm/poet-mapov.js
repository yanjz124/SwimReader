'use strict';
// POET Map overlays (POET v2.2 User Guide pp 138-157, Figures 147-163): the Show/Hide Overlays
// window with a filter per row, Display Options (layer color, width, label font, Additional Layer
// Properties), the Latitude/Longitude Grid Settings, Add/Remove Range Rings, Show Overlay
// Elements, the Playbook, CDR and FCA/FEA query windows, and Save/Load Map Settings.
//
// Data: NASR (airports, fixes, navaids, jet and victor airways), the vNAS ERAM sectors (Fixed
// Airspace Volumes) for Sectors Low/High/Superhigh and ETMS Sectors, the FAA's Playbook, CDR and
// preferred route files (as the Route Management Tool reads them), and the FCA/FEA history the
// FCA viewer reads. Every one is TODAY's adaptation, not the one in force on the day of the
// flights; the ledger (docs/fidelity/postops.md) says so. Canadian centers and provinces, Mexico,
// the Caribbean, TRACONs, CCFP and NCWD stay grayed: nothing here holds them.
(function (root) {
    const D2R = Math.PI / 180;
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // ---- Pure helpers (tested in tests/js/poet-mapov.test.js) ----

    /** Filter tokens: separated by spaces or commas (guide p 140), upper-cased. */
    function tokens(text) { return String(text || '').toUpperCase().split(/[\s,]+/).filter(Boolean); }

    /** Whether any id matches the filter text; `*` is a wildcard (guide p 140). */
    function matchAny(ids, text) {
        const list = tokens(text);
        if (!list.length) return true;
        const res = list.map(p => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'));
        return [].concat(ids).some(id => id && res.some(r => r.test(String(id).toUpperCase())));
    }

    /**
     * Show Overlay Elements (Figure 157): exact names only, `+` marks a navaid and `@` an
     * airport. Tokens with a wildcard are dropped ("you cannot use any wildcard symbols").
     */
    function parseElements(text) {
        return tokens(text).filter(t => !/[*?]/.test(t)).map(t =>
            t[0] === '+' ? { kind: 'nav', id: t.slice(1) } : t[0] === '@' ? { kind: 'apt', id: t.slice(1) } : { kind: 'any', id: t })
            .filter(e => e.id);
    }

    /**
     * Which layer filters the elements become ("Any overlay element you enter automatically
     * appears as a filter in the Show/Hide Overlays window"). has(layer, id) says whether that
     * layer holds an element by that name. Returns { layer: [ids] }.
     */
    const ELEMENT_LAYERS = { nav: ['navaids'], apt: ['airports'], any: ['airports', 'navaids', 'fixes', 'centers', 'jet', 'victor'] };
    function elementFilters(elems, has) {
        const out = {};
        for (const e of elems) for (const k of ELEMENT_LAYERS[e.kind]) {
            if (!has(k, e.id)) continue;
            (out[k] = out[k] || []).includes(e.id) || out[k].push(e.id);
        }
        return out;
    }

    /** A circle of `nm` nautical miles around a point, as [lat, lon] (great-circle). */
    function ringPts(lat, lon, nm, n = 120) {
        const d = nm / 3440.065, a = lat * D2R, o = lon * D2R, out = [];
        for (let i = 0; i <= n; i++) {
            const b = (2 * Math.PI * i) / n;
            const a2 = Math.asin(Math.sin(a) * Math.cos(d) + Math.cos(a) * Math.sin(d) * Math.cos(b));
            const o2 = o + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(a), Math.cos(d) - Math.sin(a) * Math.sin(a2));
            out.push([a2 / D2R, o2 / D2R]);
        }
        return out;
    }

    /** The grid lines of the Latitude/Longitude Grid Settings (Figure 162), capped at 400. */
    function gridLines(g) {
        const lat = [], lon = [];
        const step = (a, b, s, out) => { if (!(s > 0) || !(b >= a)) return; for (let x = a, i = 0; x <= b + 1e-9 && i < 400; x += s, i++) out.push(+x.toFixed(6)); };
        step(g.la0, g.la1, g.las, lat); step(g.lo0, g.lo1, g.los, lon);
        return { lat, lon };
    }

    // Defaults. Airports are maroon (guide p 153); ETMS Sectors are width 2, Times New Roman 10,
    // Normal (Figure 161); Centers keep the blue Figures 148 and 158 show. The other colors are
    // ours: the guide does not give them.
    const FONTS = ['Times New Roman', 'Agency FB', 'Arial', 'Courier New', 'Dialog', 'SansSerif', 'Serif', 'Tahoma', 'Verdana'];
    const FSTYLES = ['Normal', 'Bold', 'Italic', 'Bold Italic'];
    const COLORS = {
        airports: '#800000', cdr: '#0060ff', centers: '#049acc', country: '#acaeac', etms: '#646464', fca: '#ff00ff',
        fixes: '#008000', jet: '#707070', grid: '#808080', navaids: '#0000c0', playbooks: '#c000c0', pref: '#ff8000',
        rings: '#000000', shigh: '#a000a0', slow: '#8c6400', ssuper: '#c04000', victor: '#909090',
    };
    function defStyle(k) {
        const c = COLORS[k] || '#000000';
        return { w: k === 'grid' ? 1 : 2, font: 'Times New Roman', fst: 'Normal', fsz: 10, color: c, lcolor: c, brush: 'transparent', bcolor: '100,155,255,255', line: 'solid', dash: '10.0,5.0' };
    }
    function defGrid() { return { la0: 0, la1: 80, las: 4, lo0: -180, lo1: -50, los: 4 }; }

    /** Display state for File > Save Map Settings. The real file's format is unknown; this is ours. */
    function saveSettings(M) {
        return {
            poetMapSettings: 1, layers: M.layers, labels: M.labels, filters: M.filters, style: M.style, grid: M.grid, etms: M.etms,
            rings: M.rings, sel: { cdr: M.sel.cdr, playbooks: M.sel.playbooks, fca: M.sel.fca },
            route: M.route, view: M.view,
        };
    }
    /** File > Load Map Settings: copies only known keys of the right type; returns false if not a settings file. */
    function loadSettings(M, o) {
        if (!o || o.poetMapSettings !== 1) return false;
        const obj = v => v && typeof v === 'object' && !Array.isArray(v);
        for (const k of Object.keys(M.layers)) if (obj(o.layers) && typeof o.layers[k] === 'boolean') M.layers[k] = o.layers[k];
        for (const k of Object.keys(M.labels)) if (obj(o.labels) && typeof o.labels[k] === 'boolean') M.labels[k] = o.labels[k];
        for (const k of Object.keys(M.filters)) {
            const f = obj(o.filters) && o.filters[k];
            if (obj(f)) M.filters[k] = { on: !!f.on, text: String(f.text ?? '').slice(0, 2000) };
        }
        for (const k of Object.keys(M.style)) {
            const s = obj(o.style) && o.style[k];
            if (!obj(s)) continue;
            const d = M.style[k];
            for (const f of Object.keys(d)) if (typeof s[f] === typeof d[f]) d[f] = s[f];
        }
        if (obj(o.grid)) for (const f of Object.keys(M.grid)) if (Number.isFinite(o.grid[f])) M.grid[f] = o.grid[f];
        if (obj(o.etms)) { M.etms.all = !!o.etms.all; if (Number.isFinite(o.etms.slice)) M.etms.slice = Math.max(0, Math.min(60, o.etms.slice)); }
        if (Array.isArray(o.rings)) M.rings = o.rings.filter(r => obj(r) && [r.lat, r.lon, r.nm, r.n].every(Number.isFinite)).slice(0, 50)
            .map(r => ({ lat: r.lat, lon: r.lon, nm: Math.max(1, r.nm), n: Math.max(1, Math.min(50, Math.round(r.n))) }));
        if (obj(o.sel)) for (const k of ['cdr', 'playbooks', 'fca']) if (Array.isArray(o.sel[k])) M.sel[k] = o.sel[k].filter(obj).slice(0, 500);
        if (obj(o.route)) for (const k of ['flown', 'filed']) if (obj(o.route[k])) {
            const r = o.route[k];
            if (typeof r.show === 'boolean') M.route[k].show = r.show;
            if (Number.isFinite(r.width)) M.route[k].width = r.width;
            if (typeof r.color === 'string') M.route[k].color = r.color;
        }
        if (obj(o.view) && [o.view.cx, o.view.cy, o.view.s].every(Number.isFinite)) M.view = { cx: o.view.cx, cy: o.view.cy, s: o.view.s };
        return true;
    }

    /** The Swatches tab: a 31 x 9 grid in the manner of Java's color chooser (hue across, light to dark down). */
    function swatches() {
        const out = [];
        const hex = (r, g, b) => '#' + [r, g, b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
        const hsl = (h, s, l) => {
            const f = n => { const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
            return hex(f(0), f(8), f(4));
        };
        for (let r = 0; r < 9; r++) {
            const row = [];
            for (let c = 0; c < 31; c++) row.push(c === 0 ? hex(1 - r / 8, 1 - r / 8, 1 - r / 8) : hsl(((c - 1) * 12 + 180) % 360, 0.9, 0.92 - r * 0.095));
            out.push(row);
        }
        return out;
    }

    // ---- Shared data (fetched once per page, for every map) ----
    const D = { ver: 0, sectors: new Map(), resolved: new Map(), pref: new Map(), cdr: new Map(), plays: new Map(), fcaq: new Map() };
    const waiting = new Set();
    function changed() { D.ver++; for (const f of [...waiting]) f(); }
    function once(key, url, map) {
        if (D[key] !== undefined) return;
        D[key] = null;
        fetch(url).then(r => r.ok ? r.json() : Promise.reject(new Error(r.status))).then(j => { D[key] = map(j); })
            .catch(() => { D[key] = []; }).finally(changed);
    }
    // At most six route resolutions in flight.
    const queue = []; let busy = 0;
    function pump() {
        while (busy < 6 && queue.length) {
            const [k, url] = queue.shift();
            busy++;
            fetch(url).then(r => r.ok ? r.json() : null).then(j => { D.resolved.set(k, j && j.pts ? j.pts.map(p => [p[0], p[1]]) : []); })
                .catch(() => D.resolved.set(k, [])).finally(() => { busy--; changed(); pump(); });
        }
    }
    function resolve(route, orig, dest) {
        const k = (orig || '') + '|' + route + '|' + (dest || '');
        if (!D.resolved.has(k)) {
            D.resolved.set(k, null);
            queue.push([k, '/api/tfm/route-resolve?' + new URLSearchParams({ route: route.slice(0, 2000), orig: orig || '', dest: dest || '' })]);
            pump();
        }
        return D.resolved.get(k);
    }
    function fetchMap(map, key, url, conv) {
        if (map.has(key)) return map.get(key);
        map.set(key, null);
        fetch(url).then(r => r.ok ? r.json() : null).then(j => map.set(key, j ? conv(j) : [])).catch(() => map.set(key, [])).finally(changed);
        return null;
    }

    const STRATA = { slow: [0, 23000], shigh: [24000, 34000], ssuper: [35000, 60000] };

    /**
     * Attaches the overlays to one map. ctx: { M, host, OVERLAYS, project, toScreen, redraw,
     * centers() (the base map's ARTCC list), span() (the tracks' time span, seconds), exportGif }.
     */
    function attach(ctx) {
        const { M, host, OVERLAYS, project, toScreen } = ctx;
        const BY = Object.fromEntries(OVERLAYS.map(o => [o.k, o]));
        M.labels = Object.fromEntries(OVERLAYS.filter(o => o.lab).map(o => [o.k, false]));
        M.filters = Object.fromEntries(OVERLAYS.filter(o => o.filt).map(o => [o.k, { on: false, text: '' }]));
        M.style = Object.fromEntries(OVERLAYS.map(o => [o.k, defStyle(o.k)]));
        M.grid = defGrid();
        M.etms = { all: true, slice: 20 };
        M.rings = [];
        M.sel = { cdr: [], playbooks: [], fca: [] };
        const redraw = () => ctx.redraw();
        waiting.add(redraw);

        const filt = k => (M.filters[k] && M.filters[k].on) ? M.filters[k].text : '';
        const font = s => `${/Italic/.test(s.fst) ? 'italic ' : ''}${/Bold/.test(s.fst) ? 'bold ' : ''}${s.fsz}px "${s.font}", serif`;
        const key = () => JSON.stringify([M.layers, M.labels, M.filters, M.style, M.grid, M.etms, M.rings, M.sel, D.ver]);

        // ---- Loaders ----
        const pts = rows => rows.map(r => ({ id: r[0], la: r[1], lo: r[2], cls: r[3] }));
        function data(k) {
            if (k === 'airports') once('airports', '/api/nasr/airports', j => Array.isArray(j) ? j.map(a => ({ id: a.lid, id2: a.icao, la: a.lat, lo: a.lon, cls: a.cls })) : []);
            else if (k === 'fixes') once('fixes', '/api/nasr/overlay/fixes', j => Array.isArray(j) ? pts(j) : []);
            else if (k === 'navaids') once('navaids', '/api/nasr/overlay/navaids', j => Array.isArray(j) ? pts(j) : []);
            else if (k === 'jet') once('jet', '/api/nasr/airways?type=HI', j => Array.isArray(j) ? j.map(a => ({ id: a.id, p: a.points })) : []);
            else if (k === 'victor') once('victor', '/api/nasr/airways?type=LO', j => Array.isArray(j) ? j.map(a => ({ id: a.id, p: a.points })) : []);
            else if (k === 'playmenu') once('playmenu', '/api/tfm/playbook', j => (j && j.plays) || []);
            return D[k];
        }
        function sectors(artcc, band) {
            const k = artcc + '|' + band;
            if (D.sectors.has(k)) return D.sectors.get(k);
            let q = '';
            if (STRATA[band]) q = `?lowFt=${STRATA[band][0]}&highFt=${STRATA[band][1]}`;
            else if (band !== 'all') q = `?lowFt=${band * 1000}&highFt=${band * 1000}`;
            return fetchMap(D.sectors, k, `/api/airspace/favs/${artcc}${q}`, gj => {
                const out = new Map();
                for (const f of gj.features || []) {
                    if (f.properties && f.properties.exclude) continue;
                    const ring = (f.geometry && f.geometry.coordinates && f.geometry.coordinates[0]) || [];
                    if (ring.length < 3) continue;
                    const sec = String(f.properties.sector ?? '').replace(/^0+(?=\d\d)/, '');
                    const id = artcc + sec;
                    if (!out.has(id)) out.set(id, { id, sec, rings: [] });
                    out.get(id).rings.push(ring.map(([lo, la]) => [la, lo]));
                }
                return [...out.values()];
            });
        }
        function routeSet(rows, idOf) {
            const out = [];
            for (const r of rows) {
                const p = r.pts || resolve(r.route, r.orig, r.dest);
                if (p && p.length > 1) out.push({ id: idOf(r), p });
            }
            return out;
        }
        function prefRoutes() {
            const out = [];
            for (const t of tokens(filt('pref'))) {
                const rows = fetchMap(D.pref, t, '/api/tfm/prefroutes?' + new URLSearchParams({ orig: t, limit: 150 }), j => j.rows || []);
                const rows2 = fetchMap(D.pref, '>' + t, '/api/tfm/prefroutes?' + new URLSearchParams({ dest: t, limit: 150 }), j => j.rows || []);
                for (const r of [...(rows || []), ...(rows2 || [])]) out.push(r);
            }
            return routeSet(out.map(r => ({ ...r, route: `${r.orig} ${r.route} ${r.dest}` })), r => `${r.orig}-${r.dest}`);
        }
        function cdrRoutes() {
            const f = filt('cdr');
            let rows = M.sel.cdr.filter(r => !f || matchAny(r.code, f));
            for (const t of tokens(f)) {
                const got = fetchMap(D.cdr, t, '/api/tfm/cdr?' + new URLSearchParams({ code: t, limit: 200 }), j => j.rows || []);
                if (got) rows = rows.concat(got);
            }
            const seen = new Set();
            rows = rows.filter(r => !seen.has(r.code) && seen.add(r.code));
            return routeSet(rows, r => r.code);
        }
        function playRoutes() {
            const f = filt('playbooks');
            let keys = M.sel.playbooks.filter(p => !f || matchAny(p.name, f));
            if (f) {
                const menu = data('playmenu') || [];
                keys = keys.concat(menu.filter(p => matchAny(p.name, f)).slice(0, 20).map(p => ({ key: p.key, name: p.name })));
            }
            const out = [], seen = new Set();
            for (const k of keys) {
                if (seen.has(k.key)) continue;
                seen.add(k.key);
                const play = fetchMap(D.plays, k.key, '/api/tfm/playbook/' + encodeURIComponent(k.key), j => j);
                if (play && play.routes) play.routes.forEach((r, i) => { if (r.pts && r.pts.length > 1) out.push({ id: i ? '' : play.name || k.name, p: r.pts.map(q => [q[0], q[1]]) }); });
            }
            return out;
        }
        function fcaAreas() {
            const f = filt('fca');
            let list = M.sel.fca.filter(r => !f || matchAny([r.name, r.id], f));
            if (f || !M.sel.fca.length) {
                const sp = ctx.span();
                const to = sp ? sp[1] * 1000 : Date.now(), from = sp ? Math.max(sp[0] * 1000, to - 30 * 86400e3) : to - 86400e3;
                const q = new URLSearchParams({ from: new Date(from).toISOString(), to: new Date(to).toISOString() });
                const got = fetchMap(D.fcaq, q.toString(), '/api/tfm/postops/fca?' + q, j => j.rows || []);
                if (got) list = list.concat(got.filter(r => !f || matchAny([r.name, r.id], f)));
            }
            const seen = new Set();
            return list.filter(r => r.points && r.points.length > 1 && !seen.has(r.id) && seen.add(r.id))
                .map(r => ({ id: r.name || r.id, p: r.points, line: /^line/i.test(r.shape || '') }));
        }
        function artccsFor(k, W, H, v) {
            const f = filt(k), ids = ctx.centers().map(z => z.id);
            if (f) return ids.filter(id => tokens(f).some(t => t.slice(0, 3) === id || matchAny(id, t.length > 3 ? t.slice(0, 3) : t)));
            // No filter: the centers the view shows.
            return ctx.centers().filter(z => z.rings.some(a => {
                for (let i = 0; i < a.length; i += 2) {
                    const x = W / 2 + (a[i] - v.cx) * v.s, y = H / 2 - (a[i + 1] - v.cy) * v.s;
                    if (x >= 0 && x <= W && y >= 0 && y <= H) return true;
                }
                return false;
            })).map(z => z.id);
        }

        // ---- Painting (into the base map image, beneath the routes) ----
        function paint(c, W, H, v, g) {
            const xy = (la, lo) => toScreen(v, W, H, ...project(la, lo));
            const stroke = (k, s) => {
                c.strokeStyle = s.color; c.lineWidth = s.w;
                c.setLineDash(s.line === 'dashed' ? s.dash.split(/[\s,]+/).map(Number).filter(n => n > 0) : s.line === 'dotted' ? [1, 3] : []);
            };
            const fill = s => {
                if (s.brush !== 'solid') return false;
                const [r, gg, b, a] = s.bcolor.split(/[\s,]+/).map(Number);
                c.fillStyle = `rgba(${r | 0},${gg | 0},${b | 0},${(Number.isFinite(a) ? a : 255) / 255})`;
                return true;
            };
            const line = (p, close) => {
                c.beginPath();
                p.forEach(([la, lo], i) => { const [x, y] = xy(la, lo); if (i) c.lineTo(x, y); else c.moveTo(x, y); });
                if (close) c.closePath();
            };
            const label = (k, s, text, x, y, align = 'center') => {
                if (!M.labels[k] || !text) return;
                c.setLineDash([]); c.font = font(s); c.fillStyle = s.lcolor; c.textAlign = align; c.fillText(text, x, y); c.textAlign = 'left';
            };
            const mid = p => p[Math.floor(p.length / 2)];
            const lines = (k, list, close) => {
                const s = M.style[k];
                stroke(k, s);
                for (const r of list) {
                    line(r.p, close && !r.line);
                    if (close && !r.line && fill(s)) c.fill();
                    c.stroke();
                }
                for (const r of list) { const [la, lo] = mid(r.p); const [x, y] = xy(la, lo); label(k, s, r.id, x, y - 3); }
            };
            const inView = (x, y) => x > -20 && x < W + 20 && y > -20 && y < H + 20;
            const points = (k, list, sym) => {
                if (!list) return;
                const s = M.style[k], f = filt(k), sz = 1 + s.w;
                c.setLineDash([]); c.fillStyle = s.color; c.strokeStyle = s.color; c.lineWidth = 1;
                const shown = [];
                for (const p of list) {
                    if (f && !matchAny([p.id, p.id2], f)) continue;
                    const [x, y] = xy(p.la, p.lo);
                    if (!inView(x, y)) continue;
                    sym(x, y, sz);
                    shown.push([p.id, x, y]);
                }
                if (M.labels[k] && shown.length <= 3000) for (const [id, x, y] of shown) label(k, s, id, x, y + sz + s.fsz);
            };

            if (M.layers.grid) {
                const s = M.style.grid, G = gridLines(M.grid);
                stroke('grid', s);
                for (const lo of G.lon) { c.beginPath(); for (let la = M.grid.la0, i = 0; la <= M.grid.la1 + 1e-9; la += 1, i++) { const [x, y] = xy(la, lo); if (i) c.lineTo(x, y); else c.moveTo(x, y); } c.stroke(); }
                for (const la of G.lat) { c.beginPath(); for (let lo = M.grid.lo0, i = 0; lo <= M.grid.lo1 + 1e-9; lo += 1, i++) { const [x, y] = xy(la, lo); if (i) c.lineTo(x, y); else c.moveTo(x, y); } c.stroke(); }
                const mlo = G.lon.length ? G.lon[Math.floor(G.lon.length * 0.66)] : -96, mla = G.lat.length ? G.lat[Math.floor(G.lat.length / 2)] : 40;
                for (const la of G.lat) { const [x, y] = xy(la, mlo); label('grid', s, `${la}`, x + 2, y - 2, 'left'); }
                for (const lo of G.lon) { const [x, y] = xy(mla, lo); label('grid', s, `${lo}`, x + 2, y - 2, 'left'); }
            }
            for (const k of ['slow', 'shigh', 'ssuper', 'etms']) {
                if (!M.layers[k]) continue;
                const band = k === 'etms' ? (M.etms.all ? 'all' : M.etms.slice) : k, f = filt(k), list = [];
                for (const a of artccsFor(k, W, H, v)) for (const sct of sectors(a, band) || []) if (!f || matchAny([sct.id, a], f)) list.push(sct);
                const s = M.style[k];
                stroke(k, s);
                for (const sct of list) for (const r of sct.rings) { line(r, true); if (fill(s)) c.fill(); c.stroke(); }
                for (const sct of list) {
                    let sx = 0, sy = 0, n = 0;
                    for (const [la, lo] of sct.rings[0]) { const [x, y] = xy(la, lo); sx += x; sy += y; n++; }
                    label(k, s, sct.id, sx / n, sy / n);
                }
            }
            if (g && M.layers.centers) {
                const s = M.style.centers, f = filt('centers');
                stroke('centers', s);
                const list = g.centers.filter(z => !f || matchAny(z.id, f));
                for (const z of list) {
                    c.beginPath();
                    for (const a of z.rings) for (let i = 0; i < a.length; i += 2) {
                        const x = W / 2 + (a[i] - v.cx) * v.s, y = H / 2 - (a[i + 1] - v.cy) * v.s;
                        if (i) c.lineTo(x, y); else c.moveTo(x, y);
                    }
                    if (fill(s)) c.fill('evenodd');
                    c.stroke();
                }
                for (const z of list) { const [x, y] = toScreen(v, W, H, z.lx, z.ly); label('centers', s, z.id, x, y); }
            }
            for (const k of ['victor', 'jet']) {
                if (!M.layers[k]) continue;
                const f = filt(k);
                lines(k, (data(k) || []).filter(a => !f || matchAny(a.id, f)), false);
            }
            if (M.layers.pref) lines('pref', prefRoutes(), false);
            if (M.layers.cdr) lines('cdr', cdrRoutes(), false);
            if (M.layers.playbooks) lines('playbooks', playRoutes(), false);
            if (M.layers.fca) lines('fca', fcaAreas(), true);
            if (M.layers.fixes) points('fixes', data('fixes'), (x, y, z) => { c.beginPath(); c.moveTo(x, y - z); c.lineTo(x + z, y + z * 0.8); c.lineTo(x - z, y + z * 0.8); c.closePath(); c.stroke(); });
            if (M.layers.navaids) points('navaids', data('navaids'), (x, y, z) => { c.beginPath(); c.arc(x, y, z, 0, 2 * Math.PI); c.stroke(); c.fillRect(x - 0.5, y - 0.5, 1.5, 1.5); });
            if (M.layers.airports) points('airports', data('airports'), (x, y, z) => c.fillRect(x - z, y - z, 2 * z, 2 * z));
            if (M.layers.rings && M.rings.length) {
                const s = M.style.rings;
                stroke('rings', s);
                for (const r of M.rings) for (let i = 1; i <= r.n; i++) {
                    const p = ringPts(r.lat, r.lon, r.nm * i);
                    line(p, true); c.stroke();
                    const [x, y] = xy(...p[0]);
                    label('rings', s, String(r.nm * i), x, y - 2);
                }
            }
            c.setLineDash([]);
        }

        // ---- Show/Hide Overlays (Figure 147) ----
        function showHide() {
            const b = host.dialog('overlays', 'Show/Hide Overlays', [0.3, 0.04, 0.36, 0.9]);
            const was = JSON.stringify([M.layers, M.labels, M.filters]);
            const NOTE = { pref: 'Airports (needed: a preferred route is drawn only for the airports listed)', cdr: 'Route codes', playbooks: 'Play names', fca: 'FCA/FEA names', etms: 'Sectors, e.g. ZDC12 or ZDC' };
            const row = o => {
                const dis = o.on ? '' : ' disabled';
                const lab = o.lab ? `<input type="checkbox" data-l="${o.k}"${M.labels[o.k] ? ' checked' : ''}${dis}>` : '';
                const f = M.filters[o.k];
                const flt = o.filt ? `<input type="checkbox" data-fo="${o.k}"${f.on ? ' checked' : ''}${dis}><input data-ft="${o.k}" value="${esc(f.text)}"${dis}${NOTE[o.k] ? ` title="${esc(NOTE[o.k])}"` : ''}>` : '';
                return `<tr class="${o.on ? '' : 'off'}"><td><label><input type="checkbox" data-k="${o.k}"${M.layers[o.k] ? ' checked' : ''}${dis}>${o.t}</label></td><td>${lab}</td><td class="f">${flt}</td></tr>`;
            };
            b.innerHTML = `<div class="pt-dlg"><div class="pm-ov"><table><thead><tr><th>LAYER</th><th>LABELS</th><th>Use filters? (unchecked or blank shows all)</th></tr></thead>
                <tbody>${OVERLAYS.map(row).join('')}</tbody></table></div>
                <div class="btns"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="pv">Preview</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
            const read = () => {
                b.querySelectorAll('[data-k]').forEach(i => { if (!i.disabled) M.layers[i.dataset.k] = i.checked; });
                b.querySelectorAll('[data-l]').forEach(i => { if (!i.disabled) M.labels[i.dataset.l] = i.checked; });
                b.querySelectorAll('[data-fo]').forEach(i => { if (!i.disabled) M.filters[i.dataset.fo].on = i.checked; });
                b.querySelectorAll('[data-ft]').forEach(i => { if (!i.disabled) M.filters[i.dataset.ft].text = i.value; });
                redraw();
            };
            b.querySelector('[data-b=ok]').onclick = () => { read(); host.close('overlays'); };
            b.querySelector('[data-b=pv]').onclick = read;
            b.querySelector('[data-b=cancel]').onclick = () => { [M.layers, M.labels, M.filters] = JSON.parse(was); redraw(); host.close('overlays'); };
        }

        // ---- Display Options (Figures 159, 161) ----
        function displayOptions(start) {
            const b = host.dialog('dispopts', 'Display Options', [0.22, 0.04, 0.5, 0.9]);
            const was = JSON.stringify([M.layers, M.labels, M.style, M.etms]);
            let cur = start || OVERLAYS[0].k, applies = 'both';
            const recent = [];
            const SW = swatches();
            let ctab = 'sw';
            const opt = (list, v) => list.map(x => `<option${String(x) === String(v) ? ' selected' : ''}>${esc(x)}</option>`).join('');
            const hex2rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
            const rgb2hex = a => '#' + a.map(v => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('');
            const setColor = h => {
                const s = M.style[cur];
                if (applies !== 'labels') s.color = h;
                if (applies !== 'layer') s.lcolor = h;
                if (!recent.includes(h)) { recent.unshift(h); recent.length = Math.min(recent.length, 35); }
                paint();
            };
            const colorPane = () => {
                const s = M.style[cur], base = applies === 'labels' ? s.lcolor : s.color, [r, g, bl] = hex2rgb(base);
                if (ctab === 'sw') return `<div class="pm-do-sw"><div class="grid">${SW.map(row => row.map(h => `<i data-c="${h}" style="background:${h}"></i>`).join('')).join('')}</div>
                    <div class="rec"><span>Recent:</span><div class="grid r">${Array.from({ length: 35 }, (_, i) => recent[i] ? `<i data-c="${recent[i]}" style="background:${recent[i]}"></i>` : '<i></i>').join('')}</div></div></div>`;
                if (ctab === 'rgb') return `<div class="pm-do-rgb">${[['Red', r], ['Green', g], ['Blue', bl]].map(([t, v], i) => `<label>${t} <input type="range" min="0" max="255" value="${v}" data-rgb="${i}"><input type="number" min="0" max="255" value="${v}" data-rgbn="${i}"></label>`).join('')}</div>`;
                const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl), d = mx - mn;
                let h = 0;
                if (d) h = mx === r ? ((g - bl) / d) % 6 : mx === g ? (bl - r) / d + 2 : (r - g) / d + 4;
                const H = Math.round((h * 60 + 360) % 360), S = mx ? Math.round((100 * d) / mx) : 0, B = Math.round((100 * mx) / 255);
                return `<div class="pm-do-rgb">${[['Hue', H, 359], ['Saturation', S, 100], ['Brightness', B, 100]].map(([t, v, m], i) => `<label>${t} <input type="range" min="0" max="${m}" value="${v}" data-hsb="${i}"><input type="number" min="0" max="${m}" value="${v}" data-hsbn="${i}"></label>`).join('')}</div>`;
            };
            const extra = () => {
                const s = M.style[cur], o = BY[cur], dis = o.on ? '' : ' disabled';
                let top = '';
                if (cur === 'etms') top = `<label><input type="checkbox" id="doAll"${M.etms.all ? ' checked' : ''}${dis}> Show All Altitudes</label>
                    <fieldset class="pt-fs"><legend>Altitude Slice Selection</legend><div class="pt-row"><input type="range" id="doSlice" min="0" max="60" value="${M.etms.slice}"${M.etms.all || !o.on ? ' disabled' : ''} list="doTicks"><span>(1000s of feet)</span></div>
                    <div class="pm-do-ticks"><span>0</span><span>10</span><span>20</span><span>30</span><span>40</span><span>50</span><span>60</span></div></fieldset>`;
                else if (cur === 'grid') top = '<button class="pt-btn" id="doGrid">Grid Settings</button>';
                else if (cur === 'rings') top = '<button class="pt-btn" id="doRing">Add</button>';
                return `${top}<div class="pm-do-grid"><span>Brush Type:</span><select id="doBr"${dis}>${opt(['transparent', 'solid'], s.brush)}</select>
                    <span>Brush Color:</span><span><input id="doBc" value="${esc(s.bcolor)}"${s.brush === 'solid' && o.on ? '' : ' disabled'}> (r,g,b)</span>
                    <span>Line Type:</span><select id="doLt"${dis}>${opt(['solid', 'dashed', 'dotted'], s.line)}</select>
                    <span>Dash Pattern:</span><span><input id="doDp" value="${esc(s.dash)}"${s.line === 'dashed' && o.on ? '' : ' disabled'}> (dash,space,...)</span></div>`;
            };
            const paint = () => {
                const s = M.style[cur], o = BY[cur], dis = o.on ? '' : ' disabled';
                b.innerHTML = `<div class="pt-dlg pm-do">
                    <div class="pm-do-top"><fieldset class="pt-fs"><legend>Map Layer List</legend><div class="pm-do-list">${OVERLAYS.map(x => `<div data-k="${x.k}" class="${x.k === cur ? 'sel' : ''}${x.on ? '' : ' off'}">${esc(x.t)}</div>`).join('')}</div></fieldset>
                    <div class="pm-do-f"><div class="pt-row"><span>Show:</span><label><input type="checkbox" id="doL"${M.layers[cur] ? ' checked' : ''}${dis}> Layer</label>
                        <label class="${o.lab ? '' : 'off'}"><input type="checkbox" id="doLl"${M.labels[cur] ? ' checked' : ''}${o.lab && o.on ? '' : ' disabled'}> Layer's Labels</label></div>
                        <div class="pm-do-grid"><span>Line/Object Width:</span><select id="doW"${dis}>${opt([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], s.w)}</select>
                        <span>Label's Font:</span><select id="doFn"${dis}>${opt(FONTS, s.font)}</select>
                        <span>Font Style:</span><select id="doFs"${dis}>${opt(FSTYLES, s.fst)}</select>
                        <span>Font Size:</span><select id="doFz"${dis}>${opt([6, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24], s.fsz)}</select></div></div></div>
                    <fieldset class="pt-fs"><legend>Color and Label Preview</legend><div class="pm-do-grid"><span>Layer Color:</span><span class="pm-do-bar" style="background:${s.color};color:${s.lcolor}">${esc(o.t)}</span>
                        <span>Font Type/Color:</span><span style="font:${font(s)};color:${s.lcolor};text-align:center">AbCdEfGhIj1234567890</span></div>
                        <div class="pt-row" style="justify-content:center">Color Selection Applies To: ${[['layer', 'Layer Only'], ['labels', 'Labels Only'], ['both', 'Both']].map(([k, t]) => `<label><input type="radio" name="doAp" value="${k}"${applies === k ? ' checked' : ''}> ${t}</label>`).join('')}</div></fieldset>
                    <div class="pm-do-bot"><div class="pm-do-col"><div class="pm-ao-tabs">${[['sw', 'Swatches'], ['hsb', 'HSB'], ['rgb', 'RGB']].map(([k, t]) => `<span data-t="${k}" class="${k === ctab ? 'cur' : ''}">${t}</span>`).join('')}</div>
                        <div class="pm-do-cp${o.on ? '' : ' off'}">${colorPane()}</div></div>
                        <fieldset class="pt-fs pm-do-x"><legend>Additional Layer Properties</legend>${extra()}</fieldset></div>
                    <div class="btns" style="justify-content:center"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="pv">Preview</button><button class="pt-btn" data-b="cancel">Cancel</button><button class="pt-btn" data-b="reset">Reset</button></div></div>`;
                const q = id => b.querySelector('#' + id);
                b.querySelectorAll('.pm-do-list [data-k]').forEach(d => d.addEventListener('click', () => { read(); cur = d.dataset.k; paint(); }));
                b.querySelectorAll('.pm-ao-tabs span').forEach(d => d.addEventListener('click', () => { read(); ctab = d.dataset.t; paint(); }));
                b.querySelectorAll('[name=doAp]').forEach(r => r.addEventListener('change', () => { read(); applies = r.value; paint(); }));
                if (o.on) b.querySelectorAll('.pm-do-cp [data-c]').forEach(i => i.addEventListener('click', () => { read(); setColor(i.dataset.c); }));
                const rgbIn = (attr, toHex) => b.querySelectorAll(`[${attr}]`).forEach(i => i.addEventListener('change', () => {
                    const vals = [0, 1, 2].map(n => +b.querySelector(`[${attr}="${n}"]`).value);
                    read(); setColor(toHex(vals));
                }));
                const hsb2hex = ([h, s, v]) => {
                    s /= 100; v /= 100;
                    const f = n => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
                    return rgb2hex([f(5), f(3), f(1)].map(x => Math.round(x * 255)));
                };
                if (o.on) { rgbIn('data-rgb', rgb2hex); rgbIn('data-rgbn', rgb2hex); rgbIn('data-hsb', hsb2hex); rgbIn('data-hsbn', hsb2hex); }
                if (q('doAll')) q('doAll').onchange = () => { q('doSlice').disabled = q('doAll').checked; };
                if (q('doBr')) q('doBr').onchange = () => { q('doBc').disabled = q('doBr').value !== 'solid'; };
                if (q('doLt')) q('doLt').onchange = () => { q('doDp').disabled = q('doLt').value !== 'dashed'; };
                if (q('doGrid')) q('doGrid').onclick = () => { read(); gridSettings(); };
                if (q('doRing')) q('doRing').onclick = () => { read(); addRings(null); };
                b.querySelector('[data-b=ok]').onclick = () => { read(); redraw(); host.close('dispopts'); };
                b.querySelector('[data-b=pv]').onclick = () => { read(); redraw(); };
                b.querySelector('[data-b=cancel]').onclick = () => { [M.layers, M.labels, M.style, M.etms] = JSON.parse(was); redraw(); host.close('dispopts'); };
                b.querySelector('[data-b=reset]').onclick = () => { M.style[cur] = defStyle(cur); if (cur === 'grid') M.grid = defGrid(); if (cur === 'etms') M.etms = { all: true, slice: 20 }; paint(); };
            };
            const read = () => {
                const q = id => b.querySelector('#' + id), s = M.style[cur];
                if (!q('doW') || q('doW').disabled) return;
                M.layers[cur] = q('doL').checked;
                if (!q('doLl').disabled) M.labels[cur] = q('doLl').checked;
                s.w = +q('doW').value; s.font = q('doFn').value; s.fst = q('doFs').value; s.fsz = +q('doFz').value;
                s.brush = q('doBr').value; s.bcolor = q('doBc').value; s.line = q('doLt').value; s.dash = q('doDp').value;
                if (q('doAll')) { M.etms.all = q('doAll').checked; M.etms.slice = +q('doSlice').value; }
            };
            paint();
        }

        // ---- Latitude/Longitude Grid Settings (Figure 162) ----
        function gridSettings() {
            const b = host.dialog('gridset', 'Latitude/Longitude Grid Settings', [0.36, 0.3, 0.24, 0.3]);
            const G = M.grid, f = (id, v) => `<input id="${id}" value="${v.toFixed(1)}" size="8">`;
            b.innerHTML = `<div class="pt-dlg"><fieldset class="pt-fs"><legend>Latitude Coverage (dec degrees)</legend><div class="pm-do-grid4"><span>Start</span>${f('gA0', G.la0)}<span>End</span>${f('gA1', G.la1)}<span>Spacing</span>${f('gAs', G.las)}</div></fieldset>
                <fieldset class="pt-fs"><legend>Longitude Coverage (dec degrees)</legend><div class="pm-do-grid4"><span>Start</span>${f('gO0', G.lo0)}<span>End</span>${f('gO1', G.lo1)}<span>Spacing</span>${f('gOs', G.los)}</div></fieldset>
                <div class="btns" style="justify-content:center"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
            b.querySelector('[data-b=ok]').onclick = () => {
                const n = id => +b.querySelector('#' + id).value;
                const g = { la0: n('gA0'), la1: n('gA1'), las: n('gAs'), lo0: n('gO0'), lo1: n('gO1'), los: n('gOs') };
                if (Object.values(g).every(Number.isFinite) && g.las > 0 && g.los > 0 && g.la1 >= g.la0 && g.lo1 >= g.lo0 && g.la0 >= -90 && g.la1 <= 90) { M.grid = g; redraw(); }
                host.close('gridset');
            };
            b.querySelector('[data-b=cancel]').onclick = () => host.close('gridset');
        }

        // ---- Add Range Rings (Figure 163) ----
        function addRings(at) {
            const b = host.dialog('rings', 'Add Range Rings', [0.38, 0.3, 0.2, 0.3]);
            const [la, lo] = at || [40, -90];
            b.innerHTML = `<div class="pt-dlg"><fieldset class="pt-fs"><legend>Range Ring Settings</legend><div class="pm-do-grid3">
                <span>Latitude:</span><input id="rLa" value="${(+la.toFixed(4))}" size="10"><span>dec deg.</span>
                <span>Longitude:</span><input id="rLo" value="${(+lo.toFixed(4))}" size="10"><span>dec deg.</span>
                <span>Spacing:</span><input id="rSp" value="100" size="10"><span>nmi</span>
                <span># of Rings:</span><input id="rN" value="3" size="10"><span>(from center)</span></div></fieldset>
                <div class="btns" style="justify-content:center"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
            b.querySelector('[data-b=ok]').onclick = () => {
                const n = id => +b.querySelector('#' + id).value;
                const r = { lat: n('rLa'), lon: n('rLo'), nm: n('rSp'), n: Math.round(n('rN')) };
                if ([r.lat, r.lon, r.nm, r.n].every(Number.isFinite) && Math.abs(r.lat) <= 90 && r.nm > 0 && r.n >= 1 && r.n <= 50 && M.rings.length < 50) {
                    M.rings.push(r); M.layers.rings = true; redraw();
                }
                host.close('rings');
            };
            b.querySelector('[data-b=cancel]').onclick = () => host.close('rings');
        }
        /** "Right-click close to the center of the rings you wish to remove." */
        function ringNear(px, py, W, H, v) {
            let best = -1, bd = 12;
            M.rings.forEach((r, i) => { const [x, y] = toScreen(v, W, H, ...project(r.lat, r.lon)); const d = Math.hypot(x - px, y - py); if (d < bd) { bd = d; best = i; } });
            return best;
        }
        function removeRings(i) { if (i >= 0) { M.rings.splice(i, 1); redraw(); } }

        // ---- Show Overlay Elements (Figure 157) ----
        function showElements() {
            const b = host.dialog('elements', 'Show Overlay Elements', [0.36, 0.2, 0.3, 0.2]);
            let before = null;
            b.innerHTML = `<div class="pt-dlg"><div class="pt-row"><span>Overlay Elements:</span><input id="oeTx" style="flex:1"></div>
                <div style="text-align:center">(exact names only - no wildcards)<br>(prefix navaids with + and airports with @)</div><div class="pm-oe-st hint"></div>
                <div class="btns" style="justify-content:center"><button class="pt-btn" data-b="show">Show</button><button class="pt-btn" data-b="rm">Remove</button><button class="pt-btn" data-b="close">Close</button></div></div>`;
            const st = b.querySelector('.pm-oe-st');
            const has = (k, id) => {
                if (k === 'centers') return ctx.centers().some(z => z.id === id);
                const list = D[k] || [];
                return list.some(p => p.id === id || p.id2 === id);
            };
            b.querySelector('[data-b=show]').onclick = () => {
                const elems = parseElements(b.querySelector('#oeTx').value);
                if (!elems.length) return;
                for (const k of ['airports', 'navaids', 'fixes', 'jet', 'victor']) data(k);
                const go = () => {
                    if (['airports', 'navaids', 'fixes', 'jet', 'victor'].some(k => D[k] === null)) { st.textContent = 'Loading...'; return setTimeout(go, 300); }
                    if (!before) before = JSON.stringify([M.layers, M.labels, M.filters]);
                    const add = elementFilters(elems, has);
                    for (const [k, ids] of Object.entries(add)) {
                        const f = M.filters[k], cur = f.on ? tokens(f.text) : [];
                        M.filters[k] = { on: true, text: [...new Set([...cur, ...ids])].join(' ') };
                        M.layers[k] = true; M.labels[k] = true;
                    }
                    const miss = elems.filter(e => !Object.values(add).some(ids => ids.includes(e.id))).map(e => e.id);
                    st.textContent = miss.length ? 'Not found: ' + miss.join(' ') : '';
                    redraw();
                };
                go();
            };
            b.querySelector('[data-b=rm]').onclick = () => { if (before) { [M.layers, M.labels, M.filters] = JSON.parse(before); before = null; st.textContent = ''; redraw(); } };
            b.querySelector('[data-b=close]').onclick = () => host.close('elements');
            b.querySelector('#oeTx').addEventListener('keydown', e => { if (e.key === 'Enter') b.querySelector('[data-b=show]').click(); });
        }

        // ---- Query windows: Display Playbooks, Display CDR, Show FCA/FEA (Figures 149-151) ----
        function queryWindow(id, title, fieldsHtml, cols, run, show) {
            const b = host.dialog(id, title, [0.08, 0.1, 0.8, 0.5]);
            b.innerHTML = `<div class="pt-dlg pm-q"><fieldset class="pt-fs"><legend>Query Fields</legend><div class="pm-q-top"><div class="pm-q-f">${fieldsHtml}</div>
                <div class="pm-q-b"><button class="pt-btn" data-b="find">Find Now</button><button class="pt-btn" data-b="reset">Reset</button></div></div></fieldset>
                <fieldset class="pt-fs pm-q-res"><legend>Query Results</legend><div class="pm-q-tb"><table class="pt-rt"><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody></tbody></table></div><div class="hint pm-q-st"></div></fieldset>
                <div class="btns"><button class="pt-btn" data-b="show" disabled>Show Selected</button><button class="pt-btn" data-b="close">Close</button></div></div>`;
            const tb = b.querySelector('tbody'), st = b.querySelector('.pm-q-st'), sb = b.querySelector('[data-b=show]');
            let rows = [];
            const picked = new Set();
            tb.addEventListener('click', e => {
                const tr = e.target.closest('tr'); if (!tr) return;
                const i = +tr.dataset.i;
                if (!(e.ctrlKey || e.metaKey || e.shiftKey)) picked.clear();
                if (picked.has(i)) picked.delete(i); else picked.add(i);
                tb.querySelectorAll('tr').forEach(x => x.classList.toggle('sel', picked.has(+x.dataset.i)));
                sb.disabled = !picked.size;
            });
            b.querySelector('[data-b=find]').onclick = async () => {
                st.textContent = 'Searching...';
                try { rows = await run(b); st.textContent = `${rows.length} record(s) found`; } catch (e) { rows = []; st.textContent = e.message || 'Search failed'; }
                picked.clear(); sb.disabled = true;
                tb.innerHTML = rows.map((r, i) => `<tr data-i="${i}">${r.cells.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
            };
            b.querySelector('[data-b=reset]').onclick = () => { b.querySelectorAll('.pm-q-f input').forEach(i => { i.value = ''; }); b.querySelectorAll('.pm-q-f select').forEach(s => { s.selectedIndex = 0; }); rows = []; tb.innerHTML = ''; st.textContent = ''; };
            sb.onclick = () => { show([...picked].map(i => rows[i].rec)); redraw(); };
            b.querySelector('[data-b=close]').onclick = () => host.close(id);
            b.querySelectorAll('.pm-q-f input').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') b.querySelector('[data-b=find]').click(); }));
            return b;
        }
        const getJson = async url => { const r = await fetch(url); const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Search failed'); return j; };
        function playbooks() {
            queryWindow('qplay', 'Display Playbooks', '<div class="pm-q-g2"><span>Play Name</span><span>Category</span><input id="qpN"><input id="qpC"></div>',
                ['Play Name', 'Category', 'Impacted Area or Flow', 'Facilities Included', 'Instructions', 'SPECIAL', 'Last Update'],
                async b => {
                    const j = await getJson('/api/tfm/playbook');
                    const n = b.querySelector('#qpN').value.trim().toUpperCase(), c = b.querySelector('#qpC').value.trim().toUpperCase();
                    return (j.plays || []).filter(p => (!n || p.name.toUpperCase().includes(n)) && (!c || (p.cat || '').toUpperCase().includes(c)))
                        .map(p => ({ rec: { key: p.key, name: p.name }, cells: [p.name, p.cat || '', '', '', '', '', ''] }));
                },
                recs => { for (const r of recs) if (!M.sel.playbooks.some(x => x.key === r.key)) M.sel.playbooks.push(r); M.layers.playbooks = true; M.labels.playbooks = true; });
        }
        function cdrs() {
            const f = (id, t) => `<label><span>${t}</span><input id="${id}"></label>`;
            queryWindow('qcdr', 'Display CDR', `<div class="pm-q-g5">${f('qcC', 'Route Code')}${f('qcO', 'Origin/Dep Center')}${f('qcD', 'Dest/Arr Center')}${f('qcT', 'Traversed Centers')}${f('qcF', 'Departure Fix')}</div>
                <label class="pm-q-wide"><span>Route String</span><input id="qcR"></label>`,
                ['RCode', 'Orig', 'Dest', 'DepFix', 'Route String', 'DCNTR', 'ACNTR', 'Warnings', 'Traversed'],
                async b => {
                    const v = id => b.querySelector('#' + id).value.trim().toUpperCase();
                    const any = s => s.split(/[\s,]+/).filter(Boolean).join('|');
                    const q = new URLSearchParams({ code: any(v('qcC')), orig: any(v('qcO')), dest: any(v('qcD')), tcntr: any(v('qcT')), depfix: any(v('qcF')), route: v('qcR'), limit: 2000 });
                    for (const [k, x] of [...q]) if (!x) q.delete(k);
                    const j = await getJson('/api/tfm/cdr?' + q);
                    return (j.rows || []).map(r => ({ rec: { code: r.code, orig: r.orig, dest: r.dest, route: r.route }, cells: [r.code, r.orig, r.dest, r.depFix, r.route, r.dcntr, r.acntr, '', r.centers] }));
                },
                recs => { for (const r of recs) if (!M.sel.cdr.some(x => x.code === r.code)) M.sel.cdr.push(r); M.layers.cdr = true; M.labels.cdr = true; });
        }
        function fcas() {
            const sp = ctx.span();
            const mdy = t => { const d = new Date(t); return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`; };
            const d0 = sp ? mdy(sp[0] * 1000) : mdy(Date.now() - 86400e3), d1 = sp ? mdy(sp[1] * 1000) : mdy(Date.now());
            queryWindow('qfca', 'Show FCA/FEA', `<div class="pm-q-fca"><span>FCA/FEA Name</span><input id="qfN"><span>Type</span><select id="qfT"><option>Default</option><option>FCA</option><option>FEA</option></select>
                <span>Domain</span><select id="qfD" disabled title="The TFMS feed carries no domain"><option>Default</option><option>PRIVATE</option><option>SHARED</option><option>PUBLIC</option></select>
                <span>Date Start:</span><span><input id="qf0" value="${d0}" size="10"> to <input id="qf1" value="${d1}" size="10"> (mm/dd/yyyy)</span></div>`,
                ['Type', 'FEA/FCA Name', 'Start Time', 'End Time', 'FCA Domain', 'FCA Format'],
                async b => {
                    const p = s => { const m = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(s.trim()); return m ? Date.UTC(+m[3], m[1] - 1, +m[2]) : NaN; };
                    const a = p(b.querySelector('#qf0').value), z = p(b.querySelector('#qf1').value) + 86400e3 - 1;
                    if (!Number.isFinite(a) || !Number.isFinite(z) || z < a) throw new Error('Enter the dates as mm/dd/yyyy.');
                    if (z - a > 31 * 86400e3) throw new Error('At most 31 days.');
                    const j = await getJson('/api/tfm/postops/fca?' + new URLSearchParams({ name: b.querySelector('#qfN').value.trim(), from: new Date(a).toISOString(), to: new Date(z).toISOString() }));
                    if (j.enabled === false) throw new Error('FCA/FEA history is off.');
                    const t = b.querySelector('#qfT').value;
                    const ts = s => s ? s.replace('T', ' ').replace(/Z$/, '').slice(0, 19) + '.000' : '';
                    const fmt = s => /^poly/i.test(s || '') ? 'CUSTOM_POLYGON' : /^line/i.test(s || '') ? 'CUSTOM_LINE' : String(s || '').toUpperCase();
                    return (j.rows || []).filter(r => t === 'Default' || String(r.type || '').toUpperCase() === t)
                        .map(r => ({ rec: { id: r.id, name: r.name, shape: r.shape, points: r.points }, cells: [String(r.type || '').toUpperCase(), r.name || r.id, ts(r.start), ts(r.end), '', fmt(r.shape)] }));
                },
                recs => { for (const r of recs) if (!M.sel.fca.some(x => x.id === r.id)) M.sel.fca.push(r); M.layers.fca = true; M.labels.fca = true; });
        }

        // ---- File > Save Map Settings / Load Map Settings (guide p 157) ----
        function saveFile() {
            const blob = new Blob([JSON.stringify(saveSettings(M), null, 1)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'poetmap-settings.json';
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        }
        function loadFile() {
            const inp = document.createElement('input');
            inp.type = 'file'; inp.accept = '.json,application/json';
            inp.onchange = () => {
                const f = inp.files && inp.files[0];
                if (!f) return;
                f.text().then(t => {
                    let o = null;
                    try { o = JSON.parse(t); } catch { o = null; }
                    if (!loadSettings(M, o)) {
                        const b = host.dialog('loadbad', 'Load Map Settings', [0.38, 0.35, 0.24, 0.16]);
                        b.innerHTML = '<div class="pt-dlg"><div>That file is not a POET map settings file.</div><div class="btns" style="justify-content:center"><button class="pt-btn def">OK</button></div></div>';
                        b.querySelector('button').onclick = () => host.close('loadbad');
                        return;
                    }
                    redraw();
                });
            };
            inp.click();
        }

        return { key, paint, showHide, displayOptions, gridSettings, addRings, ringNear, removeRings, showElements, playbooks, cdrs, fcas, saveFile, loadFile, detach: () => waiting.delete(redraw) };
    }

    root.PoetMapOv = { tokens, matchAny, parseElements, elementFilters, ringPts, gridLines, defStyle, defGrid, saveSettings, loadSettings, swatches, attach };
})(typeof window !== 'undefined' ? window : globalThis);
