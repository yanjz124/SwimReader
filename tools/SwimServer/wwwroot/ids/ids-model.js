// Pure rules behind the tower information display (/ids/{apt}). No DOM; loads in node as
// globalThis.IdsModel so the rules can be checked without a browser. Sources and deviations are
// in docs/fidelity/ids.md.
(function () {
'use strict';

/** KDCA -> DCA; PANC, PHNL and three-letter ids stay as they are. */
function lid(id) {
    const u = String(id || '').trim().toUpperCase();
    return u.length === 4 && u[0] === 'K' ? u.slice(1) : u;
}

function hhmm(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0');
}

/** Group "DEST/HHMM" entries by destination, keeping the earliest time, in time order. */
function byDest(items) {
    const m = new Map();
    for (const it of items) {
        if (!it.dest || !it.t) continue;
        const d = lid(it.dest);
        const prev = m.get(d);
        if (!prev || it.t < prev) m.set(d, it.t);
    }
    return [...m.entries()].sort((a, b) => a[1] - b[1]).map(([d, t]) => d + '/' + hhmm(t));
}

/** EDCT list: undeparted flights from this field with an EDCT, as DEST/HHMM (earliest). */
function edctList(flights, apt) {
    const me = lid(apt);
    return byDest((flights || [])
        .filter(f => lid(f.origin) === me && !f.departed && f.edct)
        .map(f => ({ dest: f.destination, t: new Date(f.edct) })));
}

/** IDAC list: TBFM scheduled departure (release) times, as DEST/HHMM (earliest). */
function idacList(board) {
    // /api/tbfm/airport/{apt}/departures wraps each scheduled flight: { flight: {...}, status }.
    return byDest(((board && board.scheduled) || []).map(x => (x && x.flight) || x)
        .filter(f => f && f.sdt && !f.atd)
        .map(f => ({ dest: f.dest, t: new Date(f.sdt) })));
}

/** Does a TFMS restriction name this field (its element, or one of its airports)? */
function namesField(r, apt) {
    const me = lid(apt);
    const words = [r.element, r.airports, r.requesting, r.providing].filter(Boolean).join(' ')
        .toUpperCase().split(/[^A-Z0-9]+/).map(lid);
    return words.includes(me);
}

/** CFR: APREQ / call for release restrictions that name this field. */
function cfrList(restr, apt) {
    return ((restr && restr.restrictions) || [])
        .filter(r => /APREQ|CFR|CALL FOR RELEASE/i.test((r.type || '') + ' ' + (r.category || '')))
        .filter(r => namesField(r, apt))
        .map(r => [r.element, r.stop ? hhmm(r.stop) : ''].filter(Boolean).join('/'));
}

/** FLOW: miles-in-trail and other restrictions that name this field, as TFMS publishes them. */
function flowList(restr, apt) {
    // TFMS reissues a restriction under a new id (new stop time) without deleting the old one,
    // so the same line is listed once.
    const seen = new Set();
    return ((restr && restr.restrictions) || [])
        .filter(r => !/APREQ|CFR|CALL FOR RELEASE|GROUND STOP|^GS$/i.test((r.type || '') + ' ' + (r.category || '')))
        .filter(r => namesField(r, apt))
        .map(r => {
            // "MIT" is TFMS's category; the type is ARRIVAL / DEPARTURE.
            const kind = (r.type || '') + ' ' + (r.category || '');
            const v = r.value != null ? r.value + (/MIT|TRAIL/i.test(kind) ? 'MIT' : '') : (r.type || '');
            const via = r.element ? 'VIA ' + r.element : '';
            return [via, v, r.reason || ''].filter(Boolean).join(' ').trim();
        })
        .filter(line => !seen.has(line) && seen.add(line));
}

/** GS: every ground stop in force (a departure field is held for any of them). */
function gsList(programs) {
    const seen = new Set();
    const out = [];
    for (const p of programs || []) {
        if (String(p.program || '').toUpperCase() !== 'GS') continue;
        if (/CANCEL/i.test(p.action || '') || /PROPOSED/i.test(p.status || '')) continue;
        const e = lid(p.element);
        if (!e || seen.has(e)) continue;
        seen.add(e);
        out.push(e + (p.programEnd || p.validEnd ? '/' + hhmm(p.programEnd || p.validEnd) : ''));
    }
    return out;
}

/** Programs for this field (GS, GDP, AFP) for the banner. */
function fieldPrograms(programs, apt) {
    const me = lid(apt);
    return (programs || []).filter(p => lid(p.element) === me && !/CANCEL/i.test(p.action || ''))
        .map(p => (p.program || '') + (/PROPOSED/i.test(p.status || '') ? ' PROPOSED' : '')
            + (p.programEnd || p.validEnd ? ' UNTIL ' + hhmm(p.programEnd || p.validEnd) + 'Z' : ''));
}

/** RTE CHECK: reroutes in force whose included traffic names this field or its center. */
function rteList(reroutes, apt, artcc) {
    const keys = [lid(apt), 'K' + lid(apt), (artcc || '').toUpperCase()].filter(Boolean);
    return ((reroutes && reroutes.reroutes) || [])
        .filter(r => {
            const words = String(r.include || '').toUpperCase().split(/[^A-Z0-9]+/);
            return keys.some(k => words.includes(k));
        })
        .map(r => r.name);
}

/** The text of the runway-use sentences of a D-ATIS (via shared/datis-parse.js). */
function runwayText(parse, text) {
    if (!text || !parse) return '';
    return parse.parseAtis(text).filter(s => s.kind === 'runways').map(s => s.text).join('. ');
}

/** Runway numbers named in runway-use text, in order, limited to ends the field has. */
function runwaysInUse(text, ends) {
    const have = new Set((ends || []).map(e => String(e).replace(/^0+/, '').toUpperCase()));
    const out = [];
    const re = /\b(?:RWYS?|RYS?|RUNWAYS?)\s+((?:\d{1,2}[LRC]?(?:\s*(?:,|AND|&|\/)\s*)?)+)/gi;
    let m;
    while ((m = re.exec(text || ''))) {
        for (const r of m[1].match(/\d{1,2}[LRC]?/gi) || []) {
            const k = r.replace(/^0+/, '').toUpperCase();
            if ((have.size === 0 || have.has(k)) && !out.includes(k)) out.push(k);
        }
    }
    return out;
}

/** Approach types named in runway-use text: ILS, RNAV, RNP, LOC, VOR, VA (visual). */
function approaches(text) {
    const t = String(text || '').toUpperCase();
    const out = [];
    const add = (re, k) => { if (re.test(t) && !out.includes(k)) out.push(k); };
    add(/\bILS\b/, 'ILS');
    add(/\bRNAV\b/, 'RNAV');
    add(/\bRNP\b/, 'RNP');
    add(/\bLOC(ALIZER)?\b/, 'LOC');
    add(/\bVOR\b/, 'VOR');
    add(/\bVIS(UAL)?\b/, 'VA');
    return out;
}

/** METAR body without the leading "METAR"/"SPECI" and station: "2155Z VRB03KT ...". */
function metarBody(raw) {
    return String(raw || '').trim()
        .replace(/^(METAR|SPECI)\s+/, '')
        .replace(/^[A-Z0-9]{4}\s+/, '')
        .replace(/^(\d{2})(\d{4}Z)/, '$2')
        .replace(/\s+RMK\b.*$/, '');
}

/** Index METAR lines (one per station) by FAA LID. */
function metarsByLid(text) {
    const m = {};
    for (const line of String(text || '').split('\n')) {
        const s = line.trim().replace(/^(METAR|SPECI)\s+/, '');
        const id = s.split(/\s+/)[0];
        if (id && id.length === 4) m[lid(id)] = s;
    }
    return m;
}

/** Wind in METAR form, "25006G15KT" / "VRB03KT" / "00000KT". */
function windText(w) {
    if (!w || w.windSpeedKt == null) return '';
    const d = w.windVariable || w.windDirDeg == null ? 'VRB' : String(Math.round(w.windDirDeg)).padStart(3, '0');
    return (w.windSpeedKt === 0 ? '000' : d) + String(w.windSpeedKt).padStart(2, '0')
        + (w.windGustKt ? 'G' + w.windGustKt : '') + 'KT';
}

/**
 * Sunrise and sunset (NOAA's simplified solar position, zenith 90.833 deg) for the UTC date of
 * `date`, as Date objects, or null in polar day/night.
 */
function sunTimes(date, lat, lon) {
    const rad = Math.PI / 180;
    const d0 = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const n = (d0 - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86400000 + 1;
    const g = 2 * Math.PI / 365 * (n - 1 + 0.5);
    const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g)
        - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
        + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    const cosH = (Math.cos(90.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl));
    if (cosH > 1 || cosH < -1) return null;
    const ha = Math.acos(cosH) / rad;
    const rise = 720 - 4 * (lon + ha) - eqt;
    const set = 720 - 4 * (lon - ha) - eqt;
    return { rise: new Date(d0 + rise * 60000), set: new Date(d0 + set * 60000) };
}

/** HHMM of a Date in an IANA time zone (UTC when none). */
function localHhmm(d, tz) {
    if (!d) return '';
    try {
        const s = new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
        return s.replace(':', '').replace(/^24/, '00');
    } catch { return hhmm(d.toISOString()); }
}

const api = {
    lid, hhmm, byDest, edctList, idacList, namesField, cfrList, flowList, gsList, fieldPrograms,
    rteList, runwayText, runwaysInUse, approaches, metarBody, metarsByLid, windText, sunTimes, localHhmm,
};
if (typeof window !== 'undefined') window.IdsModel = api;
else globalThis.IdsModel = api;
})();
