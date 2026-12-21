// SwimLive: polling that stops while nobody can see the page.
//
// About 55 pages poll the server on a timer, and before this almost none of them stopped when
// the tab was in the background. Inside the TMU workstation (/tfm/ws) it is worse: a minimized
// window is still a visible document to the browser, so every tool ever opened kept polling the
// Pi. Each poll is cheap; dozens of them per viewer, all day, are not.
//
//   SwimLive.every(fn, ms)   drop-in for setInterval(fn, ms). Returns the interval id, so
//                            clearInterval() still works. While the page is hidden or its
//                            workstation window is minimized, ticks are skipped; when it is
//                            seen again, a skipped tick runs once at once, so the page is never
//                            left showing stale data for up to a whole period.
//   SwimLive.visible()       true when the tab is visible and its workstation window (if any)
//                            is not minimized.
//   SwimLive.onChange(cb)    cb(visible) on every change.
//
// Use it for network polls only. Clocks and render loops stay on setInterval: they cost the
// viewer's CPU, not the server's, and the browser already throttles hidden tabs.
//
// Classic script, no dependencies. Also loads in node (globalThis.SwimLive).
var SwimLive = (function (root) {
    'use strict';
    const doc = root.document;
    const listeners = [];
    const timers = new Map();   // id -> { fn, missed }
    let last = null;

    function minimized() {
        try {
            const host = root.parent && root.parent !== root ? root.parent.TfmWs : null;
            return !!(host && host.isMinimized && host.isMinimized(root));
        } catch (e) { return false; }   // a cross-origin parent: not ours, so not minimized
    }

    function visible() {
        if (doc && doc.visibilityState === 'hidden') return false;
        return !minimized();
    }

    function run(t) {
        t.missed = false;
        try { t.fn(); } catch (e) { console.error(e); }
    }

    function recheck() {
        const v = visible();
        if (v === last) return;
        last = v;
        if (v) for (const t of timers.values()) if (t.missed) run(t);
        for (const cb of listeners.slice()) { try { cb(v); } catch (e) { console.error(e); } }
    }

    function every(fn, ms) {
        const t = { fn, missed: false };
        const id = setInterval(() => {
            if (!timers.has(id)) return;
            if (visible()) run(t); else t.missed = true;
        }, ms);
        timers.set(id, t);
        return id;
    }

    // clearInterval(id) cannot tell us it ran, so forget ids lazily: a cleared interval never
    // fires again, and its entry only matters if it is marked missed when the page comes back.
    // Wrap clearInterval so that case cannot run a callback the page has stopped.
    const nativeClear = root.clearInterval;
    if (typeof nativeClear === 'function') {
        root.clearInterval = function (id) { timers.delete(id); return nativeClear.call(root, id); };
    }

    function onChange(cb) { listeners.push(cb); }

    if (doc && doc.addEventListener) doc.addEventListener('visibilitychange', recheck);
    last = visible();

    // _recheck is called by the workstation when it minimizes or restores this page's window.
    return { every, visible, onChange, _recheck: recheck };
})(typeof window !== 'undefined' ? window : globalThis);
// A top-level var is a window property in a browser; in node it is set on globalThis for tests.
globalThis.SwimLive = SwimLive;
