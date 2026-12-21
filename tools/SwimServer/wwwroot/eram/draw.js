// ERAM Draw menu annotations, after FAA TI 6110.100 5.2-5.3 and 5.5: rectangles, circles, lines
// and text, anchored to the map (M) or to the display (D), in four colors with a brightness each,
// up to 200, each with a selection handle shown only while the Draw toolbar is open.
//
// Clicks follow the manual: left-click places and sizes, middle-click anchors, CLEAR (Esc)
// cancels. A left-click on a handle picks the annotation up to move it (a second left-click sizes
// a rectangle or circle), a middle-click on a handle applies the current color (and text font),
// and in DEL mode a middle-click on a handle deletes it.
//
// Loaded after eram.js; EramDraw.init(map, opts) is called from there. Pure numbers come from
// EramTb (toolbar-model.js).
(function () {
    'use strict';
    const T = window.EramTb;
    const LS_KEY = 'eram-draw';
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const HANDLE = 11;

    const st = {
        annos: [],
        color: 'green',
        bright: { green: T.COLOR_DEFAULT_BRIGHT, white: T.COLOR_DEFAULT_BRIGHT, coral: T.COLOR_DEFAULT_BRIGHT, yellow: T.COLOR_DEFAULT_BRIGHT },
        font: T.FONT_DEFAULT,
        circleNm: T.CIRCLE_DEFAULT_NM,
        anchor: 'map',
        mode: null,          // 'rect' | 'circle' | 'line' | 'text' | 'del'
        delAllArmed: false,
        menuOpen: false,
        comp: null,          // annotation being composed or moved (pixel coordinates)
        nextId: 1,
    };
    let map = null, svg = null, capture = null, textBox = null, opts = {};

    function load() {
        try {
            const s = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
            if (!s) return;
            if (Array.isArray(s.annos)) st.annos = s.annos.slice(0, T.DRAW_MAX);
            if (T.DRAW_COLORS.some(c => c.id === s.color)) st.color = s.color;
            if (s.bright) for (const c of T.DRAW_COLORS) if (s.bright[c.id] >= 0 && s.bright[c.id] <= 100) st.bright[c.id] = s.bright[c.id];
            if (s.font >= T.FONT_MIN && s.font <= T.FONT_MAX) st.font = s.font;
            if (s.circleNm >= T.CIRCLE_MIN_NM && s.circleNm <= T.CIRCLE_MAX_NM) st.circleNm = s.circleNm;
            if (s.anchor === 'disp') st.anchor = 'disp';
            st.nextId = st.annos.reduce((m, a) => Math.max(m, a.id || 0), 0) + 1;
        } catch { /* bad or blocked storage: start empty */ }
    }
    function save() {
        try {
            localStorage.setItem(LS_KEY, JSON.stringify({
                annos: st.annos, color: st.color, bright: st.bright, font: st.font,
                circleNm: st.circleNm, anchor: st.anchor,
            }));
        } catch { /* storage blocked */ }
    }

    const hexOf = id => (T.DRAW_COLORS.find(c => c.id === id) || T.DRAW_COLORS[0]).hex;
    const nmPerPx = () => {
        const c = map.getSize();
        const a = map.containerPointToLatLng([c.x / 2, c.y / 2]);
        const b = map.containerPointToLatLng([c.x / 2, c.y / 2 + 100]);
        return Math.abs(a.lat - b.lat) * 60 / 100;
    };
    // Annotation (stored coordinates) <-> pixels.
    const P = (pt, anchor) => {
        if (anchor === 'disp') return { x: pt.x, y: pt.y };
        const p = map.latLngToContainerPoint([pt.lat, pt.lng]);
        return { x: p.x, y: p.y };
    };
    const S = (px, anchor) => {
        if (anchor === 'disp') return { x: Math.round(px.x), y: Math.round(px.y) };
        const ll = map.containerPointToLatLng([px.x, px.y]);
        return { lat: +ll.lat.toFixed(5), lng: +ll.lng.toFixed(5) };
    };
    function toPx(a) {
        const o = { ...a, pts: a.pts.map(p => P(p, a.anchor)) };
        if (a.kind === 'circle') o.rPx = a.anchor === 'map' ? a.rNm / nmPerPx() : a.rPx;
        return o;
    }
    function fromPx(c) {
        const o = { ...c, pts: c.pts.map(p => S(p, c.anchor)) };
        if (c.kind === 'circle') {
            if (c.anchor === 'map') { o.rNm = Math.max(T.CIRCLE_MIN_NM, Math.min(T.CIRCLE_MAX_NM, Math.round(c.rPx * nmPerPx()))); delete o.rPx; }
            else o.rPx = Math.round(c.rPx);
        }
        return o;
    }
    function handlePos(c) {
        if (c.kind === 'rect') return { x: Math.min(c.pts[0].x, c.pts[1].x) - HANDLE - 2, y: Math.min(c.pts[0].y, c.pts[1].y) - HANDLE - 2 };
        if (c.kind === 'circle') return { x: c.pts[0].x - c.rPx * 0.75 - HANDLE, y: c.pts[0].y - c.rPx * 0.75 - HANDLE };
        if (c.kind === 'text') return { x: c.pts[0].x - HANDLE - 3, y: c.pts[0].y - HANDLE + 2 };
        return { x: c.pts[0].x - HANDLE - 2, y: c.pts[0].y - HANDLE - 2 };
    }

    // ── Rendering ──
    function el(tag, attrs, parent) {
        const e = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
        if (parent) parent.appendChild(e);
        return e;
    }
    function drawShape(g, c, color, label) {
        const sw = 1.5;
        if (c.kind === 'rect') {
            const x = Math.min(c.pts[0].x, c.pts[1].x), y = Math.min(c.pts[0].y, c.pts[1].y);
            el('rect', { x, y, width: Math.abs(c.pts[1].x - c.pts[0].x), height: Math.abs(c.pts[1].y - c.pts[0].y), fill: 'none', stroke: color, 'stroke-width': sw }, g);
        } else if (c.kind === 'circle') {
            el('circle', { cx: c.pts[0].x, cy: c.pts[0].y, r: Math.max(1, c.rPx), fill: 'none', stroke: color, 'stroke-width': sw }, g);
            // Radius in NM at the center, map-anchored circles only (5.2.9).
            if (c.anchor === 'map' && label) {
                const nm = Math.round(c.rPx * nmPerPx());
                const t = el('text', { x: c.pts[0].x, y: c.pts[0].y + 4, fill: color, 'text-anchor': 'middle', 'font-size': 12, class: 'eram-draw-text' }, g);
                t.textContent = String(nm);
            }
        } else if (c.kind === 'line') {
            el('polyline', { points: c.pts.map(p => `${p.x},${p.y}`).join(' '), fill: 'none', stroke: color, 'stroke-width': sw }, g);
        } else if (c.kind === 'text') {
            const px = T.annoFontPx(c.font);
            const t = el('text', { x: c.pts[0].x, y: c.pts[0].y, fill: color, 'font-size': px, class: 'eram-draw-text' }, g);
            String(c.text || '').split('\n').forEach((line, i) => {
                const s = el('tspan', { x: c.pts[0].x, dy: i ? px * 1.2 : 0 }, t);
                s.textContent = line || ' ';
            });
        }
    }
    let raf = 0;
    function render() {
        raf = 0;
        if (!svg) return;
        while (svg.firstChild) svg.removeChild(svg.firstChild);
        const groups = {};
        for (const c of T.DRAW_COLORS) groups[c.id] = el('g', { opacity: T.annoOpacity(st.bright[c.id]) }, svg);
        const moving = st.comp && st.comp.origId;
        for (const a of st.annos) {
            const c = toPx(a);
            drawShape(groups[a.color] || groups.green, c, hexOf(a.color), true);
            if (st.menuOpen && a.id !== moving) {
                const h = handlePos(c);
                const hg = el('g', { class: 'eram-draw-handle', 'data-id': a.id }, svg);
                el('rect', { x: h.x, y: h.y, width: HANDLE, height: HANDLE, fill: '#000', stroke: '#FFFFFF', 'stroke-width': 1 }, hg);
                const t = el('text', { x: h.x + HANDLE / 2, y: h.y + HANDLE - 2, fill: '#FFFFFF', 'text-anchor': 'middle', 'font-size': 9, class: 'eram-draw-text' }, hg);
                t.textContent = a.anchor === 'map' ? 'M' : 'D';
            }
        }
        // The annotation being composed or moved draws white (5.2.6, 5.2.7).
        if (st.comp && st.comp.pts.length) drawShape(svg, st.comp, '#FFFFFF', true);
    }
    function schedule() { if (!raf) raf = requestAnimationFrame(render); }

    // ── Composition ──
    function cursorPx(e) {
        const r = map.getContainer().getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    function setCapture(on) {
        if (!capture) return;
        capture.style.display = on ? 'block' : 'none';
    }
    function cancel() {
        st.comp = null;
        if (textBox) { textBox.remove(); textBox = null; }
        setCapture(!!st.mode && st.mode !== 'del');
        schedule();
    }
    function commit() {
        const c = st.comp;
        if (!c) return;
        const ok = c.kind === 'line' ? c.pts.length >= 2
            : c.kind === 'text' ? !!String(c.text || '').trim()
            : c.kind === 'circle' ? c.rPx >= 2
            : Math.abs(c.pts[1].x - c.pts[0].x) >= 2 && Math.abs(c.pts[1].y - c.pts[0].y) >= 2;
        if (ok) {
            const a = fromPx(c);
            delete a.phase; delete a.off; delete a.origId;
            if (c.origId) {
                const i = st.annos.findIndex(x => x.id === c.origId);
                if (i >= 0) st.annos[i] = { ...a, id: c.origId };
            } else if (st.annos.length < T.DRAW_MAX) {
                st.annos.push({ ...a, id: st.nextId++ });
            } else opts.reject?.('200 ANNOTATIONS');
            save();
        }
        st.comp = null;
        if (textBox) { textBox.remove(); textBox = null; }
        // A new annotation leaves its button active for the next one; a move ends.
        setCapture(!!st.mode && st.mode !== 'del');
        schedule();
        opts.changed?.();
    }
    function startNew(kind, p) {
        const base = { kind, anchor: st.anchor, color: st.color, pts: [] };
        if (kind === 'rect') st.comp = { ...base, pts: [p, { ...p }], phase: 'size' };
        else if (kind === 'circle') {
            st.comp = st.anchor === 'map'
                ? { ...base, pts: [p], rPx: st.circleNm / nmPerPx(), phase: 'move', off: { x: 0, y: 0 } }     // O SIZE radius
                : { ...base, pts: [p], rPx: 1, phase: 'size' };
        } else if (kind === 'line') st.comp = { ...base, pts: [p, { ...p }], phase: 'line' };
        else if (kind === 'text') openText(p, { ...base, font: st.font, text: '' });
        schedule();
    }
    function openText(p, comp) {
        st.comp = { ...comp, pts: [p], phase: 'text' };
        textBox = document.createElement('textarea');
        textBox.className = 'eram-draw-input';
        textBox.rows = 1;
        textBox.value = comp.text || '';
        const px = T.annoFontPx(comp.font);
        textBox.style.cssText = `left:${p.x}px;top:${p.y - px}px;font-size:${px}px;`;
        map.getContainer().appendChild(textBox);
        L.DomEvent.disableClickPropagation(textBox);
        textBox.addEventListener('keydown', ev => {
            ev.stopPropagation();
            if (ev.key === 'Escape') { ev.preventDefault(); cancel(); return; }
            if (ev.key === 'Enter') {
                const lines = textBox.value.split('\n').length;
                if (ev.shiftKey && lines < T.TEXT_MAX_LINES) return;   // new line
                ev.preventDefault();
                st.comp.text = T.clipText(textBox.value);
                commit();
            }
        });
        textBox.addEventListener('input', () => {
            const v = T.clipText(textBox.value);
            if (v !== textBox.value.toUpperCase()) textBox.value = v;
            textBox.rows = Math.min(T.TEXT_MAX_LINES, textBox.value.split('\n').length);
        });
        textBox.focus();
        setTimeout(() => textBox && textBox.focus(), 0);
    }
    function onMove(e) {
        const c = st.comp;
        if (!c) return;
        const p = cursorPx(e);
        if (c.phase === 'size') {
            if (c.kind === 'rect') c.pts[1] = p;
            else if (c.kind === 'circle') c.rPx = Math.hypot(p.x - c.pts[0].x, p.y - c.pts[0].y);
        } else if (c.phase === 'move') {
            const off = c.off || { x: 0, y: 0 };
            const dx = p.x - off.x - c.pts[0].x, dy = p.y - off.y - c.pts[0].y;
            for (const q of c.pts) { q.x += dx; q.y += dy; }
        } else if (c.phase === 'line') {
            c.pts[c.pts.length - 1] = p;
        }
        schedule();
    }
    function onDown(e) {
        if (e.button !== 0 && e.button !== 1) return;
        e.preventDefault(); e.stopPropagation();
        const p = cursorPx(e);
        const c = st.comp;
        if (!c) {
            if (e.button === 0 && st.mode && st.mode !== 'del') startNew(st.mode, p);
            return;
        }
        if (c.phase === 'text') { if (e.button === 1) { st.comp.text = T.clipText(textBox ? textBox.value : c.text); commit(); } return; }
        if (e.button === 1) { commit(); return; }
        // Left-click steps the composition (5.2.6, 5.2.8, 5.3.4).
        if (c.phase === 'size') { c.phase = 'move'; c.off = { x: p.x - c.pts[0].x, y: p.y - c.pts[0].y }; if (c.kind === 'rect') c.off = { x: 0, y: 0 }; }
        else if (c.phase === 'move' && (c.kind === 'rect' || c.kind === 'circle')) c.phase = 'size';
        else if (c.phase === 'line') {
            if (c.pts.length - 1 >= T.LINE_MAX_SEGMENTS) { opts.reject?.('29 SEGMENTS'); return; }
            c.pts.push({ ...p });
        }
        schedule();
    }
    function onHandle(e) {
        const hg = e.target.closest('.eram-draw-handle');
        if (!hg || st.comp) return;
        if (e.button !== 0 && e.button !== 1) return;
        e.preventDefault(); e.stopPropagation();
        const id = +hg.getAttribute('data-id');
        const a = st.annos.find(x => x.id === id);
        if (!a) return;
        if (e.button === 1) {
            if (st.mode === 'del') {
                st.annos = st.annos.filter(x => x.id !== id);
                st.mode = null;
            } else {
                a.color = st.color;                     // 5.2.5
                if (a.kind === 'text') a.font = st.font; // 5.3.2
            }
            save(); schedule(); opts.changed?.();
            return;
        }
        if (st.mode) return;   // 5.2.7: only with every other annotation button off
        const c = toPx(a);
        c.origId = id;
        c.pts = c.pts.map(q => ({ ...q }));
        const p = cursorPx(e);
        c.phase = 'move';
        c.off = { x: p.x - c.pts[0].x, y: p.y - c.pts[0].y };
        st.comp = c;
        setCapture(true);
        schedule();
    }

    function init(m, o) {
        map = m; opts = o || {};
        load();
        const cont = map.getContainer();
        svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('class', 'eram-draw-svg');
        cont.appendChild(svg);
        capture = document.createElement('div');
        capture.className = 'eram-draw-capture';
        cont.appendChild(capture);
        L.DomEvent.disableClickPropagation(capture);
        L.DomEvent.disableScrollPropagation(capture);
        capture.addEventListener('mousedown', onDown);
        capture.addEventListener('mousemove', onMove);
        capture.addEventListener('contextmenu', e => e.preventDefault());
        svg.addEventListener('mousedown', onHandle);
        svg.addEventListener('contextmenu', e => e.preventDefault());
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && (st.comp || st.mode || st.delAllArmed)) {
                st.mode = null; st.delAllArmed = false; cancel(); opts.changed?.();
            }
        }, true);
        map.on('move zoom viewreset resize', schedule);
        schedule();
    }

    // ── Toolbar API ──
    function setMode(m) {
        if (st.comp) cancel();
        st.mode = st.mode === m ? null : m;
        st.delAllArmed = false;
        setCapture(!!st.mode && st.mode !== 'del');
        schedule();
    }
    function setMenuOpen(open) {
        if (st.menuOpen === open) return;
        st.menuOpen = open;
        if (!open) { st.mode = null; st.delAllArmed = false; cancel(); }
        svg?.classList.toggle('menu-open', open);
        schedule();
    }
    function cycleColor(dir) {
        const i = T.DRAW_COLORS.findIndex(c => c.id === st.color);
        st.color = T.DRAW_COLORS[(i + (dir || 1) + T.DRAW_COLORS.length) % T.DRAW_COLORS.length].id;
        save();
    }
    function bump(key, d, lo, hi) { st[key] = Math.max(lo, Math.min(hi, st[key] + d)); save(); }
    function brightStep(d) { st.bright[st.color] = Math.max(0, Math.min(100, st.bright[st.color] + d)); save(); schedule(); }
    function delAll() {
        if (!st.delAllArmed) { if (st.comp) cancel(); st.mode = null; setCapture(false); st.delAllArmed = true; return; }
        st.annos = []; st.delAllArmed = false; save(); schedule();
    }
    // Circle Location Text Box (5.5): a map-anchored circle of the current radius at a point.
    function circleAt(lat, lng) {
        if (st.annos.length >= T.DRAW_MAX) return false;
        st.annos.push({ id: st.nextId++, kind: 'circle', anchor: 'map', color: st.color, pts: [{ lat: +lat.toFixed(5), lng: +lng.toFixed(5) }], rNm: st.circleNm });
        save(); schedule();
        return true;
    }

    window.EramDraw = {
        init, setMode, setMenuOpen, cycleColor, brightStep, delAll, circleAt,
        mode: () => st.mode,
        delAllArmed: () => st.delAllArmed,
        anchor: () => st.anchor,
        toggleAnchor: () => { st.anchor = st.anchor === 'map' ? 'disp' : 'map'; save(); },
        color: () => st.color,
        colorHex: () => hexOf(st.color),
        bright: () => st.bright[st.color],
        font: () => st.font,
        fontStep: d => bump('font', d, T.FONT_MIN, T.FONT_MAX),
        fontDefault: () => { st.font = T.FONT_DEFAULT; save(); },
        circleNm: () => st.circleNm,
        circleStep: d => bump('circleNm', d, T.CIRCLE_MIN_NM, T.CIRCLE_MAX_NM),
        count: () => st.annos.length,
        reload: () => { load(); schedule(); },
    };
})();
