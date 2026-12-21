/* EDST Flight Plan, Amendment and Equipment Templates: the pure part (no DOM).
 *
 * TI 6110.101 3.2.6-3.2.8 (Figs 3-44, 3-45, 3-50..3-53; Tables 3-3, 3-4, 3-11..3-14). The page
 * draws the templates; this module fills the fields from an Aircraft List row and turns the
 * flight's ICAO 2012 items 10a/10b and 18 into the Equipment Template's checkboxes.
 */
(function () {
    'use strict';

    // Field order and input box character limits (Tables 3-3 and 3-4).
    const FIELDS = [
        ['aid', 'AID', 7], ['num', 'NUM', 2], ['sai', 'SAI', 1], ['typ', 'TYP', 4], ['eqp', 'EQP', 1],
        ['bcn', 'BCN', 4], ['spd', 'SPD', 5], ['fix', 'FIX', 12], ['tim', 'TIM', 5], ['alt', 'ALT', 20],
    ];
    const RTE_MAX = 360, RMK_MAX = 180;

    // The type field the list shows is [H/|J/]TYPE[/q] (JO 7110.65 field 3).
    function splitType(t) {
        const parts = String(t || '').toUpperCase().split('/').filter(Boolean);
        let wake = '', type = '', eqp = '';
        if (parts.length && /^[HJ]$/.test(parts[0]) && parts.length > 1) wake = parts.shift();
        type = parts.shift() || '';
        eqp = parts.shift() || '';
        return { wake, type, eqp };
    }

    // Number of aircraft, from a formation type like "2/F16" (field 3 count).
    function numOf(t) {
        const m = /^(\d{1,2})\//.exec(String(t || ''));
        return m ? m[1] : '';
    }

    function hhmmOf(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d)) return '';
        return String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0');
    }

    /** Amendment Template fields from an ACL or DEP row (Table 3-4). */
    function amendFields(r) {
        r = r || {};
        const t = splitType(String(r.type || '').replace(/^\d{1,2}\//, ''));
        const proposed = !!r.pTime;
        // Without the feed's trailing time en route (KMSY/1821), which is not part of the route.
        let route = String(r.route || '').trim().replace(/\/\d{4}$/, '');
        // The template carries the whole route of flight, origin to destination.
        if (r.orig && route && !route.toUpperCase().startsWith(String(r.orig).toUpperCase())) route = r.orig + '..' + route;
        if (r.dest && route && !route.toUpperCase().endsWith(String(r.dest).toUpperCase())) route = route + '..' + r.dest;
        const spd = r.reqSpd != null ? String(r.reqSpd) : '';
        return {
            aid: String(r.acid || '').slice(0, 7),
            num: numOf(r.type),
            sai: t.wake,
            typ: t.type.slice(0, 4),
            eqp: t.eqp.slice(0, 1),
            bcn: String(r.code || '').slice(0, 4),
            spd: spd.slice(0, 5),
            // For a proposed flight, the departure airport and time (Table 3-4 FIX, TIM).
            fix: String(proposed ? (r.orig || '') : (r.coordFix || '')).slice(0, 12),
            tim: proposed ? 'P' + hhmmOf(r.pTime) : (r.coordTime ? 'E' + r.coordTime : ''),
            alt: String(r.alt || '').slice(0, 20),
            rte: route.slice(0, RTE_MAX),
            rmk: String(r.remarks || '').slice(0, RMK_MAX),
        };
    }

    // ICAO item 10a / 10b descriptors: a letter, or a letter and a digit for the families that
    // carry one (10a: E1-3, J1-7, M1-3, P1-9; 10b: B1-2, U1-2, V1-2, D1, G1).
    function tokens(s, digitFamilies) {
        const out = new Set();
        const re = new RegExp(`[${digitFamilies}]\\d|[A-Z]`, 'g');
        for (const m of String(s || '').toUpperCase().matchAll(re)) out.add(m[0]);
        return out;
    }
    function item18(s, key) {
        const m = new RegExp(`(?:^|\\s)${key}/(\\S+)`).exec(String(s || '').toUpperCase());
        return m ? m[1] : '';
    }

    // The four tabs (Figs 3-50..3-53, Tables 3-11..3-14).
    const SURV_XPDR = [
        ['N', 'No Transponder'], ['A', 'A (MODE A WITH NO MODE C)'], ['C', 'C (MODE A WITH MODE C)'],
        ['X', 'X (MODE S ONLY)'], ['P', 'P (MODE S & PRESSURE ALTITUDE)'], ['I', 'I (MODE S & ACID TRANSMISSION)'],
        ['S', 'S (MODE S & ACID & PRESSURE ALTITUDE)'], ['H', 'H (MODE S & ACID TRANSMISSION & ENHANCED)'],
        ['L', 'L (MODE S & ACID & PRESSURE ALTITUDE & ENHANCED)'],
        ['E', 'E (MODE S & ACID & PRESSURE ALTITUDE & EXTENDED SQUITTER)'],
    ];
    const SURV_ADSB = [
        [['', 'No 1090'], ['B1', 'B1 (1090 OUT)'], ['B2', 'B2 (1090 IN/OUT)']],
        [['', 'No UAT'], ['U1', 'U1 (UAT OUT)'], ['U2', 'U2 (UAT IN/OUT)']],
        [['', 'No VDL'], ['V1', 'V1 (VDL OUT)'], ['V2', 'V2 (VDL IN/OUT)']],
    ];
    const NAV_AIDS = [['F', 'F (ADF)'], ['O', 'O (VOR)'], ['D', 'D (DME)'], ['T', 'T (TACAN)']];
    const NAV_RNAV = [['G', 'G (GPS/GNSS)'], ['I', 'I (INS)'], ['C', 'C (LORAN C)'], ['R', 'R (PBN APPROVED)'], ['X', 'X (MNPS APPROVED)']];
    const NAV_PHASE = [['D', 'D (DEPARTURE)'], ['E', 'E (EN ROUTE)'], ['A', 'A (ARRIVAL)'], ['G', 'G (GLOBAL/OCEAN)'], ['L', 'L (LANDING)'], ['S', 'S (SPECIAL)']];
    const COMM = [
        ['VOICE CATEGORY', [['H', 'H (HF)'], ['V', 'V (VHF)'], ['U', 'U (UHF)'], ['Y', 'Y (8.33 KHZ)']]],
        ['CPDLC CATEGORY', [['J1', 'J1 (ATN VDL MODE 2)'], ['J2', 'J2 (FANS1/A HF)'], ['J3', 'J3 (FANS1/A VDL MODE A)'],
            ['J4', 'J4 (FANS1/A VDL MODE 2)'], ['J5', 'J5 (FANS1/A INMARSAT)'], ['J6', 'J6 (FANS1/A MTSAT)'], ['J7', 'J7 (FANS1/A IRIDIUM)']]],
        ['ACARS CATEGORY', [['E1', 'E1 (FMCWPR)'], ['E2', 'E2 (D-FIS)'], ['E3', 'E3 (PDC)']]],
        ['SATELLITE RTF', [['M1', 'M1 (INMARSAT)'], ['M2', 'M2 (MTSAT)'], ['M3', 'M3 (IRIDIUM)']]],
    ];
    const APP = [['L', 'L (ILS)'], ['K', 'K (MLS)'], ['A', 'A (GBAS)'], ['B', 'B (LPV)']];

    /** Equipment Template state from a row's ICAO fields (r.icao: com = 10a, sur = 10b, nav = NAV/, dat = DAT/). */
    function equipState(icao) {
        icao = icao || {};
        const a = tokens(icao.com, 'EJMP');
        const b = tokens(icao.sur, 'BUVDG');
        const xp = SURV_XPDR.map((x) => x[0]).filter((k) => k !== 'N').find((k) => b.has(k)) || 'N';
        const pick = (opts) => (opts.find((o) => o[0] && b.has(o[0])) || opts[0])[0];
        // NAV/RNVD1E2A1: the RNAV level per phase of flight (the boxes beside D E A G L S).
        const nav = String(icao.nav || '').toUpperCase();
        const phase = {};
        const rnv = /RNV([A-Z0-9]+)/.exec(nav);
        if (rnv) for (const m of rnv[1].matchAll(/([DEAGLS])(\d+(?:\.\d+)?)/g)) phase[m[1]] = m[2];
        return {
            xpdr: xp,
            adsb: SURV_ADSB.map(pick),
            nav: Object.fromEntries([...NAV_AIDS, ...NAV_RNAV].map(([k]) => [k, a.has(k)])),
            rvsm: a.has('W'),
            rnp: /RNP/.test(nav) && !rnv,
            phase,
            comm: Object.fromEntries(COMM.flatMap(([, list]) => list.map(([k]) => [k, a.has(k)]))),
            app: Object.fromEntries(APP.map(([k]) => [k, a.has(k)])),
            std: a.has('S'),
            navText: nav,
            datText: String(icao.dat || '').toUpperCase(),
            surText: '',
            comText: '',
        };
    }

    const api = {
        FIELDS, RTE_MAX, RMK_MAX, SURV_XPDR, SURV_ADSB, NAV_AIDS, NAV_RNAV, NAV_PHASE, COMM, APP,
        splitType, amendFields, equipState, tokens, item18,
    };
    if (typeof window !== 'undefined') window.EdstTemplates = api; else globalThis.EdstTemplates = api;
})();
