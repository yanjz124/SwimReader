// Runway Layout (TSD-C Reference Manual 9.6, Maps > Runway Layout, pp. 5-38..5-40).
//
// "An enlarged map of the runways for an airport you specify, as well as the airport's official
// name and location. If a certain airport's runway layout is unavailable to the TSD, only the
// official airport name and location appear." Runways are drawn against a green background,
// labeled, and color-coded by surface, with a Legend of twelve materials. The colors below were
// read from the manual's Runway Legend figure and named as their nearest X11 colors.
//
// Data: NASR APT_BASE / APT_RWY / APT_RWY_END through /api/nasr/runways/{id}.
//
// Pure: no DOM, no fetch. Loads in a page as window.TsdRunways and in node on globalThis.
(function (root) {
    'use strict';

    const BACKGROUND = '#00FF00';
    // The legend's order, as the manual's figure lists it.
    const LEGEND = [
        ['Asphalt', '#000000'], ['Water', '#0000FF'], ['Mats', '#FF00FF'], ['Snow', '#FFFFFF'],
        ['Concrete', '#8FBC8F'], ['Grass', '#6B8E23'], ['Gravel', '#FFD700'], ['Treated', '#CD0000'],
        ['Ice', '#00FFFF'], ['Turf', '#CDC673'], ['Dirt', '#D2691E'], ['Unknown', '#FF0000'],
    ];
    const BY_NAME = Object.fromEntries(LEGEND);
    // NASR SURFACE_TYPE_CODE, first component (e.g. "ASPH-G", "CONC-TRTD", "ASPH-CONC").
    const NASR = {
        ASPH: 'Asphalt', CONC: 'Concrete', TURF: 'Turf', GRASS: 'Grass', GRVL: 'Gravel', GRAVEL: 'Gravel',
        DIRT: 'Dirt', WATER: 'Water', SNOW: 'Snow', ICE: 'Ice', MATS: 'Mats', TRTD: 'Treated', TREATED: 'Treated',
        PEM: 'Asphalt',   // partially concrete, asphalt or bitumen-bound macadam
        PSP: 'Mats',      // pierced steel planking
    };

    function material(code) {
        const first = String(code || '').toUpperCase().split(/[-/ ]/)[0];
        return NASR[first] || 'Unknown';
    }
    const color = code => BY_NAME[material(code)];

    // "BOS: GENERAL EDWARD LAWRENCE LOGAN INTL (AIRPORT) BOSTON,MA 42°21.86'N 71°0.31'W" (figure p. 5-39).
    const SITE = { A: 'AIRPORT', B: 'BALLOONPORT', C: 'SEAPLANE BASE', G: 'GLIDERPORT', H: 'HELIPORT', S: 'SEAPLANE BASE', U: 'ULTRALIGHT' };
    function dm(v, pos, neg) {
        const a = Math.abs(v), d = Math.floor(a), m = (a - d) * 60;
        return `${d}\u00B0${m.toFixed(2)}'${v >= 0 ? pos : neg}`;
    }
    function header(apt) {
        const site = SITE[String(apt.siteType || '').toUpperCase()] || 'AIRPORT';
        const where = [apt.city, apt.state].filter(Boolean).join(',');
        return `${apt.lid}: ${apt.name || ''} (${site}) ${where} ${dm(apt.lat, 'N', 'S')} ${dm(apt.lon, 'E', 'W')}`.replace(/\s+/g, ' ').trim();
    }

    /**
     * Runways as screen segments for a w x h canvas: a fixed scale (ft per pixel) unless the field
     * would not fit, in which case it shrinks to fit with a margin. Returns
     * [{id, color, x1, y1, x2, y2, px, ends: [{id, x, y, dx, dy}]}] with (dx, dy) the outward unit
     * vector of each end, for its label.
     */
    function layout(apt, w, h, ftPerPx = 50) {
        const FT_PER_DEG_LAT = 364000;
        const kx = FT_PER_DEG_LAT * Math.cos(apt.lat * Math.PI / 180);
        const rw = (apt.runways || []).filter(r => (r.ends || []).length === 2);
        let maxFt = 0;
        for (const r of rw) for (const e of r.ends) {
            maxFt = Math.max(maxFt, Math.abs((e.lon - apt.lon) * kx), Math.abs((e.lat - apt.lat) * FT_PER_DEG_LAT));
        }
        const half = Math.min(w, h) / 2 - 40;
        const scale = maxFt / ftPerPx > half ? maxFt / half : ftPerPx;
        const xy = e => [w / 2 + (e.lon - apt.lon) * kx / scale, h / 2 - (e.lat - apt.lat) * FT_PER_DEG_LAT / scale];
        return rw.map(r => {
            const [a, b] = r.ends.map(xy);
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
            const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
            return {
                id: r.id, color: color(r.surface), x1: a[0], y1: a[1], x2: b[0], y2: b[1],
                px: Math.max(3, Math.min(10, (r.widthFt || 100) / scale * 2)),
                ends: [{ id: r.ends[0].id, x: a[0], y: a[1], dx: -ux, dy: -uy }, { id: r.ends[1].id, x: b[0], y: b[1], dx: ux, dy: uy }],
            };
        });
    }

    root.TsdRunways = { BACKGROUND, LEGEND, material, color, header, layout };
})(typeof window !== 'undefined' ? window : globalThis);
