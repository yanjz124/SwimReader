// TSD Map Overlays model (TSD-C Reference Manual 9.6, ch. 5 "Map Overlays" and its dialog figure;
// quick keys from ch. 7). Pure: no DOM, so node tests can load it.
//
// Each overlay row has a state button that cycles Show (a check), Show on Browse (an arrow: the
// item appears only near the pointer) and Deselected. Browse exists only for Airports, NAVAIDs,
// Fixes, Airways, Sectors and SUAs; this TSD offers it for the point overlays and SUAs (airway and
// sector browse are grayed, docs/fidelity/tsd.md).
(function (root) {
    'use strict';
    const NAV = ['H', 'L', 'T', 'O'];             // High, Low, Terminal, Other
    const FIX = ['D', 'A', 'E'];                  // Departure, Arrival, Enroute
    const SEC = ['LOW', 'HIGH', 'SUPERHIGH'];     // Oceanic is its own row (US oceanic CTAs)
    const SUA = ['A', 'MOA', 'NSA', 'P', 'R', 'W'];
    const SUA_NAMES = { A: 'Alert', MOA: 'MOA', NSA: 'NSA', P: 'Prohibited', R: 'Restricted', W: 'Warning' };

    // Next state for a state button: on -> browse -> off for browsable rows, else on <-> off.
    function cycle(v, browsable) {
        if (!v) return 'on';
        if (v === 'on' && browsable) return 'browse';
        return false;
    }
    const isOn = v => v === 'on' || v === true;

    // Settings saved before 2026-12-21 had `vors`, `aptClass`, one `strata` with a `sectors` ARTCC
    // list, and boolean airports. Bring any saved ov/lbl to the current shape (copies, not in place).
    function normalize(ov, lbl) {
        const o = { ...(ov || {}) }, l = { ...(lbl || {}) };
        const grp = (keys, cur) => Object.fromEntries(keys.map(x => [x, cur && cur[x] != null ? cur[x] : false]));
        if (o.airports === true) o.airports = 'on';
        if (!o.nav) {
            o.nav = grp(NAV);
            if (o.vors) { o.nav.H = 'on'; o.nav.L = 'on'; }
        } else o.nav = grp(NAV, o.nav);
        o.fix = grp(FIX, o.fix);
        if (!o.sec) {
            o.sec = grp(SEC);
            if (Array.isArray(o.sectors) && o.sectors.length) o.sec[SEC.includes(o.strata) ? o.strata : 'HIGH'] = true;
        } else o.sec = grp(SEC, o.sec);
        o.sua = grp(SUA, o.sua); o.sua.NSA = false;   // no NSA source
        if (!Array.isArray(o.sectors)) o.sectors = [];
        o.grid = !!o.grid; o.oceanic = !!o.oceanic;
        delete o.vors; delete o.aptClass; delete o.strata;
        if (l.vors != null && l.nav === undefined) { for (const c of NAV) l['nav' + c] = !!l.vors; }
        if (l.sectors != null) { for (const s of SEC) if (l['sec' + s] == null) l['sec' + s] = !!l.sectors; }
        delete l.vors; delete l.sectors;
        return { ov: o, lbl: l };
    }

    // Lat/long grid spacing in degrees: the smallest of 1, 2, 5, 10, 15, 30 whose lines are at
    // least minPx apart, given pixels per degree of latitude.
    function gridStep(pxPerDeg, minPx = 60) {
        for (const s of [1, 2, 5, 10, 15, 30]) if (s * pxPerDeg >= minPx) return s;
        return 30;
    }

    // Grid label: 35N, 100W, 0, 180.
    function gridLabel(v, isLat) {
        const a = Math.abs(Math.round(v * 100) / 100);
        if (a === 0 || (!isLat && a === 180)) return String(a);
        return a + (isLat ? (v > 0 ? 'N' : 'S') : (v > 0 ? 'E' : 'W'));
    }

    // Ray cast; ring is [[lon, lat], ...].
    function inside(lon, lat, ring) {
        let c = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i], [xj, yj] = ring[j];
            if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) c = !c;
        }
        return c;
    }

    // The quick keys of RM ch. 7 for the Map Overlays rows. `[` starts a two-key SUA sequence.
    const KEYS = {
        F2: ['fix', 'A'], F3: ['fix', 'D'], F8: ['fix', 'E'],
        F4: ['nav', 'H'], F5: ['nav', 'L'], F6: ['nav', 'T'], F7: ['nav', 'O'],
    };
    const SUA_KEYS = { A: 'A', M: 'MOA', P: 'P', R: 'R', W: 'W' };

    root.TsdOverlays = { NAV, FIX, SEC, SUA, SUA_NAMES, KEYS, SUA_KEYS, cycle, isOn, normalize, gridStep, gridLabel, inside };
})(typeof window !== 'undefined' ? window : globalThis);
