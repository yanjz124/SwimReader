// The TSD's Scheduled SUA rules (TSD RM ch. 5, pp. 5-57 to 5-72), kept out of tsd.js so they can be
// tested. Input is /api/airspace/sua-status (ERAM's own status, from SFDPS) and the shapes of
// /api/airspace/sua.
(function (root) {
    'use strict';
    // The Type column's letters and tool-tips (RM 5-64), from the FAA layer's codes.
    const TYPES = { L: 'L - Alert', M: 'M - MOA', N: 'N - NSA', P: 'P - Prohibited', R: 'R - Restricted', W: 'W - Warning' };
    const LETTER = { A: 'L', MOA: 'M', NSA: 'N', P: 'P', R: 'R', W: 'W' };
    const LEAD_MS = 15 * 60000;   // the outline comes 15 minutes before the start

    const fl = ft => /^\d+$/.test(ft || '') ? String(Math.round(+ft / 100)).padStart(3, '0') : String(ft || '');
    function ddhhmm(t) {
        const d = new Date(t);
        return isNaN(d) ? '' : d.toISOString().slice(8, 10) + '/' + d.toISOString().slice(11, 16).replace(':', '');
    }
    function rows(saas, areas) {
        return (saas || []).map(s => {
            const shapes = (areas || []).filter(a => (s.areas || []).includes(a.name) && a.ring && a.ring.length > 2);
            return {
                name: s.name, artcc: s.facility || '', status: s.status || '', state: s.state || null,
                type: shapes.length ? LETTER[shapes[0].type] || '' : '', floor: fl(s.lo), ceiling: fl(s.hi),
                from: s.from || null, to: s.to || null, seen: s.seen, shapes,
            };
        });
    }
    /** The rows whose type, center and altitude range (hundreds of feet) match. */
    function filter(list, f) {
        return list.filter(r => (!f.type || r.type === f.type) && (!f.artcc || r.artcc === f.artcc)
            && !(+r.floor > f.hi) && !(+r.ceiling < f.lo));
    }
    const shown = (list, f) => filter(list, f).filter(r => !(f.hidden || []).includes(r.name));
    /** 'active' (filled), 'soon' (outlined) or null (not drawn). */
    function phase(r, now) {
        if (r.state === 'ON') return 'active';
        if (!r.from || (r.to && Date.parse(r.to) <= now)) return null;
        const start = Date.parse(r.from);
        return now >= start ? 'active' : now >= start - LEAD_MS ? 'soon' : null;
    }
    /** The data block: name, schedule (only when one was sent) and altitudes. */
    function block(r) {
        const out = [r.name];
        if (r.from) out.push(ddhhmm(r.from) + '-' + (r.to ? ddhhmm(r.to) : ''));
        if (r.floor || r.ceiling) out.push(r.floor + '-' + r.ceiling);
        return out;
    }
    root.SuaSched = { TYPES, rows, filter, shown, phase, block, ddhhmm };
})(typeof window !== 'undefined' ? window : globalThis);
