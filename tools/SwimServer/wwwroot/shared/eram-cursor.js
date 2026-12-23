// The ERAM crosshair pointer, shared by the R-side scope and the D-side EDST (owner 2026-12-23:
// the same cursor on both, over everything). Pages style with cursor: var(--eram-cursor); this
// keeps that variable at the CURSOR size and brightness set on the scope's toolbar.
(function () {
'use strict';

const root = document.documentElement;

function uri(color, px) {
    const c = encodeURIComponent(color);
    return `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='${px}' height='${px}' viewBox='0 0 16 16'%3E%3Cline x1='8' y1='1' x2='8' y2='4' stroke='${c}' stroke-width='4.5'/%3E%3Cline x1='8' y1='12' x2='8' y2='15' stroke='${c}' stroke-width='4.5'/%3E%3Cline x1='1' y1='8' x2='4' y2='8' stroke='${c}' stroke-width='4.5'/%3E%3Cline x1='12' y1='8' x2='15' y2='8' stroke='${c}' stroke-width='4.5'/%3E%3Crect x='4' y='4' width='8' height='8' fill='none' stroke='${c}' stroke-width='1.3'/%3E%3C/svg%3E`;
}

// Chrome replaces a custom cursor image with its fallback whenever the image would
// extend past the viewport edge, i.e. within half the cursor size of an edge.
// Inside that band only, the native cursor is hidden (html.eram-cursor-edge sets
// --eram-cursor to none) and the same cursor is drawn as a DOM element, which is
// clipped by the viewport and slides off the edge. Everywhere else the native image
// cursor is used, so normal movement has no drawn-cursor lag.
let px = 16;
let edgeEl = null;
let styleEl = null;

function init() {
    if (edgeEl) return;
    styleEl = document.createElement('style');
    document.head.appendChild(styleEl);
    edgeEl = document.createElement('canvas');
    edgeEl.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:2147483647;display:none;';
    document.body.appendChild(edgeEl);

    let inEdge = false, lastTarget = null, lastShow = false;
    const hide = () => {
        edgeEl.style.display = 'none';
        if (inEdge) { inEdge = false; root.classList.remove('eram-cursor-edge'); }
    };
    document.addEventListener('pointermove', (e) => {
        if (e.pointerType !== 'mouse') { hide(); return; }
        const x = e.clientX, y = e.clientY, band = px / 2 + 1;
        const edge = x < band || y < band || x > root.clientWidth - band || y > root.clientHeight - band;
        if (!edge) { hide(); return; }
        if (!inEdge) { inEdge = true; root.classList.add('eram-cursor-edge'); lastTarget = null; }
        if (e.target !== lastTarget) {
            lastTarget = e.target;
            // Only draw where the ERAM cursor applies (computed cursor is now `none`)
            lastShow = e.target instanceof Element && getComputedStyle(e.target).cursor === 'none';
        }
        // The OS stops the pointer at the last pixel, so it can never travel off-screen;
        // once pinned against the right edge, hide it as if it had moved off.
        const offRight = x >= root.clientWidth - 1;
        edgeEl.style.display = lastShow && !offRight ? 'block' : 'none';
        edgeEl.style.transform = `translate(${x - px / 2}px, ${y - px / 2}px)`;
    }, { passive: true, capture: true });
    root.addEventListener('pointerleave', hide);
    window.addEventListener('blur', hide);
}

// brightness 0-100 (black to white); size 1-5 (TI 6110.100 5.4): 16 px at 1, 4 px more per step.
function set(brightness, size) {
    init();
    const b = Number.isFinite(brightness) ? Math.max(0, Math.min(100, brightness)) : 100;
    const v = Math.round(255 * b / 100);
    const color = `rgb(${v}, ${v}, ${v})`;
    px = 16 + 4 * (Math.max(1, Math.min(5, size || 1)) - 1);
    styleEl.textContent = `
        :root { --eram-cursor: url("${uri(color, px)}") ${px / 2} ${px / 2}, default; }
        :root.eram-cursor-edge { --eram-cursor: none; }
    `;
    // The native cursor is rasterized at its own size and then scaled for the display's DPI, which
    // softens the thin box to gray. Drawing the same SVG into a canvas that size and letting the
    // browser upscale the bitmap reproduces the same look; an inline SVG would render crisp.
    const size0 = px;
    const img = new Image();
    img.onload = () => {
        if (size0 !== px) return;   // a newer size replaced this one while it loaded
        edgeEl.width = edgeEl.height = px;
        edgeEl.style.width = edgeEl.style.height = `${px}px`;
        edgeEl.getContext('2d').drawImage(img, 0, 0, px, px);
    };
    img.src = uri(color, px);
}

// For the EDST, which has no CURSOR menu: use what the scope saved, and follow its changes.
function followScope() {
    const apply = (json) => {
        let s = null;
        try { s = JSON.parse(json); } catch { /* unreadable settings: the defaults */ }
        set(s?.tbState?.bright?.cursor, s?.cursorSize);
    };
    let saved = null;
    try { saved = localStorage.getItem('eram-settings'); } catch { /* storage blocked: the defaults */ }
    apply(saved);
    window.addEventListener('storage', (e) => { if (e.key === 'eram-settings') apply(e.newValue); });
}

window.EramCursor = { set, followScope };
})();
