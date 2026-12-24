// TMU workstation: a window manager for the TFM tools. Each tool is its existing page in an
// <iframe>, framed as an X window (TSD-C Reference Manual 9.6, ch. 3 figure: window menu button,
// title bar, minimize / maximize / close, resize border and corners). The webtop starts the TFMS
// applications as the Secure Global Desktop webtop does (same manual, ch. 2; Thin Client Quick
// Start Guide 2015): up to 3 TSDs and 1 FSM per session. Tools from other systems (TBFM, TFDM,
// ERAM) and the web pages (ATCSCC advisories, RT-FSA) start from the GNOME Applications menu.
//
// Framed pages load /shared/ws-embed.js, which finds window.TfmWs here, hides the site's own
// navigation, reports focus, and hands links back so a click never turns a window into a web page.
//
// The same script also runs inside the home page desktop (desktop/desktop.js, user 12-21: "integrate
// TMU workstation better into our now GNOME GUI"). There the desktop owns the panels, the clock and
// the login, and this file only adds the workstation's windows to the same desk and window list:
// one GNOME desktop, as on the real position, instead of a second desktop in its own tab. The two
// window managers share one stacking order and one focus (SwimDesktop.z / blur), and the bridge
// below answers for the desktop's own windows too. /tfm/ws on its own works as before.
(function () {
    'use strict';
    // The home page desktop, when this runs inside it.
    const D = window.SwimDesktop && window.SwimDesktop.hostsWs ? window.SwimDesktop : null;
    const deskBridge = D ? window.TfmWs : null;   // the desktop's bridge for its own windows
    const HOST = 'lxstn02';                     // the node name the manual's TSD title carries
    const KEY = 'tfmws.v1';
    const $ = id => document.getElementById(id);
    const desk = $('desk'), tasks = $('tasks'), shield = $('shield'), pmenuEl = $('pmenu');
    const qs = new URLSearchParams(location.search);

    const lid = a => { a = String(a || '').trim().toUpperCase(); return a.length === 4 && a[0] === 'K' ? a.slice(1) : a; };
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // ── Applications ────────────────────────────────────────────────────────
    // kind 'x' is an X application (its own frame, no browser chrome); 'web' runs in Firefox.
    // ask: what the launcher must know first (an airport or a center), asked in a GTK dialog.
    // match: which URLs belong to the application, so a link into it opens the application.
    const APPS = {
        webtop: {
            name: 'Secure Global Desktop', kind: 'web', single: true, w: 760, h: 520,
            url: () => '/tfmws/webtop.html', match: /^\/tfmws\/webtop\.html/,
        },
        tsd: {
            name: 'Traffic Situation Display - C', kind: 'x', limit: 3, w: 1120, h: 760, tfms: true,
            url: p => '/tfm/tsd' + (p.apt ? '/' + lid(p.apt).toLowerCase() : ''),
            title: () => `Traffic Situation Display (Dynamic Projection) (on ${HOST})`,
            match: /^\/tfm\/tsd(\/|$)|^\/tbfm\/tsd/,
        },
        fsm: {
            name: 'Flight Schedule Monitor', kind: 'x', limit: 1, w: 1000, h: 720, tfms: true,
            url: p => '/tfm/demand' + (p.apt ? '?apt=' + encodeURIComponent(lid(p.apt)) : ''),
            title: () => `Flight Schedule Monitor (on ${HOST})`,
            match: /^\/tfm\/demand/,
        },
        monitor: {
            name: 'NAS Monitor', kind: 'x', w: 980, h: 620,
            url: () => '/tfm/sectors', title: () => `NAS Monitor (on ${HOST})`, match: /^\/tfm\/sectors/,
        },
        tgui: {
            name: 'TBFM TGUI', kind: 'x', w: 900, h: 760, ask: 'apt',
            url: p => '/tbfm/' + lid(p.apt).toLowerCase() + '/tgui',
            title: p => `TGUI - ${lid(p.apt)} (on tma-${lid(p.apt).toLowerCase()})`,
            match: /^\/tbfm\/[a-z0-9]+\/tgui/i,
        },
        pgui: {
            name: 'TBFM PGUI', kind: 'x', w: 1000, h: 720, ask: 'ctr',
            url: p => '/tbfm/center/' + String(p.ctr || '').toUpperCase(),
            title: p => `PGUI - ${String(p.ctr || '').toUpperCase()}`,
            match: /^\/tbfm\/center\//i,
        },
        tbfmboard: {
            name: 'TBFM Arrival Board', kind: 'x', w: 1000, h: 700, ask: 'apt',
            url: p => '/tbfm/' + lid(p.apt).toLowerCase(),
            title: p => `TBFM ${lid(p.apt)} Arrivals`,
            match: /^\/tbfm\/(?!center|report|accuracy|tsd)[a-z0-9]{3,4}\/?$/i,
        },
        tfdm: {
            name: 'TFDM Surface Manager', kind: 'x', w: 1200, h: 760, ask: 'apt',
            url: p => '/tfdm/' + lid(p.apt).toLowerCase() + '/queue',
            title: p => `Surface Manager :: ${lid(p.apt)}`,
            match: /^\/tfdm\/[a-z0-9]+\/queue/i,
        },
        tdls: {
            name: 'TDLS Clearance Delivery', kind: 'x', w: 1100, h: 720, ask: 'apt',
            url: p => '/tdls/' + lid(p.apt).toLowerCase() + '/position',
            title: p => `TDLS ${lid(p.apt)}`,
            match: /^\/tdls\/([a-z0-9]+\/)?position/i,
        },
        // Tower information display (docs/fidelity/ids.md), after the ERIDS / NIDS photos.
        // Shelved 2026-12-21: off the Applications menu and the server answers 404; the entry stays
        // so restoring it is one menu line.
        ids: {
            name: 'Tower Information Display', kind: 'x', w: 1280, h: 720, ask: 'apt',
            url: p => '/ids/' + lid(p.apt).toLowerCase(),
            title: p => `IDS ${lid(p.apt)}`,
            match: /^\/ids\/[a-z0-9]{3,4}\/?$/i,
        },
        // Departure Spacing Program (docs/fidelity/dsp.md), a period replica after the PHL photos.
        dsp: {
            name: 'Departure Spacing Program', kind: 'x', w: 1000, h: 800, ask: 'apt',
            url: p => '/dsp/' + lid(p.apt).toLowerCase(),
            title: p => `DSP ${lid(p.apt)}`,
            match: /^\/dsp\/[a-z0-9]{3,4}\/?$/i,
        },
        // RMT 1.50 User's Guide: the RMT and its map are separate windows (TabFrame mode).
        rmt: { name: 'Route Management Tool', kind: 'x', single: true, w: 1100, h: 720, url: () => '/tfm/rmt', title: () => `RMT 1.50 (on ${HOST})`, match: /^\/tfm\/rmt\/?(\?|$)/ },
        rmtmap: { name: 'RMT Map', kind: 'x', single: true, w: 1000, h: 700, url: () => '/tfm/rmt/map', title: () => `RMT Map (on ${HOST})`, match: /^\/tfm\/rmt\/map/ },
        edst: { name: 'ERAM D-Side (EDST)', kind: 'x', w: 1200, h: 780, url: () => '/eram/edst', title: () => 'ERAM D-Side', match: /^\/eram\/edst/ },
        fdio: { name: 'FDIO', kind: 'x', w: 1000, h: 720, url: () => '/fdio', title: () => 'FDIO', match: /^\/fdio/ },
        advzy: { name: 'ATCSCC Advisories', kind: 'web', w: 900, h: 680, url: () => '/tfm/advisories', match: /^\/tfm\/advisories/ },
        rtfsa: { name: 'RT-FSA', kind: 'web', w: 1000, h: 700, url: () => '/tfm/compliance', match: /^\/tfm\/compliance/ },
        report: { name: 'Metering Report', kind: 'web', w: 1000, h: 700, url: () => '/tbfm/report', match: /^\/tbfm\/(.+\/)?report/ },
        accuracy: { name: 'Prediction Accuracy', kind: 'web', w: 1000, h: 700, url: () => '/tbfm/accuracy', match: /^\/tbfm\/(.+\/)?accuracy/ },
        review: { name: 'Demand vs. Capacity Review', kind: 'web', w: 1000, h: 740, url: () => '/tfm/review', match: /^\/tfm\/review/ },
        prd: { name: 'Preferred Route Check', kind: 'web', w: 980, h: 680, url: () => '/tfm/prd', match: /^\/tfm\/prd/ },
        // POET is a Windows program (POET v2.2 User Guide p. 3: poet.exe, a desktop shortcut), not
        // a web page: its own window, titled as Figure 3's main window, with no browser around it.
        poet: { name: 'Post-Ops (POET)', kind: 'x', w: 1100, h: 720, url: () => '/tfm/poet', title: () => 'POET [POET 2.2]', match: /^\/tfm\/poet/ },
        dvrec: { name: 'Diversion Recovery', kind: 'web', w: 1100, h: 640, url: () => '/tfm/diversions', match: /^\/tfm\/diversions/ },
        firefox: { name: 'Firefox Web Browser', kind: 'web', w: 980, h: 700, url: () => '/tfm/advisories' },
    };

    // ── Shared setups (ours; no real TMU has this) ──────────────────────────
    // A setup is this browser's saved state for the workstation and its tools: every localStorage
    // key under SHARE_PREFIXES (the same list as WsShareStore.Prefixes on the server). Share
    // Setup sends it to /api/tfm/ws/share for a short hex code; /tfm/ws?share=CODE writes it into
    // the opener's browser. The opener's own setup is kept under BACKUP_KEY (outside the prefixes,
    // so it is never shared) until System > Shared Setups > Restore My Own Setup.
    const SHARE_PREFIXES = [
        'tfmws.', 'tsd2.', 'tsd2apt.', 'tsdmon.', 'tfm.tracons.', 'tfm.sectorAlert.',
        'tgui.', 'pgui.', 'idst.', 'tbfm-', 'tbfm.', 'tfdm.watch.', 'edst.', 'fdio.', 'drt.',
    ];
    const BACKUP_KEY = 'wsShareBackup.v1';
    const shareKeys = () => {
        const out = {};
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && SHARE_PREFIXES.some(p => k.startsWith(p))) out[k] = localStorage.getItem(k);
            }
        } catch { /* storage blocked */ }
        return out;
    };
    const replaceKeys = keys => {
        for (const k of Object.keys(shareKeys())) localStorage.removeItem(k);
        for (const [k, v] of Object.entries(keys)) if (SHARE_PREFIXES.some(p => k.startsWith(p))) localStorage.setItem(k, v);
    };
    const shareId = (qs.get('share') || '').trim().toLowerCase();
    if (shareId) {
        desk.innerHTML = '<div class="wsload">Opening shared setup ' + esc(shareId) + '...</div>';
        fetch('/api/tfm/ws/share/' + encodeURIComponent(shareId))
            .then(r => { if (!r.ok) throw new Error(r.status === 404 ? 'No shared setup has the code ' + shareId + '.' : 'HTTP ' + r.status); return r.json(); })
            .then(j => {
                if (!j || !j.keys || !j.keys['tfmws.v1']) throw new Error('That shared setup is empty.');
                if (!localStorage.getItem(BACKUP_KEY)) localStorage.setItem(BACKUP_KEY, JSON.stringify({ at: Date.now(), keys: shareKeys() }));
                replaceKeys(j.keys);
                location.replace(location.pathname + '?shared=' + encodeURIComponent(shareId));
            })
            .catch(e => {
                desk.innerHTML = '<div class="wsload">' + esc(e.message || 'Could not open the shared setup.') +
                    '<br><br><a href="' + location.pathname + '">Continue with your own setup</a></div>';
            });
        return;
    }

    // ── Saved session ───────────────────────────────────────────────────────
    let S;
    try { S = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { S = null; }
    const first = !S;
    S = S || { apt: '', ctr: '', wins: [] };
    // Where a tool's dialogs open: 'win' = their own desktop windows (default), 'inline' = inside
    // the tool's window, as the page draws them on its own.
    const dialogsSeparate = () => S.dlg !== 'inline';
    if (qs.get('apt')) S.apt = lid(qs.get('apt'));
    let saveT = 0, leaving = false;
    function save() {
        clearTimeout(saveT);
        if (leaving) return;
        saveT = setTimeout(() => {
            S.wins = wins.filter(w => !w.transient).map(w => ({
                app: w.app, p: w.p, url: w.url, x: w.x, y: w.y, w: w.w, h: w.h, max: w.max, min: w.min, z: w.z,
            }));
            try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* private mode */ }
        }, 300);
    }

    // ── Windows ────────────────────────────────────────────────────────────
    const wins = [];
    let zTop = 10, nextId = 1, focused = null;
    // One stacking order with the desktop's windows when embedded.
    const nextZ = () => { zTop = D ? D.z(zTop) : zTop + 1; return zTop; };
    const ICON = {
        menu: '<svg viewBox="0 0 11 11"><rect x="1.5" y="3.5" width="8" height="4" fill="#fff" stroke="#000"/></svg>',
        min: '<svg viewBox="0 0 11 11"><rect x="1" y="8" width="8" height="2" fill="#000"/></svg>',
        max: '<svg viewBox="0 0 11 11"><rect x="1.5" y="1.5" width="8" height="8" fill="none" stroke="#000"/><rect x="1" y="1" width="9" height="2" fill="#000"/></svg>',
        close: '<svg viewBox="0 0 11 11"><path d="M1.5 1.5 9.5 9.5 M9.5 1.5 1.5 9.5" stroke="#000" stroke-width="2"/></svg>',
    };

    function area() { return { w: desk.clientWidth, h: desk.clientHeight }; }

    function titleOf(w) {
        if (w.transient) return w.docTitle;
        const app = APPS[w.app];
        if (app.kind === 'web') return (w.docTitle || app.name) + ' - Mozilla Firefox';
        return app.title ? app.title(w.p) : (w.docTitle || app.name);
    }

    let lastCreate = 0;
    function create(appKey, p = {}, geo = null) {
        lastCreate = Date.now();
        const app = APPS[appKey];
        if (!app) return null;
        const id = nextId++;
        const a = area();
        const ww = Math.min(app.w || 900, a.w - 20), hh = Math.min(app.h || 640, a.h - 20);
        const n = wins.length % 8;
        const w = {
            id, app: appKey, p: { ...p }, url: geo?.url || app.url(p), docTitle: '',
            x: geo?.x ?? Math.max(0, Math.round((a.w - ww) / 2) - 60 + n * 24),
            y: geo?.y ?? Math.max(0, Math.round((a.h - hh) / 2) - 50 + n * 24),
            w: geo?.w ?? ww, h: geo?.h ?? hh, max: !!geo?.max, min: !!geo?.min, z: geo?.z ?? nextZ(),
            transient: !!geo?.transient,
        };
        if (geo?.title) w.docTitle = geo.title;
        zTop = Math.max(zTop, w.z);
        if (D) zTop = D.z(zTop - 1);
        const el = document.createElement('div');
        el.className = 'xw' + (app.kind === 'web' && !geo?.html ? ' browser' : '');
        el.innerHTML =
            `<div class="xt"><button class="bm" title="Window Menu">${ICON.menu}</button>` +
            `<div class="xbar"><span></span></div>` +
            `<button class="bmin" title="Minimize">${ICON.min}</button><button class="bmax" title="Maximize">${ICON.max}</button>` +
            `<button class="bx" title="Close">${ICON.close}</button></div>` +
            `<div class="xbody"></div>` +
            ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(d => `<div class="xh ${d}" data-d="${d}"></div>`).join('');
        w.el = el;
        const body = el.querySelector('.xbody');
        if (geo?.html || geo?.child) {
            body.innerHTML = geo.html || '';
        } else {
            if (app.kind === 'web') {
                body.insertAdjacentHTML('beforeend',
                    '<div class="ffm"><span><u>F</u>ile</span><span><u>E</u>dit</span><span><u>V</u>iew</span><span>Hi<u>s</u>tory</span>' +
                    '<span><u>B</u>ookmarks</span><span><u>T</u>ools</span><span><u>H</u>elp</span></div>' +
                    '<div class="ffn"><button class="fb" title="Back">&#9664;</button><button class="ff" title="Forward">&#9654;</button>' +
                    '<button class="fr" title="Reload">&#8635;</button><button class="fh" title="Home">&#8962;</button>' +
                    '<input class="fu" spellcheck="false" aria-label="Location"></div>');
            }
            const fr = document.createElement('iframe');
            fr.src = w.url;
            fr.title = app.name;
            body.appendChild(fr);
            w.frame = fr;
            if (app.kind === 'web') {
                body.insertAdjacentHTML('beforeend', `<div class="ffs"><span class="fst">Loading...</span><span>${esc(location.host)}</span></div>`);
                const u = body.querySelector('.fu');
                body.querySelector('.fb').onclick = () => { try { fr.contentWindow.history.back(); } catch { } };
                body.querySelector('.ff').onclick = () => { try { fr.contentWindow.history.forward(); } catch { } };
                body.querySelector('.fr').onclick = () => { try { fr.contentWindow.location.reload(); } catch { fr.src = w.url; } };
                body.querySelector('.fh').onclick = () => { fr.src = app.url(w.p); };
                u.addEventListener('keydown', e => {
                    if (e.key !== 'Enter') return;
                    let t;
                    try { t = new URL(u.value.trim(), location.href); } catch { return; }
                    if (t.origin !== location.origin) { window.open(t.href, '_blank', 'noopener'); return; }
                    fr.src = t.pathname + t.search + t.hash;
                });
            }
            fr.addEventListener('load', () => {
                // the page behind any dialogs it lifted out is gone: close them with it
                kids(w).forEach(close);
                let doc = null;
                try { doc = fr.contentDocument; } catch { /* other origin */ }
                if (doc) {
                    w.url = fr.contentWindow.location.pathname + fr.contentWindow.location.search;
                    w.docTitle = doc.title || '';
                    if (app.kind === 'web') {
                        body.querySelector('.fu').value = fr.contentWindow.location.href;
                        body.querySelector('.fst').textContent = 'Done';
                    }
                }
                paint(w); save();
            });
        }
        el.addEventListener('pointerdown', () => focus(w), true);
        el.querySelector('.bmin').onclick = () => minimize(w);
        el.querySelector('.bmax').onclick = () => toggleMax(w);
        el.querySelector('.bx').onclick = () => close(w);
        el.querySelector('.bm').onclick = ev => { ev.stopPropagation(); windowMenu(w, ev.currentTarget); };
        const bar = el.querySelector('.xbar');
        bar.addEventListener('dblclick', () => toggleMax(w));
        bar.addEventListener('pointerdown', ev => startDrag(w, ev, null));
        el.querySelectorAll('.xh').forEach(h => h.addEventListener('pointerdown', ev => startDrag(w, ev, h.dataset.d)));
        desk.appendChild(el);
        wins.push(w);
        const t = document.createElement('button');
        t.className = 'task';
        t.onclick = () => { if (w.min) restore(w); else if (focused === w) minimize(w); else focus(w); };
        tasks.appendChild(t);
        w.task = t;
        place(w); paint(w);
        if (!w.min) focus(w);
        save();
        return w;
    }

    const kids = w => wins.filter(x => x.parent === w);
    function place(w) {
        const s = w.el.style;
        w.el.hidden = w.min || !!(w.parent && w.parent.min);
        w.el.classList.toggle('max', w.max);
        if (w.max) { s.left = '0px'; s.top = '0px'; s.width = '100%'; s.height = '100%'; }
        else { s.left = w.x + 'px'; s.top = w.y + 'px'; s.width = w.w + 'px'; s.height = w.h + 'px'; }
        s.zIndex = w.z;
    }
    function paint(w) {
        const t = titleOf(w);
        w.el.querySelector('.xbar span').textContent = t;
        w.task.textContent = t;
        w.task.title = t;
        w.task.classList.toggle('active', focused === w && !w.min);
        w.task.classList.toggle('min', w.min);
        w.el.classList.toggle('focus', focused === w);
    }
    function focus(w) {
        if (!w || w.min) return;
        if (focused !== w) {
            const prev = focused;
            focused = w;
            if (D) D.blur();
            if (D || w.z !== zTop) { w.z = nextZ(); w.el.style.zIndex = w.z; }
            // a transient stays above the window it belongs to
            for (const k of kids(w)) { k.z = nextZ(); k.el.style.zIndex = k.z; }
            if (prev) paint(prev);
            paint(w);
            save();
        }
    }
    function topmost() {
        return wins.filter(x => !x.min).sort((a, b) => b.z - a.z)[0] || null;
    }
    function minimize(w) {
        w.min = true; place(w); kids(w).forEach(place);
        if (focused === w) { focused = null; focus(topmost()); }
        paint(w); save(); liveRecheck(w);
    }
    function restore(w) { w.min = false; place(w); kids(w).forEach(place); focus(w); paint(w); save(); liveRecheck(w); }
    // A minimized window's page is still a visible document, so tell its poll helper
    // (shared/live.js) to look again; it stops polling while minimized.
    function liveRecheck(w) { try { w.frame?.contentWindow?.SwimLive?._recheck(); } catch { /* not loaded */ } }
    function toggleMax(w) { w.max = !w.max; place(w); focus(w); save(); }
    function lower(w) {
        const lo = Math.min(...wins.map(x => x.z));
        w.z = lo - 1; place(w);
        if (focused === w) { focused = null; focus(topmost()); }
        paint(w); save();
    }
    function close(w) {
        const i = wins.indexOf(w);
        if (i < 0) return;
        wins.splice(i, 1);
        kids(w).forEach(close);
        const cb = w.onClose; w.onClose = null;
        w.el.remove(); w.task.remove();
        if (cb) { try { cb(); } catch (e) { console.error(e); } }
        if (focused === w) { focused = null; focus(topmost()); }
        save();
        notifyWebtop();
    }

    // Move by the title bar, resize by the border or a corner. The shield covers the iframes for
    // the length of the gesture, or the first frame the pointer crosses would swallow the moves.
    function startDrag(w, ev, dir) {
        if (ev.button !== 0) return;
        if (w.max && dir) return;
        ev.preventDefault();
        focus(w);
        const sx = ev.clientX, sy = ev.clientY;
        let o = { x: w.x, y: w.y, w: w.w, h: w.h };
        let moved = false;
        shield.hidden = false;
        shield.style.cursor = dir ? getComputedStyle(ev.target).cursor : 'default';
        const a = area();
        const mv = e => {
            const dx = e.clientX - sx, dy = e.clientY - sy;
            if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
            if (!moved && w.max && !dir) {
                // dragging a maximized window off the top restores it under the pointer
                w.max = false;
                const fx = (sx) / a.w;
                w.x = Math.round(sx - w.w * fx); w.y = 0;
                o = { x: w.x, y: w.y, w: w.w, h: w.h };
            }
            moved = true;
            if (!dir) {
                w.x = Math.min(a.w - 60, Math.max(-w.w + 80, o.x + dx));
                w.y = Math.min(a.h - 20, Math.max(0, o.y + dy));
            } else {
                w.userSized = true;
                if (dir.includes('e')) w.w = Math.max(200, o.w + dx);
                if (dir.includes('s')) w.h = Math.max(100, o.h + dy);
                if (dir.includes('w')) { const nw = Math.max(200, o.w - dx); w.x = o.x + (o.w - nw); w.w = nw; }
                if (dir.includes('n')) { const nh = Math.max(100, o.h - dy); w.y = Math.max(0, o.y + (o.h - nh)); w.h = nh; }
            }
            place(w);
        };
        const up = () => {
            shield.hidden = true;
            window.removeEventListener('pointermove', mv);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            if (moved) save();
        };
        window.addEventListener('pointermove', mv);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);   // a touch the browser took over: drop the shield
    }

    // ── Menus (GNOME panel menus and the window menu) ───────────────────────
    let menuOwner = null;
    function hideMenu() {
        pmenuEl.hidden = true; pmenuEl.innerHTML = '';
        document.querySelectorAll('.pmenu.open').forEach(b => b.classList.remove('open'));
        document.querySelectorAll('.gmenu.subm').forEach(m => m.remove());
        menuOwner = null;
    }
    // items: [label, fn | items[], {dis, acc}] | '-' | ['#', heading]
    function renderMenu(el, items, x, y) {
        el.innerHTML = '';
        for (const it of items) {
            if (it === '-') { el.insertAdjacentHTML('beforeend', '<div class="gsep"></div>'); continue; }
            const [label, act, o = {}] = it;
            if (label === '#') { el.insertAdjacentHTML('beforeend', `<div class="ghead">${esc(act)}</div>`); continue; }
            const d = document.createElement('div');
            d.className = 'gi' + (o.dis ? ' dis' : '') + (Array.isArray(act) ? ' sub' : '');
            d.innerHTML = esc(label) + (o.acc ? `<span class="acc">${esc(o.acc)}</span>` : '');
            if (!o.dis) {
                if (Array.isArray(act)) {
                    d.addEventListener('pointerenter', () => {
                        el.querySelectorAll(':scope > .gi.open').forEach(g => g.classList.remove('open'));
                        document.querySelectorAll('.gmenu.subm').forEach(m => { if (m.dataset.depth > (el.dataset.depth || 0)) m.remove(); });
                        d.classList.add('open');
                        const r = d.getBoundingClientRect();
                        const sm = document.createElement('div');
                        sm.className = 'gmenu subm';
                        sm.dataset.depth = (+el.dataset.depth || 0) + 1;
                        document.body.appendChild(sm);
                        renderMenu(sm, act, r.right - 2, r.top - 3);
                    });
                } else {
                    d.addEventListener('pointerenter', () => {
                        document.querySelectorAll('.gmenu.subm').forEach(m => { if (m.dataset.depth > (el.dataset.depth || 0)) m.remove(); });
                    });
                    d.addEventListener('click', () => { hideMenu(); act(); });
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
    function openPanelMenu(btn) {
        const which = btn.dataset.menu;
        if (menuOwner === btn) { hideMenu(); return; }
        hideMenu();
        menuOwner = btn;
        btn.classList.add('open');
        const r = btn.getBoundingClientRect();
        renderMenu(pmenuEl, PANEL_MENUS[which](), r.left, r.bottom);
    }
    function windowMenu(w, btn) {
        hideMenu();
        menuOwner = btn;
        const r = btn.getBoundingClientRect();
        if (w.parent) {
            renderMenu(pmenuEl, [
                ['Move Into Tool Window', () => w.onInline(), { dis: !w.onInline }],
                ['Lower', () => lower(w)],
                '-',
                ['Close', () => close(w), { acc: 'Alt+F4' }],
            ], r.left, r.bottom);
            return;
        }
        let page = null;
        try { page = w.frame && !w.transient ? w.frame.contentWindow.location.href : null; } catch { page = null; }
        renderMenu(pmenuEl, [
            ['Restore', () => { if (w.min) restore(w); else if (w.max) toggleMax(w); }, { dis: !w.max && !w.min }],
            ['Minimize', () => minimize(w), { acc: 'Alt+F9' }],
            ['Maximize', () => toggleMax(w), { dis: w.max, acc: 'Alt+F10' }],
            ['Lower', () => lower(w)],
            '-',
            ['Open in Its Own Page', () => window.open(page, '_blank', 'noopener'), { dis: !page }],
            '-',
            ['Close', () => close(w), { acc: 'Alt+F4' }],
        ], r.left, r.bottom);
    }
    if (!D) document.querySelectorAll('.pmenu').forEach(b => {
        b.addEventListener('click', e => { e.stopPropagation(); openPanelMenu(b); });
        b.addEventListener('pointerenter', e => { if (e.pointerType !== 'touch' && menuOwner && menuOwner.classList.contains('pmenu') && menuOwner !== b) openPanelMenu(b); });
    });
    document.addEventListener('pointerdown', e => { if (!e.target.closest('.gmenu') && !e.target.closest('.pmenu') && !e.target.closest('.bm')) hideMenu(); });
    window.addEventListener('blur', () => {
        // a click inside a window's iframe: focus that window and close any open menu
        setTimeout(() => {
            const fr = document.activeElement;
            if (!fr || fr.tagName !== 'IFRAME') return;
            hideMenu();
            // Only a fallback for pages without ws-embed: a window the click
            // just opened (created in the last half second) keeps the focus.
            if (Date.now() - lastCreate < 500) return;
            const w = wins.find(x => x.frame === fr); if (w) focus(w);
        }, 0);
    });

    const PANEL_MENUS = {
        apps: () => [
            ['TFMS', [
                ['Thin Client Webtop', () => launch('webtop')],
                '-',
                ['Traffic Situation Display', () => launch('tsd')],
                ['Flight Schedule Monitor', () => launch('fsm')],
                ['Route Management Tool', () => launch('rmt')],
            ]],
            ['TBFM', [
                ['Timeline GUI (TGUI)...', () => launch('tgui')],
                ['Planview GUI (PGUI)...', () => launch('pgui')],
                ['Arrival Board...', () => launch('tbfmboard')],
            ]],
            ['TFDM', [['Surface Manager...', () => launch('tfdm')]]],
            ['Tower', [['TDLS Clearance Delivery...', () => launch('tdls')], ['Departure Spacing Program (DSP, retired)...', () => launch('dsp')]]],
            ['ERAM', [['D-Side (EDST)', () => launch('edst')], ['FDIO', () => launch('fdio')]]],
            ['Internet', [
                ['Firefox Web Browser', () => launch('firefox')],
                '-',
                ['ATCSCC Advisories', () => launch('advzy')],
                ['RT-FSA', () => launch('rtfsa')],
                ['Metering Report', () => launch('report')],
                ['Prediction Accuracy', () => launch('accuracy')],
                ['Demand vs. Capacity Review', () => launch('review')],
                ['Preferred Route Check', () => launch('prd')],
                ['Post-Ops (POET)', () => launch('poet')],
                ['Diversion Recovery', () => launch('dvrec')],
            ]],
        ],
        places: () => [
            ['Home Folder', null, { dis: true }], ['Desktop', null, { dis: true }], ['Computer', null, { dis: true }],
            '-',
            ['Network Servers', null, { dis: true }],
        ],
        system: () => [
            ['Preferences', [
                ['Default Airport...', () => askDialog('apt', 'Default airport', p => { S.apt = lid(p.apt); save(); })],
                ['Default Center...', () => askDialog('ctr', 'Default center', p => { S.ctr = String(p.ctr).toUpperCase(); save(); })],
                '-',
                ['Tool Dialogs', [
                    [(dialogsSeparate() ? '\u25CF ' : '\u2003') + 'In Their Own Windows', () => { S.dlg = 'win'; save(); }],
                    [(dialogsSeparate() ? '\u2003' : '\u25CF ') + 'Inside the Tool Window', () => { S.dlg = 'inline'; save(); }],
                ]],
            ]],
            ['Shared Setups', [
                ['Share This Setup...', shareSetup],
                ['Open a Shared Setup...', openShared],
                '-',
                ['Restore My Own Setup', restoreOwn, { dis: !localStorage.getItem(BACKUP_KEY) }],
            ]],
            ['Arrange Windows', [
                ['Minimize All', () => wins.forEach(w => { if (!w.min) minimize(w); })],
                ['Restore All', () => wins.forEach(w => { if (w.min) restore(w); })],
            ]],
            [fsElement() ? 'Exit Full Screen' : 'Full Screen', toggleFullScreen, { dis: !fsSupported() }],
            '-',
            ['About This Workstation', about],
            '-',
            ['Log Out...', logout],
        ],
    };

    // Full screen (user 12-24, for an iPad; same as the home desktop's System menu). iPadOS Safari
    // before 16.4 has only the webkit-prefixed API; iPhone Safari has none, so the item is grayed.
    function fsSupported() { const r = document.documentElement; return !!(r.requestFullscreen || r.webkitRequestFullscreen); }
    function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement; }
    function toggleFullScreen() {
        const r = document.documentElement;
        try {
            if (fsElement()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
            else if (r.requestFullscreen) { const p = r.requestFullscreen(); if (p && p.catch) p.catch(() => {}); }
            else r.webkitRequestFullscreen();
        } catch { /* refused */ }
    }

    // ── Launching ──────────────────────────────────────────────────────────
    function running(appKey) { return wins.filter(w => w.app === appKey); }
    function launch(appKey, p) {
        const app = APPS[appKey];
        if (!app) return null;
        const have = running(appKey);
        if (app.single && have.length) { const w = have[0]; if (w.min) restore(w); else focus(w); return w; }
        if (app.limit && have.length >= app.limit) {
            message('Application Limit', `You may run ${app.limit === 1 ? 'one ' + app.name : 'up to ' + app.limit + ' ' + app.name + 's'} in a session.`);
            const w = have[have.length - 1]; if (w.min) restore(w); else focus(w);
            return null;
        }
        if (app.ask && !(p && p[app.ask])) {
            askDialog(app.ask, app.name, q => launch(appKey, { ...(p || {}), ...q }));
            return null;
        }
        const ww = create(appKey, p || {});
        notifyWebtop();
        return ww;
    }
    // The TSD fills the screen by default, as in the manual's default TSD screen.
    function launchTsd(p) {
        const w = launch('tsd', p);
        if (w && running('tsd').length === 1) { w.max = true; place(w); }
        return w;
    }

    // GTK-style dialog windows (the WM's own, not iframes)
    function dialog(title, html, w = 360, h = 150) {
        const a = area();
        const d = create('firefox', {}, {
            transient: true, title, html, w, h, x: Math.round((a.w - w) / 2), y: Math.round((a.h - h) / 3),
        });
        d.el.classList.remove('browser');
        d.el.classList.add('dlg');
        d.el.querySelector('.bmax').remove();
        d.task.hidden = true;
        return d;
    }
    function askDialog(kind, appName, done) {
        const label = kind === 'ctr' ? 'Center (ARTCC):' : 'Airport:';
        const val = kind === 'ctr' ? (S.ctr || 'ZNY') : (S.apt || '');
        const d = dialog(appName, `<form class="gdlg"><label>${label}<input name="v" value="${esc(val)}" maxlength="4" autocomplete="off"></label>
            <div class="note">${kind === 'ctr' ? 'Three-letter ARTCC, e.g. ZNY' : 'FAA or ICAO identifier, e.g. ATL or KATL'}</div>
            <div class="gbtns"><button type="button" class="c">Cancel</button><button type="submit">OK</button></div></form>`);
        const f = d.el.querySelector('form'), inp = f.querySelector('input');
        setTimeout(() => { inp.focus(); inp.select(); }, 0);
        f.querySelector('.c').onclick = () => close(d);
        f.addEventListener('keydown', e => { if (e.key === 'Escape') close(d); });
        f.onsubmit = e => {
            e.preventDefault();
            const v = inp.value.trim().toUpperCase();
            if (!/^[A-Z0-9]{3,4}$/.test(v)) { inp.select(); return; }
            close(d);
            if (kind === 'apt') S.apt = lid(v); else S.ctr = v;
            save();
            done({ [kind]: kind === 'apt' ? lid(v) : v });
        };
    }
    function message(title, text) {
        const d = dialog(title, `<div class="gdlg"><div>${esc(text)}</div><div class="gbtns"><button type="button">OK</button></div></div>`, 380, 130);
        d.el.querySelector('.gbtns button').onclick = () => close(d);
    }
    function about() {
        message('About This Workstation', 'A TMU position built from SwimReader\'s live SWIM data. Applications start from the webtop (TFMS) or the Applications menu (TBFM, TFDM, ERAM, web). Log Out from the webtop or the System menu returns to SwimReader.');
    }
    function logout() {
        if (D) {
            const d = dialog('Log Out of the Workstation', `<div class="gdlg"><div><b>Close every TMU workstation window?</b></div>
                <div class="note">The tools keep their own settings. The rest of the desktop stays as it is.</div>
                <div class="gbtns"><button type="button" class="c">Cancel</button><button type="button" class="o">Log Out</button></div></div>`, 380, 150);
            d.el.querySelector('.c').onclick = () => close(d);
            d.el.querySelector('.o').onclick = () => { wins.slice().forEach(close); };
            return;
        }
        const d = dialog('Log Out', `<div class="gdlg"><div><b>Log out of this system now?</b></div>
            <div class="note">Your open windows are kept and reopen at your next login.</div>
            <div class="gbtns"><button type="button" class="c">Cancel</button><button type="button" class="o">Log Out</button></div></div>`, 360, 140);
        d.el.querySelector('.c').onclick = () => close(d);
        d.el.querySelector('.o').onclick = () => { close(d); save(); setTimeout(() => { location.href = '/'; }, 320); };
    }

    function shareSetup() {
        clearTimeout(saveT);
        S.wins = wins.filter(w => !w.transient).map(w => ({
            app: w.app, p: w.p, url: w.url, x: w.x, y: w.y, w: w.w, h: w.h, max: w.max, min: w.min, z: w.z,
        }));
        try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* private mode */ }
        const d = dialog('Share This Setup', `<div class="gdlg"><div>Saving the open windows and each tool's settings...</div></div>`, 420, 150);
        // The tools save their own settings a few hundred ms after a change; let those land first.
        setTimeout(() => {
            fetch('/api/tfm/ws/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keys: shareKeys() }) })
                .then(r => r.json().then(j => { if (!r.ok || !j.id) throw new Error(j.error || 'HTTP ' + r.status); return j.id; }))
                .then(id => {
                    if (!wins.includes(d)) return;
                    const url = location.origin + location.pathname + '?share=' + id;
                    d.el.querySelector('.xbody').innerHTML = `<div class="gdlg share"><div>Setup code:</div>
                        <div class="code">${esc(id)}</div>
                        <label>Link<input readonly value="${esc(url)}"></label>
                        <div class="note">Anyone who opens the link, or enters the code under System &gt; Shared Setups, gets these windows and tool settings. Their own setup is kept and can be restored.</div>
                        <div class="gbtns"><button type="button" class="cp">Copy Link</button><button type="button" class="o">Close</button></div></div>`;
                    d.h = 230; place(d);
                    const inp = d.el.querySelector('input');
                    inp.onfocus = () => inp.select();
                    d.el.querySelector('.cp').onclick = e => {
                        const b = e.currentTarget;
                        const done = () => { b.textContent = 'Copied'; };
                        if (navigator.clipboard) navigator.clipboard.writeText(url).then(done, () => { inp.select(); document.execCommand('copy'); done(); });
                        else { inp.select(); document.execCommand('copy'); done(); }
                    };
                    d.el.querySelector('.o').onclick = () => close(d);
                })
                .catch(e => {
                    if (!wins.includes(d)) return;
                    d.el.querySelector('.xbody').innerHTML = `<div class="gdlg"><div>Could not share the setup: ${esc(e.message)}</div><div class="gbtns"><button type="button">OK</button></div></div>`;
                    d.el.querySelector('.gbtns button').onclick = () => close(d);
                });
        }, 500);
    }
    function openShared() {
        const d = dialog('Open a Shared Setup', `<form class="gdlg"><label>Setup code:<input name="v" maxlength="16" autocomplete="off" spellcheck="false"></label>
            <div class="note">Your open windows and tool settings are replaced. Restore My Own Setup brings yours back.</div>
            <div class="gbtns"><button type="button" class="c">Cancel</button><button type="submit">Open</button></div></form>`, 380, 160);
        const f = d.el.querySelector('form'), inp = f.querySelector('input');
        setTimeout(() => inp.focus(), 0);
        f.querySelector('.c').onclick = () => close(d);
        f.addEventListener('keydown', e => { if (e.key === 'Escape') close(d); });
        f.onsubmit = e => {
            e.preventDefault();
            // A pasted link works as well as a bare code.
            const m = inp.value.trim().toLowerCase().match(/(?:share=)?([0-9a-f]{8,16})\s*$/);
            if (!m) { inp.select(); return; }
            clearTimeout(saveT);
            location.href = location.pathname + '?share=' + m[1];
        };
    }
    function restoreOwn() {
        let b = null;
        try { b = JSON.parse(localStorage.getItem(BACKUP_KEY) || 'null'); } catch { b = null; }
        if (!b || !b.keys) return;
        const d = dialog('Restore My Own Setup', `<div class="gdlg"><div><b>Go back to the setup you had before opening a shared one?</b></div>
            <div class="note">The shared windows and settings are replaced.</div>
            <div class="gbtns"><button type="button" class="c">Cancel</button><button type="button" class="o">Restore</button></div></div>`, 400, 140);
        d.el.querySelector('.c').onclick = () => close(d);
        d.el.querySelector('.o').onclick = () => {
            // Stop the layout and every tool from saving over what is being put back: a tool
            // may still have a debounced save pending, and unloading its frame ends it.
            leaving = true;
            clearTimeout(saveT);
            for (const w of wins) if (w.frame) w.frame.remove();
            replaceKeys(b.keys);
            localStorage.removeItem(BACKUP_KEY);
            location.replace(location.pathname);
        };
    }

    // ── Bridge for the framed pages (shared/ws-embed.js) ────────────────────
    function winOf(cw) { return wins.find(w => w.frame && w.frame.contentWindow === cw) || null; }
    function appFor(path) {
        for (const [k, a] of Object.entries(APPS)) if (a.match && a.match.test(path)) return k;
        return null;
    }
    function paramsFor(appKey, u) {
        const p = {};
        const m = u.pathname.match(/^\/(?:tbfm|tfdm|tdls|ids|dsp)\/([a-z0-9]{3,4})(?:\/|$)/i) || u.pathname.match(/^\/tfm\/tsd\/([a-z0-9]+)/i);
        if (m && !/^(center|report|accuracy|tsd)$/i.test(m[1])) p.apt = lid(m[1]);
        if (u.searchParams.get('apt')) p.apt = lid(u.searchParams.get('apt'));
        const c = u.pathname.match(/^\/tbfm\/center\/([a-z0-9]+)/i);
        if (c) p.ctr = c[1].toUpperCase();
        return p;
    }
    // Open a URL the way the workstation would: a link into an application opens (or focuses)
    // that application with that page; anything else opens in Firefox.
    function openUrl(href, fromWin) {
        let u;
        try { u = new URL(href, location.href); } catch { return false; }
        if (u.origin !== location.origin) { window.open(u.href, '_blank', 'noopener'); return true; }
        if (D) {
            // On the home desktop a product opens in its own tab and a plain page in the
            // desktop's Firefox, as from any other window there.
            if (D.isProduct(u.pathname)) { D.openProduct(u.href); return true; }
            if (u.pathname === '/' || u.pathname === '/index.html') return true;
            if (!appFor(u.pathname)) { D.openWeb(u.pathname + u.search + u.hash); return true; }
        }
        if (u.pathname === '/' || u.pathname === '/index.html') { logout(); return true; }
        const key = appFor(u.pathname) || 'firefox';
        const app = APPS[key];
        const target = u.pathname + u.search + u.hash;
        if (fromWin && fromWin.app === key) { fromWin.frame.src = target; return true; }
        const have = running(key);
        if ((app.single || (app.limit && have.length >= app.limit)) && have.length) {
            const w = have[0];
            w.frame.src = target;
            if (w.min) restore(w); else focus(w);
            return true;
        }
        create(key, paramsFor(key, u), { url: target });
        notifyWebtop();
        return true;
    }
    // A tool's dialog as its own desktop window (an X transient of the tool's window). The
    // window holds an empty same-origin frame; shared/ws-embed.js moves the dialog's element into
    // it with the page's stylesheets, so the page keeps the element and every handler on it.
    function child(cw, o) {
        const pw = winOf(cw);
        if (!pw || !dialogsSeparate()) return null;
        const a = area();
        const ww = Math.min(o.w || 360, a.w - 4), hh = Math.min(o.h || 200, a.h - 4);
        const n = kids(pw).length % 8;
        const bx = pw.max ? 0 : pw.x, by = pw.max ? 0 : pw.y;
        const d = create('firefox', {}, {
            transient: true, child: true, title: o.title || '', w: ww, h: hh,
            x: Math.max(0, Math.min(a.w - ww - 4, bx + 90 + n * 24)), y: Math.max(0, Math.min(a.h - hh - 4, by + 60 + n * 24)),
        });
        d.el.classList.remove('browser');
        d.el.classList.add('xchild');
        d.el.querySelector('.bmin').remove();
        if (!o.resizable) d.el.querySelector('.bmax').remove();
        d.task.hidden = true;
        d.parent = pw;
        const fr = document.createElement('iframe');
        fr.title = o.title || 'Dialog';
        d.el.querySelector('.xbody').appendChild(fr);
        d.frame = fr;
        focus(d);
        return {
            doc: fr.contentDocument, win: fr.contentWindow,
            size(cwid, chgt) {
                if (d.max) return;
                const dw = d.el.offsetWidth - fr.clientWidth, dh = d.el.offsetHeight - fr.clientHeight, ar = area();
                d.w = Math.max(160, Math.min(ar.w - 4, Math.ceil(cwid + dw)));
                d.h = Math.max(60, Math.min(ar.h - 4, Math.ceil(chgt + dh)));
                d.x = Math.max(0, Math.min(d.x, ar.w - d.w - 2));
                d.y = Math.max(0, Math.min(d.y, ar.h - d.h - 2));
                place(d);
            },
            userSized: () => !!d.userSized || d.max,
            title(t) { d.docTitle = t || ''; fr.title = d.docTitle; paint(d); },
            focus() { if (wins.includes(d)) focus(d); },
            close() { d.onClose = null; close(d); },
            set onClose(fn) { d.onClose = fn; },
            set onInline(fn) { d.onInline = fn ? () => { d.onClose = null; fn(); close(d); } : null; },
        };
    }

    function notifyWebtop() {
        for (const w of running('webtop')) {
            try { w.frame.contentWindow.WebtopRefresh?.(); } catch { /* not loaded yet */ }
        }
    }
    // On the home desktop a call about a window that is not one of ours goes to the desktop's own
    // bridge, so its Firefox and picker windows behave as before.
    const mine = cw => !deskBridge || !!winOf(cw);
    window.TfmWs = {
        isWs: true,
        focus(cw) { if (!mine(cw)) return deskBridge.focus(cw); hideMenu(); const w = winOf(cw); if (w) focus(w); },
        title(cw, t) { if (!mine(cw)) return deskBridge.title(cw, t); const w = winOf(cw); if (w) { w.docTitle = t || ''; paint(w); } },
        link(href, cw) {
            if (mine(cw)) return openUrl(href, winOf(cw));
            if (deskBridge.link(href, cw)) return true;
            // a desktop window's link into a workstation tool opens the tool
            let u; try { u = new URL(href, location.href); } catch { return false; }
            return u.origin === location.origin && !!appFor(u.pathname) && openUrl(href, null);
        },
        close(cw) { if (!mine(cw)) return deskBridge.close(cw); const w = winOf(cw); if (w) close(w); },
        minimize(cw) { if (!mine(cw)) return deskBridge.minimize(cw); const w = winOf(cw); if (w) minimize(w); },
        isMinimized(cw) { if (!mine(cw)) return deskBridge.isMinimized(cw); const w = winOf(cw); return !!(w && w.min); },
        child,
        dialogsSeparate,
        // webtop
        apps: () => Object.fromEntries(['tsd', 'fsm'].map(k => [k, { name: APPS[k].name, running: running(k).map(w => ({ id: w.id, min: w.min })) }])),
        launch(k) { return k === 'tsd' ? !!launchTsd({}) : !!launch(k, S.apt ? { apt: S.apt } : {}); },
        // The home page desktop (desktop/desktop.js) starts any application here by key.
        open(k) { return APPS[k] ? (k === 'tsd' ? !!launchTsd({}) : !!launch(k, S.apt ? { apt: S.apt } : {})) : false; },
        suspend(k) { running(k).forEach(w => { if (!w.min) minimize(w); }); notifyWebtop(); },
        resume(k) { running(k).forEach(w => { if (w.min) restore(w); }); notifyWebtop(); },
        end(k) { running(k).slice().forEach(close); notifyWebtop(); },
        logout,
        user: () => 'TSD-C',
        // ── for the home page desktop ──
        blur() { const prev = focused; focused = null; if (prev) paint(prev); },
        visible: () => wins.some(w => !w.min && !w.transient),
        minimizeAll() { wins.forEach(w => { if (!w.min && !w.parent) minimize(w); }); },
        restoreAll() { wins.forEach(w => { if (w.min) restore(w); }); },
        // System > TMU Workstation on the desktop: the workstation's own System menu items.
        menu: () => [
            ...PANEL_MENUS.system().filter(it => Array.isArray(it) && /^(Preferences|Shared Setups)$/.test(it[0])),
            '-',
            ['Log Out of the Workstation...', logout, { dis: !wins.length }],
        ],
    };

    // keyboard: the window manager's own bindings (Alt+F9 minimize, Alt+F10 maximize)
    window.addEventListener('keydown', e => {
        if (!focused) return;
        if (e.altKey && e.key === 'F9') { e.preventDefault(); minimize(focused); }
        else if (e.altKey && e.key === 'F10') { e.preventDefault(); toggleMax(focused); }
        else if (e.key === 'Escape') hideMenu();
    });
    window.TfmWs.key = (cw, e) => {
        if (!mine(cw)) return deskBridge.key(cw, e);
        const w = winOf(cw); if (!w) return false;
        if (e.altKey && e.key === 'F9') { minimize(w); return true; }
        if (e.altKey && e.key === 'F10') { toggleMax(w); return true; }
        return false;
    };

    if (!D) $('showDesk').onclick = () => {
        const vis = wins.filter(w => !w.min);
        if (vis.length) vis.forEach(minimize); else wins.forEach(restore);
    };

    // ── Clock (GNOME panel format, local time) ─────────────────────────────
    function tick() {
        const d = new Date();
        const z = String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0') + 'Z';
        $('clock').textContent = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + ', ' +
            d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '   ' + z;
    }
    if (!D) { tick(); setInterval(tick, 10000); }

    // ── Start: restore the session, or the first-login layout ───────────────
    const saved = (S.wins || []).slice().sort((a, b) => (a.z || 0) - (b.z || 0));
    let any = false;
    for (const g of saved) {
        if (!APPS[g.app]) continue;
        // On the home desktop the session comes back in the window list, not over the desktop.
        create(g.app, g.p || {}, D && !qs.has('shared') ? { ...g, min: true } : g);
        any = true;
    }
    if (qs.has('shared')) history.replaceState(null, '', location.pathname);
    if (D) { if (qs.has('shared')) focus(topmost()); return; }
    if (qs.get('open') && APPS[qs.get('open')]) {
        launch(qs.get('open'), S.apt ? { apt: S.apt } : {});
        history.replaceState(null, '', location.pathname);
    } else if (first || !any) {
        // first login: the TSD's default screen fills the display, the webtop in front of it
        launchTsd({});
        launch('webtop');
    } else {
        focus(topmost());
    }
})();
