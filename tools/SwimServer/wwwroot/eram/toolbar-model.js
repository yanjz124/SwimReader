// Pure helpers behind the ERAM scope's Range View, Altitude Limits, Font, Draw and Pref Set
// menus (FAA TI 6110.100: 3.1 Range View, 4.17 Font, ch. 5 Pref Sets and Drawing Tools; CRC for
// the Altitude Limits Filter Menu). No DOM and no map, so node can test it.
(function () {
    'use strict';

    // Range View (3.1). The manual gives the steps (25 NM button, 1 NM slider, 10 NM beside the
    // slider) but no limits; these are ours.
    const RANGE_MIN = 5;
    const RANGE_MAX = 1500;
    const RANGE_STEP = 25;
    const RANGE_SLIDER_STEP = 10;
    const RANGE_PRESETS = [75, 150];     // the two values Fig 3-1 shows; adaptable in ERAM

    function clampRange(nm) {
        const n = Math.round(Number(nm));
        if (!Number.isFinite(n)) return null;
        return Math.max(RANGE_MIN, Math.min(RANGE_MAX, n));
    }

    // The Leaflet zoom that shows wantNm when curZoom shows curNm (range halves per zoom level).
    function zoomForRange(curZoom, curNm, wantNm) {
        if (!(curNm > 0) || !(wantNm > 0)) return curZoom;
        return curZoom + Math.log2(curNm / wantNm);
    }

    // A typed range value: digits only.
    function parseRange(s) {
        const t = String(s == null ? '' : s).trim();
        if (!/^\d{1,4}$/.test(t)) return null;
        const n = parseInt(t, 10);
        return n >= RANGE_MIN && n <= RANGE_MAX ? n : null;
    }

    // Altitude limits, hundreds of feet, written dddBddd (CRC: "100B230").
    const pad3 = n => String(Math.max(0, Math.min(999, n | 0))).padStart(3, '0');
    function fmtLimit(lo, hi) { return pad3(lo) + 'B' + pad3(hi); }
    function parseLimit(s) {
        const m = /^(\d{1,3})B(\d{1,3})$/.exec(String(s == null ? '' : s).trim().toUpperCase());
        if (!m) return null;
        const lo = parseInt(m[1], 10), hi = parseInt(m[2], 10);
        return lo <= hi ? { lo, hi } : null;
    }
    function inLimit(feet, lo, hi) {
        if (feet == null) return true;              // no Mode C: the limits cannot test it
        if (lo <= 0 && hi >= 999) return true;
        const fl = Math.round(feet / 100);
        return fl >= lo && fl <= hi;
    }
    // ALT LIM button value: the shared limit, or XXXXXXX when Targets and LDBs differ (CRC).
    function altLimLabel(t, l) {
        return (t.lo === l.lo && t.hi === l.hi) ? fmtLimit(t.lo, t.hi) : 'XXXXXXX';
    }

    // Font menu (4.17). LINE 4 follows the FDB size, offset by a step (CRC shows "=" for none).
    const LINE4_MIN = -3, LINE4_MAX = 3;
    function line4Label(off) { return off === 0 ? '=' : (off > 0 ? '+' + off : String(off)); }

    // Draw menu (5.2, 5.3).
    const DRAW_MAX = 200;                // 5.2
    const LINE_MAX_SEGMENTS = 29;        // 5.3.4
    const TEXT_MAX_CHARS = 20;           // 5.3
    const TEXT_MAX_LINES = 5;
    const CIRCLE_MIN_NM = 5, CIRCLE_MAX_NM = 50, CIRCLE_DEFAULT_NM = 5;   // 5.2.7
    const FONT_MIN = 1, FONT_MAX = 8, FONT_DEFAULT = 2;                  // 5.3, 5.3.2
    const COLOR_DEFAULT_BRIGHT = 60;                                     // 5.2.5
    // The four annotation colors, in the manual's order (5.2.5). Shades are ours.
    const DRAW_COLORS = [
        { id: 'green', hex: '#00FF00' },
        { id: 'white', hex: '#FFFFFF' },
        { id: 'coral', hex: '#F08070' },
        { id: 'yellow', hex: '#FFFF00' },
    ];
    // Text pixel size for font 1-8 (ours: the manual gives levels only).
    function annoFontPx(n) { return 8 + 2 * Math.max(FONT_MIN, Math.min(FONT_MAX, n | 0)); }
    // Brightness 0-100 to an opacity (ours; 0 keeps a faint trace so nothing vanishes unseen).
    function annoOpacity(b) { return 0.15 + 0.85 * Math.max(0, Math.min(100, b)) / 100; }
    // Text annotation: 5 lines of 20 characters at most.
    function clipText(s) {
        return String(s == null ? '' : s).toUpperCase().split('\n')
            .slice(0, TEXT_MAX_LINES).map(l => l.slice(0, TEXT_MAX_CHARS)).join('\n');
    }

    // Pref Sets (5.1): up to 20, names 2-10 letters or digits.
    const PREFSET_MAX = 20;
    function validPrefName(s) { return /^[A-Z0-9]{2,10}$/.test(String(s == null ? '' : s)); }

    const api = {
        RANGE_MIN, RANGE_MAX, RANGE_STEP, RANGE_SLIDER_STEP, RANGE_PRESETS,
        clampRange, zoomForRange, parseRange,
        fmtLimit, parseLimit, inLimit, altLimLabel,
        LINE4_MIN, LINE4_MAX, line4Label,
        DRAW_MAX, LINE_MAX_SEGMENTS, TEXT_MAX_CHARS, TEXT_MAX_LINES,
        CIRCLE_MIN_NM, CIRCLE_MAX_NM, CIRCLE_DEFAULT_NM, FONT_MIN, FONT_MAX, FONT_DEFAULT,
        COLOR_DEFAULT_BRIGHT, DRAW_COLORS, annoFontPx, annoOpacity, clipText,
        PREFSET_MAX, validPrefName,
    };
    if (typeof window !== 'undefined') window.EramTb = api;
    else globalThis.EramTb = api;
})();
