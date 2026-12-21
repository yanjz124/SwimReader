// FSM Flight List window: the window, its View menu and the Rename Window, Add/Remove Columns,
// Group Flights and Sort Flights dialogs.
//
// Sources: the "Using FSM to find Arrival Fix Balancing Candidates" brief (NAS Operations, June
// 2020: the View menu, the Group Flights dialog and the grouped tree with counts), and the March
// 2012 FSM refresher (the menu on an FCA flight list, the Add/Remove Columns dialog). Field
// names and descriptions are the ADL File Specification v14.1's. Rows in docs/fidelity/fsm.md.
//
// The window is built once and only its parts are redrawn, so an open dialog survives the
// page's minute refresh. Menus and dialogs live inside the window, so they travel with it when
// the TMU workstation lifts it into a desktop window of its own.
(function () {
    'use strict';
    const LS_COLS = 'fsm.fl.cols.v1';
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const hhmm = t => new Date(t).toISOString().slice(11, 16).replace(':', '');
    const ddhm = t => `${new Date(t).toISOString().slice(8, 10)}/${hhmm(t)}`;

    let H = null;          // host page helpers: status(k), preTime(pre, fed, t), onClose()
    let box = null, cur = null;
    let name = null;       // Rename Window
    let sorts = null;      // [{ k, desc }]; null = the default for the list's side
    let groups = [];       // [{ k, desc, bin }]
    let node = '';         // selected group path ('' = *ALL*)
    const open = new Set();
    let pendingKey = null; // for a sort reset when the side changes

    // ADL v14.1 names and descriptions. `t` marks a time field (Group Flights offers 15/30/60).
    const FIELDS = [
        { k: 'ACID', d: 'NAS Aircraft ID', v: f => f.cs },
        { k: 'TYPE', d: 'Aircraft Type', v: f => f.type },
        { k: 'ORIG', d: 'Origin Airport', v: (f, c) => c.arr ? f.other : c.apt },
        { k: 'DEST', d: 'Destination Airport', v: (f, c) => c.arr ? c.apt : f.other },
        { k: 'DCENTR', d: 'Departure Center', v: (f, c) => c.arr ? f.ctr : null },
        { k: 'ACENTR', d: 'Arrival Center', v: (f, c) => c.arr ? null : f.ctr },
        { k: 'ETD', d: 'Estimated Time of Departure', t: true, v: f => f.etd, h: f => f.etd ? H.preTime(f.etdPre, f.etdFed, f.etd) : '-' },
        { k: 'ETA', d: 'Estimated Time of Arrival', t: true, v: f => f.eta, h: f => f.eta ? H.preTime(f.etaPre, f.etaFed, f.eta) : '-' },
        { k: 'CTD', d: 'Controlled Time of Departure', t: true, v: f => f.edct },
        { k: 'CTL_TYPE', d: 'Control Type', v: f => f.ctl },
        { k: 'DFIX', d: 'Departure Fix', v: f => f.dfix },
        { k: 'AFIX', d: 'Arrival Fix', v: f => f.afix },
        { k: 'USR', d: 'User Category', v: f => f.uc },
        { k: 'CTG', d: 'Aircraft Category', v: f => f.ac },
        { k: 'MAJOR', d: 'Major Carrier', v: f => f.car },
        { k: 'Status', d: 'Bar Graph status (FSM legend)', v: f => H.status(f.st).arr,
          h: f => `<i style="background:${H.status(f.st).col}"></i>${esc(H.status(f.st).arr)}` },
    ];
    const FK = Object.fromEntries(FIELDS.map(f => [f.k, f]));
    // The columns of the 2020 DFW flight list, then CTD and our status.
    const BASE = ['ACID', 'TYPE', 'ETD', 'ETA', 'DCENTR', 'ORIG', 'AFIX', 'DFIX', 'DEST', 'CTD', 'Status'];
    const lsGet = () => { try { const v = JSON.parse(localStorage.getItem(LS_COLS)); return Array.isArray(v) && v.every(k => FK[k]) && v.length ? v : null; } catch { return null; } };
    let cols = lsGet() || BASE.slice();

    const val = (f, k) => FK[k].v(f, cur);
    function cellText(f, k) {
        const x = val(f, k);
        if (x == null || x === '') return '-';
        return FK[k].t ? ddhm(x) : String(x);
    }
    function cmp(a, b, k) {
        const x = val(a, k), y = val(b, k);
        if (x == null || x === '') return (y == null || y === '') ? 0 : 1;   // blanks last
        if (y == null || y === '') return -1;
        if (FK[k].t) return Date.parse(x) - Date.parse(y);
        return String(x).localeCompare(String(y));
    }
    const sortSpec = () => sorts || [{ k: cur && cur.arr ? 'ETA' : 'ETD', desc: false }];
    function sorted(rows) {
        const sp = sortSpec();
        return rows.slice().sort((a, b) => {
            for (const s of sp) { const c = cmp(a, b, s.k); if (c) return s.desc ? -c : c; }
            return 0;
        });
    }
    // A group key: the value, or for a time field its 15/30/60 minute bin.
    function gkey(f, g) {
        const x = val(f, g.k);
        if (x == null || x === '') return '-';
        if (!FK[g.k].t) return String(x);
        const ms = g.bin * 60000, t = Math.floor(Date.parse(x) / ms) * ms;
        return ddhm(t);
    }

    // ── window skeleton ────────────────────────────────────────────────────────
    function build() {
        box.innerHTML = `<div class="fsm-wt"><span class="fl-name"></span><button type="button" class="fsm-x" data-a="close" title="Close">&times;</button></div>
            <div class="fsm-mb fl-mb"></div>
            <div class="fsm-tb fl-tb">
                <button type="button" class="fsm-ic" data-a="save" title="Save" aria-label="Save"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M1 1h10l2 2v10H1z" fill="#2a3a8a"/><rect x="3" y="1" width="7" height="4" fill="#ddd"/><rect x="3" y="8" width="8" height="5" fill="#fff"/></svg></button><button type="button" class="fsm-ic" data-a="print" title="Print" aria-label="Print"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="3" y="1" width="8" height="4" fill="#fff" stroke="#333"/><rect x="1" y="5" width="12" height="5" fill="#777" stroke="#333"/><rect x="3" y="8" width="8" height="5" fill="#fff" stroke="#333"/></svg></button>
            </div>
            <div class="fsm-title fl-head"></div>
            <fieldset class="fl-info"><legend>Current Info</legend><div class="fl-data"></div><div class="fl-filt"></div></fieldset>
            <div class="fl-split"><div class="fl-tree" hidden></div><div class="fl-scroll"></div></div>
            <div class="fl-foot"></div>
            <div class="fsm-menu fl-menu" hidden></div>
            <div class="fl-dlgs"></div>`;
        const mb = box.querySelector('.fl-mb');
        for (const [k, m] of Object.entries(MENUS)) {
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'fsm-mi'; b.dataset.m = k; b.innerHTML = m.label;
            b.addEventListener('click', e => { e.stopPropagation(); menuOn === b ? closeMenu() : openMenu(b); });
            b.addEventListener('mouseenter', () => { if (menuOn && menuOn !== b) openMenu(b); });
            mb.appendChild(b);
        }
        box.addEventListener('click', e => {
            const a = e.target.closest('[data-a]');
            if (menuOn && !e.target.closest('.fl-menu')) closeMenu();
            if (!a) return;
            if (a.dataset.a === 'close') H.onClose();
            else if (a.dataset.a === 'save') saveCsv();
            else if (a.dataset.a === 'print') box.ownerDocument.defaultView.print();
        });
        box.querySelector('.fl-scroll').addEventListener('click', e => {
            const th = e.target.closest('th[data-k]');
            if (!th) return;
            // A header click makes that column the first sort key (again: reverses it); the
            // previous first key becomes the second, as the arrows in the screenshots suggest.
            const k = th.dataset.k, sp = sortSpec().slice();
            if (sp[0] && sp[0].k === k) sp[0] = { k, desc: !sp[0].desc };
            else { const rest = sp.filter(s => s.k !== k); sorts = [{ k, desc: false }, ...rest].slice(0, 3); draw(); return; }
            sorts = sp; draw();
        });
        const tree = box.querySelector('.fl-tree');
        // Each click redraws the tree, so a double click is read from the click's own count
        // (a dblclick event would land on the replaced node's parent).
        tree.addEventListener('click', e => {
            const li = e.target.closest('[data-p]');
            if (!li) return;
            const p = li.dataset.p;
            if (e.detail >= 2 || e.target.closest('.fl-tw')) {
                if (p) open.has(p) ? open.delete(p) : open.add(p);
                if (e.detail >= 2) { draw(); return; }
            }
            node = p; draw();
        });
        box.addEventListener('keydown', e => {
            if (e.key === 'Escape') {
                if (menuOn) { closeMenu(); e.stopPropagation(); return; }
                const d = [...box.querySelectorAll('.fl-dlg')].pop();
                if (d) { d.remove(); e.stopPropagation(); }
            }
        });
        box.ownerDocument.addEventListener('keydown', e => {
            if (box.hidden || !(e.ctrlKey || e.metaKey) || e.altKey) return;
            // Ctrl+G Group Flights. Ctrl+W, R and L belong to the browser and are not taken.
            if (e.key.toLowerCase() === 'g') { e.preventDefault(); dlgGroup(); }
        });
    }

    // ── View menu (2020 brief, 2012 refresher) ─────────────────────────────────
    const MENUS = {
        file: { label: 'File', items: [
            ['Save...', saveCsv],
            ['Print...', () => box.ownerDocument.defaultView.print()],
            null,
            ['Close', () => H.onClose()],
        ] },
        view: { label: 'View', items: [
            ['Rename Window', () => dlgRename(), 'Ctrl+W'],
            null,
            ['Add/Remove Columns', () => dlgColumns()],
            null,
            ['Group Flights', () => dlgGroup(), 'Ctrl+G'],
            ['Sort Flights', () => dlgSort()],
            ['Apply Filter', null, 'Ctrl+R'],
            ['Clear Filter', null, 'Ctrl+L'],
            null,
            ['Flight Info', null],
            ['Flight Detail', null],
        ] },
        list: { label: 'Flight List', items: [] },
        help: { label: 'Help', items: [] },
    };
    let menuOn = null;
    function closeMenu() { const m = box.querySelector('.fl-menu'); m.hidden = true; if (menuOn) menuOn.classList.remove('on'); menuOn = null; }
    function openMenu(btn) {
        closeMenu();
        const m = box.querySelector('.fl-menu');
        const items = MENUS[btn.dataset.m].items;
        m.innerHTML = '';
        if (!items.length) {
            // No source shows what this menu holds.
            const b = document.createElement('button');
            b.type = 'button'; b.disabled = true; b.textContent = '(not documented)';
            m.appendChild(b);
        }
        for (const it of items) {
            if (!it) { m.appendChild(document.createElement('hr')); continue; }
            const b = document.createElement('button');
            b.type = 'button';
            b.innerHTML = `<span>${esc(it[0])}</span>${it[2] ? `<kbd>${it[2]}</kbd>` : ''}`;
            if (!it[1]) b.disabled = true;
            else b.addEventListener('click', () => { closeMenu(); it[1](); });
            m.appendChild(b);
        }
        const r = btn.getBoundingClientRect(), o = box.getBoundingClientRect();
        m.style.left = (r.left - o.left) + 'px';
        m.style.top = (r.bottom - o.top) + 'px';
        m.hidden = false;
        btn.classList.add('on');
        menuOn = btn;
    }

    // ── dialogs ────────────────────────────────────────────────────────────────
    function dialog(id, title, body, cls) {
        const host = box.querySelector('.fl-dlgs');
        const old = host.querySelector('#' + id);
        if (old) old.remove();
        const d = box.ownerDocument.createElement('div');
        d.className = 'fsm-dlg fl-dlg ' + (cls || '');
        d.id = id;
        d.innerHTML = `<div class="fsm-wt">${esc(title)}<button type="button" class="fsm-x" data-x title="Close">&times;</button></div>${body}`;
        host.appendChild(d);
        const o = box.getBoundingClientRect();
        d.style.left = Math.max(4, (o.width - d.offsetWidth) / 2) + 'px';
        d.style.top = '40px';
        d.addEventListener('click', e => { if (e.target.closest('[data-x]')) d.remove(); e.stopPropagation(); if (menuOn) closeMenu(); });
        const t = d.querySelector('.fsm-wt');
        t.addEventListener('pointerdown', e => {
            if (e.target.closest('button')) return;
            const sx = e.clientX - d.offsetLeft, sy = e.clientY - d.offsetTop;
            t.setPointerCapture(e.pointerId);
            const mv = ev => { d.style.left = (ev.clientX - sx) + 'px'; d.style.top = Math.max(0, ev.clientY - sy) + 'px'; };
            const up = () => { t.removeEventListener('pointermove', mv); t.removeEventListener('pointerup', up); };
            t.addEventListener('pointermove', mv); t.addEventListener('pointerup', up);
        });
        const f = d.querySelector('input, select');
        if (f) f.focus();
        return d;
    }

    function dlgRename() {
        const d = dialog('flRename', 'Rename Window', `<div class="fsm-dbody">
            <label>Window Name <input class="fl-rn" value="${esc(name || defaultName())}" size="32"></label>
            <div class="fsm-dbtns"><button type="button" data-ok>OK</button><button type="button" data-x>Cancel</button></div></div>`);
        const ok = () => { const v = d.querySelector('.fl-rn').value.trim(); name = v || null; d.remove(); draw(); };
        d.querySelector('[data-ok]').addEventListener('click', ok);
        d.querySelector('.fl-rn').addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
    }

    // Add/Remove Columns (2012 refresher, slide 16): By Field on the left, Fields Displayed on
    // the right, < and > between them, Up and Down beside the displayed list.
    function dlgColumns() {
        let shown = cols.slice(), selL = null, selR = null;
        const d = dialog('flCols', 'Add/Remove Columns', `<div class="fl-cols">
            <fieldset class="fl-byf"><legend>By Field</legend><div class="fl-ct fl-avail"></div></fieldset>
            <div class="fl-mv"><button type="button" data-m="add" title="Add">&lt;</button><button type="button" data-m="rem" title="Remove">&gt;</button></div>
            <div class="fl-right">
                <fieldset><legend>Current Default</legend><select disabled><option>MANUAL</option></select></fieldset>
                <fieldset><legend>Fields Displayed</legend><div class="fl-ct fl-shown"></div></fieldset>
            </div>
            <div class="fl-ud"><button type="button" data-m="up">Up</button><button type="button" data-m="down">Down</button></div>
            <fieldset class="fl-byg"><legend>By Group</legend><div class="fl-off">Not available: the ADL field groups are not published</div></fieldset>
            <fieldset class="fl-calc"><legend>FSM Calculated</legend><select disabled><option>Select Time</option></select><select disabled><option>-</option></select><select disabled><option>Select Time</option></select></fieldset>
        </div>
        <div class="fsm-dbtns fl-cbtns"><button type="button" data-m="setdef">Set Global Default</button><button type="button" data-m="clrdef">Clear Global Default</button><span></span><button type="button" data-ok>OK</button><button type="button" data-x>Cancel</button></div>`, 'fl-wide');
        const tbl = (ks, sel, cls) => `<table class="fl-t ${cls}"><tr><th>NAME</th><th>FIELD DESCRIPTION</th></tr>${ks.map(k =>
            `<tr data-k="${k}" class="${k === sel ? 'sel' : ''}"><td>${esc(k)}</td><td>${esc(FK[k].d)}</td></tr>`).join('')}</table>`;
        const paint = () => {
            d.querySelector('.fl-avail').innerHTML = tbl(FIELDS.map(f => f.k).filter(k => !shown.includes(k)), selL, 'l');
            d.querySelector('.fl-shown').innerHTML = tbl(shown, selR, 'r');
        };
        paint();
        d.addEventListener('click', e => {
            const tr = e.target.closest('tr[data-k]');
            if (tr) {
                // A double click moves the field across (read from the click count: paint replaces the row).
                const left = !!tr.closest('.l'), k = tr.dataset.k;
                if (e.detail >= 2) {
                    if (left && !shown.includes(k)) { shown.push(k); selR = k; selL = null; }
                    else if (!left && shown.length > 1) { shown = shown.filter(x => x !== k); selL = k; selR = null; }
                } else if (left) selL = k; else selR = k;
                paint(); return;
            }
            const b = e.target.closest('[data-m]');
            if (!b) return;
            const m = b.dataset.m, i = shown.indexOf(selR);
            if (m === 'add' && selL) { shown.push(selL); selR = selL; selL = null; }
            else if (m === 'rem' && i >= 0 && shown.length > 1) { shown.splice(i, 1); selL = selR; selR = null; }
            else if (m === 'up' && i > 0) [shown[i - 1], shown[i]] = [shown[i], shown[i - 1]];
            else if (m === 'down' && i >= 0 && i < shown.length - 1) [shown[i + 1], shown[i]] = [shown[i], shown[i + 1]];
            else if (m === 'setdef') { try { localStorage.setItem(LS_COLS, JSON.stringify(shown)); } catch { /* private window */ } }
            else if (m === 'clrdef') { try { localStorage.removeItem(LS_COLS); } catch { /* private window */ } shown = BASE.slice(); }
            paint();
        });
        d.querySelector('[data-ok]').addEventListener('click', () => { cols = shown; d.remove(); draw(); });
    }

    // Group Flights / Sort Flights: three levels; a level is enabled once the one above it is
    // set. Group Flights adds 15/30/60 for a time field (2020 brief, slide 4).
    function levelsDialog(id, title, cur0, withBins, apply) {
        const lab = ['Group By', 'Then By', 'Then By'];
        const opts = sel => `<option value=""></option>${FIELDS.map(f => `<option value="${f.k}"${f.k === sel ? ' selected' : ''}>${esc(f.k)}</option>`).join('')}`;
        const lv = i => {
            const g = cur0[i] || {};
            return `<fieldset class="fl-lv" data-i="${i}"><legend>${i === 0 ? (withBins ? lab[0] : 'Sort By') : lab[i]}</legend>
                <div class="fl-lvr"><select class="fl-k">${opts(g.k)}</select>
                <span class="fl-dir"><label><input type="radio" name="${id}d${i}" value="a"${g.desc ? '' : ' checked'}> Ascending</label>
                <label><input type="radio" name="${id}d${i}" value="d"${g.desc ? ' checked' : ''}> Descending</label></span></div>
                ${withBins ? `<div class="fl-bins">${[15, 30, 60].map(m => `<label><input type="radio" name="${id}b${i}" value="${m}"${(g.bin || 15) === m ? ' checked' : ''}> ${m}</label>`).join('')}</div>` : ''}
            </fieldset>`;
        };
        const d = dialog(id, title, `<div class="fsm-dbody fl-lvs">${[0, 1, 2].map(lv).join('')}</div>
            <div class="fsm-dbtns fl-gbtns"><button type="button" data-m="clear">Clear All</button><button type="button" disabled>Help</button><button type="button" data-m="apply">Apply</button><button type="button" data-ok>OK</button><button type="button" data-x>Cancel</button></div>`);
        const sync = () => {
            let on = true;
            d.querySelectorAll('.fl-lv').forEach(fs => {
                const k = fs.querySelector('.fl-k').value;
                fs.querySelectorAll('select, input').forEach(x => { x.disabled = !on; });
                if (on) fs.querySelectorAll('.fl-bins input, .fl-dir input').forEach(x => { x.disabled = !k || (x.closest('.fl-bins') && !FK[k].t); });
                fs.classList.toggle('off', !on);
                if (!k) on = false;
            });
        };
        const read = () => {
            const out = [];
            for (const fs of d.querySelectorAll('.fl-lv')) {
                const k = fs.querySelector('.fl-k').value;
                if (!k || fs.querySelector('.fl-k').disabled) break;
                if (out.some(o => o.k === k)) continue;
                const b = fs.querySelector('.fl-bins input:checked');
                out.push({ k, desc: fs.querySelector('.fl-dir input:checked').value === 'd', bin: b ? +b.value : 15 });
            }
            return out;
        };
        d.addEventListener('change', sync);
        sync();
        d.querySelector('[data-m=clear]').addEventListener('click', () => { d.querySelectorAll('.fl-k').forEach(s => { s.value = ''; }); sync(); });
        d.querySelector('[data-m=apply]').addEventListener('click', () => apply(read()));
        d.querySelector('[data-ok]').addEventListener('click', () => { apply(read()); d.remove(); });
    }
    function dlgGroup() {
        levelsDialog('flGroup', 'Group Flights', groups, true, g => {
            groups = g; node = ''; open.clear(); draw();
        });
    }
    function dlgSort() {
        levelsDialog('flSort', 'Sort Flights', sorts || [], false, s => { sorts = s.length ? s.map(x => ({ k: x.k, desc: x.desc })) : null; draw(); });
    }

    // ── drawing ────────────────────────────────────────────────────────────────
    function defaultName() {
        const d = new Date(cur.ts);
        return `Flight List: ${cur.apt} ${d.getUTCFullYear()}/${MON[d.getUTCMonth()]}/${String(d.getUTCDate()).padStart(2, '0')} ${hhmm(cur.ts)} LIVE`;
    }
    // The group tree: *ALL* (n), then a folder per value with its count, nested per level.
    function tree(rows) {
        const lines = [`<div class="fl-n${node === '' ? ' sel' : ''}" data-p=""><i class="fl-f"></i>*ALL* (${rows.length})</div>`];
        const walk = (list, lvl, path, depth) => {
            const g = groups[lvl], m = new Map();
            for (const f of list) { const k = gkey(f, g); if (!m.has(k)) m.set(k, []); m.get(k).push(f); }
            let ks = [...m.keys()].sort((a, b) => a === '-' ? 1 : b === '-' ? -1 : a.localeCompare(b));
            if (g.desc) ks = ks.reverse();
            for (const k of ks) {
                const p = path + '\u0001' + k, last = lvl === groups.length - 1, isOpen = open.has(p);
                lines.push(`<div class="fl-n${node === p ? ' sel' : ''}" data-p="${esc(p)}" style="padding-left:${6 + depth * 16}px">${last ? '<b class="fl-tw"></b>' : `<b class="fl-tw">${isOpen ? '&#9662;' : '&#9656;'}</b>`}<i class="fl-f"></i>${esc(k)} (${m.get(k).length})</div>`);
                if (!last && isOpen) walk(m.get(k), lvl + 1, p, depth + 1);
            }
        };
        if (groups.length) walk(rows, 0, '', 1);
        return `<div class="fl-gtabs">${groups.map((g, i) => `<span style="margin-left:${i * 22}px">${esc(g.k)}${FK[g.k].t ? ' ' + g.bin : ''}</span>`).join('')}</div>` + lines.join('');
    }
    function inNode(f) {
        if (!node) return true;
        const parts = node.split('\u0001').slice(1);
        return parts.every((k, i) => groups[i] && gkey(f, groups[i]) === k);
    }
    function draw() {
        if (!cur) return;
        const all = cur.flights;
        box.querySelector('.fl-name').textContent = name || defaultName();
        box.querySelector('.fl-head').innerHTML = `<b>${esc(cur.apt)}</b><span>${new Date(cur.ts).toISOString().slice(5, 10).replace('-', '/')}/${new Date(cur.ts).getUTCFullYear()}</span><span>${hhmm(cur.ts)}Z</span>`;
        box.querySelector('.fl-data').innerHTML = `<b>Data:</b> ${cur.arr ? 'Arrivals' : 'Departures'}`;
        box.querySelector('.fl-filt').innerHTML = `<b>Filter(s):</b> ${cur.arr ? 'ETA' : 'ETD'} between ${ddhm(cur.start)} and ${ddhm(cur.end)}`;
        const tr = box.querySelector('.fl-tree');
        tr.hidden = !groups.length;
        if (groups.length) {
            if (node && !all.some(inNode)) node = '';
            tr.innerHTML = tree(all);
        }
        const rows = sorted(groups.length ? all.filter(inNode) : all);
        const sp = sortSpec();
        const head = cols.map(k => {
            const i = sp.findIndex(s => s.k === k);
            const ar = i < 0 ? '' : `<span class="fl-ar${i ? ' n' : ''}">${sp[i].desc ? '&#9660;' : '&#9650;'}</span>`;
            return `<th data-k="${k}" title="${esc(FK[k].d)}">${esc(k)}${ar}</th>`;
        }).join('');
        const body = rows.map((f, i) => `<tr><td class="rn">${i + 1}</td>${cols.map(k => {
            if (k === 'ACID') return `<td>${f.cs ? `<a href="/track/${encodeURIComponent(f.cs)}" target="_blank" rel="noopener">${esc(f.cs)}</a>` : '-'}</td>`;
            return `<td>${FK[k].h ? FK[k].h(f) : esc(cellText(f, k))}</td>`;
        }).join('')}</tr>`).join('');
        box.querySelector('.fl-scroll').innerHTML = `<table class="fl-t"><tr><th class="rn"></th>${head}</tr>${body}</table>`;
        box.querySelector('.fl-foot').textContent = `Total flights: ${rows.length}`;
    }

    function saveCsv() {
        if (!cur) return;
        const rows = sorted(groups.length ? cur.flights.filter(inNode) : cur.flights);
        const q = s => /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        const csv = [cols.join(','), ...rows.map(f => cols.map(k => q(cellText(f, k))).join(','))].join('\n');
        const doc = box.ownerDocument, a = doc.createElement('a');
        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        a.download = `flightlist-${cur.apt}-${hhmm(cur.ts)}.csv`;
        doc.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    window.FsmFlightList = {
        /** helpers: { status(k), preTime(pre, fed, t), onClose() } */
        init(el, helpers) { box = el; H = helpers; build(); },
        /** list: { apt, ts, arr, start, end (last minute), flights } */
        show(list) {
            const key = list.arr ? 'a' : 'd';
            if (pendingKey !== null && pendingKey !== key) { sorts = null; groups = []; node = ''; open.clear(); }
            pendingKey = key;
            cur = list;
            box.hidden = false;
            draw();
        },
        hide() { cur = null; box.hidden = true; },
        fields: FIELDS.map(f => f.k),
    };
})();
