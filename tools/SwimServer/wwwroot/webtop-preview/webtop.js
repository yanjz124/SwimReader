// Desktop preview (/preview/webtop): the home page as the Red Hat GNOME desktop of the TMU
// workstation (/tfm/ws). Every page the home page links to is an application, started from the
// Applications menu or a desktop launcher; the TMU workstation is one of them. The PREVIEW button
// on the top panel picks how an application opens, so the three can be compared:
//   window  its own browser window, sized to the screen (named so a second start reuses it, and
//           the ERAM scope and EDST use the names shared/eram-link.js gives them, so the
//           two-window sector station still pairs up)
//   desk    a window on this desktop (the workstation's X frame), listed on the bottom panel
//   kiosk   full screen, one at a time; a pull-down bar at the top center goes back to the
//           desktop, which keeps the others running
// Nothing here changes the pages themselves. Framed pages see a minimal window.TfmWs host, so
// the pages that load shared/ws-embed.js drop their site navigation as they do in /tfm/ws.
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const qs = new URLSearchParams(location.search);
    const MODE_KEY = 'webtopPreview.mode';
    let mode = qs.get('open') || localStorage.getItem(MODE_KEY) || 'window';
    if (!['window', 'desk', 'kiosk'].includes(mode)) mode = 'window';

    // kind: scope (a radar replica), tool (another replica), wsicon (the TMU workstation), web.
    // win: the browser window name in mode window. match: URLs that belong to the application.
    const GROUPS = [
        { name: 'Scopes', apps: [
            { k: 'eram', name: 'ERAM', kind: 'scope eram', url: '/eram', win: 'eram-rside', match: /^\/eram(\/scope)?\/?$/ },
            { k: 'edst', name: 'EDST (ERAM D-Side)', kind: 'tool', url: '/eram/edst', win: 'eram-dside', match: /^\/eram\/edst/ },
            { k: 'stars', name: 'STARS', kind: 'scope', url: '/stars', match: /^\/stars(\/|$)/ },
            { k: 'asdex', name: 'ASDE-X', kind: 'scope asdex', url: '/asdex', match: /^\/asdex(\/|$)/ },
        ] },
        { name: 'Traffic Management', apps: [
            { k: 'tmu', name: 'TMU Workstation', kind: 'wsicon', url: '/tfm/ws', match: /^\/tfm\/ws/ },
        ] },
        { name: 'Tower', apps: [
            { k: 'fdio', name: 'FDIO', kind: 'tool', url: '/fdio', match: /^\/fdio/ },
            { k: 'tdls', name: 'TDLS', kind: 'tool', url: '/tdls', match: /^\/tdls(\/|$)/ },
            { k: 'dsp', name: 'Departure Spacing Program', kind: 'tool', url: '/dsp/phl', match: /^\/dsp\// },
        ] },
        { name: 'Flights', apps: [
            { k: 'track', name: 'Track a Flight', kind: 'web', url: '/track', match: /^\/track(\/|$)/ },
            { k: 'table', name: 'Flight Table', kind: 'web', url: '/flight-table', match: /^\/flight-table/ },
            { k: 'nas', name: 'NAS Map', kind: 'web', url: '/nas', match: /^\/nas(\/|$)/ },
            { k: 'dispatch', name: 'Route Finder', kind: 'web', url: '/dispatch', match: /^\/dispatch/ },
            { k: 'heatmap', name: 'Traffic Heatmap', kind: 'web', url: '/heatmap', match: /^\/heatmap/ },
            { k: 'incidents', name: 'Incident Archive', kind: 'web', url: '/incidents', match: /^\/incidents/ },
        ] },
        { name: 'Airports and Weather', apps: [
            { k: 'airport', name: 'Airport Ops', kind: 'web', url: '/airport', match: /^\/airport(\/|$)/ },
            { k: 'itws', name: 'ITWS', kind: 'web', url: '/itws', match: /^\/itws/ },
        ] },
        { name: 'Research', apps: [
            { k: 'airlines', name: 'Airline Research', kind: 'web', url: '/airlines', match: /^\/airlines/ },
            { k: 'airports', name: 'Airport Research', kind: 'web', url: '/airports', match: /^\/airports/ },
            { k: 'aircraft', name: 'Aircraft DB', kind: 'web', url: '/aircraft', match: /^\/aircraft/ },
            { k: 'scratch', name: 'Scratchpads', kind: 'web', url: '/scratchpads', match: /^\/scratchpads/ },
            { k: 'api', name: 'API Reference', kind: 'web', url: '/api-docs/', match: /^\/api-docs/ },
        ] },
    ];
    const APPS = {};
    GROUPS.forEach(g => g.apps.forEach(a => { APPS[a.k] = a; }));
    const appFor = path => Object.values(APPS).find(a => a.match && a.match.test(path));

    // running instances: { app, url, mode, w (browser window) | el+frame (desk/kiosk), min }
    const runs = [];
    const running = k => runs.filter(r => r.app.k === k && alive(r));
    const alive = r => r.mode !== 'window' || (r.w && !r.w.closed);

    // ── Desktop launchers ──────────────────────────────────────────────────
    const ON_DESKTOP = ['eram', 'edst', 'stars', 'asdex', 'tmu', 'fdio', 'tdls', 'dsp', 'track', 'table', 'nas'];
    function renderIcons() {
        const box = $('icons');
        box.replaceChildren();
        for (const k of ON_DESKTOP) {
            const a = APPS[k];
            const d = document.createElement('div');
            d.className = 'dicon';
            d.tabIndex = 0;
            d.innerHTML = `<div class="img ${a.kind}"></div><div class="lbl"></div>`;
            d.querySelector('.lbl').textContent = a.name;
            d.title = 'Double-click to open';
            d.addEventListener('pointerdown', () => { box.querySelectorAll('.sel').forEach(x => x.classList.remove('sel')); d.classList.add('sel'); });
            d.addEventListener('dblclick', () => launch(a));
            d.addEventListener('keydown', e => { if (e.key === 'Enter') launch(a); });
            box.appendChild(d);
        }
    }
    $('desk').addEventListener('pointerdown', e => {
        if (e.target.id === 'desk' || e.target.id === 'icons') $('icons').querySelectorAll('.sel').forEach(x => x.classList.remove('sel'));
    });

    // ── Panel menus (drawn as tfmws/ws.js draws them) ──────────────────────
    const pmenuEl = $('pmenu');
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let menuOwner = null;
    function hideMenu() {
        pmenuEl.hidden = true; pmenuEl.innerHTML = '';
        document.querySelectorAll('.pmenu.open').forEach(b => b.classList.remove('open'));
        document.querySelectorAll('.gmenu.subm').forEach(m => m.remove());
        menuOwner = null;
    }
    // items: [label, fn | items[], {dis}] | '-' | ['#', heading]
    function renderMenu(el, items, x, y) {
        el.innerHTML = '';
        for (const it of items) {
            if (it === '-') { el.insertAdjacentHTML('beforeend', '<div class="gsep"></div>'); continue; }
            const [label, fn, o = {}] = it;
            if (label === '#') { el.insertAdjacentHTML('beforeend', `<div class="ghead">${esc(fn)}</div>`); continue; }
            const d = document.createElement('div');
            d.className = 'gi' + (o.dis ? ' dis' : '') + (Array.isArray(fn) ? ' sub' : '');
            d.innerHTML = esc(label);
            if (!o.dis) {
                const depth = +el.dataset.depth || 0;
                const drop = () => document.querySelectorAll('.gmenu.subm').forEach(m => { if (+m.dataset.depth > depth) m.remove(); });
                if (Array.isArray(fn)) {
                    d.addEventListener('pointerenter', () => {
                        el.querySelectorAll(':scope > .gi.open').forEach(g => g.classList.remove('open'));
                        drop();
                        d.classList.add('open');
                        const r = d.getBoundingClientRect();
                        const sm = document.createElement('div');
                        sm.className = 'gmenu subm';
                        sm.dataset.depth = depth + 1;
                        document.body.appendChild(sm);
                        renderMenu(sm, fn, r.right - 2, r.top - 3);
                    });
                } else {
                    d.addEventListener('pointerenter', drop);
                    d.addEventListener('click', () => { hideMenu(); fn(); });
                }
            }
            el.appendChild(d);
        }
        el.hidden = false;
        el.style.left = '0px'; el.style.top = '0px';
        const r = el.getBoundingClientRect();
        el.style.left = Math.max(0, Math.min(x, innerWidth - r.width - 2)) + 'px';
        el.style.top = Math.max(0, Math.min(y, innerHeight - r.height - 2)) + 'px';
    }
    const MODES = { window: 'Own Browser Window', desk: 'Window on This Desktop', kiosk: 'Full Screen (Kiosk)' };
    const modeItems = () => Object.entries(MODES).map(([k, l]) => [(mode === k ? '\u25CF ' : '\u2003') + l, () => setMode(k)]);
    const PANEL_MENUS = {
        apps: () => GROUPS.map(g => [g.name, g.apps.map(a => [a.name, () => launch(a)])]),
        places: () => [
            ['Home Folder', null, { dis: true }], ['Desktop', null, { dis: true }], ['Computer', null, { dis: true }],
            '-', ['Network Servers', null, { dis: true }],
        ],
        system: () => [
            ['Preferences', [['Open Applications As', modeItems()]]],
            '-',
            ['Classic Home Page', () => { location.href = '/'; }],
            ['Log Out...', () => { location.href = '/'; }],
        ],
        preview: () => [['#', 'Open applications as'], ...modeItems(), '-', ['Current Home Page', () => { location.href = '/'; }]],
    };
    function openPanelMenu(btn) {
        if (menuOwner === btn) { hideMenu(); return; }
        hideMenu();
        menuOwner = btn;
        btn.classList.add('open');
        const r = btn.getBoundingClientRect();
        renderMenu(pmenuEl, PANEL_MENUS[btn.dataset.menu](), r.left, r.bottom);
    }
    document.querySelectorAll('.pmenu').forEach(b => {
        b.addEventListener('click', () => openPanelMenu(b));
        b.addEventListener('pointerenter', () => { if (menuOwner && menuOwner !== b) openPanelMenu(b); });
    });
    document.addEventListener('pointerdown', e => { if (!e.target.closest('.gmenu') && !e.target.closest('.pmenu')) hideMenu(); });
    function setMode(m) {
        mode = m;
        localStorage.setItem(MODE_KEY, m);
        $('previewBtn').textContent = 'PREVIEW: open as ' + MODES[m];
    }

    function end(r) {
        if (r.mode === 'window') { try { r.w.close(); } catch { /* ignore */ } }
        else if (r.mode === 'desk') closeWin(r);
        else closeKiosk(r);
        const i = runs.indexOf(r); if (i >= 0) runs.splice(i, 1);
        paintTasks();
    }

    // ── Launch ─────────────────────────────────────────────────────────────
    function launch(a, url) {
        url = url || a.url;
        const one = running(a.k).find(r => r.url === url);
        if (one) {                                 // starting it again brings the running one forward
            if (one.mode === 'window') one.w.focus();
            else if (one.mode === 'desk') { restore(one); focusWin(one); }
            else showKiosk(one);
            return one;
        }
        let r;
        if (mode === 'window') r = openWindow(a, url);
        else if (mode === 'desk') r = openDesk(a, url);
        else r = openKiosk(a, url);
        if (r) runs.push(r);
        paintTasks();
        return r;
    }

    function alertBlocked() {
        const t = document.createElement('div');
        t.className = 'wsload';
        t.textContent = 'The browser blocked the new window. Allow pop-ups for this site, or pick another way to open applications under PREVIEW.';
        $('desk').appendChild(t);
        setTimeout(() => t.remove(), 6000);
    }
    function openWindow(a, url) {
        const W = screen.availWidth, H = screen.availHeight;
        const name = a.win || 'swim-' + a.k;
        const w = window.open(url, name, `popup,left=${screen.availLeft || 0},top=${screen.availTop || 0},width=${W},height=${H}`);
        if (!w) { alertBlocked(); return null; }
        return { app: a, url, mode: 'window', w };
    }

    // ── Kiosk ──────────────────────────────────────────────────────────────
    const kiosk = $('kiosk');
    let kioskOn = null;
    function openKiosk(a, url) {
        const f = document.createElement('iframe');
        f.src = url;
        kiosk.appendChild(f);
        const r = { app: a, url, mode: 'kiosk', frame: f };
        hookFrame(r);
        showKiosk(r);
        return r;
    }
    function showKiosk(r) {
        kioskOn = r;
        kiosk.hidden = false;
        kiosk.querySelectorAll('iframe').forEach(f => { f.hidden = f !== r.frame; });
        $('ktitle').textContent = r.app.name;
        const de = document.documentElement;
        if (!document.fullscreenElement && de.requestFullscreen) de.requestFullscreen().catch(() => {});
        // Show the bar briefly so the way back is discoverable, then tuck it away.
        const bar = kiosk.querySelector('.kbar');
        bar.classList.add('show');
        setTimeout(() => bar.classList.remove('show'), 2500);
        try { r.frame.focus(); } catch { /* ignore */ }
    }
    function hideKiosk() {
        kiosk.hidden = true; kioskOn = null;
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
    function closeKiosk(r) {
        r.frame.remove();
        if (kioskOn === r) hideKiosk();
    }
    $('kback').onclick = hideKiosk;
    $('kclose').onclick = () => { if (kioskOn) end(kioskOn); };
    $('kpop').onclick = () => {
        const r = kioskOn; if (!r) return;
        let url = r.url;
        try { url = r.frame.contentWindow.location.pathname + r.frame.contentWindow.location.search; } catch { /* ignore */ }
        end(r);
        const w = openWindow(r.app, url);
        if (w) runs.push(w);
    };

    // ── Webtop windows ─────────────────────────────────────────────────────
    const desk = $('desk'), tasks = $('tasks'), shield = $('shield');
    let z = 10, focused = null, cascade = 0;
    const SVG = {
        menu: '<svg viewBox="0 0 11 11"><rect x="1.5" y="4" width="8" height="3" fill="none" stroke="#000"/></svg>',
        min: '<svg viewBox="0 0 11 11"><rect x="2" y="8" width="7" height="2" fill="#000"/></svg>',
        max: '<svg viewBox="0 0 11 11"><rect x="1.5" y="1.5" width="8" height="8" fill="none" stroke="#000"/><rect x="1.5" y="1.5" width="8" height="2" fill="#000"/></svg>',
        close: '<svg viewBox="0 0 11 11"><path d="M2 2L9 9M9 2L2 9" stroke="#000" stroke-width="2"/></svg>',
    };
    function openDesk(a, url) {
        const el = document.createElement('div');
        el.className = 'xw' + (a.kind === 'web' ? ' browser' : '');
        el.innerHTML = `<div class="xt"><button class="m" title="Window Menu">${SVG.menu}</button><div class="xbar"><span></span></div>
            <button class="n" title="Minimize">${SVG.min}</button><button class="x" title="Maximize">${SVG.max}</button><button class="c" title="Close">${SVG.close}</button></div>
            <div class="xbody"></div><div class="xh e"></div><div class="xh s"></div><div class="xh se"></div>`;
        const f = document.createElement('iframe');
        f.src = url;
        el.querySelector('.xbody').appendChild(f);
        const W = desk.clientWidth, H = desk.clientHeight;
        // Scopes and the workstation open filling the screen, as the real ones do; web pages cascade.
        const big = a.kind !== 'web';
        const w = big ? W - 40 : Math.min(1100, W - 260), h = big ? H - 30 : Math.min(760, H - 40);
        const off = 24 * (cascade++ % 8);
        Object.assign(el.style, { left: (big ? 20 : 220 + off) + 'px', top: (big ? 10 : 20 + off) + 'px', width: w + 'px', height: h + 'px' });
        desk.appendChild(el);
        const r = { app: a, url, mode: 'desk', el, frame: f, min: false, title: a.name };
        hookFrame(r);
        el.addEventListener('pointerdown', () => focusWin(r), true);
        el.querySelector('.n').onclick = () => minimize(r);
        el.querySelector('.x').onclick = () => toggleMax(r);
        el.querySelector('.c').onclick = () => end(r);
        el.querySelector('.m').onclick = () => toggleMax(r);
        drag(el.querySelector('.xbar'), r, 'move');
        el.querySelector('.xbar').ondblclick = () => toggleMax(r);
        ['e', 's', 'se'].forEach(d => drag(el.querySelector('.xh.' + d), r, d));
        paint(r);
        focusWin(r);
        if (big && a.kind !== 'web') toggleMax(r);
        return r;
    }
    function paint(r) {
        if (r.el) r.el.querySelector('.xbar span').textContent = r.title || r.app.name;
    }
    function focusWin(r) {
        if (!r || !r.el) return;
        focused = r;
        r.el.style.zIndex = ++z;
        desk.querySelectorAll('.xw').forEach(x => x.classList.toggle('focus', x === r.el));
        paintTasks();
    }
    function minimize(r) { r.min = true; r.el.hidden = true; if (focused === r) focused = null; paintTasks(); }
    function restore(r) { r.min = false; r.el.hidden = false; focusWin(r); }
    function toggleMax(r) {
        const el = r.el;
        if (el.classList.contains('max')) {
            el.classList.remove('max');
            Object.assign(el.style, r.prev || {});
        } else {
            r.prev = { left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height };
            el.classList.add('max');
            Object.assign(el.style, { left: '0px', top: '0px', width: '100%', height: '100%' });
        }
    }
    function closeWin(r) { r.el.remove(); if (focused === r) focused = null; }
    function drag(handle, r, how) {
        handle.addEventListener('pointerdown', e => {
            if (e.button !== 0 || r.el.classList.contains('max')) return;
            e.preventDefault();
            const el = r.el, sx = e.clientX, sy = e.clientY;
            const x0 = el.offsetLeft, y0 = el.offsetTop, w0 = el.offsetWidth, h0 = el.offsetHeight;
            shield.hidden = false;
            shield.style.cursor = how === 'move' ? 'default' : getComputedStyle(handle).cursor;
            const mv = ev => {
                const dx = ev.clientX - sx, dy = ev.clientY - sy;
                if (how === 'move') {
                    el.style.left = Math.max(-w0 + 80, Math.min(desk.clientWidth - 80, x0 + dx)) + 'px';
                    el.style.top = Math.max(0, Math.min(desk.clientHeight - 20, y0 + dy)) + 'px';
                } else {
                    if (how.includes('e')) el.style.width = Math.max(200, w0 + dx) + 'px';
                    if (how.includes('s')) el.style.height = Math.max(80, h0 + dy) + 'px';
                }
            };
            const up = () => { shield.hidden = true; window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
            window.addEventListener('pointermove', mv);
            window.addEventListener('pointerup', up);
        });
    }
    function paintTasks() {
        const desks = runs.filter(r => r.mode === 'desk');
        tasks.replaceChildren();
        for (const r of desks) {
            const b = document.createElement('button');
            b.className = 'task' + (r === focused && !r.min ? ' active' : '') + (r.min ? ' min' : '');
            b.textContent = r.title || r.app.name;
            b.onclick = () => { if (r.min) restore(r); else if (r === focused) minimize(r); else focusWin(r); };
            tasks.appendChild(b);
        }
    }
    $('showDesk').onclick = () => {
        const vis = runs.filter(r => r.mode === 'desk' && !r.min);
        if (vis.length) vis.forEach(minimize); else runs.filter(r => r.mode === 'desk').forEach(restore);
    };

    // ── Framed pages ───────────────────────────────────────────────────────
    // A link inside a framed page that belongs to another application opens that application
    // (the scope's own window.open of EDST included) instead of a stray browser window.
    function hookFrame(r) {
        r.frame.addEventListener('load', () => {
            let cw;
            try { cw = r.frame.contentWindow; cw.document; } catch { return; }
            const t = cw.document.title;
            if (r.mode === 'desk' && t) { r.title = t; paint(r); paintTasks(); }
            if (r.mode === 'kiosk' && kioskOn === r && t) $('ktitle').textContent = t;
            const native = cw.open.bind(cw);
            cw.open = function (u, name, feat) {
                const a = u && appFor(new URL(u, cw.location.href).pathname);
                if (a && a !== r.app && mode !== 'window') { const n = launch(a, u); return n && n.frame ? n.frame.contentWindow : null; }
                return native(u, name, feat);
            };
        });
    }
    const runOf = cw => runs.find(r => r.frame && r.frame.contentWindow === cw);
    // The host pages that load shared/ws-embed.js look for (they then hide their site navigation).
    window.TfmWs = {
        isWs: true,
        focus(cw) { const r = runOf(cw); if (r && r.mode === 'desk') focusWin(r); },
        title(cw, t) { const r = runOf(cw); if (r && t) { r.title = t; paint(r); paintTasks(); } },
        link(href, cw) {
            const u = new URL(href, location.href);
            const a = appFor(u.pathname);
            // a link within the same application (a picker opening its scope) stays in its window
            if (!a || (runOf(cw) && runOf(cw).app === a)) return false;
            launch(a, u.pathname + u.search);
            return true;
        },
        close(cw) { const r = runOf(cw); if (r) end(r); },
        minimize(cw) { const r = runOf(cw); if (r && r.mode === 'desk') minimize(r); },
        isMinimized(cw) { const r = runOf(cw); return !!(r && (r.min || (r.mode === 'kiosk' && kioskOn !== r))); },
        key() { return false; },
    };

    // ── Feed status and clock on the top panel ─────────────────────────────
    async function status() {
        const el = $('feed');
        try {
            const s = await (await fetch('/api/stats')).json();
            const live = s.liveFeed !== false && s.connected;
            el.className = 'pfeed ' + (live ? 'ok' : 'bad');
            el.textContent = (s.liveFeed === false ? 'FEED OFF' : live ? 'LIVE' : 'OFFLINE') + '  ' + (s.flights || 0).toLocaleString() + ' flights';
            el.title = s.liveFeed === false ? 'Live SWIM feed disabled on this host: ' + (s.feedBlocked || '') : 'SWIM feed';
        } catch { el.className = 'pfeed bad'; el.textContent = 'NO SERVER'; }
    }
    status();
    setInterval(status, 30000);
    function tick() {
        const d = new Date();
        const z = String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0') + 'Z';
        $('clock').textContent = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + ', ' +
            d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '   ' + z;
    }
    tick(); setInterval(tick, 10000);
    // A window the user closed by itself drops off the list.
    setInterval(() => {
        const dead = runs.filter(r => !alive(r));
        if (dead.length) dead.forEach(r => runs.splice(runs.indexOf(r), 1));
    }, 2000);

    renderIcons(); setMode(mode); paintTasks();
    const auto = qs.get('app');
    if (auto && APPS[auto]) launch(APPS[auto]);
})();
