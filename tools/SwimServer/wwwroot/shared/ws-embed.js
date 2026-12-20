// Inside the TMU workstation (/tfm/ws) every tool runs in a window of the workstation's window
// manager. This file makes a page behave as that window's contents rather than as a web page:
//   - html.ws-embed hides the site's own navigation (HOME, breadcrumbs, the airport tab strip,
//     the font-size control) and the page heading the window title already carries;
//   - a pointer press focuses and raises the window;
//   - a click on a same-site link is handed to the workstation, which opens the matching
//     application (or Firefox) instead of turning this window into another page;
//   - the page title is reported so a browser window's title follows it.
// Outside the workstation it does nothing. Loaded by frame.js and directly by the pages that do
// not use frame.js (TSD, EDST, FDIO).
(function () {
    let host = null;
    try { if (window.parent !== window && window.parent.TfmWs && window.parent.TfmWs.isWs) host = window.parent.TfmWs; } catch (e) { host = null; }
    if (!host) return;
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
    document.addEventListener('click', function (e) {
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
    });
    function sendTitle() { host.title(window, document.title); }
    const watch = function () {
        sendTitle();
        const t = document.querySelector('title');
        if (t) new MutationObserver(sendTitle).observe(t, { childList: true, characterData: true, subtree: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
})();
