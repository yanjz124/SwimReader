// TFM Convective Forecast (TCF) for the TSD's Select Weather dialog.
//
// The TSD-C Reference Manual 9.6 (pp. 5-124..5-130) draws the CCFP: a polygon per forecast area,
// its fill pattern for coverage (solid high, medium, sparse low), its color for confidence (slate
// blue high, gray low), a data block with the echo tops (290, 340, 390, or 400 for 40,000 ft and
// above) and a growth arrow, a leader line from block to polygon, a 2/4/6 hour choice, and the
// Times box showing issue and valid time, expired 2.5 hours after the last update.
//
// The CCFP has since been replaced by the TCF, which the Aviation Weather Center publishes
// as GeoJSON (/api/data/tcf, proxied as /api/wx/tcf). The TSD draws the TCF the way the manual
// draws the CCFP. What the TCF lacks on that feed is left out, not invented: it has no growth
// rate, no speed and direction of movement, and no lines of convection, and only high confidence.
// Its forecasts are 4, 6 and 8 hours after issue rather than 2, 4 and 6.
//
// Pure: no DOM, no fetch. Loads in a page as window.TsdTcf and in node on globalThis.
(function (root) {
    'use strict';

    const SLATE_BLUE = '#6A5ACD';   // X11 SlateBlue: high confidence (RM 5-125)
    const GRAY = '#BEBEBE';         // X11 gray: low confidence
    const EXPIRE_MS = 2.5 * 3600e3; // RM 5-125: expired 2.5 hours after the last update

    /** Fill per coverage: dot spacing in pixels, 0 for a solid fill. */
    function fillStep(coverage) {
        const c = String(coverage || '').toLowerCase();
        if (c === 'high' || c === 'solid') return 0;
        if (c === 'medium') return 3;
        return 6;   // sparse, low, or anything unknown: the lightest fill
    }

    function color(confidence) {
        return String(confidence || '').toLowerCase() === 'low' ? GRAY : SLATE_BLUE;
    }

    /** The data block's tops: three digits; 400 means 40,000 ft and above. */
    function topsText(tops) {
        const m = String(tops ?? '').match(/\d{3}/);
        return m ? m[0] : '';
    }

    /** Forecast hours after issue for each valid time, e.g. [4, 6, 8]. */
    function leadHours(issue, valid) {
        const i = Date.parse(issue);
        return (valid || []).map(v => Number.isFinite(i) ? Math.round((Date.parse(v) - i) / 3600e3) : null);
    }

    /** The areas valid at product.valid[idx]. */
    function areasFor(product, idx) {
        const v = product?.valid?.[idx];
        if (!v) return [];
        return (product.areas || []).filter(a => a.valid === v);
    }

    function expired(issue, now) {
        const i = Date.parse(issue);
        return !Number.isFinite(i) || now - i > EXPIRE_MS;
    }

    /** Ray-casting test; ring is [[lon, lat], ...]. */
    function inside(ring, lon, lat) {
        let inPoly = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i], [xj, yj] = ring[j];
            if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inPoly = !inPoly;
        }
        return inPoly;
    }

    /** 'hhmm' of an ISO time, or '----'. */
    function hhmm(iso) {
        const t = Date.parse(iso);
        return Number.isFinite(t) ? new Date(t).toISOString().slice(11, 16).replace(':', '') : '----';
    }

    root.TsdTcf = { SLATE_BLUE, GRAY, EXPIRE_MS, fillStep, color, topsText, leadHours, areasFor, expired, inside, hhmm };
})(typeof window !== 'undefined' ? window : globalThis);
