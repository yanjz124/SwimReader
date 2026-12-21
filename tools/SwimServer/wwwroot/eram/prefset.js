// ERAM PREF SET menu, after FAA TI 6110.100 5.1: up to 20 named snapshots of every display
// setting, invoked from a list, saved with SAVE (a new name creates one, an existing name updates
// it) and removed with DELETE (left-click marks several, middle-click the last one deletes).
//
// Ours: there is no sign-in or password here, so the sets belong to this browser; the sector and
// facility you are working are kept when a set is invoked (the manual's sets are display settings,
// and sign-in is separate, 1.4.8). Invoking reloads the page with the saved settings.
(function () {
    'use strict';
    const T = window.EramTb;
    const LS_KEY = 'eram-prefsets';
    const PREFIXES = ['eram-settings', 'eram.', 'eram-views', 'eram-mcara-view', 'eram-draw', 'eram-range', 'boxPos_', 'checklist-pos-'];

    let panel = null, mode = null, marked = new Set(), msg = '';

    const readAll = () => { try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch { return {}; } };
    const writeAll = o => { try { localStorage.setItem(LS_KEY, JSON.stringify(o)); return true; } catch { return false; } };
    const names = () => Object.keys(readAll()).sort();

    function snapshot() {
        if (typeof saveSettingsToLocalStorage === 'function') saveSettingsToLocalStorage();
        return window.ViewLink ? ViewLink.collectLocal(PREFIXES) : {};
    }
    function save(name) {
        if (!T.validPrefName(name)) { msg = 'NAME 2-10 LETTERS/DIGITS'; return false; }
        const all = readAll();
        if (!all[name] && Object.keys(all).length >= T.PREFSET_MAX) { msg = 'PREF SET LIMIT 20'; return false; }
        const isNew = !all[name];
        all[name] = { ls: snapshot(), saved: new Date().toISOString() };
        if (!writeAll(all)) { msg = 'STORAGE FULL'; return false; }
        msg = `${name} ${isNew ? 'SAVED' : 'UPDATED'}`;
        return true;
    }
    function invoke(name) {
        const set = readAll()[name];
        if (!set) return;
        // Keep the position being worked: a set holds display settings only.
        let cur = {};
        try { cur = JSON.parse(localStorage.getItem('eram-settings') || '{}'); } catch { /* none */ }
        const ls = { ...set.ls };
        if (ls['eram-settings']) {
            try {
                const s = JSON.parse(ls['eram-settings']);
                if (cur.facility !== undefined) s.facility = cur.facility;
                if (cur.sectors !== undefined) s.sectors = cur.sectors;
                ls['eram-settings'] = JSON.stringify(s);
            } catch { /* keep as saved */ }
        }
        window._prefSetLoading = true;
        ViewLink.restoreLocal(ls);
        location.reload();
    }
    function del(list) {
        const all = readAll();
        for (const n of list) delete all[n];
        writeAll(all);
        msg = 'PREFERENCE SET(S) DELETED';
    }

    function close() {
        if (panel) { panel.remove(); panel = null; }
        mode = null; marked.clear(); msg = '';
        document.removeEventListener('mousedown', outside, true);
    }
    function outside(e) {
        if (panel && !panel.contains(e.target) && !e.target.closest('.tb-btn')) close();
    }
    function render() {
        if (!panel) return;
        const list = names();
        const esc = SwimUtil.esc;
        panel.innerHTML =
            list.map(n => `<div class="ps-item${marked.has(n) ? ' ps-marked' : ''}" data-n="${esc(n)}">${esc(n)}</div>`).join('')
            + (list.length ? '' : '<div class="ps-empty">NO PREF SETS</div>')
            + `<div class="ps-item ps-cmd${mode === 'save' ? ' ps-on' : ''}" data-cmd="save">SAVE</div>`
            + `<div class="ps-item ps-cmd${mode === 'delete' ? ' ps-on' : ''}" data-cmd="delete">DELETE</div>`
            + (mode === 'save' ? '<input class="ps-input" maxlength="10" spellcheck="false" autocomplete="off">' : '')
            + (msg ? `<div class="ps-msg">${esc(msg)}</div>` : '');
        const inp = panel.querySelector('.ps-input');
        if (inp) {
            inp.addEventListener('keydown', e => {
                e.stopPropagation();
                if (e.key === 'Escape') { mode = null; msg = ''; render(); return; }
                if (e.key === 'Enter') { if (save(inp.value.trim().toUpperCase())) mode = null; render(); }
            });
            inp.addEventListener('input', () => { inp.value = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
            inp.focus();
            setTimeout(() => inp.isConnected && inp.focus(), 0);
        }
    }
    function onDown(e) {
        if (e.button !== 0 && e.button !== 1) return;
        const it = e.target.closest('.ps-item');
        if (!it) return;
        e.preventDefault(); e.stopPropagation();
        const cmd = it.dataset.cmd, n = it.dataset.n;
        if (cmd) { mode = mode === cmd ? null : cmd; marked.clear(); msg = ''; render(); return; }
        if (mode === 'save') {
            // 5.1.1: pick an existing name to update it.
            const inp = panel.querySelector('.ps-input');
            if (inp) { inp.value = n; inp.focus(); }
            return;
        }
        if (mode === 'delete') {
            // 5.1.4: left-click marks all but the last, middle-click the last deletes them.
            if (e.button === 0) { if (marked.has(n)) marked.delete(n); else marked.add(n); render(); return; }
            marked.add(n); del([...marked]); marked.clear(); mode = null; render(); return;
        }
        invoke(n);
    }

    function toggle(anchorEl) {
        if (panel) { close(); return; }
        panel = document.createElement('div');
        panel.className = 'eram-prefset';
        const r = anchorEl.getBoundingClientRect();
        panel.style.left = r.left + 'px';
        panel.style.top = (r.bottom + 2) + 'px';
        panel.addEventListener('mousedown', onDown);
        panel.addEventListener('contextmenu', e => e.preventDefault());
        document.body.appendChild(panel);
        if (window.L) { L.DomEvent.disableClickPropagation(panel); L.DomEvent.disableScrollPropagation(panel); }
        render();
        setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
    }

    window.EramPrefSet = { toggle, close, isOpen: () => !!panel, names };
})();
