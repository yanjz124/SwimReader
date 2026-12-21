// WinMgr: movable windows for the replica pages, behavior only (no look).
//
// About 18 pages carry their own drag code for floating windows (TGUI and PGUI Motif windows,
// IDST, FSM dialogs, ERAM/EDST views, TSD dialogs...). Each re-solves the same four things:
// drag by a title bar, keep the window on screen, bring it to the front, and remember where it
// was. This is that once. How a window LOOKS stays the page's own business: the replicas copy
// different real systems and must keep doing so.
//
//   WinMgr.makeMovable(el, opts)  opts: { handle: element or selector inside el (default el),
//                                         key: name to remember the position under (optional),
//                                         storage: localStorage key holding all positions
//                                                  (default 'winmgr.v1'),
//                                         onMove(x, y): after each drag,
//                                         raise: false leaves stacking to the page }
//                                 el must be position: absolute or fixed. Positions are left/top
//                                 in its offset parent (a desk under a toolbar, say), and it is
//                                 kept inside that parent; with none, inside the viewport.
//                                 Returns { restore, dispose }.
//   WinMgr.raise(el)              bring el above every window WinMgr manages.
//   WinMgr.restore(el, key, opts) put el back where key was left (clamped to the viewport).
//   WinMgr.clamp(x, y, w, h, vw, vh)  pure: keep at least a grab strip of the window on screen.
//
// Drag starts only on the primary button. A click on a button, input or link inside the handle
// is left alone, so close boxes and menus in a title bar keep working.
//
// Classic script; the pure parts load in node (globalThis.WinMgr) for tests.
var WinMgr = (function (root) {
    'use strict';
    const GRAB = 24;       // px of the title bar that must stay reachable
    let top = 1000;        // z-index counter shared by every managed window

    function clamp(x, y, w, h, vw, vh) {
        const minX = GRAB - w, maxX = vw - GRAB;
        return {
            x: Math.round(Math.min(Math.max(x, minX), maxX)),
            y: Math.round(Math.min(Math.max(y, 0), Math.max(0, vh - GRAB))),
        };
    }

    function readAll(storage) {
        try { return JSON.parse(root.localStorage.getItem(storage) || '{}') || {}; } catch { return {}; }
    }
    function writeOne(storage, key, pos) {
        try {
            const all = readAll(storage);
            all[key] = pos;
            root.localStorage.setItem(storage, JSON.stringify(all));
        } catch { /* private mode or quota: positions just are not kept */ }
    }

    function raise(el) { el.style.zIndex = String(++top); }

    // The box left/top are measured in: the offset parent, unless that is the page itself.
    function frame(el) {
        const p = el.offsetParent;
        if (!p || p === root.document?.body || p === root.document?.documentElement) {
            return { left: 0, top: 0, w: root.innerWidth, h: root.innerHeight };
        }
        const r = p.getBoundingClientRect();
        return { left: r.left + p.clientLeft, top: r.top + p.clientTop, w: p.clientWidth, h: p.clientHeight };
    }

    function place(el, x, y) {
        const f = frame(el);
        const c = clamp(x, y, el.offsetWidth, el.offsetHeight, f.w, f.h);
        el.style.left = c.x + 'px';
        el.style.top = c.y + 'px';
        return c;
    }

    function restore(el, key, opts) {
        const storage = (opts && opts.storage) || 'winmgr.v1';
        const p = key ? readAll(storage)[key] : null;
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
        place(el, p.x, p.y);
        return true;
    }

    const INTERACTIVE = 'button, input, select, textarea, a, [contenteditable], [data-nodrag]';

    function makeMovable(el, opts) {
        opts = opts || {};
        const storage = opts.storage || 'winmgr.v1';
        const handle = typeof opts.handle === 'string' ? el.querySelector(opts.handle) : (opts.handle || el);
        let drag = null;

        function down(e) {
            if (e.button !== 0) return;
            if (opts.raise !== false) raise(el);
            if (e.target.closest && e.target.closest(INTERACTIVE)) return;
            const r = el.getBoundingClientRect(), f = frame(el);
            drag = { dx: e.clientX - r.left + f.left, dy: e.clientY - r.top + f.top, id: e.pointerId };
            try { handle.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
            e.preventDefault();
        }
        function move(e) {
            if (!drag || e.pointerId !== drag.id) return;
            const c = place(el, e.clientX - drag.dx, e.clientY - drag.dy);
            if (opts.onMove) opts.onMove(c.x, c.y);
        }
        function up(e) {
            if (!drag || e.pointerId !== drag.id) return;
            drag = null;
            if (opts.key) writeOne(storage, opts.key, { x: parseInt(el.style.left, 10), y: parseInt(el.style.top, 10) });
        }
        // Any pointer press anywhere in the window brings it to the front, as on a desktop.
        const front = () => { if (opts.raise !== false) raise(el); };

        handle.addEventListener('pointerdown', down);
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        handle.addEventListener('pointercancel', up);
        el.addEventListener('pointerdown', front, true);
        if (opts.key) restore(el, opts.key, { storage });

        return {
            restore: () => restore(el, opts.key, { storage }),
            dispose() {
                handle.removeEventListener('pointerdown', down);
                handle.removeEventListener('pointermove', move);
                handle.removeEventListener('pointerup', up);
                handle.removeEventListener('pointercancel', up);
                el.removeEventListener('pointerdown', front, true);
            },
        };
    }

    return { makeMovable, raise, restore, clamp, GRAB };
})(typeof window !== 'undefined' ? window : globalThis);
globalThis.WinMgr = WinMgr;
