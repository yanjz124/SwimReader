// ASDE-X target symbols, traced from the FAA ASDE-X CHI figures ("ASDE-X icons" and the
// day/night palettes, ACT-530 Early User Involvement Event report, 2001, Figs 2-4).
//
// Pure: no DOM, no map. Loaded by scope.html as a classic script (window.AsdexTargets) and
// loadable in node, where it lands on globalThis.AsdexTargets.
//
// Geometry is in symbol units, nose / top up, origin at the symbol's center, drawn in the
// scope's 18-unit icon box. Every shape was measured off the figure at one common scale
// (an aircraft is 16 units nose to tail), so the relative sizes are the figure's:
//   aircraft  16 long, 12.8 span, swept wings, swallowtail stabilizer
//   heavy     the same airframe, slightly larger, with a hole through the fuselage at the
//             wing root (an orange ring around a dark dot)
//   unknown   a kite, the same length as an aircraft, widest two thirds of the way down
//   vehicle   a house: square body, gabled roof, ~11 tall and 7.5 wide; the roof points
//             along the heading
//   coast     a gray circle with the track's three-digit coast number in it
//   suspend   a gray box with the track's suspend number in it
(function () {
    'use strict';

    const AIRCRAFT_PATH =
        'M -0.89 -7.1 A 0.89 0.89 0 0 1 0.89 -7.1 ' +
        'L 0.89 -1.07 L 6.4 2.84 L 6.4 3.82 L 0.89 2.31 L 0.89 5.69 ' +
        'L 2.84 7.29 L 2.84 8 L 1.24 8 L 0 7.02 L -1.24 8 L -2.84 8 L -2.84 7.29 ' +
        'L -0.89 5.69 L -0.89 2.31 L -6.4 3.82 L -6.4 2.84 L -0.89 -1.07 Z';

    // The heavy's dot: center on the fuselage just aft of the wing root, ring and hole radii.
    // The hole is cut with a mask (HEAVY_MASK_ID, defined once by maskDefs()), so what shows
    // through it is the map, as the figure's black background shows through.
    const HEAVY_SCALE = 1.08;
    const HEAVY_DOT = { cy: 1.1, ring: 1.6, hole: 1.05 };
    const HEAVY_MASK_ID = 'asdexHeavyHole';

    function maskDefs() {
        return `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>` +
            `<mask id="${HEAVY_MASK_ID}" maskUnits="userSpaceOnUse" x="-10" y="-10" width="20" height="20">` +
            `<rect x="-10" y="-10" width="20" height="20" fill="#fff"/>` +
            `<circle cx="0" cy="${HEAVY_DOT.cy}" r="${HEAVY_DOT.hole}" fill="#000"/></mask></defs></svg>`;
    }

    const UNKNOWN_PATH = 'M 0 -7.7 L 2.67 2.76 L 0 7.7 L -2.67 2.76 Z';
    const VEHICLE_PATH = 'M 0 -5.4 L 3.73 -0.98 L 3.73 5.42 L -3.73 5.42 L -3.73 -0.98 Z';

    // Target colors are CRC's (user's choice, 2026-12-20): aircraft white, heavy/B757
    // orange, unknown cyan, vehicle a darker cyan at 75% opacity, the same day and night.
    // Only the shapes come from the manual. Coast and suspend keep the manual's gray with
    // yellow digits by day and white digits at night.
    const PALETTE = {
        day:   { aircraft: '#ffffff', unknown: '#00ffff', heavy: '#ff8c00', vehicle: '#00cccc', cs: '#b2b2b2', csText: '#ffff66' },
        night: { aircraft: '#ffffff', unknown: '#00ffff', heavy: '#ff8c00', vehicle: '#00cccc', cs: '#b2b2b2', csText: '#ffffff' },
    };
    const VEHICLE_OPACITY = 0.75;

    function colors(night) { return night ? PALETTE.night : PALETTE.day; }

    // SVG markup for one target, in the -9..9 icon box. `hdg` rotates every shape; the
    // vehicle's roof point is its direction of travel, like an aircraft's nose. `hdg` null means unknown
    // heading: drawn north-up.
    function symbol(cat, hdg, night) {
        const c = colors(night);
        const rot = (inner) => (hdg == null ? inner : `<g transform="rotate(${Math.round(hdg)})">${inner}</g>`);
        switch (cat) {
            case 'heavy':
                return rot(`<g transform="scale(${HEAVY_SCALE})" mask="url(#${HEAVY_MASK_ID})" fill="${c.heavy}">` +
                    `<path d="${AIRCRAFT_PATH}"/><circle cx="0" cy="${HEAVY_DOT.cy}" r="${HEAVY_DOT.ring}"/></g>`);
            case 'unknown':
                return rot(`<path d="${UNKNOWN_PATH}" fill="${c.unknown}"/>`);
            case 'vehicle':
                return rot(`<path d="${VEHICLE_PATH}" fill="${c.vehicle}" fill-opacity="${VEHICLE_OPACITY}"/>`);
            default:
                return rot(`<path d="${AIRCRAFT_PATH}" fill="${c.aircraft}"/>`);
        }
    }

    // Coast (circle) and suspend (box) targets carry their number inside the shape, so the
    // shape grows with the digits: the CHI sizes these from the data block font.
    function numbered(kind, label, night, fontPx) {
        const c = colors(night);
        const f = Math.max(8, fontPx || 13);
        const text = String(label);
        const w = text.length * f * 0.6;
        const textEl = `<text x="0" y="0" fill="${c.csText}" font-family="Consolas, monospace" font-weight="bold" font-size="${f}" text-anchor="middle" dominant-baseline="central">${text}</text>`;
        if (kind === 'coast') {
            const r = Math.max(w / 2 + f * 0.25, f * 0.75);
            return `<circle cx="0" cy="0" r="${r.toFixed(1)}" fill="${c.cs}"/>${textEl}`;
        }
        const bw = w + f * 0.9, bh = f * 1.35;
        return `<rect x="${(-bw / 2).toFixed(1)}" y="${(-bh / 2).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${c.cs}"/>${textEl}`;
    }

    // ── Coast numbering ────────────────────────────────────────────────────────
    // A track that loses surveillance coasts: its target becomes a numbered circle and an
    // entry `C nnn` goes on the Coast/Suspend list. Numbers are three digits (the CHI figures
    // use 301, 304, 306), unique among coasting tracks, kept for as long as the track coasts
    // and released when it is detected again or dropped.
    function CoastNumbers(first, last) {
        this.first = first || 300;
        this.last = last || 999;
        this.byTrack = new Map();
        this.next = this.first;
    }
    CoastNumbers.prototype.get = function (tid) {
        if (this.byTrack.has(tid)) return this.byTrack.get(tid);
        const used = new Set(this.byTrack.values());
        const span = this.last - this.first + 1;
        for (let i = 0; i < span; i++) {
            const n = this.first + ((this.next - this.first + i) % span);
            if (!used.has(n)) {
                this.byTrack.set(tid, n);
                this.next = n + 1 > this.last ? this.first : n + 1;
                return n;
            }
        }
        return null;
    };
    CoastNumbers.prototype.release = function (tid) { this.byTrack.delete(tid); };
    CoastNumbers.prototype.has = function (tid) { return this.byTrack.has(tid); };

    const api = {
        AIRCRAFT_PATH, UNKNOWN_PATH, VEHICLE_PATH, HEAVY_DOT, HEAVY_MASK_ID, maskDefs,
        PALETTE, colors, symbol, numbered, CoastNumbers,
    };
    // The page reads it off window; node (a unit check) off globalThis.
    if (typeof window !== 'undefined') window.AsdexTargets = api;
    else globalThis.AsdexTargets = api;
})();
