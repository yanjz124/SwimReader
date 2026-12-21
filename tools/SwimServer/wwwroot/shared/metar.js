// One METAR reader for the ERAM scope (WR/AR views), the EDST (WX REPORT, ALTIM SET) and
// anything else that shows a METAR line. Classic script: sets window.SwimMetar, and
// globalThis.SwimMetar so node tests can load it.
(function () {
    'use strict';
    // Q group (hPa) to inches of mercury.
    const HPA_TO_INHG = 0.0295300;

    // parse('METAR KDCA 211452Z AUTO 36005KT ... A2989 RMK ...', { dropMod: true })
    //   icao: 'KDCA', day: '21', t: '1452' ('' when absent),
    //   body: text after station and time (AUTO/COR dropped when dropMod),
    //   inHg: '29.89' (from A, or converted from Q), alt: '989' (the last three digits ERAM shows),
    //   below: true when under 29.92
    function parse(line, opts) {
        const dropMod = !!(opts && opts.dropMod);
        const tok = String(line || '').trim().replace(/^(METAR|SPECI)\s+/, '').split(/\s+/).filter(Boolean);
        const icao = tok[0] || '';
        let t = '', day = '', i = 1;
        const tm = /^(\d{2})(\d{4})Z$/.exec(tok[1] || '');
        if (tm) { day = tm[1]; t = tm[2]; i = 2; }
        if (dropMod && (tok[i] === 'AUTO' || tok[i] === 'COR')) i++;
        const body = tok.slice(i).join(' ');
        // Only the main body carries the altimeter; RMK may repeat pressure groups (SLP, Q in remarks).
        const main = body.split(/\sRMK\s/)[0];
        let inHg = null;
        const a = /\bA(\d{4})\b/.exec(main), q = /\bQ(\d{4})\b/.exec(main);
        if (a) inHg = a[1].slice(0, 2) + '.' + a[1].slice(2);
        else if (q) inHg = (+q[1] * HPA_TO_INHG).toFixed(2);
        const alt = inHg ? inHg.replace('.', '').padStart(4, '0').slice(-3) : null;
        const below = inHg != null && parseFloat(inHg) < 29.92;
        return { icao, day, t, body, inHg, alt, below };
    }

    // Does a typed id ('DCA', 'ANC', 'HNL', 'KDCA') name this ICAO station?
    function matchId(id, icao) {
        if (!id || !icao) return false;
        if (id === icao) return true;
        if (id.length !== 3) return false;
        return icao === 'K' + id || icao === 'P' + id || icao === 'PA' + id.slice(1) || icao === 'PH' + id.slice(1);
    }

    const api = { parse, matchId };
    if (typeof window !== 'undefined') window.SwimMetar = api;
    else globalThis.SwimMetar = api;
})();
