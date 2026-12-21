// ERAM data block text shared by the ERAM scope (FDB line 2) and the EDST GPD.
// Rules: FAA TI 6110.100 ch. 4 and the CRC ERAM docs (see docs/fidelity/eram.md).
// Classic script: sets window.EramFmt, and globalThis.EramFmt so node tests can load it.
(function () {
    'use strict';
    // Feet to three-digit hundreds: 35000 -> '350', 5000 -> '050'. Null gives ''.
    function fl3(ft) {
        return ft == null ? '' : String(Math.round(ft / 100)).padStart(3, '0');
    }

    // Line 2 of a full data block. All altitudes in feet.
    //   assigned, reported (Mode C), interim, interimInd ('T' default, 'P' procedure, 'L' local),
    //   vfr: 'VFR' | 'OTP' | null, block: { floor, ceil } in feet or { text: '180B240' },
    //   initSide: -1 when the track was below its assigned altitude when it went non-conforming,
    //   +1 when above, 0 unknown (decides arrow vs overshoot + / -).
    function altLine(o) {
        const assigned = o.assigned ?? null, reported = o.reported ?? null, interim = o.interim ?? null;
        const afl = fl3(assigned), rfl = fl3(reported);
        if (o.vfr) {
            if (afl) return rfl ? `${o.vfr}/${rfl}` : `${o.vfr}/${afl}`;
            return rfl ? `${o.vfr}/${rfl}` : o.vfr;
        }
        // Block: inside it (200 ft slack) shows floor B ceiling; outside, the ceiling is replaced
        // by where the track actually is.
        if (o.block) {
            const b = o.block;
            const text = b.text || `${fl3(b.floor)}B${fl3(b.ceil)}`;
            const floorText = text.split('B')[0];
            if (reported != null && b.floor != null && b.ceil != null
                && reported >= b.floor - 200 && reported <= b.ceil + 200) return text;
            return rfl ? `${floorText}B${rfl}` : text;
        }
        if (interim != null) {
            const ind = o.interimInd === 'P' || o.interimInd === 'L' ? o.interimInd : 'T';
            return `${fl3(interim)}${ind}${rfl}`;
        }
        if (assigned == null && reported == null) return '';
        if (assigned == null) return rfl;
        if (reported == null) return `${afl}XXXX`;     // no Mode C
        const diff = Math.round(reported / 100) - Math.round(assigned / 100);
        if (Math.abs(diff) <= 2) return `${afl}C`;      // conforming within 200 ft
        const side = o.initSide || 0;
        if (side < 0) return diff < 0 ? `${afl}\u2191${rfl}` : `${afl}+${rfl}`;
        if (side > 0) return diff > 0 ? `${afl}\u2193${rfl}` : `${afl}-${rfl}`;
        return diff < 0 ? `${afl}\u2191${rfl}` : `${afl}\u2193${rfl}`;
    }

    const api = { fl3, altLine };
    if (typeof window !== 'undefined') window.EramFmt = api;
    else globalThis.EramFmt = api;
})();
