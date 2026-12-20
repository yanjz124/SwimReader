// ASDE-X Display Control Bar (DCB).
//
// Layout and behavior follow the fielded ASDE-X DCB as CRC documents it (docs/crc-asdex-reference.md,
// "Display Control Bar", and docs/img/asdex/dcb/*.png): a bar of 14 button columns, two rows each,
// with submenus that replace the main menu until DONE, Esc or Backspace.
//
// Three kinds of button:
//   value   (RANGE 38, VECTOR 10, LDR LNG 2 ...) left-click to select it, then scroll to change it
//           or type a number; Enter or a left-click accepts, Esc puts the old value back.
//   toggle  (VECTOR ON/OFF ...) the active word is drawn yellow.
//   action / submenu.
// A button for something SWIM cannot support, or CRC lists as not simulated, is drawn in the
// lighter gray CRC uses for those (CHG PWD, PLAY BACK) and does nothing.
//
// This file draws the bar and owns the editing state. The scope (scope.js) does the work through
// the `host` object passed to init(); see AsdexScope there.
(function () {
    'use strict';

    let host = null;
    let el = null;
    let menu = 'main';
    let editing = null;      // { key, cell, orig, typed }
    let collapsed = false;   // DCB ON/OFF

    // ── Menus ────────────────────────────────────────────────────────────────
    // A column is one cell spanning both rows, or [top, bottom]. null is an empty cell.
    const na = (label) => ({ label, na: true });

    function menus() {
        const h = host;
        return {
            main: [
                { key: 'range', label: 'RANGE', value: h.get.range, min: 6, max: 300, ratio: 1.1, set: h.set.range },
                [{ label: 'MAP\nRPOS', action: h.mapRpos, armed: h.isRposArmed },
                 { key: 'rotate', label: 'ROTATE', value: h.get.rotate, min: 0, max: 359, step: 5, wrap: true, set: h.set.rotate, hideValue: true }],
                [{ label: 'UNDO', action: h.undo }, { label: 'DEFAULT', action: h.defaults }],
                [na('PREF'), { label: 'DAY/NITE', choice: () => (h.get.night() ? 1 : 0), words: ['DAY', 'NITE'], action: h.toggleNight }],
                [{ label: 'BRITE', menu: 'brite' }, { label: 'CHAR\nSIZE', menu: 'char' }],
                na('SAFETY\nLOGIC'),
                { label: 'TOOLS', menu: 'tools' },
                [{ label: 'VECTOR', toggle: h.get.vectorOn, action: h.toggle.vector },
                 { key: 'vector', label: 'VECTOR', value: h.get.vectorLen, min: 1, max: 20, step: 1, set: h.set.vectorLen }],
                [na('TEMP\nDATA'), { key: 'ldr', label: 'LDR LNG', value: h.get.ldr, min: 1, max: 15, step: 1, set: h.set.ldr }],
                [na('LOCAL'), na('LOCAL')],
                [na('DB\nAREA'), { label: 'DB EDIT', menu: 'dbedit' }],
                [{ label: 'DB', toggle: h.get.dbOn, action: h.toggle.db }, na('INIT\nCNTL')],
                [na('TRK\nSUSP'), na('TERM\nCNTL')],
                [{ label: 'DCB', toggle: () => !collapsed, action: toggleCollapsed }, na('OPER\nMODE')],
            ],
            tools: [
                null,
                { key: 'range', label: 'RANGE', value: h.get.range, min: 6, max: 300, ratio: 1.1, set: h.set.range },
                [{ label: 'MAP\nRPOS', action: h.mapRpos, armed: h.isRposArmed },
                 { key: 'rotate', label: 'ROTATE', value: h.get.rotate, min: 0, max: 359, step: 5, wrap: true, set: h.set.rotate, hideValue: true }],
                [na('NEW\nWINDOW'), na('RESIZE\nWINDOW')],
                [na('DELETE\nWINDOW'), na('WINDOW\nRPOS')],
                [{ label: 'HISTORY', toggle: h.get.histOn, action: h.toggle.history },
                 { key: 'history', label: 'HISTORY', value: h.get.histN, min: 1, max: 7, step: 1, set: h.set.histN }],
                [{ label: 'COAST', toggle: h.get.coastOn, action: h.toggle.coast },
                 { label: 'COAST\nRPOS', action: h.coastRpos }],
                [na('PREVIEW\nRPOS'), na('CSR SPD')],
                na('CSR\nHOME\nON/OFF'),
                [{ label: 'DCB\nTOP', action: () => h.set.dcbPos('top') }, { label: 'DCB\nLEFT', action: () => h.set.dcbPos('left') }],
                [{ label: 'DCB\nRIGHT', action: () => h.set.dcbPos('right') }, { label: 'DCB\nBOTTOM', action: () => h.set.dcbPos('bottom') }],
                [na('CHG\nPWD'), na('PLAY\nBACK')],
                { label: 'DONE', done: true },
                null,
            ],
            brite: [
                null, null,
                britness('holdbars', 'HOLD BARS'),
                britness('surface', 'MVMENT\nAREA'),
                britness('bg', 'BAKGND'),
                britness('track', 'TRACK'),
                britness('db', 'DATA\nBLOCKS'),
                britness('lists', 'LISTS'),
                na('TEMP MAP\nAREAS'),
                na('TEMP MAP\nTEXT'),
                britness('dcb', 'DCB'),
                { label: 'DONE', done: true },
                null, null,
            ],
            char: [
                null, null, null, null,
                { key: 'char-db', label: 'DATA\nBLOCK', value: () => h.get.char('db'), min: 1, max: 6, step: 1, set: (v) => h.set.char('db', v) },
                { key: 'char-dcb', label: 'DCB', value: () => h.get.char('dcb'), min: 1, max: 3, step: 1, set: (v) => h.set.char('dcb', v) },
                { key: 'char-cs', label: 'COAST\nSUSPEND', value: () => h.get.char('cs'), min: 1, max: 6, step: 1, set: (v) => h.set.char('cs', v) },
                na('TEMP DATA'),
                { key: 'char-preview', label: 'PREVIEW\nAREA', value: () => h.get.char('preview'), min: 1, max: 6, step: 1, set: (v) => h.set.char('preview', v) },
                { label: 'DONE', done: true },
                null, null, null, null,
            ],
            dbedit: [
                null, null, null, null,
                { label: 'FULL/PART', choice: () => (h.get.dbField('full') ? 0 : 1), words: ['FULL', 'PART'], action: () => h.toggle.dbField('full') },
                [dbf('alt', 'ALTITUDE'), dbf('type', 'TYPE')],
                [dbf('sens', 'SENSORS'), dbf('cat', 'CAT')],
                [dbf('fix', 'FIX'), dbf('vel', 'VELOCITY')],
                na('SCRATCH\nPAD\nON/OFF'),
                { label: 'DONE', done: true },
                null, null, null, null,
            ],
        };
        function britness(key, label) {
            return { key: 'brite-' + key, label, value: () => h.get.brite(key), min: 1, max: 99, step: 2, set: (v) => h.set.brite(key, v) };
        }
        function dbf(key, label) {
            return { label, toggle: () => h.get.dbField(key), action: () => h.toggle.dbField(key) };
        }
    }

    function toggleCollapsed() {
        collapsed = !collapsed;
        if (collapsed) menu = 'main';
        host.saved();
        render();
    }

    // ── Rendering ────────────────────────────────────────────────────────────
    function esc(s) {
        return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function lines(s) { return esc(s).replace(/\n/g, '<br>'); }

    // Menus are rebuilt on every render, so a cell is recognized by its key, not by identity.
    const isEditing = (c) => !!(editing && c && c.key && editing.cell.key === c.key);

    function cellHtml(c, idx, row, span) {
        // Docked left or right, the bar turns on its side: columns become rows.
        const vert = el && el.classList.contains('dcb-vert');
        const a = idx + 1, b = span ? '1 / span 2' : row + 1;
        const pos = vert ? `grid-row:${a};grid-column:${b}` : `grid-column:${a};grid-row:${b}`;
        if (!c) return `<div class="dcb-cell dcb-empty" style="${pos}"></div>`;
        let text, cls = 'dcb-cell';
        if (c.na) cls += ' dcb-na';
        if (c.value) {
            const ed = isEditing(c);
            const v = ed && editing.typed !== '' ? editing.typed : c.value();
            text = lines(c.label) + (c.hideValue && !ed ? '' : '<br>' + esc(String(v)));
            if (ed) cls += ' dcb-edit';
        } else if (c.toggle) {
            const on = !!c.toggle();
            text = lines(c.label) + '<br>' + (on ? '<span class="dcb-y">ON</span>/OFF' : 'ON/<span class="dcb-y">OFF</span>');
        } else if (c.choice) {
            const i = c.choice();
            text = c.words.map((w, k) => (k === i ? `<span class="dcb-y">${esc(w)}</span>` : esc(w))).join('/');
        } else {
            text = lines(c.label);
        }
        if (c.armed && c.armed()) cls += ' dcb-armed';
        // One inner element, or a flex cell would make every word and <br> its own item.
        return `<div class="${cls}" style="${pos}" data-cell="${idx}:${row}"><span>${text}</span></div>`;
    }

    let cellIndex = {};
    function render() {
        if (!el) return;
        const m = menus();
        el.classList.toggle('dcb-collapsed', collapsed);
        cellIndex = {};
        let html = '';
        if (collapsed) {
            const c = m.main[13][0];
            cellIndex['0:0'] = c;
            html = cellHtml(c, 0, 0, true);
        } else {
            m[menu].forEach((col, i) => {
                if (Array.isArray(col)) {
                    col.forEach((c, r) => { cellIndex[`${i}:${r}`] = c; html += cellHtml(c, i, r, false); });
                } else {
                    cellIndex[`${i}:0`] = col;
                    html += cellHtml(col, i, 0, true);
                }
            });
        }
        el.innerHTML = html;
    }

    // ── Editing ──────────────────────────────────────────────────────────────
    function clamp(c, v) {
        if (c.wrap) { const n = c.max - c.min + 1; return ((v - c.min) % n + n) % n + c.min; }
        return Math.max(c.min, Math.min(c.max, v));
    }
    function startEdit(c) {
        if (editing) commit();
        host.pushUndo();
        editing = { cell: c, orig: c.value(), typed: '' };
        render();
    }
    function commit() {
        if (!editing) return;
        const c = editing.cell;
        if (editing.typed !== '') {
            const n = parseInt(editing.typed, 10);
            if (!isNaN(n)) c.set(clamp(c, n));
        }
        editing = null;
        host.saved();
        render();
    }
    function cancel() {
        if (!editing) return;
        editing.cell.set(editing.orig);
        editing = null;
        render();
    }

    // Find a value cell by key in the current menu, or in main.
    function findCell(key) {
        const m = menus();
        for (const name of [menu, 'main']) {
            for (const col of m[name]) {
                for (const c of (Array.isArray(col) ? col : [col])) if (c && c.key === key) return { c, name };
            }
        }
        return null;
    }

    function click(c) {
        if (!c || c.na) return;
        if (c.value) {
            if (isEditing(c)) commit(); else startEdit(c);
            return;
        }
        if (editing) commit();
        if (c.menu) { menu = c.menu; render(); return; }
        if (c.done) { menu = 'main'; render(); return; }
        if (c.action) {
            if (!c.armed) host.pushUndo();
            c.action();
            host.saved();
            render();
        }
    }

    // ── Public API ───────────────────────────────────────────────────────────
    const api = {
        init(h, saved) {
            host = h;
            if (saved && saved.collapsed) collapsed = true;
            el = document.createElement('div');
            el.id = 'dcb';
            document.body.appendChild(el);
            el.addEventListener('mousedown', (e) => {
                e.stopPropagation();
                if (e.button !== 0) return;
                const cellEl = e.target.closest('[data-cell]');
                if (!cellEl) return;
                e.preventDefault();
                click(cellIndex[cellEl.dataset.cell]);
            });
            // A left-click anywhere off the bar accepts a value being edited.
            document.addEventListener('mousedown', (e) => {
                if (editing && e.button === 0 && !el.contains(e.target)) commit();
            }, true);
            render();
        },
        render,
        state() { return { collapsed }; },
        isEditing() { return !!editing; },
        element() { return el; },

        // Start editing a value button from the keyboard (`/` starts LDR LNG).
        edit(key) {
            const f = findCell(key);
            if (!f) return false;
            if (collapsed) { collapsed = false; }
            menu = f.name;
            startEdit(f.c);
            return true;
        },

        // Returns true when the bar consumed the key.
        handleKey(e) {
            if (editing) {
                if (e.key === 'Enter') { commit(); return true; }
                if (e.key === 'Escape') { cancel(); return true; }
                if (e.key === 'Backspace') { editing.typed = editing.typed.slice(0, -1); render(); return true; }
                if (/^[0-9]$/.test(e.key)) {
                    if (editing.typed.length < 3) editing.typed += e.key;
                    render();
                    return true;
                }
                return true;   // nothing else gets through while a value is selected
            }
            if (menu !== 'main' && (e.key === 'Escape' || e.key === 'Backspace')) {
                menu = 'main';
                render();
                return true;
            }
            return false;
        },

        // Returns true when the bar consumed the wheel event.
        handleWheel(e) {
            if (!editing) return false;
            const c = editing.cell;
            const dir = e.deltaY < 0 ? 1 : -1;
            editing.typed = '';
            const v = c.value();
            // RANGE scales: scrolling up zooms in (a smaller range), by about a tenth a notch.
            const nv = c.ratio
                ? (dir > 0 ? Math.min(v - 1, Math.round(v / c.ratio)) : Math.max(v + 1, Math.round(v * c.ratio)))
                : v + dir * c.step;
            c.set(clamp(c, nv));
            render();
            return true;
        },
    };

    if (typeof window !== 'undefined') window.AsdexDcb = api;
})();
