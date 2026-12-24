// ─────────────────────────────────────────────────────────────────────────────
// PGUI: the TBFM Planview GUI for one ARTCC, read only.
//
// Sources, by title (none of them is in the repo; see docs/fidelity/tbfm.md for each row):
//   - TI 6480.10G TBFM System Reference Manual, ch. 3 (Map Window, scratch pad, data line,
//     symbols and dwell, F2-F12 panels, red / yellow X), fig. 8-7 (F12 Help, the key list below),
//     Appendix A figs. A-16 to A-22 (the F2, F3, F7, F10, F11, Color Options and Flight Plan
//     panels).
//   - The TMA CBI "PGUI" sheet: its "TMA PGUI Display" screenshot gives the layout (clock and
//     sequence list top left, scratch pad bottom left, scale bottom right), the sequence list
//     columns, the three-line data blocks, and the colors, which were sampled off it.
//
// TBFM publishes no positions: each target is a TBFM schedule joined to SFDPS by callsign on the
// server (/api/tbfm/center/{ctr}/traffic). Geometry, boundaries and the arc math come from map.js.
// ─────────────────────────────────────────────────────────────────────────────
(function () {
    'use strict';

    const segs = location.pathname.split('/').filter(Boolean);
    const CTR = decodeURIComponent(segs[segs.length - 1] || '').toUpperCase();
    const $ = id => document.getElementById(id);
    const { esc } = SwimUtil;
    const NM = 1852;

    // ── settings ─────────────────────────────────────────────────────────────
    // Defaults follow the figures: F2 (fig. A-16) has the four Map Display Features on and
    // datablock direction North; F3 (fig. A-17) has every brightness at 75 except the background
    // at 0, range rings 100 / 10 / 0 and only the Center boundary on; F7 (fig. A-18) displays the
    // list and combines frozen and unfrozen aircraft.
    const LS = 'pgui.v2';
    const DEFAULTS = {
        colorBy: 'default', allApt: 'full', aptDb: {}, drag: true, dirByMp: false, mpDir: {},
        sp: true, zoom: true, clock: true,
        seqOn: true, seqMps: null, seqPlanned: false, seqPrec: 'min', seqFmt: 'compact',
        seqCols: { mpn: true, mpsta: true, mpeta: true, opn: true, opsta: true, opeta: true, rwy: true },
        seqPos: null, spPos: null, fontDb: 1, fontSeq: 1,
        bright: { center: 75, bg: 0, db: 75, seq: 75, wx: 75, other: 75 },
        rings: { r0: 100, rd: 10, n: 0 }, ringCtr: null,
        fixes: { mp: true }, ctrBnd: true, wx: 'none', colors: {}, trendAll: 0,
        mapRange: 400, map: 'all',
    };
    let S = {};
    try { S = JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch { S = {}; }
    S = Object.assign(JSON.parse(JSON.stringify(DEFAULTS)), S);
    const save = () => { try { localStorage.setItem(LS, JSON.stringify(S)); } catch { /* private mode */ } };

    // ── colors (F11 Color Options, fig. A-21) ────────────────────────────────
    // Aircraft_Meter_Point 0/255/0 is fig. A-21's own value ("the default color for the symbol of
    // arrival aircraft is green", ch. 3). Map objects default to white (ch. 3). Boundary orange
    // and the frozen-row green were sampled off the TMA PGUI Display screenshot; the dwell blue is
    // ours, since the manual only says the data block "turns blue".
    const COLOR_DEF = {
        Aircraft_Meter_Point: [0, 255, 0],
        Datablock_Dwell: [80, 120, 255],
        Dwell_Circle: [150, 255, 150],
        Boundaries_Center: [247, 146, 16],
        Meter_Point: [255, 255, 255],
        Outer_Point: [255, 255, 255],
        Outer_Outer_Point: [255, 255, 255],
        Outer_Three_Point: [255, 255, 255],
        Outer_Four_Point: [255, 255, 255],
        Range_Rings: [255, 255, 255],
        Sequence_List: [255, 255, 255],
        Sequence_List_Frozen: [95, 194, 50],
        PGUI_Clock: [255, 255, 255],
    };
    const colorOf = name => {
        const c = S.colors[name] || {};
        const rgb = c.rgb || COLOR_DEF[name] || [255, 255, 255];
        const k = (c.b == null ? 100 : c.b) / 100;
        return `rgb(${rgb.map(v => Math.round(v * k)).join(',')})`;
    };
    // Datablock colors when F2 colors them by meter point or arrival airport. These are the block
    // colors on the screenshot, in the order they are told apart most easily; which color an
    // adaptation gives which point is site data we do not have, so the assignment is ours.
    const PALETTE = ['#ffffff', '#a196d2', '#4e9ad9', '#4fc4be', '#5fc232', '#e03030', '#e0d040', '#ff80c0'];

    // ── state ────────────────────────────────────────────────────────────────
    let board = null, traffic = null, map = null;
    let ptLayer = null, ringLayer = null, acLayer = null, vecLayer = null, wxLayer = null;
    let cursor = null, dwell = null;
    const perAc = {};          // aid → {dir, db: 'full'|'none', trend, hist, halo}
    const hist = {};           // aid → last positions, oldest first
    const dropped = new Set(); // j: taken off the sequence list
    const ac = aid => (perAc[aid] = perAc[aid] || {});
    let prompt = null;         // '@' or '#' while a find is being typed on the data line

    // ── map ──────────────────────────────────────────────────────────────────
    function initMap() {
        map = L.map('map', {
            zoomControl: false, attributionControl: false, preferCanvas: true, keyboard: false,
            zoomSnap: 0.25, wheelPxPerZoomLevel: 120,
        });
        TbfmMap.pgui(map, 'PGUI-' + CTR + ' (NC)');
        map.setView([39, -96], 5);
        map.createPane('pgWx').style.zIndex = 300;
        map.createPane('pgPts').style.zIndex = 380;
        map.createPane('pgAc').style.zIndex = 450;
        ptLayer = L.layerGroup().addTo(map);
        ringLayer = L.layerGroup().addTo(map);
        vecLayer = L.layerGroup().addTo(map);
        acLayer = L.layerGroup().addTo(map);
        map.on('mousemove', e => { cursor = e; });
        map.on('contextmenu', e => {
            L.DomEvent.preventDefault(e.originalEvent);
            if (!dwell) showMenu(e.originalEvent);
        });
        map.on('zoomend moveend', () => { drawScale(); if (S.rings.n > 0) drawRings(); });
        map.on('moveend', () => {
            const v = [map.getCenter(), map.getZoom()];
            if (lastView && !undoing) { zoomStack.push(lastView); if (zoomStack.length > 20) zoomStack.shift(); }
            lastView = v;
        });
        applyDisplay();
    }

    // Ctrl-x, "undo last map zoom/movement" (fig. 8-7).
    const zoomStack = [];
    let undoing = false, lastView = null;
    function undoZoom() {
        const v = zoomStack.pop();
        if (!v || !map) return;
        undoing = true;
        map.once('moveend', () => { undoing = false; lastView = v; });
        map.setView(v[0], v[1]);
    }

    // The fixed 25 nm scale bar (ch. 3): a line and "(25 nm)", bottom right on the screenshot.
    function drawScale() {
        if (!map) return;
        const c = map.getCenter();
        const p0 = map.latLngToContainerPoint(c);
        const p1 = map.latLngToContainerPoint(L.latLng(c.lat, c.lng + 25 / (60 * Math.cos(c.lat * Math.PI / 180))));
        $('pg-scale').querySelector('i').style.width = Math.max(4, Math.round(Math.abs(p1.x - p0.x))) + 'px';
    }

    /** Fit the map so `nm` nautical miles span its height (F3 Set Map Range). */
    function setRange(nm) {
        const c = map.getCenter();
        const dLat = nm / 2 / 60;
        map.fitBounds([[c.lat - dLat, c.lng], [c.lat + dLat, c.lng]], { animate: false });
    }

    function geometry() { return ((board && board.geometry) || []).filter(p => p.lat != null && p.lon != null); }

    /** F3 Select Map: the whole center, or one TRACON's points. Full Map fits everything. */
    function fitMap(which) {
        const g = geometry();
        const inUse = new Set((board.points || []).map(p => p.name));
        let pts = which === 'full' ? g
            : which && which !== 'all' ? g.filter(p => p.tracon === which)
                : g.filter(p => inUse.has(p.name) || inUse.has(p.name.replace(/\.$/, '')));
        if (!pts.length) pts = g;
        const ll = [];
        for (const p of pts) {
            if (p.radiusNm && p.leftAngle != null) ll.push(...TbfmMap.arcPath(p.lat, p.lon, p.radiusNm, p.leftAngle, p.rightAngle));
            else ll.push([p.lat, p.lon]);
        }
        if (ll.length) map.fitBounds(L.latLngBounds(ll).pad(0.08), { animate: false });
    }

    // Meter reference points, per F3's Fixes checkboxes: each kind in its own F11 color (white by
    // default). TBFM adaptation gives fixes as points and arcs as a radius and two bearings.
    const KINDS = [
        { k: 'mp', t: 'Meter Points', types: ['MFX', 'MFA'], color: 'Meter_Point' },
        { k: 'op', t: 'Outer Points', types: ['OMA'], color: 'Outer_Point' },
        { k: 'oop', t: 'Outer Outer Points', types: ['OOA'], color: 'Outer_Outer_Point' },
        { k: 'o3p', t: 'Outer-Three Points', types: ['O3A'], color: 'Outer_Three_Point' },
        { k: 'o4p', t: 'Outer-Four Points', types: ['O4A'], color: 'Outer_Four_Point' },
    ];
    function drawPoints() {
        if (!map || !board) return;
        ptLayer.clearLayers();
        for (const kd of KINDS) {
            const show = S.fixes[kd.k], names = S.fixes[kd.k + 'n'];
            if (!show && !names) continue;
            const col = colorOf(kd.color);
            for (const p of geometry().filter(x => kd.types.includes(x.type))) {
                let at = [p.lat, p.lon];
                if (p.radiusNm && p.leftAngle != null && p.rightAngle != null) {
                    const path = TbfmMap.arcPath(p.lat, p.lon, p.radiusNm, p.leftAngle, p.rightAngle);
                    at = path[Math.floor(path.length / 2)];
                    if (show) L.polyline(path, { pane: 'pgPts', color: col, weight: 1, opacity: 1, interactive: false }).addTo(ptLayer);
                } else if (show) {
                    L.circleMarker(at, { pane: 'pgPts', radius: 3, color: col, weight: 1, fill: false, interactive: false }).addTo(ptLayer);
                }
                if (names) L.marker(at, {
                    pane: 'pgPts', interactive: false, keyboard: false,
                    icon: L.divIcon({ className: 'pg-lbl', html: `<span style="--c:${col}">${esc(p.name.replace(/\.$/, ''))}</span>`, iconSize: null }),
                }).addTo(ptLayer);
            }
        }
    }

    // Range rings (F3): the first at Initial Radius, then Number more at Radius spacing. c moves
    // the center to the cursor and n resets it (fig. 8-7).
    function drawRings() {
        ringLayer.clearLayers();
        if (!map || !(S.rings.n > 0)) return;
        const c = S.ringCtr ? L.latLng(S.ringCtr) : map.getCenter();
        const col = colorOf('Range_Rings');
        for (let i = 0; i < S.rings.n; i++) {
            const r = (+S.rings.r0 || 0) + i * (+S.rings.rd || 10);
            if (r > 0) L.circle(c, { pane: 'pgPts', radius: r * NM, color: col, weight: 1, fill: false, interactive: false }).addTo(ringLayer);
        }
    }

    // F5 PRECIP: NEXRAD base reflectivity through the site's own tile proxy. The real PRECIP
    // product comes from CIWS; this is the closest live picture we have.
    function drawWx() {
        if (wxLayer) { wxLayer.remove(); wxLayer = null; }
        if (!map || S.wx !== 'precip') return;
        wxLayer = L.tileLayer('/api/nexrad/tile?z={z}&x={x}&y={y}&t=' + Math.floor(Date.now() / 300000), {
            pane: 'pgWx', opacity: S.bright.wx / 100, maxNativeZoom: 10,
        }).addTo(map);
    }

    /** Brightness, boundaries, clock, scratch pad and fonts: everything F2 / F3 / F11 set. */
    function applyDisplay() {
        if (!map) return;
        const b = S.bright;
        const g = Math.round(b.bg * 2.55 * 0.5);
        map.getContainer().style.background = `rgb(${g},${g},${g})`;
        const bnd = map.getPane(TbfmMap.BND_PANE);
        if (bnd) { bnd.style.opacity = S.ctrBnd ? b.center / 75 : 0; bnd.style.filter = ''; }
        map.getPane('pgPts').style.opacity = Math.min(1, b.other / 75);
        const root = document.documentElement.style;
        root.setProperty('--pg-dbo', Math.min(1, b.db / 75));
        root.setProperty('--pg-dbf', [10, 11, 12, 14][S.fontDb % 4] + 'px');
        root.setProperty('--pg-dwell', colorOf('Datablock_Dwell'));
        root.setProperty('--pg-frozen', colorOf('Sequence_List_Frozen'));
        root.setProperty('--pg-clock', colorOf('PGUI_Clock'));
        const seq = $('pg-seq');
        seq.style.opacity = Math.min(1, b.seq / 75);
        seq.style.color = colorOf('Sequence_List');
        seq.style.fontSize = [11, 12, 13, 15][S.fontSeq % 4] + 'px';
        seq.style.lineHeight = ([11, 12, 13, 15][S.fontSeq % 4] + 3) + 'px';
        seq.hidden = !S.seqOn;
        place($('pg-seq'), S.seqPos);
        place($('pg-sp'), S.spPos, true);
        $('pg-sp').hidden = !S.sp;
        const clk = document.querySelector('.pgui-clock');
        if (clk) clk.classList.toggle('off', !S.clock);
        if (S.zoom) { map.scrollWheelZoom.enable(); map.doubleClickZoom.enable(); }
        else { map.scrollWheelZoom.disable(); map.doubleClickZoom.disable(); }
        if (wxLayer) wxLayer.setOpacity(b.wx / 100);
        if (board && map._pgBnd) {
            map._pgBnd.setStyle({ color: colorOf('Boundaries_Center') });
            map._pgBnd.eachLayer(l => {
                const el = l.getElement && l.getElement();
                if (el && el.classList.contains('pgui-ctr')) el.style.color = colorOf('Boundaries_Center');
            });
        }
    }
    function place(el, pos, bottom) {
        if (!pos) { el.style.left = ''; el.style.top = ''; el.style.bottom = ''; return; }
        el.style.left = pos[0] + 'px';
        el.style.top = pos[1] + 'px';
        if (bottom) el.style.bottom = 'auto';
    }

    // ── aircraft ─────────────────────────────────────────────────────────────
    const DIRS = { 1: 'SW', 2: 'S', 3: 'SE', 4: 'W', 6: 'E', 7: 'NW', 8: 'N', 9: 'NE' };
    const DIR_NAMES = { N: 'North', NE: 'Northeast', E: 'East', SE: 'Southeast', S: 'South', SW: 'Southwest', W: 'West', NW: 'Northwest' };
    const UNIT = { N: [0, -1], NE: [0.71, -0.71], E: [1, 0], SE: [0.71, 0.71], S: [0, 1], SW: [-0.71, 0.71], W: [-1, 0], NW: [-0.71, -0.71] };
    const LEAD = 22;

    const sizeChar = t => {
        const m = window.TguiModel;
        const c = m && m.sizeClass ? m.sizeClass(t.type, t.seq && t.seq.eng) : '';
        return c === 'heavy' ? 'H' : c === 'b757' ? 'B' : '';
    };
    const alt3 = a => a == null ? '' : String(Math.round(a / 100)).padStart(3, '0');
    const mm = iso => iso ? String(iso).slice(14, 16) : '--';
    const pointName = n => String(n || '').replace(/\.$/, '');

    // The color a flight's symbol and block are drawn in (F2 Set Datablock Color by).
    let colorKeys = {};
    function blockColor(t) {
        if (S.colorBy === 'mp') return colorKeys['mp|' + pointName(t.point)] || PALETTE[0];
        if (S.colorBy === 'apt') return colorKeys['apt|' + t.apt] || PALETTE[0];
        return colorOf('Aircraft_Meter_Point');
    }
    function assignColors(flights) {
        colorKeys = {};
        const mps = [...new Set(flights.map(t => pointName(t.point)).filter(Boolean))].sort();
        const apts = [...new Set(flights.map(t => t.apt).filter(Boolean))].sort();
        mps.forEach((k, i) => { colorKeys['mp|' + k] = PALETTE[i % PALETTE.length]; });
        apts.forEach((k, i) => { colorKeys['apt|' + k] = PALETTE[i % PALETTE.length]; });
    }

    function dirOf(t) {
        const a = perAc[t.aid];
        if (a && a.dir) return a.dir;
        if (S.dirByMp && S.mpDir[pointName(t.point)]) return S.mpDir[pointName(t.point)];
        return 'N';
    }
    function dbType(t) {
        const a = perAc[t.aid];
        if (a && a.db) return a.db;
        return (S.aptDb[t.apt] || S.allApt) === 'none' ? 'none' : 'full';
    }

    /**
     * The three-line data block. Line 1: callsign and a size letter (H, heavy) as on the
     * screenshot's "ABX392 H". Line 2: runway and altitude in hundreds ("31R C 180"; the middle
     * letter is not explained anywhere we have, so it is left out). Line 3: ground speed in tens
     * and the meter point STA minute ("26 29"; our reading of the screenshot, where one row
     * matches its sequence-list STA). The real block is configured on F11's Datablock Control
     * Panel; this is our default.
     */
    function blockText(t) {
        const sz = sizeChar(t);
        const l1 = t.aid + (sz ? ' ' + sz : '');
        const l2 = (t.rwy || '---') + ' ' + alt3(t.alt);
        const l3 = (t.gs ? String(Math.round(t.gs / 10)).padStart(2, '0') : '--') + ' ' + mm(t.sta);
        return [l1, l2, l3].join('\n');
    }

    function drawTraffic() {
        if (!map || !traffic) return;
        acLayer.clearLayers();
        vecLayer.clearLayers();
        const flights = (traffic.flights || []).filter(t => t.lat != null && t.lon != null);
        assignColors(traffic.flights || []);
        $('pg-noact').hidden = flights.length > 0;
        for (const t of flights) {
            const col = blockColor(t);
            const a = perAc[t.aid] || {};
            // Trend vector (t per aircraft, Ctrl-t cycles all): minutes of travel along the track.
            const vMin = a.trend ? (S.trendAll || 2) : S.trendAll;
            if (vMin > 0 && t.vx != null && t.vy != null) {
                const dLat = t.vy * vMin / 3600, dLon = t.vx * vMin / (3600 * Math.cos(t.lat * Math.PI / 180));
                L.polyline([[t.lat, t.lon], [t.lat + dLat, t.lon + dLon]], { pane: 'pgAc', color: col, weight: 1, interactive: false }).addTo(vecLayer);
            }
            // Track history (underscore per aircraft, Ctrl-underscore all).
            if ((a.hist || S.histAll) && hist[t.aid]) {
                for (const h of hist[t.aid].slice(0, -1)) {
                    L.circleMarker(h, { pane: 'pgAc', radius: 1.5, color: col, weight: 1, fillOpacity: 1, opacity: 0.7, interactive: false }).addTo(vecLayer);
                }
            }
            if (a.halo) L.circle([t.lat, t.lon], { pane: 'pgAc', radius: 5 * NM, color: col, weight: 1, fill: false, interactive: false }).addTo(vecLayer);

            const d = dirOf(t), u = UNIT[d];
            const full = dbType(t) === 'full';
            const ex = Math.round(u[0] * LEAD), ey = Math.round(u[1] * LEAD);
            const tx = u[0] < -0.1 ? '-100%' : '0', ty = u[1] < -0.1 ? '-100%' : u[1] > 0.1 ? '0' : '-50%';
            const lead = full ? `<line x1="${12 + u[0] * 6}" y1="${12 + u[1] * 6}" x2="${12 + ex}" y2="${12 + ey}" stroke="${col}" stroke-width="1"/>` : '';
            const html = `<svg width="24" height="24">${lead}`
                + `<circle class="ring" cx="12" cy="12" r="9" fill="none" stroke="${colorOf('Dwell_Circle')}" stroke-width="1.2"/>`
                + `<path class="sym" d="M12 7.5 L16.5 15 L7.5 15 Z" fill="${col}"/></svg>`
                + (full ? `<div class="pg-db" style="--c:${col};left:${ex + (u[0] >= 0 ? 2 : -2)}px;top:${ey}px;transform:translate(${tx},${ty})">${esc(blockText(t))}</div>` : '');
            const m = L.marker([t.lat, t.lon], {
                pane: 'pgAc', keyboard: false,
                icon: L.divIcon({ className: 'pg-ac' + (dwell === t.aid ? ' dwell' : ''), html, iconSize: [0, 0] }),
            }).addTo(acLayer);
            const el = m.getElement();
            el.addEventListener('mouseenter', () => { dwell = t.aid; el.classList.add('dwell'); });
            el.addEventListener('mouseleave', () => { if (dwell === t.aid) dwell = null; el.classList.remove('dwell'); });
            if (S.drag && full) dragBlock(el, t);
        }
        if (!flights.length) { $('pg-noact').hidden = false; }
    }

    // F2 Drag Capability: drag a data block to any of the eight leader directions.
    function dragBlock(el, t) {
        const db = el.querySelector('.pg-db');
        if (!db) return;
        db.addEventListener('pointerdown', e => {
            if (e.button !== 0) return;
            e.preventDefault(); e.stopPropagation();
            map.dragging.disable();
            const up = ev => {
                removeEventListener('pointerup', up);
                map.dragging.enable();
                const r = el.getBoundingClientRect();
                const ang = Math.atan2(ev.clientY - r.top, ev.clientX - r.left);
                const i = Math.round(((ang * 180 / Math.PI) + 90 + 360) % 360 / 45) % 8;
                ac(t.aid).dir = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][i];
                drawTraffic();
            };
            addEventListener('pointerup', up);
        });
    }

    function noteHistory() {
        for (const t of (traffic.flights || [])) {
            if (t.lat == null) continue;
            const h = hist[t.aid] = hist[t.aid] || [];
            const last = h[h.length - 1];
            if (!last || last[0] !== t.lat || last[1] !== t.lon) h.push([t.lat, t.lon]);
            if (h.length > 6) h.shift();
        }
    }

    // ── sequence list ────────────────────────────────────────────────────────
    // The screenshot's columns are AID MFN M/STA M/ETA OFN O/STA O/ETA RWY; F7 (fig. A-18) adds
    // the rest. Rows group under each meter point; within a group the latest STA is on top, as on
    // the screenshot. An outer point with no time reads xxxx and an unknown name UNK, as there.
    const SEQ_COLS = [
        { k: 'size', t: 'Size', h: 'S', w: 1, v: t => sizeChar(t) },
        { k: 'cid', t: 'CID', h: 'CID', w: 4, v: t => (t.seq && t.seq.cid) || '' },
        { k: 'mpn', t: 'Meter Point Name', h: 'MFN', w: 8, v: t => pointName(t.point) },
        { k: 'mpsta', t: 'STA Meter Point', h: 'M/STA', w: 6, v: t => tm(t.sta) },
        { k: 'mpeta', t: 'ETA Meter Point', h: 'M/ETA', w: 6, v: t => tm(t.eta) },
        { k: 'mpdly', t: 'Meter Point Delay', h: 'M/DLY', w: 5, v: t => t.delayMin == null ? '' : String(Math.round(t.delayMin)) },
        { k: 'opn', t: 'Outer Point Name', h: 'OFN', w: 11, v: t => (outer(t) ? pointName(String(outer(t).name || '').split('/')[0]) : 'UNK').slice(0, 11) },
        { k: 'opsta', t: 'STA Outer Point', h: 'O/STA', w: 6, v: t => outer(t) ? tm(outer(t).sta) : 'xxxx' },
        { k: 'opeta', t: 'ETA Outer Point', h: 'O/ETA', w: 6, v: t => outer(t) ? tm(outer(t).eta) : 'xxxx' },
        { k: 'opdly', t: 'Outer Point Delay', h: 'O/DLY', w: 5, v: t => { const o = outer(t); return o && o.sta && o.eta ? String(Math.round((Date.parse(o.sta) - Date.parse(o.eta)) / 60000)) : ''; } },
        { k: 'rwy', t: 'Runway Name', h: 'RWY', w: 4, v: t => t.rwy || '' },
        { k: 'rwysta', t: 'STA Runway', h: 'R/STA', w: 6, v: t => tm(t.staRwy) },
        { k: 'rwyeta', t: 'ETA Runway', h: 'R/ETA', w: 6, v: () => '', na: true },
        { k: 'mdata', t: 'Metering Data', h: '', w: 0, v: () => '', na: true },
    ];
    const outer = t => {
        const a = t.seq && t.seq.arcs;
        if (!a) return null;
        return a.oma || a.ooa || a.o3a || a.o4a || null;
    };
    function tm(iso) {
        if (!iso) return 'xxxx';
        const s = String(iso);
        return S.seqPrec === 'sec' ? s.slice(11, 13) + s.slice(14, 16) + s.slice(17, 19) : s.slice(11, 13) + s.slice(14, 16);
    }
    const pad = (s, w) => String(s).padEnd(w).slice(0, Math.max(w, String(s).length));

    function clockText() {
        const n = new Date(), p = v => String(v).padStart(2, '0');
        return p(n.getUTCHours()) + p(n.getUTCMinutes()) + ':' + p(n.getUTCSeconds());
    }

    function renderSeq() {
        const el = $('pg-seq');
        if (!S.seqOn) { el.hidden = true; return; }
        el.hidden = false;
        const flights = ((traffic && traffic.flights) || []).filter(t =>
            !dropped.has(t.aid) && t.point && (S.seqPlanned || t.lat != null));
        const sel = new Set(S.seqMps || defaultMps());
        const groups = {};
        for (const t of flights) {
            const g = pointName(t.point);
            if (!sel.has(g)) continue;
            (groups[g] = groups[g] || []).push(t);
        }
        const cols = SEQ_COLS.filter(c => S.seqCols[c.k] && !c.na && c.w);
        const shown = Object.values(groups).flat();
        // Each column as wide as its widest value, up to its cap, so short gate names stay short.
        const wid = {};
        for (const c of cols) wid[c.k] = Math.min(c.w, Math.max(c.h.length, ...shown.map(t => String(c.v(t)).length)));
        const aidW = Math.max(7, ...shown.map(t => t.aid.length)) + 1;
        const out = [];
        out.push('<span id="pg-seqclk">' + clockText() + '</span>');
        for (const h of headerLines(shown)) out.push(esc('   ' + h));
        out.push(esc('   ' + pad('AID', aidW) + cols.map(c => pad(c.h, wid[c.k])).join(' ')));
        for (const g of Object.keys(groups).sort()) {
            out.push(esc(g));
            const rows = groups[g].sort((a, b) => String(b.sta || '').localeCompare(String(a.sta || '')));
            for (const t of rows) {
                const line = '   ' + pad(t.aid, aidW) + cols.map(c => pad(String(c.v(t)).slice(0, wid[c.k]), wid[c.k])).join(' ');
                out.push(t.frozen ? `<span class="fz">${esc(line)}</span>` : esc(line));
            }
            if (S.seqFmt === 'spread') out.push('');
        }
        el.innerHTML = out.join('\n');
        el.scrollTop = seqScroll;
    }
    let seqScroll = 0;

    /**
     * The lines under the list's clock: "DFW NORTH_4_IFR  DFW AAR: 0  DAL AAR: 0" on the
     * screenshot. Ours gives each TRACON in the list with the runway configuration its schedules
     * carry (mrp cfg, the most common), then each airport's AAR from TBFM's own aar records.
     */
    function headerLines(flights) {
        const byTra = {};
        for (const t of flights) {
            const tra = (t.seq && t.seq.tracon) || '';
            const b = byTra[tra] = byTra[tra] || { cfg: {}, apts: new Set() };
            if (t.seq && t.seq.cfg) b.cfg[t.seq.cfg] = (b.cfg[t.seq.cfg] || 0) + 1;
            if (t.apt) b.apts.add(t.apt);
        }
        const aar = {};
        for (const r of (board && board.rates) || []) if (r.kind === 'aar') aar[r.id] = r.restricted ? r.rate : 0;
        // One line per TRACON. Under EDC a center's departures and overflights carry the TRACON
        // "EDC" and land anywhere, so that line names no airports.
        return Object.keys(byTra).sort().map(tra => {
            const b = byTra[tra];
            const cfg = Object.entries(b.cfg).sort((x, y) => y[1] - x[1])[0];
            const head = [tra || '---', cfg ? cfg[0] : ''].filter(Boolean).join(' ');
            if (tra === 'EDC') return head;
            return head + '    ' + [...b.apts].sort().map(a => `${a} AAR: ${aar[a] == null ? '' : Math.round(aar[a])}`).join('    ');
        });
    }

    // ── update failure / delayed data (figs. 3-1, 3-2) ──────────────────────
    // Red X with Update Failure when no TBFM message has arrived for five minutes; yellow X with
    // Delayed Data when the median track is over a minute old. Both thresholds are site
    // adaptation on the real system; these are ours.
    let lastUpdate = null, alertShown = '';
    function checkStale() {
        const x = $('pg-bigx');
        const late = board && board.lastMessageSec != null ? board.lastMessageSec : null;
        const ages = ((traffic && traffic.flights) || []).map(t => t.posAgeSec).filter(v => v != null).sort((a, b) => a - b);
        const med = ages.length ? ages[Math.floor(ages.length / 2)] : 0;
        // The center's own messages reaching us late (ZDC, 46 min on 2026-12-22) counts as delayed data too.
        const feedLate = (board && board.dataDelaySec) || 0;
        const now = new Date();
        const hms = d => d ? d.toISOString().slice(11, 19) : '';
        let kind = '';
        if (late == null || late > 300) kind = 'red';
        else if (med > 60 || feedLate) kind = 'yellow';
        // An <svg> has no `hidden` property (that is HTMLElement's), so the attribute itself.
        x.toggleAttribute('hidden', !kind);
        x.setAttribute('class', 'pg-bigx ' + kind);
        if (kind === 'red') {
            $('fail-body').innerHTML = 'PGUI not receiving data.<br>Please contact TBFM administrator.'
                + `<div class="kv"><span>Current Time:</span><span>${hms(now)}</span><span>Last Update:</span><span>${hms(lastUpdate) || '--:--:--'}</span></div>`;
        } else if (kind === 'yellow') {
            $('late-body').innerHTML = 'PGUI is receiving delayed track data.<br>Please contact TBFM administrator.'
                + (feedLate ? `<br>TBFM data delayed by ${Math.round(feedLate / 60)} minutes.`
                    : `<br>Track data delayed by ${med} seconds.`);
        }
        if (kind !== alertShown) {
            if (kind !== 'red') $('w-fail').hidden = true;
            if (kind !== 'yellow') $('w-late').hidden = true;
            if (kind) openWin(kind === 'red' ? 'w-fail' : 'w-late');
            alertShown = kind;
        }
    }

    // ── panels ───────────────────────────────────────────────────────────────
    function openWin(id) {
        const w = $(id);
        const wasHidden = w.hidden;
        w.hidden = false;
        if (wasHidden && !w._pgPlaced) {
            w._pgPlaced = true;
            const r = w.getBoundingClientRect();
            w.style.left = Math.max(8, (innerWidth - r.width) / 2) + 'px';
            w.style.top = Math.max(24, (innerHeight - r.height) / 4) + 'px';
            WinMgr.makeMovable(w, { handle: '.mo-title', key: 'pgui.' + id, storage: 'pgui.win.v2' });
        }
        WinMgr.raise(w);
        hideMenu();
        if (id === 'w-f2') fillF2();
        if (id === 'w-f3') fillF3();
        if (id === 'w-f7') fillF7();
        if (id === 'w-f8') fillF8();
        if (id === 'w-color') fillColor();
    }
    function toggleWin(id) { if ($(id).hidden) openWin(id); else $(id).hidden = true; }
    function topWin() {
        let best = null;
        document.querySelectorAll('.mo-win').forEach(w => {
            if (!w.hidden && (!best || (+w.style.zIndex || 0) > (+best.style.zIndex || 0))) best = w;
        });
        return best;
    }

    function chk(id, key, after) {
        const el = $(id);
        el.checked = !!S[key];
        el.onchange = () => { S[key] = el.checked; save(); (after || applyDisplay)(); };
    }

    function fillF2() {
        chk('f2-drag', 'drag', drawTraffic);
        chk('f2-sp', 'sp'); chk('f2-zoom', 'zoom'); chk('f2-clock', 'clock');
        chk('f2-dirmp', 'dirByMp', drawTraffic);
        $('f2-allapt').value = S.allApt;
        $('f2-allapt').onchange = e => { S.allApt = e.target.value; S.aptDb = {}; save(); fillF2(); drawTraffic(); };
        $('f2-colorby').value = S.colorBy;
        $('f2-colorby').onchange = e => { S.colorBy = e.target.value; save(); drawTraffic(); };
        // Every airport this center adapts that has runways or traffic, as in fig. A-16's grid.
        const apts = ((board && board.airports) || [])
            .filter(a => a.metered > 0 || (a.runways || []).length).map(a => a.name).sort();
        const opt = v => `<option value="full"${v === 'full' ? ' selected' : ''}>Full Datablock</option>`
            + `<option value="none"${v === 'none' ? ' selected' : ''}>No Track</option>`;
        $('f2-apts').innerHTML = apts.map(a => `<span>${esc(a)}</span><select data-apt="${esc(a)}">${opt(S.aptDb[a] || S.allApt)}</select>`).join('');
        $('f2-apts').onchange = e => { const a = e.target.dataset.apt; if (a) { S.aptDb[a] = e.target.value; save(); drawTraffic(); } };
        const mps = inUseMps();
        $('f2-mps').innerHTML = mps.map(m => `<span>${esc(m)}</span><select data-mp="${esc(m)}">`
            + Object.entries(DIR_NAMES).map(([k, n]) => `<option value="${k}"${(S.mpDir[m] || 'N') === k ? ' selected' : ''}>${n}</option>`).join('')
            + '</select>').join('');
        $('f2-mps').onchange = e => { const m = e.target.dataset.mp; if (m) { S.mpDir[m] = e.target.value; save(); drawTraffic(); } };
    }
    /**
     * The meter points the list shows until F7 says otherwise. The sequence list is "for tabular
     * information about arriving aircraft" (PGUI sheet), and a center also schedules en route
     * departures and overflights under EDC, so the default is the points TRACON arrivals are
     * scheduled to; a center with none of those shows every point.
     */
    function defaultMps() {
        const fl = (traffic && traffic.flights) || [];
        const arr = fl.filter(t => t.seq && t.seq.tracon && t.seq.tracon !== 'EDC');
        return [...new Set((arr.length ? arr : fl).map(t => pointName(t.point)).filter(Boolean))];
    }
    function inUseMps() {
        return [...new Set(((traffic && traffic.flights) || []).map(t => pointName(t.point)).filter(Boolean))].sort();
    }

    function fillF3() {
        $('f3-range').value = String(S.mapRange);
        $('f3-range').onchange = e => { S.mapRange = +e.target.value; save(); setRange(S.mapRange); };
        $('f3-full').onclick = () => fitMap('full');
        const tra = ((board && board.tracons) || []).filter(t => t && t !== 'EDC');
        $('f3-map').innerHTML = '<option value="all">All Center</option>'
            + tra.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
        $('f3-map').value = S.map;
        $('f3-map').onchange = e => { S.map = e.target.value; save(); fitMap(S.map); };
        const BR = [['center', 'Center Map'], ['bg', 'Map Background'], ['db', 'Datablock'], ['seq', 'Sequence List'],
            ['wx', 'Convective Weather Products'], ['other', 'Other Map Display Features']];
        $('f3-bright').innerHTML = BR.map(([k, n]) =>
            `<div class="pg-bright"><span>${n}:</span><input type="number" min="0" max="100" data-b="${k}" value="${S.bright[k]}">`
            + `<input type="range" min="0" max="100" data-b="${k}" value="${S.bright[k]}"></div>`).join('');
        $('f3-bright').oninput = e => {
            const k = e.target.dataset.b;
            if (!k) return;
            S.bright[k] = Math.max(0, Math.min(100, +e.target.value || 0));
            $('f3-bright').querySelectorAll(`[data-b="${k}"]`).forEach(i => { if (i !== e.target) i.value = S.bright[k]; });
            save(); applyDisplay();
        };
        for (const [id, k] of [['f3-r0', 'r0'], ['f3-rd', 'rd'], ['f3-rn', 'n']]) {
            $(id).value = S.rings[k];
            $(id).onchange = e => { S.rings[k] = Math.max(0, +e.target.value || 0); save(); drawRings(); };
        }
        $('f3-fixes').innerHTML = KINDS.map(kd =>
            `<label class="pg-ck"><input type="checkbox" data-f="${kd.k}"${S.fixes[kd.k] ? ' checked' : ''}> ${kd.t}</label>`
            + `<label class="pg-ck"><input type="checkbox" data-f="${kd.k}n"${S.fixes[kd.k + 'n'] ? ' checked' : ''}> ${kd.t.replace(/s$/, '')} Names</label>`).join('')
            + '<label class="pg-ck off"><input type="checkbox" disabled> Fix</label>'
            + '<label class="pg-ck off"><input type="checkbox" disabled> Waypoints</label>'
            + '<label class="pg-ck off"><input type="checkbox" disabled> Waypoint Names</label>';
        $('f3-fixes').onchange = e => { const f = e.target.dataset.f; if (f) { S.fixes[f] = e.target.checked; save(); drawPoints(); } };
        chk('f3-ctr', 'ctrBnd');
    }

    function fillF7() {
        chk('f7-on', 'seqOn', () => { applyDisplay(); renderSeq(); });
        chk('f7-planned', 'seqPlanned', renderSeq);
        $('f7-prec').value = S.seqPrec;
        $('f7-prec').onchange = e => { S.seqPrec = e.target.value; save(); renderSeq(); };
        $('f7-fmt').value = S.seqFmt;
        $('f7-fmt').onchange = e => { S.seqFmt = e.target.value; save(); renderSeq(); };
        const mps = inUseMps();
        const sel = new Set(S.seqMps || defaultMps());
        $('f7-mps').innerHTML = mps.map(m => `<label class="pg-ck"><input type="checkbox" data-mp="${esc(m)}"${sel.has(m) ? ' checked' : ''}> ${esc(m)}</label>`).join('')
            || '<span>No meter points in use.</span>';
        $('f7-mps').onchange = () => {
            const all = [...$('f7-mps').querySelectorAll('input[data-mp]')];
            S.seqMps = all.filter(i => i.checked).map(i => i.dataset.mp);
            save(); renderSeq();
        };
        $('f7-all').onclick = () => { S.seqMps = inUseMps(); save(); fillF7(); renderSeq(); };
        $('f7-none').onclick = () => { S.seqMps = []; save(); fillF7(); renderSeq(); };
        $('f7-cols').innerHTML = SEQ_COLS.map(c => `<label class="pg-ck${c.na ? ' off' : ''}"><input type="checkbox" data-c="${c.k}"`
            + `${S.seqCols[c.k] && !c.na ? ' checked' : ''}${c.na ? ' disabled' : ''}> ${c.t}</label>`).join('');
        $('f7-cols').onchange = e => { const k = e.target.dataset.c; if (k) { S.seqCols[k] = e.target.checked; save(); renderSeq(); } };
    }

    function fillF8() {
        const tra = ((board && board.tracons) || []).filter(t => t && t !== 'EDC');
        // 6480.10 3.8: "TRACON Data Available" if any ARTS or STARS interface is connected, else
        // "TRACON Data Unavailable". TBFM reports only some interfaces, so one it has not named
        // stays unknown.
        const ifs = (board && board.interfaces) || [];
        const terminal = ifs.filter(i => /ARTS|STARS/i.test(i.type || ''));
        const word = i => i.state === 'UP' ? 'connected' : i.state === 'DN' || i.state === 'DOWN' ? 'not connected' : i.state || 'unknown';
        $('f8-msg').textContent = !terminal.length ? 'TRACON connection status: unknown'
            : terminal.some(i => i.state === 'UP') ? 'TRACON Data Available' : 'TRACON Data Unavailable';
        $('f8-tbl').innerHTML = tra.map(t => {
            const i = terminal.find(x => x.name === t);
            return `<tr><th>${esc(t)}</th><td${i ? '' : ' class="off"'}>${i ? esc(word(i)) : 'unknown'}</td></tr>`;
        }).join('') + ifs.filter(i => !tra.includes(i.name) || !terminal.includes(i))
            .map(i => `<tr><th>${esc(i.name)} ${esc(i.type || '')}</th><td>${esc(word(i))}</td></tr>`).join('');
        const late = board && board.lastMessageSec;
        $('f8-feed').textContent = late == null ? 'no data' : `last message ${late} s ago`;
    }

    let coSel = 'Aircraft_Meter_Point';
    function fillColor() {
        $('co-name').innerHTML = Object.keys(COLOR_DEF).map(n => `<option${n === coSel ? ' selected' : ''}>${n}</option>`).join('');
        $('co-name').onchange = e => { coSel = e.target.value; fillColor(); };
        const c = S.colors[coSel] || {};
        const rgb = c.rgb || COLOR_DEF[coSel];
        const b = c.b == null ? 100 : c.b;
        const row = (lbl, k, v, max) => `<div class="pg-co"><span>${lbl}</span><input type="number" min="0" max="${max}" data-k="${k}" value="${v}">`
            + `<input type="range" min="0" max="${max}" data-k="${k}" value="${v}"><span>${max}</span></div>`;
        $('co-sliders').innerHTML = row('Brightness', 'b', b, 100) + row('Red', 0, rgb[0], 255)
            + row('Green', 1, rgb[1], 255) + row('Blue', 2, rgb[2], 255)
            + `<div class="pg-swatch" style="background:${colorOf(coSel)}"></div>`;
        $('co-sliders').oninput = e => {
            const k = e.target.dataset.k;
            if (k == null) return;
            const cur = S.colors[coSel] = S.colors[coSel] || { rgb: COLOR_DEF[coSel].slice(), b: 100 };
            if (!cur.rgb) cur.rgb = COLOR_DEF[coSel].slice();
            const v = Math.max(0, Math.min(k === 'b' ? 100 : 255, +e.target.value || 0));
            if (k === 'b') cur.b = v; else cur.rgb[+k] = v;
            $('co-sliders').querySelectorAll(`[data-k="${k}"]`).forEach(i => { if (i !== e.target) i.value = v; });
            $('co-sliders').querySelector('.pg-swatch').style.background = colorOf(coSel);
            save(); applyDisplay(); drawPoints(); drawRings(); drawTraffic(); renderSeq();
        };
        $('co-def').onclick = () => { S.colors = {}; save(); fillColor(); applyDisplay(); drawPoints(); drawRings(); drawTraffic(); };
    }

    // Flight Plan window (fig. A-22): CID, AID, type, beacon, runway, requested altitude; the
    // route; the meter point.
    function showFlightPlan(t) {
        const s = t.seq || {};
        const f = (v, cls) => `<div class="f${cls ? ' ' + cls : ''}">${esc(v == null ? '' : v)}</div>`;
        const ara = s.ara ? (String(s.ara).match(/^\d+$/) ? 'FL' + String(Math.round(+s.ara / (+s.ara > 999 ? 100 : 1))).padStart(3, '0') : s.ara) : '';
        $('fp-body').innerHTML = f(s.cid) + f(t.aid) + f(t.type) + f(s.bcn) + f(t.rwy) + f(ara)
            + f(s.route || [t.dep, t.apt].filter(Boolean).join('..'), 'wide')
            + f(pointName(t.point), 'mp') + '<span></span><button type="button" class="mo-btn" data-close>OK</button>';
        openWin('w-fp');
    }

    // ── F12 Help (fig. 8-7). Keys we do not support are grayed. ─────────────
    const HELP = [
        ['Alphanumeric Keys', [
            '-----------------', '', 'When not dwelling', '-----------------',
            ['@ = find aircraft by aircraft ID', 1], ['# = find waypoint by waypoint name', 1],
            ['Ctrl-underscore = toggle all track histories', 1], ['A = move TRACON status message', 0],
            ['c = move range circle center', 1], ['C = move convective weather warning', 0],
            ['Ctrl-e = turn off all flight plan routes', 0], ['F = list/exclude sector FPAs', 0],
            ['Ctrl-k = turn off all AK routes', 0], ['Ctrl-o = turn off all RA routes', 0],
            ['m = move map center', 1], ['n = reset range ring circle center', 1],
            ['q = toggle quicklook Datablocks', 0], ['s = move scratch pad', 1],
            ['Ctrl-t = cycle all trend vectors', 1], ['u = zoom out at cursor', 1],
            ['v = move sequence list', 1], ['w = toggle convective weather products', 1],
            ['W = move missed forecast update warning', 0], ['Ctrl-x = undo last map zoom/movement', 1],
            ['z = zoom in at cursor', 1], [', = cycle font size', 1], ['. = cycle sequence list font size', 1],
            ['> = cycle missed forecast update warning font size', 0],
            ['< = cycle TRACON status message font size', 0], ['/ = toggle sequence list', 1],
            ['spacebar = spacing between two points', 0], '', 'When dwelling on a waypoint',
            '---------------------------', ['l = toggle display of waypoint name', 0],
            ['spacebar = spacing between point and waypoint', 0]]],
        ['', [
            '', '', 'When dwelling on an aircraft', '----------------------------',
            ['underscore = toggle track history', 1], ['d = cycle datablock', 1],
            ['e = toggle flight plan route', 0], ['f = toggle flight plan display', 1],
            ['g = toggle text of AK route', 0], ['j = drop from or add to sequence list', 1],
            ['k = toggle graphical AK route', 0], ['o = cycle route options', 0], ['r = halo', 1],
            ['S = drop stale track', 0], ['t = toggle trend vectors', 1],
            ['Ctrl-w = send CM watch request', 0], ['x = suspend/resume scheduling', 0],
            ['spacebar = spacing between point and aircraft', 0]]],
        ['Function Keys', [
            '-------------', '', ['F2 = General Setup Options', 1], ['F3 = Map Options', 1],
            ['F4 = Load Display Files', 0], ['F5 = Select Weather', 1], ['F6 = Winds/Temperatures', 0],
            ['F7 = Sequence List Options', 1], ['F8 = TRACON Connection Status', 1],
            ['F10 = Timeline Options', 0], ['F11 = Researcher Control Panel', 1], ['F12 = Help', 1],
            '', 'Keypad Keys', '-----------',
            ...[1, 2, 3, 4, 6, 7, 8, 9].map(k => [`${k} = set dwelled aircraft's Datablock ${DIRS[k]}`, 1]),
            ['/ = switch timeline side', 0], '', 'Miscellaneous Keys', '-------------------',
            ['Up Arrow = nudge PGUI map up', 1], ['Down Arrow = nudge PGUI map down', 1],
            ['Left Arrow = nudge PGUI map left', 1], ['Right Arrow = nudge PGUI map right', 1], '',
            ['Page Up = view top of sequence list', 1], ['Page Down = view bottom of sequence list', 1], '',
            ['Print Screen = print PGUI window', 0]]],
    ];
    function fillHelp() {
        $('help-cols').innerHTML = HELP.map(([title, lines]) => '<div>' + esc(title) + '\n'
            + lines.map(l => Array.isArray(l) ? (l[1] ? esc(l[0]) : `<span class="na">${esc(l[0])}</span>`) : esc(l)).join('\n')
            + '</div>').join('');
        $('help-foot').textContent = `PGUI replica running ${CTR} TBFM MIS adaptation, read only. `
            + 'Grayed keys and panels need data TBFM MIS does not carry. The General Menu (right-click off a target) opens every panel too.';
    }

    // ── General Menu (right-click off a target, ch. 3) ───────────────────────
    // The manual lists moving the scratch pad and the sequence list and undoing the last zoom.
    // The option panels are added below them: a browser keeps F5, F11 and F12 for itself on some
    // systems, so the menu is the way in that always works.
    const MENU = [
        ['Move Scratch Pad', 's', () => moveTo('sp')],
        ['Move Sequence List', 'v', () => moveTo('seq')],
        ['Undo Last Zoom/Movement', 'Ctrl-x', undoZoom],
        null,
        ['General Setup Options', 'F2', () => openWin('w-f2')],
        ['Map Options', 'F3', () => openWin('w-f3')],
        ['Load Display Files', 'F4'],
        ['Select Weather', 'F5', () => openWin('w-f5')],
        ['Winds/Temperatures', 'F6'],
        ['Sequence List Options', 'F7', () => openWin('w-f7')],
        ['TRACON Connection Status', 'F8', () => openWin('w-f8')],
        ['Timeline Options', 'F10'],
        ['Researcher Control Panel', 'F11', () => openWin('w-f11')],
        ['Help', 'F12', () => openWin('w-f12')],
    ];
    let menuAt = null;
    function hideMenu() { $('pg-menu').hidden = true; }
    function showMenu(ev) {
        menuAt = [ev.clientX, ev.clientY];
        const m = $('pg-menu');
        m.innerHTML = '<div class="mo-mtitle">General Menu</div>' + MENU.map((it, i) => it == null
            ? '<div style="border-top:1px solid #8c8c8c;margin:2px 0"></div>'
            : `<div class="mo-mi${it[2] ? '' : ' off'}" data-i="${i}"><span>${it[0]}</span><span class="mo-acc">${it[1]}</span></div>`).join('');
        m.hidden = false;
        const r = m.getBoundingClientRect();
        m.style.left = Math.min(ev.clientX, innerWidth - r.width - 4) + 'px';
        m.style.top = Math.min(ev.clientY, innerHeight - r.height - 4) + 'px';
    }
    /** s / v: put the scratch pad or the sequence list at the cursor (or where the menu opened). */
    function moveTo(what) {
        const wrap = $('mapwrap').getBoundingClientRect();
        const pt = cursor ? [cursor.containerPoint.x, cursor.containerPoint.y + 22]
            : menuAt ? [menuAt[0] - wrap.left, menuAt[1] - wrap.top] : null;
        if (!pt) return;
        if (what === 'sp') S.spPos = pt; else S.seqPos = pt;
        save(); applyDisplay();
    }

    // ── data line ────────────────────────────────────────────────────────────
    let dlTimer = 0;
    function dataLine(t, bad) {
        const el = $('pg-dl');
        el.textContent = t;
        el.classList.toggle('bad', !!bad);
        clearTimeout(dlTimer);
        if (!prompt && t) dlTimer = setTimeout(() => { if (!prompt) el.textContent = ''; }, 8000);
    }

    /** @ and #: the find is typed onto the data line and Enter runs it. */
    function runFind(kind, q) {
        q = q.trim().toUpperCase();
        if (!q) return;
        if (kind === '@') {
            const t = ((traffic && traffic.flights) || []).find(f => f.aid === q);
            if (!t) return dataLine('AIRCRAFT ' + q + ' NOT FOUND', true);
            if (t.lat == null) return dataLine(q + ' HAS NO TRACK', true);
            map.panTo([t.lat, t.lon]);
            ac(t.aid).halo = true;
            drawTraffic();
            setTimeout(() => { ac(t.aid).halo = false; drawTraffic(); }, 6000);
            dataLine('');
        } else {
            const p = geometry().find(x => pointName(x.name) === q);
            if (!p) return dataLine('WAYPOINT ' + q + ' NOT FOUND', true);
            map.panTo([p.lat, p.lon]);
            dataLine('');
        }
    }

    // ── keys (fig. 8-7) ──────────────────────────────────────────────────────
    function onKey(e) {
        const inField = e.target.closest && e.target.closest('input, select, textarea');
        const FK = { F2: 'w-f2', F3: 'w-f3', F5: 'w-f5', F7: 'w-f7', F8: 'w-f8', F11: 'w-f11', F12: 'w-f12' };
        if (FK[e.key]) { e.preventDefault(); toggleWin(FK[e.key]); return; }
        if (/^F(4|6|10)$/.test(e.key)) { e.preventDefault(); dataLine(e.key + ' NOT AVAILABLE: NO DATA ON TBFM MIS', true); return; }
        if (e.key === 'Escape') {
            if (prompt) { prompt = null; dataLine(''); return; }
            if (!$('pg-menu').hidden) { hideMenu(); return; }
            const w = topWin(); if (w) w.hidden = true;
            return;
        }
        if (inField) return;
        if (prompt) {
            e.preventDefault();
            const el = $('pg-dl');
            if (e.key === 'Enter') { const k = prompt.k, q = prompt.q; prompt = null; runFind(k, q); }
            else if (e.key === 'Backspace') prompt.q = prompt.q.slice(0, -1);
            else if (e.key.length === 1) prompt.q += e.key.toUpperCase();
            if (prompt) el.textContent = prompt.k + prompt.q;
            return;
        }
        const t = dwell && ((traffic && traffic.flights) || []).find(f => f.aid === dwell);
        const k = e.key, ctrl = e.ctrlKey || e.metaKey;
        const handled = () => { e.preventDefault(); };
        if (ctrl) {
            if (k === 'x' || k === 'X') { handled(); undoZoom(); }
            else if (k === 't' || k === 'T') { handled(); const c = [0, 1, 2, 4, 8]; S.trendAll = c[(c.indexOf(S.trendAll) + 1) % c.length]; save(); drawTraffic(); dataLine(S.trendAll ? `TREND VECTORS ${S.trendAll} MIN` : 'TREND VECTORS OFF'); }
            else if (k === '_' || k === '-') { handled(); S.histAll = !S.histAll; save(); drawTraffic(); }
            return;
        }
        if (t) {
            if (DIRS[k]) { handled(); ac(t.aid).dir = DIRS[k]; drawTraffic(); return; }
            if (k === '_') { handled(); ac(t.aid).hist = !ac(t.aid).hist; drawTraffic(); return; }
            if (k === 'd') { handled(); ac(t.aid).db = dbType(t) === 'full' ? 'none' : 'full'; drawTraffic(); return; }
            if (k === 'f') { handled(); if (!$('w-fp').hidden && $('w-fp')._aid === t.aid) $('w-fp').hidden = true; else { showFlightPlan(t); $('w-fp')._aid = t.aid; } return; }
            if (k === 'j') { handled(); if (dropped.has(t.aid)) dropped.delete(t.aid); else dropped.add(t.aid); renderSeq(); return; }
            if (k === 'r') { handled(); ac(t.aid).halo = !ac(t.aid).halo; drawTraffic(); return; }
            if (k === 't') { handled(); ac(t.aid).trend = !ac(t.aid).trend; drawTraffic(); return; }
            if (k === 'x') { handled(); dataLine('READ ONLY: SCHEDULING CANNOT BE CHANGED HERE', true); return; }
        }
        const at = cursor && cursor.latlng;
        switch (k) {
            case '@': case '#': handled(); prompt = { k, q: '' }; $('pg-dl').textContent = k; $('pg-dl').classList.remove('bad'); break;
            case 'z': if (at && S.zoom) { handled(); map.setZoomAround(at, map.getZoom() + 1); } break;
            case 'u': if (at && S.zoom) { handled(); map.setZoomAround(at, map.getZoom() - 1); } break;
            case 'm': if (at) { handled(); map.panTo(at); } break;
            case 'c': if (at) { handled(); S.ringCtr = [at.lat, at.lng]; save(); drawRings(); } break;
            case 'n': handled(); S.ringCtr = null; save(); drawRings(); break;
            case 's': handled(); moveTo('sp'); break;
            case 'v': handled(); moveTo('seq'); break;
            case 'w': handled(); S.wx = S.wx === 'precip' ? 'none' : 'precip'; save(); drawWx(); break;
            case ',': handled(); S.fontDb = (S.fontDb + 1) % 4; save(); applyDisplay(); break;
            case '.': handled(); S.fontSeq = (S.fontSeq + 1) % 4; save(); applyDisplay(); break;
            case '/': handled(); S.seqOn = !S.seqOn; save(); applyDisplay(); renderSeq(); break;
            case 'ArrowUp': handled(); map.panBy([0, -60]); break;
            case 'ArrowDown': handled(); map.panBy([0, 60]); break;
            case 'ArrowLeft': handled(); map.panBy([-60, 0]); break;
            case 'ArrowRight': handled(); map.panBy([60, 0]); break;
            case 'PageUp': handled(); seqScroll = 0; $('pg-seq').scrollTop = 0; break;
            case 'PageDown': handled(); seqScroll = 1e6; $('pg-seq').scrollTop = 1e6; seqScroll = $('pg-seq').scrollTop; break;
        }
    }

    function bindUi() {
        $('pg-menu').addEventListener('click', e => {
            const mi = e.target.closest('.mo-mi');
            if (!mi || mi.classList.contains('off')) return;
            const it = MENU[+mi.dataset.i];
            hideMenu();
            if (it && it[2]) it[2]();
        });
        document.addEventListener('pointerdown', e => {
            if (!e.target.closest('.mo-menu')) hideMenu();
            const w = e.target.closest('.mo-win');
            if (w) WinMgr.raise(w);
        });
        document.addEventListener('click', e => {
            if (e.target.closest('[data-close]')) e.target.closest('.mo-win').hidden = true;
        });
        document.addEventListener('keydown', onKey);
        $('f11-color').onclick = () => openWin('w-color');
        document.querySelectorAll('input[name=wx]').forEach(r => {
            r.checked = r.value === S.wx;
            r.onchange = () => { if (r.checked) { S.wx = r.value; save(); drawWx(); } };
        });
        addEventListener('resize', drawScale);
        fillHelp();
    }

    // ── data ─────────────────────────────────────────────────────────────────
    let firstFit = false;
    async function loadBoard() {
        try {
            const r = await fetch('/api/tbfm/center/' + encodeURIComponent(CTR));
            if (!r.ok) { dataLine('NO TBFM SYSTEM CALLED ' + CTR, true); return; }
            board = await r.json();
            lastUpdate = board.lastMessageSec == null ? lastUpdate : new Date(Date.now() - board.lastMessageSec * 1000);
            document.title = 'PGUI-' + board.ctr;
            if (!map) initMap();
            TbfmMap.drawBoundaries({
                map, highlight: [CTR],
                get bndLayer() { return map._pgBnd; },
                set bndLayer(v) { map._pgBnd = v; applyDisplay(); },
            });
            drawPoints();
            if (!firstFit && geometry().length) { firstFit = true; fitMap(S.map); }
            checkStale();
            renderSeq();
        } catch (e) {
            console.error(e);
            dataLine('UPDATE FAILED', true);
        }
    }
    async function loadTraffic() {
        try {
            const r = await fetch('/api/tbfm/center/' + encodeURIComponent(CTR) + '/traffic');
            if (!r.ok) return;
            traffic = await r.json();
            noteHistory();
            drawTraffic();
            renderSeq();
            checkStale();
        } catch { /* a missed poll is a stale target, not a broken page */ }
    }

    bindUi();
    loadBoard();
    loadTraffic();
    SwimLive.every(loadBoard, 10000);
    // Its own timer at SFDPS's ~12 s cadence; ch. 3 gives 12 s for en route tracks.
    SwimLive.every(loadTraffic, 12000);
    setInterval(() => { const c = $('pg-seqclk'); if (c) c.textContent = clockText(); }, 1000);
    SwimLive.every(() => { if (S.wx === 'precip') drawWx(); }, 300000);
})();
