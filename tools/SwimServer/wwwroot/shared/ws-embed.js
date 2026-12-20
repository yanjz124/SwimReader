// Inside the TMU workstation (/tfm/ws) every tool runs in a window of the workstation's window
// manager. This file makes a page behave as that window's contents rather than as a web page:
//   - html.ws-embed hides the site's own navigation (HOME, breadcrumbs, the airport tab strip,
//     the font-size control) and the page heading the window title already carries;
//   - a pointer press focuses and raises the window;
//   - a click on a same-site link is handed to the workstation, which opens the matching
//     application (or Firefox) instead of turning this window into another page;
//   - the page title is reported so a browser window's title follows it;
//   - WsDetach lifts a dialog out of the page into its own desktop window (see below).
// Outside the workstation it does nothing. Loaded by frame.js and directly by the pages that do
// not use frame.js (TSD, EDST, FDIO), and before its own script by a page that lifts dialogs
// out at startup (FSM).
(function () {
    let host = null;
    try { if (window.parent !== window && window.parent.TfmWs && window.parent.TfmWs.isWs) host = window.parent.TfmWs; } catch (e) { host = null; }
    if (!host || window.WsHost) return;   // also loaded by frame.js on pages that include it first
    window.WsHost = host;
    const de = document.documentElement;
    de.classList.add('ws-embed');
    if (!document.querySelector('link[href^="/shared/ws-embed.css"]')) {
        const l = document.createElement('link');
        l.rel = 'stylesheet'; l.href = '/shared/ws-embed.css';
        (document.head || de).appendChild(l);
    }
    document.addEventListener('pointerdown', function () { host.focus(window); }, true);
    document.addEventListener('keydown', function (e) {
        if ((e.altKey && (e.key === 'F9' || e.key === 'F10')) && host.key(window, e)) e.preventDefault();
    }, true);
    function onLink(e) {
        if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const a = e.target.closest && e.target.closest('a[href]');
        if (!a || a.hasAttribute('download')) return;
        const href = a.getAttribute('href');
        if (!href || href[0] === '#' || /^(javascript|mailto|tel):/i.test(href)) return;
        let u;
        try { u = new URL(a.href, location.href); } catch (err) { return; }
        if (u.origin === location.origin && u.pathname === location.pathname && u.search === location.search && u.hash) return;
        if (u.origin !== location.origin && a.target !== '_blank') { a.target = '_blank'; a.rel = 'noopener'; return; }
        if (u.origin !== location.origin) return;
        if (host.link(u.href, window)) e.preventDefault();
    }
    document.addEventListener('click', onLink);

    function sendTitle() { host.title(window, document.title); }
    const watch = function () {
        sendTitle();
        const t = document.querySelector('title');
        if (t) new MutationObserver(sendTitle).observe(t, { childList: true, characterData: true, subtree: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
    // ── Dialogs as their own desktop windows ────────────────────────────────
    // WsDetach.open(el, o) moves a dialog's element out of this page into an empty same-origin
    // frame in a desktop window of its own, with this page's stylesheets and <html>/<body>
    // attributes, so it renders as it did here and keeps every handler. A comment node marks
    // where it came from, and it goes back there when the window closes or the user picks
    // "Move Into Tool Window". WsDetach.watch(el, o) does it whenever the page shows el
    // (clears `hidden`) and closes the window when the page hides it again, so a page whose
    // dialogs open and close by `hidden` needs no other change. o: title (text or function),
    // bar (selector of the page's own title bar, hidden in the window and read for the title),
    // stretch (the content fills a resizable window), width, onClose, onInline. Pages look
    // elements up through WsDetach.find as well as document, since a lifted element is no
    // longer in this document.
    const kids = new Set();
    const CSS = 'html,body{height:auto!important;min-height:100%!important;margin:0!important;padding:0!important;overflow:auto!important;display:block!important}' +
        '[data-ws-child]{position:static!important;left:auto!important;top:auto!important;right:auto!important;bottom:auto!important;' +
        'margin:0!important;transform:none!important;max-width:none!important;max-height:none!important;border:0!important;' +
        'outline:0!important;box-shadow:none!important;z-index:auto!important;width:max-content}' +
        'html.ws-stretch,html.ws-stretch body{height:100%!important;overflow:hidden!important}' +
        '[data-ws-child][data-ws-stretch]{width:100vw!important;height:100vh!important;min-width:0!important;min-height:0!important;resize:none!important}';
    const editable = t => t && t.closest && t.closest('input, textarea, select, [contenteditable]');
    function open(el, o) {
        o = o || {};
        if (el._ws) { el._ws.focus(); return el._ws; }
        if (!host.child || !host.dialogsSeparate || !host.dialogsSeparate()) return null;
        // the bar is looked up each time: a page may redraw the element's contents
        const barText = () => {
            const b = o.bar && el.querySelector(o.bar);
            if (!b) return '';
            const c = b.cloneNode(true);
            c.querySelectorAll('button').forEach(x => x.remove());
            return c.textContent.replace(/\s+/g, ' ').trim();
        };
        const titleOf = () => (typeof o.title === 'function' ? o.title() : o.title) || barText() || document.title;
        const pre = el.getBoundingClientRect();
        const h = host.child(window, { title: titleOf(), w: o.width || pre.width || 360, h: pre.height || 200, resizable: !!o.stretch });
        if (!h) return null;
        const doc = h.doc, de = doc.documentElement;
        for (const a of document.documentElement.attributes) de.setAttribute(a.name, a.value);
        if (o.stretch) de.classList.add('ws-stretch');
        const loads = [];
        for (const n of document.head.querySelectorAll('link[rel="stylesheet"], style')) {
            const c = doc.importNode(n, true);
            if (c.tagName === 'LINK') loads.push(new Promise(r => { c.onload = c.onerror = r; setTimeout(r, 1500); }));
            doc.head.appendChild(c);
        }
        const st = doc.createElement('style');
        st.textContent = CSS + (o.bar ? `[data-ws-child] ${o.bar}{display:none!important}` : '');
        doc.head.appendChild(st);
        doc.body.className = document.body.className;
        const bg = getComputedStyle(el).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') doc.body.style.background = bg;
        const ph = document.createComment('ws-detach');
        el.before(ph);
        el.setAttribute('data-ws-child', '');
        if (o.stretch) el.setAttribute('data-ws-stretch', '');
        if (o.width) el.style.setProperty('width', o.width + 'px', 'important');
        doc.body.appendChild(el);
        const rec = { doc };
        kids.add(rec);
        const fit = () => {
            if (o.stretch || h.userSized()) return;
            const r = el.getBoundingClientRect();
            h.size(Math.max(r.width, el.scrollWidth), Math.max(r.height, el.scrollHeight));
        };
        const ro = new ResizeObserver(fit); ro.observe(el);
        Promise.all(loads).then(fit);
        let shown = titleOf();
        const mo = o.bar ? new MutationObserver(() => { const t = titleOf(); if (t !== shown) { shown = t; h.title(t); } }) : null;
        if (mo) mo.observe(el, { childList: true, characterData: true, subtree: true });
        doc.addEventListener('pointerdown', () => host.focus(h.win), true);
        doc.addEventListener('click', onLink);
        doc.addEventListener('keydown', e => {
            if (e.altKey && (e.key === 'F9' || e.key === 'F10')) return;
            if (e.key === 'Escape') { e.preventDefault(); ws.close(); return; }
            if (editable(e.target)) return;
            // the tool's own keyboard shortcuts still work while one of its dialogs has focus
            const f = new KeyboardEvent('keydown', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, bubbles: true, cancelable: true });
            if (!document.body.dispatchEvent(f)) e.preventDefault();
        });
        function restore() {
            if (!el._ws) return;
            el._ws = null;
            kids.delete(rec);
            ro.disconnect(); if (mo) mo.disconnect();
            el.removeAttribute('data-ws-child'); el.removeAttribute('data-ws-stretch');
            if (o.width) el.style.removeProperty('width');
            if (ph.parentNode) ph.replaceWith(el); else el.remove();
        }
        const ws = {
            el,
            focus() { h.focus(); },
            close() { if (!el._ws) return; restore(); h.close(); o.onClose && o.onClose(el); },
        };
        h.onClose = () => { restore(); o.onClose && o.onClose(el); };
        h.onInline = () => { restore(); o.onInline && o.onInline(el); };
        el._ws = ws;
        return ws;
    }
    function watchEl(el, o) {
        o = o || {};
        const opt = Object.assign({}, o, {
            onClose(e) { e.hidden = true; o.onClose && o.onClose(e); },
            onInline(e) { e._wsInline = true; o.onInline && o.onInline(e); },
        });
        const sync = () => {
            if (el.hidden) { el._wsInline = false; if (el._ws) el._ws.close(); return; }
            if (!el._ws && !el._wsInline) open(el, opt);
        };
        new MutationObserver(sync).observe(el, { attributes: true, attributeFilter: ['hidden'] });
        sync();
    }
    window.WsDetach = {
        enabled: () => !!(host.child && host.dialogsSeparate && host.dialogsSeparate()),
        open, watch: watchEl,
        find(id) { for (const k of kids) { const e = k.doc.getElementById(id); if (e) return e; } return null; },
    };
})();
