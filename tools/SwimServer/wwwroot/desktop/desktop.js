// The home page (/): the Red Hat GNOME desktop of the TMU workstation (/tfm/ws), holding every
// tool on the site. Two kinds of application:
//   product  a system of its own (ERAM, EDST, STARS, ASDE-X, FDIO, TDLS clearance delivery, DSP).
//            It opens in a browser tab of its own, as a separate console would. ERAM and EDST use the window names shared/eram-link.js
//            gives them, so the two-screen sector station still pairs up.
//            A product with a picker in front of it (ERAM, STARS, ASDE-X) opens the picker as a
//            window here, and the picker's choice opens the product (shared/launch.js).
//   tmu      a TMU workstation tool (TSD, FSM, TGUI...). The workstation's window manager
//            (tfmws/ws.js) runs on this page too, so these open as windows on this desktop with
//            their replica looks (user 12-21: integrate the TMU workstation into the desktop).
//   web      everything else: a Firefox window on this desktop.
// A link or window.open inside any window that points at a product opens the product instead.
// The login screen signs in to the operator view (POST /api/session, the same check as /login);
// Guest goes straight in. Build info and the footnote are on the login screen and in About.
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const lid = a => { a = String(a || '').trim().toUpperCase(); return a.length === 4 && a[0] === 'K' ? a.slice(1) : a; };
    const signedIn = () => /(?:^|;\s*)sv=1(?:;|$)/.test(document.cookie);

    // ── Applications ───────────────────────────────────────────────────────
    // product: { win(url) → window name }   picker: the picker page opened here first.
    // ws: a TMU workstation application key (tfmws/ws.js APPS), opened as a window on this desktop.
    // ask: 'apt' asks for an airport first.
    // svg: the app's own drawing, desktop/icons/{svg}.svg. icon: a shared one drawn in desktop.css.
    const P = (o) => ({ kind: 'product', ...o });
    const W = (o) => ({ kind: 'web', ...o });
    const TMU = (k, name, o) => ({ kind: 'tmu', k: 'ws-' + k, name, ws: k, svg: 'tmu-' + k, ...o });
    const GROUPS = [
        { name: 'Scopes', apps: [
            P({ k: 'eram', name: 'ERAM', svg: 'eram', picker: '/eram', desc: 'En route center radar for any ARTCC sector' }),
            P({ k: 'edst', name: 'EDST', svg: 'edst', url: '/eram/edst', desc: 'ERAM D-side lists, conflict probe and GPD' }),
            P({ k: 'stars', name: 'STARS', svg: 'stars', picker: '/stars', desc: 'Terminal approach radar for any TRACON' }),
            P({ k: 'asdex', name: 'ASDE-X', svg: 'asdex', picker: '/asdex', desc: 'Airport surface radar' }),
        ] },
        { name: 'Traffic Management', apps: [
            TMU('webtop', 'Thin Client Webtop', { k: 'tmu', desc: 'The Secure Global Desktop webtop: start, suspend and end the TSD and FSM' }),
            P({ k: 'tmutab', name: 'TMU Workstation in Its Own Tab', svg: 'tmu-tab', url: '/tfm/ws', desc: 'The workstation as a full desktop of its own' }),
            '-',
            TMU('tsd', 'Traffic Situation Display'), TMU('fsm', 'Flight Schedule Monitor'), TMU('monitor', 'NAS Monitor'),
            TMU('rmt', 'Route Management Tool'),
            '-',
            TMU('tgui', 'TBFM Timeline GUI (TGUI)...'), TMU('pgui', 'TBFM Planview GUI (PGUI)...'), TMU('tbfmboard', 'TBFM Arrival Board...'),
            TMU('tfdm', 'TFDM Surface Manager...'),
            '-',
            TMU('advzy', 'ATCSCC Advisories'), TMU('rtfsa', 'RT-FSA'), TMU('report', 'Metering Report'),
            TMU('accuracy', 'Prediction Accuracy'), TMU('review', 'Demand vs. Capacity Review'),
            TMU('prd', 'Preferred Route Check'), TMU('poet', 'Post-Ops (POET)'), TMU('dvrec', 'Diversion Recovery'),
        ] },
        { name: 'Tower', apps: [
            P({ k: 'fdio', name: 'FDIO', svg: 'fdio', url: '/fdio', desc: 'Flight strip printer and FDIO terminal' }),
            P({ k: 'tdlspos', name: 'TDLS Clearance Delivery...', svg: 'tdls', ask: 'apt', desc: 'TDLS clearance delivery position: PDC and DCL for one airport', url: p => '/tdls/' + lid(p.apt).toLowerCase() + '/position' }),
            P({ k: 'dsp', name: 'Departure Spacing Program', icon: 'tool', url: '/dsp/phl' }),
            '-',
            W({ k: 'tdls', name: 'TDLS Clearances', svg: 'tdls-clearances', url: '/tdls', desc: 'Datalink clearances and tower departures, live or any past day' }),
        ] },
        { name: 'Flights', apps: [
            W({ k: 'track', name: 'Track a Flight', svg: 'track', url: '/track' }),
            W({ k: 'table', name: 'Flight Table', svg: 'table', url: '/flight-table' }),
            W({ k: 'nas', name: 'NAS Map', svg: 'nas', url: '/nas' }),
            W({ k: 'sectors', name: 'Sectors', svg: 'sectors', url: '/sectors' }),
            W({ k: 'dispatch', name: 'Route Finder', svg: 'dispatch', url: '/dispatch' }),
            W({ k: 'heatmap', name: 'Traffic Heatmap', svg: 'heatmap', url: '/heatmap' }),
            W({ k: 'incidents', name: 'Incident Archive', svg: 'incidents', url: '/incidents' }),
        ] },
        { name: 'Airports and Weather', apps: [
            W({ k: 'airport', name: 'Airport Ops', svg: 'airport', url: '/airport' }),
            W({ k: 'itws', name: 'ITWS', svg: 'itws', url: '/itws' }),
        ] },
        { name: 'Research', apps: [
            W({ k: 'airlines', name: 'Airline Research', url: '/airlines', svg: 'airlines' }),
            W({ k: 'airports', name: 'Airport Research', url: '/airports', svg: 'airports' }),
            W({ k: 'aircraft', name: 'Aircraft DB', url: '/aircraft', svg: 'aircraft' }),
            W({ k: 'scratch', name: 'Scratchpads', svg: 'scratch', url: '/scratchpads' }),
            W({ k: 'api', name: 'API Reference', url: '/api-docs/', svg: 'api' }),
        ] },
    ];
    const APPS = {};
    GROUPS.forEach(g => g.apps.forEach(a => { if (a !== '-') APPS[a.k] = a; }));
    const ON_DESKTOP = ['eram', 'edst', 'stars', 'asdex', 'folder:tmu', 'fdio', 'tdlspos', 'track', 'table', 'nas', 'airport'];
    // Down the right edge (user 12-21): the research pages, then a folder for the odds and ends
    // (user: "for the more random ones we can have them in a folder"). '|' starts a new column.
    // The TMU Workstation icon is a folder of every workstation tool (user 12-22: "more than that
    // default page, maybe like a folder with all the tools inside"); the webtop is one item in it.
    const FOLDERS = {
        tools: { name: 'Other Tools', apps: ['scratch', 'incidents', 'sectors', 'heatmap', 'tdls', 'itws', 'api'] },
        tmu: {
            name: 'TMU Workstation', icon: 'folder tmu', w: 640, h: 470,
            desc: 'Every TMU workstation tool: TSD, FSM, TBFM, TFDM and the TFM reports',
            apps: GROUPS.find(g => g.name === 'Traffic Management').apps.filter(a => a !== '-').map(a => a.k),
        },
    };
    const ON_DESKTOP_RIGHT = ['airlines', 'airports', 'aircraft', 'dispatch', 'folder:tools'];

    // Which product a URL belongs to, and the browser tab it opens in. Picker pages
    // (/eram, /stars, /asdex) are not products: they open here.
    function productFor(path) {
        let m;
        if (/^\/eram\/scope/.test(path)) return { win: 'eram-rside' };
        if (/^\/eram\/edst/.test(path)) return { win: 'eram-dside' };
        if ((m = path.match(/^\/stars\/([^/]+)\/([^/?#]+)/))) return { win: 'stars-' + m[2].toLowerCase() };
        if ((m = path.match(/^\/asdex\/([a-z0-9]{3,4})\/?$/i))) return { win: 'asdex-' + m[1].toLowerCase() };
        if (/^\/fdio(\/|$)/.test(path)) return { win: 'fdio' };
        if ((m = path.match(/^\/tdls\/([a-z0-9]+)\/position/i))) return { win: 'tdls-' + m[1].toLowerCase() };
        if ((m = path.match(/^\/dsp\/([a-z0-9]+)/i))) return { win: 'dsp-' + m[1].toLowerCase() };
        if (/^\/tfm\/ws/.test(path)) return { win: 'tfmws' };
        return null;
    }

    // ── Products: a browser tab of their own ───────────────────────────────
    // Named, so starting it again returns to its tab instead of opening another.
    function openProduct(url, name) {
        const u = new URL(url, location.href);
        const p = productFor(u.pathname);
        const w = window.open(u.pathname + u.search + u.hash, name || (p ? p.win : '_blank'));
        if (!w) { blocked(); return null; }
        try { w.focus(); } catch { /* ignore */ }
        return w;
    }
    // A TMU workstation tool: a window of the workstation's window manager, on this desktop.
    function openTmu(k) {
        if (window.TfmWs && window.TfmWs.open && window.TfmWs.open(k)) return;
        openProduct('/tfm/ws?open=' + encodeURIComponent(k), 'tfmws');   // ws.js failed to load
    }
    function blocked() {
        message('Pop-up Blocked', 'The browser blocked a new tab. Allow pop-ups for this site; the scopes each open in a tab of their own.');
    }
    // shared/launch.js in a picker calls this, inside the user's click, so the pop-up is allowed.
    // hostsWs and below: for the TMU workstation's window manager running on this page (tfmws/ws.js).
    window.SwimDesktop = {
        openProduct: (url) => !!openProduct(url),
        hostsWs: true,
        isProduct: path => !!productFor(path),
        openWeb: url => openWeb(url, { app: { name: 'Firefox' } }),
        // one stacking order for both window managers: the next z above `min`
        z: min => { zTop = Math.max(zTop, min || 0) + 1; return zTop; },
        blur() { focused = null; wins.forEach(x => x.el.classList.remove('focus')); paintTasks(); },
    };

    function launch(a, p) {
        if (a.ask && !(p && p[a.ask])) { askAirport(a.name.replace(/\.\.\.$/, ''), v => launch(a, { ...(p || {}), apt: v })); return; }
        if (a.folder) { openFolder(a.folder); return; }
        if (a.ws) { openTmu(a.ws); return; }
        if (a.picker) { openWeb(a.picker, { app: a, x: true }); return; }
        const url = typeof a.url === 'function' ? a.url(p || {}) : a.url;
        if (a.kind === 'product') openProduct(url);
        else openWeb(url, { app: a });
    }

    // ── Windows on the desktop ─────────────────────────────────────────────
    const desk = $('desk'), tasks = $('tasks'), shield = $('shield');
    const wins = [];
    let zTop = 10, focused = null, cascade = 0;
    const ICON = {
        menu: '<svg viewBox="0 0 11 11"><rect x="1.5" y="3.5" width="8" height="4" fill="#fff" stroke="#000"/></svg>',
        min: '<svg viewBox="0 0 11 11"><rect x="1" y="8" width="8" height="2" fill="#000"/></svg>',
        max: '<svg viewBox="0 0 11 11"><rect x="1.5" y="1.5" width="8" height="8" fill="none" stroke="#000"/><rect x="1" y="1" width="9" height="2" fill="#000"/></svg>',
        close: '<svg viewBox="0 0 11 11"><path d="M1.5 1.5 9.5 9.5 M9.5 1.5 1.5 9.5" stroke="#000" stroke-width="2"/></svg>',
    };
    function frame(title, x) {
        const el = document.createElement('div');
        el.className = 'xw' + (x ? '' : ' browser');
        el.innerHTML = `<div class="xt"><button class="bm" title="Window Menu">${ICON.menu}</button><div class="xbar"><span></span></div>` +
            `<button class="bmin" title="Minimize">${ICON.min}</button><button class="bmax" title="Maximize">${ICON.max}</button>` +
            `<button class="bx" title="Close">${ICON.close}</button></div><div class="xbody"></div>` +
            ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(d => `<div class="xh ${d}" data-d="${d}"></div>`).join('');
        const w = { el, title, min: false, max: false };
        el.addEventListener('pointerdown', () => focus(w), true);
        el.querySelector('.bmin').onclick = () => minimize(w);
        el.querySelector('.bmax').onclick = () => toggleMax(w);
        el.querySelector('.bx').onclick = () => close(w);
        el.querySelector('.bm').onclick = ev => { ev.stopPropagation(); windowMenu(w, ev.currentTarget); };
        const bar = el.querySelector('.xbar');
        bar.addEventListener('dblclick', () => toggleMax(w));
        bar.addEventListener('pointerdown', ev => drag(w, ev, null));
        el.querySelectorAll('.xh').forEach(h => h.addEventListener('pointerdown', ev => drag(w, ev, h.dataset.d)));
        const t = document.createElement('button');
        t.className = 'task';
        t.onclick = () => { if (w.min) restore(w); else if (focused === w) minimize(w); else focus(w); };
        w.task = t;
        tasks.appendChild(t);
        desk.appendChild(el);
        wins.push(w);
        return w;
    }
    function place(w, ww, hh) {
        const W0 = desk.clientWidth, H0 = desk.clientHeight;
        ww = Math.min(ww, W0 - 20); hh = Math.min(hh, H0 - 20);
        const off = 26 * (cascade++ % 8);
        Object.assign(w.el.style, { left: Math.max(4, Math.min(W0 - ww - 4, 230 + off)) + 'px', top: (12 + off) + 'px', width: ww + 'px', height: hh + 'px' });
    }
    // A Firefox window (x: false) or a plain X window (x: true, the pickers).
    function openWeb(url, o = {}) {
        const w = frame(o.app ? o.app.name : 'Mozilla Firefox', !!o.x);
        w.app = o.app || null;
        const body = w.el.querySelector('.xbody');
        if (!o.x) {
            body.insertAdjacentHTML('beforeend',
                '<div class="ffm"><span><u>F</u>ile</span><span><u>E</u>dit</span><span><u>V</u>iew</span><span>Hi<u>s</u>tory</span>' +
                '<span><u>B</u>ookmarks</span><span><u>T</u>ools</span><span><u>H</u>elp</span></div>' +
                '<div class="ffn"><button class="fb" title="Back">&#9664;</button><button class="ff" title="Forward">&#9654;</button>' +
                '<button class="fr" title="Reload">&#8635;</button><button class="fh" title="Home">&#8962;</button>' +
                '<input class="fu" spellcheck="false" aria-label="Location">' +
                '<button class="ft" title="Open this page in a new tab of your browser">Open in New Tab</button></div>');
        }
        const fr = document.createElement('iframe');
        fr.src = url;
        body.classList.add('loading');   // a Loading... note until the page is in (desktop.css)
        body.appendChild(fr);
        w.frame = fr; w.home = url;
        if (!o.x) {
            body.insertAdjacentHTML('beforeend', `<div class="ffs"><span class="fst">Loading...</span><span>${esc(location.host)}</span></div>`);
            const u = body.querySelector('.fu');
            body.querySelector('.fb').onclick = () => { try { fr.contentWindow.history.back(); } catch { /* ignore */ } };
            body.querySelector('.ff').onclick = () => { try { fr.contentWindow.history.forward(); } catch { /* ignore */ } };
            body.querySelector('.fr').onclick = () => { try { fr.contentWindow.location.reload(); } catch { fr.src = w.home; } };
            body.querySelector('.fh').onclick = () => { fr.src = w.home; };
            body.querySelector('.ft').onclick = () => popOut(w);
            u.addEventListener('keydown', e => {
                if (e.key !== 'Enter') return;
                let t;
                try { t = new URL(u.value.trim(), location.href); } catch { return; }
                if (t.origin !== location.origin) { window.open(t.href, '_blank', 'noopener'); return; }
                if (productFor(t.pathname)) { openProduct(t.href); return; }
                fr.src = t.pathname + t.search + t.hash;
            });
        }
        fr.addEventListener('load', () => { body.classList.remove('loading'); hookFrame(w); });
        const big = o.x;
        place(w, big ? 1100 : 1120, big ? 760 : 780);
        paint(w);
        focus(w);
        return w;
    }
    function hookFrame(w) {
        let cw, doc;
        try { cw = w.frame.contentWindow; doc = cw.document; } catch { return; }
        w.docTitle = doc.title || '';
        if (!w.el.classList.contains('browser')) { /* X window: title from the page */ }
        else {
            const u = w.el.querySelector('.fu'); if (u) u.value = cw.location.href;
            const st = w.el.querySelector('.fst'); if (st) st.textContent = 'Done';
        }
        paint(w);
        // Links and window.open toward a product open the product in its own window.
        doc.addEventListener('click', e => {
            if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
            const a = e.target.closest && e.target.closest('a[href]');
            if (!a) return;
            let u;
            try { u = new URL(a.href, cw.location.href); } catch { return; }
            if (u.origin === location.origin && productFor(u.pathname)) { e.preventDefault(); e.stopPropagation(); openProduct(u.href); }
        }, true);
        const native = cw.open.bind(cw);
        cw.open = function (u, name, feat) {
            try {
                const t = new URL(u, cw.location.href);
                if (t.origin === location.origin && productFor(t.pathname)) return openProduct(t.href);
            } catch { /* fall through */ }
            return native(u, name, feat);
        };
    }
    function paint(w) {
        let t = w.docTitle || w.title;
        if (w.el.classList.contains('browser')) t = (w.docTitle ? w.docTitle + ' - ' : '') + 'Mozilla Firefox';
        w.el.querySelector('.xbar span').textContent = t;
        w.task.textContent = t;
        w.task.title = t;
        paintTasks();
    }
    function paintTasks() {
        for (const w of wins) {
            w.task.className = 'task' + (w === focused && !w.min ? ' active' : '') + (w.min ? ' min' : '');
        }
    }
    function focus(w) {
        if (!w) return;
        hideMenu();
        focused = w;
        if (window.TfmWs && window.TfmWs.blur) window.TfmWs.blur();
        w.el.style.zIndex = ++zTop;
        wins.forEach(x => x.el.classList.toggle('focus', x === w));
        paintTasks();
    }
    function minimize(w) { w.min = true; w.el.hidden = true; if (focused === w) focused = null; paintTasks(); }
    function restore(w) { w.min = false; w.el.hidden = false; focus(w); }
    function toggleMax(w) {
        const el = w.el;
        if (w.max) { w.max = false; el.classList.remove('max'); Object.assign(el.style, w.prev); }
        else {
            w.prev = { left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height };
            w.max = true; el.classList.add('max');
            Object.assign(el.style, { left: '0px', top: '0px', width: '100%', height: '100%' });
        }
    }
    function close(w) {
        w.el.remove(); w.task.remove();
        wins.splice(wins.indexOf(w), 1);
        if (focused === w) focused = null;
        paintTasks();
    }
    function drag(w, e, dir) {
        if (e.button !== 0 || w.max) return;
        e.preventDefault();
        focus(w);
        const el = w.el, sx = e.clientX, sy = e.clientY;
        const x0 = el.offsetLeft, y0 = el.offsetTop, w0 = el.offsetWidth, h0 = el.offsetHeight;
        shield.hidden = false;
        shield.style.cursor = dir ? dir + '-resize' : 'default';
        const mv = ev => {
            const dx = ev.clientX - sx, dy = ev.clientY - sy;
            if (!dir) {
                el.style.left = Math.max(-w0 + 80, Math.min(desk.clientWidth - 80, x0 + dx)) + 'px';
                el.style.top = Math.max(0, Math.min(desk.clientHeight - 20, y0 + dy)) + 'px';
                return;
            }
            let x = x0, y = y0, ww = w0, hh = h0;
            if (dir.includes('e')) ww = Math.max(220, w0 + dx);
            if (dir.includes('s')) hh = Math.max(90, h0 + dy);
            if (dir.includes('w')) { ww = Math.max(220, w0 - dx); x = x0 + w0 - ww; }
            if (dir.includes('n')) { hh = Math.max(90, h0 - dy); y = Math.max(0, y0 + h0 - hh); }
            Object.assign(el.style, { left: x + 'px', top: y + 'px', width: ww + 'px', height: hh + 'px' });
        };
        // pointercancel too: the browser can take a touch over, and a shield left up blocks every tap.
        const up = () => {
            shield.hidden = true;
            removeEventListener('pointermove', mv);
            removeEventListener('pointerup', up);
            removeEventListener('pointercancel', up);
        };
        addEventListener('pointermove', mv);
        addEventListener('pointerup', up);
        addEventListener('pointercancel', up);
    }
    $('showDesk').onclick = () => {
        const ws = window.TfmWs && window.TfmWs.minimizeAll ? window.TfmWs : null;
        const vis = wins.filter(w => !w.min);
        if (vis.length || (ws && ws.visible())) { vis.forEach(minimize); if (ws) ws.minimizeAll(); }
        else { wins.forEach(restore); if (ws) ws.restoreAll(); }
    };

    // GTK dialogs drawn by the desktop itself (no iframe).
    function dialog(title, html, ww, hh) {
        const w = frame(title, true);
        w.el.classList.add('dlg');
        w.el.querySelector('.xbody').innerHTML = html;
        const W0 = desk.clientWidth, H0 = desk.clientHeight;
        Object.assign(w.el.style, { left: Math.round((W0 - ww) / 2) + 'px', top: Math.round((H0 - hh) / 3) + 'px', width: ww + 'px', height: hh + 'px' });
        paint(w); focus(w);
        return w;
    }
    function message(title, text) {
        const w = dialog(title, `<div class="gdlg"><div>${esc(text)}</div><div class="gbtns"><button class="ok">OK</button></div></div>`, 420, 160);
        w.el.querySelector('.ok').onclick = () => close(w);
    }
    function askAirport(title, done) {
        const w = dialog(title, `<form class="gdlg"><label>Airport: <input class="v" maxlength="4" spellcheck="false" autocomplete="off"></label>
            <div class="note">An airport identifier, such as PHL or KPHL.</div>
            <div class="gbtns"><button type="button" class="no">Cancel</button><button type="submit">OK</button></div></form>`, 360, 170);
        const f = w.el.querySelector('form'), v = w.el.querySelector('.v');
        v.focus();
        w.el.querySelector('.no').onclick = () => close(w);
        f.onsubmit = e => { e.preventDefault(); const a = v.value.trim(); if (!a) return; close(w); done(a); };
    }
    let build = { commit: '', when: '' };
    function about() {
        const op = signedIn();
        const w = dialog('About SwimReader', `<div class="gdlg about">
            <div class="abig">SwimReader</div>
            <div>Live FAA SWIM data: en route, terminal, surface, traffic flow and terminal weather.</div>
            <div class="abuild${op ? ' op' : ''}">Build ${esc(build.commit || '?')}${build.when ? ', ' + esc(build.when) : ''}</div>
            <div class="note">Parts of this program were built with AI-assisted development. Functionality may be incorrect.</div>
            <div class="warn">NOT FOR OPERATIONAL USE. For situational awareness and reference only.</div>
            <div class="gbtns"><button class="ok">Close</button></div></div>`, 470, 250);
        w.el.querySelector('.ok').onclick = () => close(w);
    }
    async function loadBuild() {
        try {
            const v = await (await fetch('/api/version')).json();
            build.commit = v.commit || '';
            if (v.commitTime) {
                const d = new Date(v.commitTime);
                build.when = d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
            }
        } catch { /* keep the dashes */ }
        $('lbuild').textContent = 'build ' + (build.commit || '--') + (build.when ? ', ' + build.when : '');
    }

    // ── Menus ──────────────────────────────────────────────────────────────
    const pmenuEl = $('pmenu');
    let menuOwner = null;
    function hideMenu() {
        pmenuEl.hidden = true; pmenuEl.innerHTML = '';
        document.querySelectorAll('.pmenu.open').forEach(b => b.classList.remove('open'));
        document.querySelectorAll('.gmenu.subm').forEach(m => m.remove());
        menuOwner = null;
    }
    // items: [label, fn | items[], {dis}] | '-'
    function renderMenu(el, items, x, y) {
        el.innerHTML = '';
        for (const it of items) {
            if (it === '-') { el.insertAdjacentHTML('beforeend', '<div class="gsep"></div>'); continue; }
            const [label, fn, o = {}] = it;
            const d = document.createElement('div');
            d.className = 'gi' + (o.dis ? ' dis' : '') + (Array.isArray(fn) ? ' sub' : '');
            d.innerHTML = (o.check !== undefined ? '<span class="gck">' + (o.check ? '\u2713' : '') + '</span>' : '') + esc(label);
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
    // The page this window shows, moved to a real tab of the user's browser.
    function popOut(w) {
        let url = w.home;
        try { url = w.frame.contentWindow.location.href; } catch { /* keep home */ }
        window.open(url, '_blank');
        close(w);
    }
    function windowMenu(w, btn) {
        hideMenu();
        menuOwner = btn;
        const r = btn.getBoundingClientRect();
        const items = [
            [w.min ? 'Restore' : 'Minimize', () => (w.min ? restore(w) : minimize(w))],
            [w.max ? 'Unmaximize' : 'Maximize', () => toggleMax(w)],
        ];
        if (w.frame) items.push('-', ['Open in New Tab', () => popOut(w)]);
        items.push('-', ['Close', () => close(w)]);
        renderMenu(pmenuEl, items, r.left, r.bottom);
    }
    // Full screen (user 12-24, for an iPad). iPadOS Safari has element full screen only under the
    // webkit prefix before 16.4; iPhone Safari has none at all, so the item is grayed there.
    const fsRoot = document.documentElement;
    const fsSupported = () => !!(fsRoot.requestFullscreen || fsRoot.webkitRequestFullscreen);
    const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
    function toggleFullScreen() {
        try {
            if (fsElement()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
            else if (fsRoot.requestFullscreen) { const r = fsRoot.requestFullscreen(); if (r && r.catch) r.catch(() => {}); }
            else fsRoot.webkitRequestFullscreen();
        } catch (e) { /* refused, e.g. not from a tap */ }
    }

    const PANEL_MENUS = {
        apps: () => GROUPS.map(g => [g.name, g.apps.map(a => (a === '-' ? '-' : [a.name, () => launch(a)]))]),
        places: () => [
            ['Home Folder', null, { dis: true }], ['Desktop', null, { dis: true }], ['Computer', null, { dis: true }],
            '-', ['Network Servers', null, { dis: true }],
        ],
        system: () => [
            ...(signedIn() ? [['Administration', [['Server Monitor', () => openWeb('/sysmon', { x: true, app: { name: 'Server Monitor' } })]]], '-'] : []),
            ...(window.TfmWs && window.TfmWs.menu ? [['TMU Workstation', window.TfmWs.menu()], '-'] : []),
            ['Card Home Page', () => { location.href = '/cards'; }],
            ['Dark Theme', () => window.SwimGtk.setDark(!window.SwimGtk.dark()), { check: window.SwimGtk.dark() }],
            ['Full Screen', toggleFullScreen, { check: !!fsElement(), dis: !fsSupported() }],
            '-',
            ['About SwimReader', about],
            '-',
            signedIn() ? ['Log Out...', logout] : ['Log In...', () => showLogin(true)],
        ],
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
        b.addEventListener('pointerenter', e => { if (e.pointerType !== 'touch' && menuOwner && menuOwner.classList.contains('pmenu') && menuOwner !== b) openPanelMenu(b); });
    });
    document.addEventListener('pointerdown', e => { if (!e.target.closest('.gmenu') && !e.target.closest('.pmenu') && !e.target.closest('.bm')) hideMenu(); });
    addEventListener('keydown', e => { if (e.key === 'Escape') hideMenu(); });

    // ── Desktop launchers ──────────────────────────────────────────────────
    // A desktop folder: a file-manager window of launchers, one per folder.
    function folderApp(f) {
        const d = FOLDERS[f];
        return { k: 'folder:' + f, name: d.name, icon: d.icon || 'folder', desc: d.desc || 'A folder of the smaller tools', folder: f };
    }
    function openFolder(f) {
        const def = FOLDERS[f];
        const open = wins.find(w => w.folder === f);
        if (open) { if (open.min) restore(open); else focus(open); return; }
        const w = frame(def.name, true);
        w.folder = f;
        w.el.classList.add('fm');
        const body = w.el.querySelector('.xbody');
        body.innerHTML = `<div class="fmloc"><span class="fmcrumb"></span></div><div class="fmview"></div>` +
            `<div class="fmstat">${def.apps.length} items</div>`;
        body.querySelector('.fmcrumb').textContent = def.name;
        const view = body.querySelector('.fmview');
        for (const k of def.apps) view.appendChild(launcher(APPS[k], view));
        view.addEventListener('pointerdown', e => { if (e.target === view) view.querySelectorAll('.sel').forEach(x => x.classList.remove('sel')); });
        place(w, def.w || 470, def.h || 300);
        paint(w); focus(w);
    }
    function launcher(a, scope) {
        const d = document.createElement('div');
        d.className = 'dicon';
        d.tabIndex = 0;
        d.innerHTML = `<div class="img ${a.svg ? 'svg' : a.icon || 'web'}"></div><div class="lbl"></div>`;
        if (a.svg) d.querySelector('.img').style.backgroundImage = `url(/desktop/icons/${a.svg}.svg)`;
        d.querySelector('.lbl').textContent = a.name.replace(/\.\.\.$/, '');
        d.title = (a.desc ? a.desc + '. ' : '') + 'Double-click to open.';
        // A finger opens with one tap: touch browsers don't reliably send dblclick, so a phone in
        // "desktop site" mode or a tablet could open nothing. A mouse or pen still double-clicks.
        let touch = false, tapped = 0;
        d.addEventListener('pointerdown', e => { touch = e.pointerType === 'touch'; scope.querySelectorAll('.dicon.sel').forEach(x => x.classList.remove('sel')); d.classList.add('sel'); });
        d.addEventListener('click', e => {
            if (!touch || e.timeStamp - tapped < 700) return;   // the second tap of a double tap
            tapped = e.timeStamp;
            launch(a);
        });
        d.addEventListener('dblclick', () => { if (!touch) launch(a); });
        d.addEventListener('keydown', e => { if (e.key === 'Enter') launch(a); });
        return d;
    }
    function renderIcons() {
        fillIcons($('icons'), ON_DESKTOP);
        fillIcons($('icons2'), ON_DESKTOP_RIGHT);
    }
    function fillIcons(box, keys) {
        box.replaceChildren();
        for (const k of keys) {
            if (k === '|') { box.appendChild(Object.assign(document.createElement('div'), { className: 'icol' })); continue; }
            const a = k.startsWith('folder:') ? folderApp(k.slice(7)) : APPS[k];
            box.appendChild(launcher(a, desk));
        }
    }
    desk.addEventListener('pointerdown', e => {
        if (e.target === desk || e.target.classList.contains('icons')) desk.querySelectorAll('.dicon.sel').forEach(x => x.classList.remove('sel'));
    });

    // ── The host that framed pages look for (shared/ws-embed.js) ───────────
    const winOf = cw => wins.find(w => w.frame && w.frame.contentWindow === cw);
    window.TfmWs = {
        isWs: true,
        focus(cw) { focus(winOf(cw)); },
        title(cw, t) { const w = winOf(cw); if (w) { w.docTitle = t || ''; paint(w); } },
        link(href) { const u = new URL(href, location.href); if (!productFor(u.pathname)) return false; openProduct(u.href); return true; },
        close(cw) { const w = winOf(cw); if (w) close(w); },
        minimize(cw) { const w = winOf(cw); if (w) minimize(w); },
        isMinimized(cw) { const w = winOf(cw); return !!(w && w.min); },
        key() { return false; },
    };

    // ── Login screen ───────────────────────────────────────────────────────
    // Only on request (System > Log In..., or the guest label on the panel): a visitor lands
    // straight on the desktop as guest (user, 12-21).
    function showLogin(other) {
        $('login').hidden = false;
        $('lform').hidden = !other;
        $('lusers').hidden = !!other;
        $('lmsg').textContent = '';
        if (other) setTimeout(() => $('luser').focus(), 0);
    }
    function enter() {
        $('login').hidden = true;
        paintWho();
    }
    $('lguest').onclick = enter;
    $('lother').onclick = () => showLogin(true);
    $('lcancel').onclick = enter;
    $('login').addEventListener('keydown', e => { if (e.key === 'Escape') enter(); });
    $('who').addEventListener('click', () => { if (!signedIn()) showLogin(true); });
    $('lform').onsubmit = async e => {
        e.preventDefault();
        $('lgo').disabled = true;
        $('lmsg').textContent = '';
        try {
            const r = await fetch('/api/session', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ user: $('luser').value, pass: $('lpass').value }),
            });
            if (r.ok) { $('lpass').value = ''; location.reload(); return; }
            $('lmsg').textContent = 'Sorry, that didn\u2019t work. Please try again.';
            $('lpass').value = ''; $('lpass').focus();
        } catch { $('lmsg').textContent = 'The server did not answer.'; }
        $('lgo').disabled = false;
    };
    async function logout() {
        try { await fetch('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
        location.reload();
    }
    function paintWho() {
        $('who').textContent = signedIn() ? 'operator' : 'guest';
        $('who').title = signedIn() ? '' : 'Log in';
        $('who').classList.toggle('link', !signedIn());
    }
    $('lhost').textContent = location.host;

    // ── Clocks ─────────────────────────────────────────────
    function tick() {
        const d = new Date();
        const z = String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0') + 'Z';
        const t = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + ', ' +
            d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        $('clock').textContent = t + '   ' + z;
        $('lclock').textContent = t;
    }
    tick(); setInterval(tick, 10000);
    loadBuild();

    renderIcons();
    paintWho();
    // Old links to the preview page land here with ?open=<app>.
    const q = new URLSearchParams(location.search).get('open');
    if (q && APPS[q] && APPS[q].kind === 'web') launch(APPS[q]);
})();
