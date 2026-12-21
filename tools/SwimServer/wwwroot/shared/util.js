// SwimUtil: the small helpers that about 40 pages each define for themselves.
//
//   SwimUtil.esc(s)        HTML-escape & < > " ' (null and undefined become '').
//   SwimUtil.lid(id)       ICAO to FAA LID: drops a leading K from a four-letter id only, so
//                          KDCA -> DCA while PANC, PHNL and CYYZ stay as they are.
//   SwimUtil.icao(id)      FAA LID to ICAO: a three-letter all-letter id gets a K (DCA -> KDCA);
//                          anything else (PANC, 1N7, KDCA) is returned upper-cased as is.
//   SwimUtil.hhmm(t)       '1432' from a Date, epoch ms or ISO string, in UTC. '' when invalid.
//   SwimUtil.zulu(t)       '1432Z', same input.
//
// Classic script, no dependencies; also loads in node (globalThis.SwimUtil) for tests.
// Pages adopt it one at a time: keep a page's own helper until the page is switched over.
var SwimUtil = (function () {
    'use strict';
    const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

    function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ENT[c]); }

    function lid(id) {
        const s = String(id ?? '').trim().toUpperCase();
        return s.length === 4 && s[0] === 'K' ? s.slice(1) : s;
    }

    function icao(id) {
        const s = String(id ?? '').trim().toUpperCase();
        return /^[A-Z]{3}$/.test(s) ? 'K' + s : s;
    }

    function toDate(t) {
        if (t == null || t === '') return null;
        const d = t instanceof Date ? t : new Date(t);
        return isNaN(d.getTime()) ? null : d;
    }

    function hhmm(t) {
        const d = toDate(t);
        if (!d) return '';
        return String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0');
    }

    function zulu(t) { const s = hhmm(t); return s ? s + 'Z' : ''; }

    return { esc, lid, icao, hhmm, zulu };
})();
globalThis.SwimUtil = SwimUtil;
