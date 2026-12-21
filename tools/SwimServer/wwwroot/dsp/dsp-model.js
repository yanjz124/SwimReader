// Departure Spacing Program (DSP) model: the rows of the DSP tower screen, built from three
// feeds. Pure: no DOM, loads in node (tests/js/dsp-model.test.js).
//
//  - SFDPS departure flight plans, as the FDIO terminal strips carry them (/api/fdio/terminal):
//    call sign, CID, beacon, type, proposed time, altitude, route.
//  - TDLS clearances (/api/tdls/{apt}): CAF or an amended route (CSI R01, R02, ...), the gate,
//    the runway TDLS reports at taxi, and the takeoff that drops a flight off the screen.
//  - TFDM (/api/tfdm/{apt}), where the airport has it: the runway, the departure sequence and
//    the off-block / movement-area times the status letter is read from.
//
// Every rule here and its source (the PHL DSP photos), or why it deviates, is in
// docs/fidelity/dsp.md.
(function (root) {
    'use strict';

    const pad2 = (n) => String(n).padStart(2, '0');
    const lid = (s) => { const u = String(s || '').toUpperCase(); return /^K[A-Z0-9]{3}$/.test(u) ? u.slice(1) : u; };
    const t = (s) => { const v = s ? Date.parse(s) : NaN; return isNaN(v) ? null : v; };
    const AIRWAY = /^(?:[JQVTL]|[A-Z]{1,2})\d{1,4}[A-Z]?$/;

    /**
     * The clearance status of one flight from its TDLS messages. A PDC or DCL that is not
     * amended is CAF (cleared as filed); each amended clearance (a "-...-" route lead in a PDC,
     * MODIFIED RTE / REVISED in a DCL) counts one revision, shown as R01, R02. No clearance yet:
     * empty csi. route is the latest amended clearance's route, which the pit strip prints red.
     */
    function clearance(messages, parse) {
        const list = (messages || []).filter(m => m && m.type === 'CPDLC' && m.dataBody)
            .map(m => ({ at: t(m.time) || 0, r: parse(m.dataBody), body: String(m.dataBody) }))
            .filter(x => x.r.kind === 'PDC' || x.r.kind === 'DCL')
            .sort((a, b) => a.at - b.at);
        if (!list.length) return { csi: '', cleared: false, revisions: 0, route: '', at: null };
        const mods = list.filter(x => x.r.modified);
        const lm = mods.length ? mods[mods.length - 1] : null;
        const lastMod = lm ? lm.r : null;
        // An amended PDC leads its route with the amended route between dashes
        // ("-MXE DELRO HAR KMDT- KPHL KMDT"), which the parser sets aside; that is what the pit
        // strip prints red. A DCL carries the whole route, used as is.
        const lead = lm && lm.r.kind === 'PDC' ? (lm.body.replace(/\t/g, ' ').match(/\s-([A-Z0-9 ./*+]+)-\s/) || [])[1] : '';
        return {
            csi: mods.length ? 'R' + pad2(Math.min(mods.length, 99)) : 'CAF',
            cleared: true,
            revisions: mods.length,
            route: lastMod ? printRoute(lead || lastMod.route, lastMod.origin) : '',
            at: list[list.length - 1].at,
        };
    }

    /** A clearance route as the strip prints it: dotted or spaced elements, origin dropped. */
    function printRoute(route, origin) {
        const toks = String(route || '').toUpperCase().split(/[.\s]+/).filter(Boolean);
        const o = lid(origin);
        while (toks.length > 1 && lid(toks[0]) === o) toks.shift();
        return toks.map(x => x.replace(/\/\d{4}$/, '')).join(' ');
    }

    /**
     * The dialog's route summary, "STOEN-REEFI-EMI-CSN--KATL": the first four fixes of the
     * filed route (airways and procedures left out), then "--" and the destination.
     */
    function routeSummary(route, dest) {
        const fixes = String(route || '').toUpperCase().split(/\s+/).filter(Boolean)
            .filter(x => x !== './.' && !AIRWAY.test(x) && !/\d$/.test(x) && x !== dest && lid(x) !== lid(dest));
        const d = String(dest || '');
        return fixes.slice(0, 4).join('-') + (d ? '--' + d : '');
    }

    /**
     * The status letter. Its meaning is not documented; the photos show P on a flight still at
     * the gate (DAL805 at P1300, before its time) and S / O on others in a runway list. Ours:
     * P before off-block, O after off-block, S once in the movement area (TFDM, else TDLS taxi).
     */
    function status(tf, depart) {
        if ((tf && t(tf.moveAreaEntry)) || (depart && t(depart.taxiTime))) return 'S';
        if (tf && t(tf.aobt)) return 'O';
        return 'P';
    }

    /** True when a feed says the flight is off the ground. */
    function departed(tf, depart) {
        return !!((tf && (t(tf.runwayEntry) || t(tf.atot))) || (depart && t(depart.takeoffTime)));
    }

    /** The type as DSP shows it, MD90/L: the FDIO terminal strip's CWT category dropped. */
    function dspType(type) {
        const p = String(type || '').split('/');
        return p.length === 3 && /^[A-I]$/.test(p[0]) ? p[1] + '/' + p[2] : String(type || '');
    }

    const hhmm = (ms) => { if (ms == null) return ''; const d = new Date(ms); return pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()); };

    /**
     * The screen's rows, one per proposed departure.
     * strips: FDIO terminal strips (kind 'dep' used); tdls: TDLS aircraft (each with messages);
     * tfdm: TFDM flights; parse: TdlsPdc.parse.
     */
    function build(strips, tdls, tfdm, parse) {
        const byTdls = new Map();
        for (const a of tdls || []) if (a && a.aircraftId) byTdls.set(String(a.aircraftId).toUpperCase(), a);
        // TFDM lists the field's arrivals too; a call sign can be both, so key by origin as well.
        const byTfdm = new Map();
        for (const f of tfdm || []) {
            if (!f || !f.callsign) continue;
            const k = String(f.callsign).toUpperCase() + ' ' + lid(f.origin);
            const had = byTfdm.get(k);
            if (!had || (f.ageSec || 0) < (had.ageSec || 0)) byTfdm.set(k, f);
        }
        const rows = [];
        const seen = new Set();
        for (const s of strips || []) {
            if (!s || s.kind !== 'dep' || !s.acid || seen.has(s.acid)) continue;
            seen.add(s.acid);
            const ac = byTdls.get(s.acid.toUpperCase());
            const msgs = ac ? ac.messages || [] : [];
            const deps = msgs.filter(m => m.type === 'DEPART');
            const depart = deps.length ? deps[deps.length - 1] : null;
            const tf = byTfdm.get(s.acid.toUpperCase() + ' ' + lid(s.orig || s.origIcao)) || null;
            if (departed(tf, depart)) continue;
            const clr = clearance(msgs, parse);
            const rwy = (tf && (tf.rwyActual || tf.rwyAssigned || tf.rwyPredicted)) || (depart && depart.runway) || '';
            const listAt = (tf && t(tf.moveAreaEntry)) || (depart && t(depart.taxiTime)) || (tf && t(tf.estDeparture)) || null;
            rows.push({
                acid: s.acid, cid: s.cid || '', beacon: s.beacon || '', type: dspType(s.type),
                ptime: String(s.pTime || '').replace(/^P/, ''), alt: s.alt || s.reqAlt || '', tas: s.tas || null, rev: s.rev || 0,
                orig: s.orig || '', origIcao: s.origIcao || '', dest: s.dest || '', destIcao: s.destIcao || s.dest || '',
                route: printRoute(s.route, s.orig || s.origIcao), summary: routeSummary(printRoute(s.route, s.orig || s.origIcao), s.destIcao || s.dest),
                csi: clr.csi, cleared: clr.cleared, revisions: clr.revisions, amendedRoute: clr.route,
                gate: (depart && depart.gate) || (tf && tf.spot) || '',
                rwy: String(rwy || '').toUpperCase().replace(/^RW?Y?/, '').replace(/^0(\d)/, '$1'),
                seq: tf && tf.depSeq != null && tf.depSeq !== '' ? +tf.depSeq : null,
                status: status(tf, depart), listTime: hhmm(listAt), listAt,
            });
        }
        rows.sort((a, b) => a.acid.localeCompare(b.acid));
        return rows;
    }

    /** One runway's list: in departure sequence when TFDM numbers it, else by list time. */
    function runwayList(rows, rwy) {
        return rows.filter(r => r.rwy === rwy).sort((a, b) =>
            (a.seq ?? 1e9) - (b.seq ?? 1e9) || (a.listAt ?? 9e15) - (b.listAt ?? 9e15) || a.acid.localeCompare(b.acid));
    }

    /** The runways the panes show, busiest first, n of them (null fills a "No Data" pane). */
    function paneRunways(rows, n) {
        const count = new Map();
        for (const r of rows) if (r.rwy) count.set(r.rwy, (count.get(r.rwy) || 0) + 1);
        const list = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => e[0]).slice(0, n);
        while (list.length < n) list.push(null);
        return list;
    }

    /** The row color: green cleared as filed, yellow amended, none before a clearance. */
    function rowClass(r) { return !r.cleared ? '' : r.revisions > 0 ? 'amd' : 'caf'; }

    const api = { dspType, clearance, printRoute, routeSummary, status, departed, build, runwayList, paneRunways, rowClass, hhmm };
    root.DspModel = api;
})(typeof window !== 'undefined' ? window : globalThis);
