/* EDST pending TFM reroutes: the pure part (no DOM).
 *
 * TI 6110.101 3.1.3.9 (TFM indicator), 3.2.10 (TFM Quick View, Fig 3-55) and 3.2.11 (TFM Reroute
 * Menu, Figs 3-56/3-57). The reroute comes from the ATCSCC advisory that SFDPS names in the
 * flight's TMI_IDS, as text with spaces ("DITCH T224 LEEAH ALLEX"); ERAM writes a route with one
 * dot before and after an airway or procedure and two between fixes ("DITCH.T224.LEEAH..ALLEX").
 *
 * merge() puts the reroute into the current route the way the manual describes it: the divergent
 * fix is the first reroute element that is also on the current route, the convergent fix the last
 * one after it; the flight keeps its route up to the divergent fix and after the convergent one.
 * With no divergent fix on the route the reroute starts the route, after the departure airport.
 */
(function () {
    'use strict';

    // Airways (J60, Q430, T224, V16, Y291, the oceanic and RNAV letters) and procedures (KORRY3,
    // CUUDA3), which ERAM writes with single dots. A fix-radial-distance (ORF316030) is a fix.
    const AWY = /^(?:[JQTVY]|U?[ABGHLMNRW])\d{1,4}$/;
    const PROC = /^[A-Z]{2,6}\d{1,2}[A-Z]?$/;
    const isAwy = (e) => AWY.test(e);
    const isProc = (e) => PROC.test(e) && !isAwy(e);
    const single = (e) => e === '/' || isAwy(e) || isProc(e);

    /** The elements of an ERAM route string or advisory text, the ETE (/hhmm) dropped. */
    function elems(route) {
        return String(route || '').toUpperCase().replace(/\/\d{4}$/, '')
            .split(/[.\s]+/).filter(Boolean);
    }
    /** ERAM route text from elements. */
    function join(list) {
        let out = '';
        list.forEach((e, i) => {
            if (i) out += single(e) || single(list[i - 1]) ? '.' : '..';
            out += e;
        });
        return out;
    }
    /** Elements with their separators, for drawing: [{ e, sep }] where sep goes before e. */
    function pieces(list) {
        return list.map((e, i) => ({ e, sep: i === 0 ? '' : single(e) || single(list[i - 1]) ? '.' : '..' }));
    }

    /**
     * The reroute merged into the route. Returns { route, seg, div, conv } where seg is the part
     * from the divergent fix to the convergent fix (the Quick View's line), div and conv the fixes
     * (null when the reroute has none on the current route).
     */
    function merge(cur, rr) {
        const c = elems(cur), r = elems(rr);
        if (!r.length) return { route: join(c), seg: [], div: null, conv: null };
        const fixes = (e) => e !== '/' && !isAwy(e);
        let di = -1, ri = -1;
        for (let k = 0; k < r.length && di < 0; k++) {
            if (!fixes(r[k])) continue;
            const at = c.indexOf(r[k]);
            if (at > 0) { di = at; ri = k; }
        }
        let ci = -1, rj = -1;
        for (let k = r.length - 1; k >= Math.max(ri, 0); k--) {
            if (!fixes(r[k])) continue;
            const at = c.lastIndexOf(r[k]);
            if (at > di && at > 0 && (di < 0 || k > ri)) { ci = at; rj = k; break; }
        }
        const head = di > 0 ? c.slice(0, di) : c.slice(0, 1);
        const mid = r.slice(ri >= 0 ? ri : 0, rj >= 0 ? rj + 1 : r.length);
        const tail = ci > 0 ? c.slice(ci + 1) : c.length > 1 ? c.slice(-1) : [];
        let out = head.concat(mid, tail);
        // The departure airport, then present position marks, are not written twice.
        out = out.filter((e, i) => i === 0 || e !== out[i - 1]);
        return { route: join(out), seg: mid, div: di > 0 ? c[di] : null, conv: ci > 0 ? c[ci] : null };
    }

    /** Whether the route already flies the required (protected) part, in order. */
    function conforms(cur, req) {
        const q = elems(req).filter((e) => !isAwy(e));
        if (!q.length) return false;
        const c = elems(cur);
        let at = 0;
        for (const e of q) {
            const k = c.indexOf(e, at);
            if (k < 0) return false;
            at = k + 1;
        }
        return true;
    }

    /** First and last element of the required part inside a list, or null. */
    function protectedSpan(list, req) {
        const q = elems(req);
        if (!q.length) return null;
        const a = list.indexOf(q[0]);
        const b = list.lastIndexOf(q[q.length - 1]);
        return a >= 0 && b >= a ? [a, b] : null;
    }

    const api = { elems, join, pieces, merge, conforms, protectedSpan, isAwy, isProc };
    if (typeof window !== 'undefined') window.EdstReroute = api; else globalThis.EdstReroute = api;
})();
