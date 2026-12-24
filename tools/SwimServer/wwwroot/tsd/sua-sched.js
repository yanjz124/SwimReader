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
    /** The FAA layer's published altitude ("SFC", "FL180", "500 MSL"), for a floor ERAM leaves out. */
    function published(t) {
        const u = String(t || '').toUpperCase().trim(), m = /^FL\s*(\d+)/.exec(u);
        return u === 'SFC' ? '000' : m ? m[1].padStart(3, '0') : fl((/^\d+/.exec(u) || [''])[0]);
    }
    function ddhhmm(t) {
        const d = new Date(t);
        return isNaN(d) ? '' : d.toISOString().slice(8, 10) + '/' + d.toISOString().slice(11, 16).replace(':', '');
    }
    function rows(saas, areas) {
        return (saas || []).map(s => {
            const shapes = (areas || []).filter(a => (s.areas || []).includes(a.name) && a.ring && a.ring.length > 2);
            return {
                name: s.name, artcc: s.facility || '', status: s.status || '', state: s.state || null,
                type: shapes.length ? LETTER[shapes[0].type] || '' : '', floor: fl(s.lo) || published(shapes[0] && shapes[0].lo), ceiling: fl(s.hi),
                schedule: s.schedule || [], seen: s.seen, shapes,
            };
        });
    }
    /** The areas whose type, center and altitude range (hundreds of feet) match, each with only the
     *  periods inside the look-ahead (hours) and of the schedule type (S static, D dynamic). An area
     *  whose periods are all filtered out goes too, unless it is active now. */
    function filter(list, f, now) {
        const end = f.ahead ? now + f.ahead * 3600000 : Infinity;
        return list.filter(r => (!f.type || r.type === f.type) && (!f.artcc || r.artcc === f.artcc)
            && !(+r.floor > f.hi) && !(+r.ceiling < f.lo))
            .map(r => ({ ...r, schedule: r.schedule.filter(s => (!f.sched || s.type === f.sched) && Date.parse(s.from) <= end) }))
            .filter(r => r.schedule.length || r.state === 'ON' || !(f.ahead || f.sched));
    }
    /** Show boxes go by area and schedule type together (RM 5-64). */
    const group = (r, s) => r.name + '|' + (s && s.type || '');
    /** What the map monitors: an area stays while one of its groups is still checked. */
    function shown(list, f, now) {
        const hid = f.hidden || [];
        return filter(list, f, now).map(r => ({ ...r, all: r.schedule.length, schedule: r.schedule.filter(s => !hid.includes(group(r, s))) }))
            .filter(r => r.all ? r.schedule.length : !hid.includes(group(r)));
    }
    /** The table: one line per scheduled period, or one for an area with none. */
    const lines = list => list.flatMap(r => r.schedule.length ? r.schedule.map(s => ({ r, s })) : [{ r, s: null }]);
    /** 'active' (filled), 'soon' (outlined) or null (not drawn). */
    function phase(r, now) {
        if (r.state === 'ON') return 'active';
        let soon = false;
        for (const s of r.schedule) {
            const start = Date.parse(s.from);
            if (Date.parse(s.to) <= now) continue;
            if (now >= start) return 'active';
            soon = soon || now >= start - LEAD_MS;
        }
        return soon ? 'soon' : null;
    }
    /** The data block: name, up to two schedules with (S) or (D) and "..." for more, altitudes. */
    function block(r) {
        const out = [r.name];
        for (const s of r.schedule.slice(0, 2)) out.push(ddhhmm(s.from) + '-' + ddhhmm(s.to) + (s.type ? ` (${s.type})` : ''));
        if (r.schedule.length > 2) out.push('...');
        if (r.floor || r.ceiling) out.push(r.floor + '-' + r.ceiling);
        return out;
    }
    root.SuaSched = { TYPES, rows, filter, shown, lines, group, phase, block, ddhhmm, fl };
})(typeof window !== 'undefined' ? window : globalThis);
