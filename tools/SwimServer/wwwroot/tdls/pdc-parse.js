// TDLS clearance text, read back into the fields a TDLS clearance is built from.
//
// TDES publishes each departure clearance as text (TDLSCSPMessage dataBody), in two shapes:
//  - an ACARS PDC, tab separated:
//      001 ACID<TAB>BCN<TAB>ORIG TYPE/EQ<TAB>Phhmm CID<TAB>ALT ROUTE   CLEARED SID DEPARTURE
//      [TRANS TRSN] [climb out] CLIMB VIA SID EXP 230 10 MIN AFT DP,DPFRQ 125.0 CTC ...   LOCAL
//  - a CPDLC DCL dispatch copy:
//      002 CPDLC DCL DISPATCH MSG - NOT TO BE USED AS A CLEARANCE ACID ORIG TYPE/EQ Phhmm
//      /AN TAIL CID FL320 CLEARED TO DEST AIRPORT SID[.TRANS] [climb out] THEN AS FILED
//      CLIMB VIA SID DEP FREQ 133.0 CTC ... ORIG.SID.FIX...DEST
// plus requests ("ACID 001 TAIL ORIG [GATE]") and pilot responses ("... PILOT RESPONSE - WILCO").
// The layout was read off live TDES traffic; no TDLS manual is published, so a field this
// does not recognize is left blank rather than guessed.
(function (root) {
    'use strict';

    const CLIMB = /\b(CLIMB VIA SID(?: EXC(?:EPT)? MAINT(?:AIN)? \d{3,5} ?FT)?|CLB VIA SID(?: EXC(?:EPT)? MAINT(?:AIN)? \d{3,5} ?FT)?|MAINT(?:AIN)? \d{3,5} ?FT)\b/g;
    const PROC = /^([A-Z]{2,6}\d{1,2})(?:\.([A-Z0-9]{2,6}))?,?$/;

    function squash(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

    // The last climb phrase in a stretch of text, with where it starts and ends.
    function lastClimb(s) {
        let m, last = null;
        CLIMB.lastIndex = 0;
        while ((m = CLIMB.exec(s))) last = { text: squash(m[1]), at: m.index, end: m.index + m[0].length };
        return last;
    }

    // "MAINTAIN 9000FT" -> maintain 9000; "CLIMB VIA SID EXC MAINT 5000FT" stays a climb via.
    function splitClimb(phrase) {
        if (!phrase) return { climbVia: '', maintain: '' };
        const m = phrase.match(/^MAINT(?:AIN)? (\d{3,5}) ?FT$/);
        if (m) return { climbVia: '', maintain: m[1] };
        return { climbVia: phrase, maintain: '' };
    }

    // Contact and local info. The PDC separates them with a run of spaces; the DCL usually
    // with a comma ("CTC 121.65 TO PUSH, GA RAMP CTC 121.65 FOR TAXI.").
    function splitInfo(s) {
        const raw = String(s || '').replace(/\t/g, '  ').trim();
        if (!raw) return { contact: '', local: '' };
        const gap = raw.search(/ {2,}/);
        if (gap > 0) return { contact: squash(raw.slice(0, gap)), local: squash(raw.slice(gap)) };
        const comma = raw.indexOf(', ');
        if (comma > 0) return { contact: squash(raw.slice(0, comma)), local: squash(raw.slice(comma + 1)) };
        return { contact: squash(raw), local: '' };
    }

    function blank() {
        return {
            kind: 'OTHER', seq: '', acid: '', origin: '', dest: '', type: '', ptime: '', beacon: '', cid: '',
            tail: '', gate: '', alt: '', route: '', sid: '', trans: '', climbOut: '', climbVia: '', maintain: '',
            expect: '', expectAlt: '', depFreq: '', contact: '', local: '', response: '', modified: false, raw: '',
        };
    }

    function parseDcl(body, r) {
        r.kind = 'DCL';
        const s = squash(body);
        const h = s.match(/CLEARANCE\s+(\S+)\s+([A-Z0-9]{3,4})\s+(\S+\/\S+|\S+)\s+P(\d{4})\s+(?:\/AN\s+(\S+)\s+)?(?:(\d{3})\s+)?(FL\d{3}|\d{3,5})?/);
        if (h) {
            r.acid = h[1]; r.origin = h[2]; r.type = h[3]; r.ptime = h[4];
            r.tail = h[5] || ''; r.cid = h[6] || '';
            if (h[7]) r.alt = h[7].startsWith('FL') ? h[7].slice(2) : String(Math.round(+h[7] / 100)).padStart(3, '0');
        }
        r.modified = /MODIFIED RTE/.test(s);
        const dests = [...s.matchAll(/CLEARED TO (\S+) (?:AIRPORT|ARPT)\b/g)];
        if (dests.length) r.dest = dests[dests.length - 1][1];

        // The clearance proper runs from the first CLEARED to DEP FREQ.
        const c0 = s.indexOf('CLEARED');
        const df = s.search(/\bDEP FREQ\b/);
        const clr = c0 >= 0 ? s.slice(c0, df > c0 ? df : undefined) : '';
        const climb = lastClimb(clr);
        const head = climb ? clr.slice(0, climb.at) : clr;
        Object.assign(r, splitClimb(climb && climb.text));

        const toks = head.split(' ');
        for (let i = 0; i < toks.length; i++) {
            const m = toks[i].match(PROC);
            if (!m || toks[i - 1] === 'TO') continue;
            r.sid = m[1]; r.trans = m[2] || '';
            // Climb out: what follows the SID up to THEN (or the end of the clearance).
            let rest = toks.slice(i + 1).join(' ');
            const then = rest.search(/\bTHEN\b/);
            if (then >= 0) rest = rest.slice(0, then);
            r.climbOut = squash(rest.replace(/^\s*,/, '').replace(/\bAFTER\b.*$/, ''));
            break;
        }

        if (df >= 0) {
            let tail = body.slice(body.search(/DEP FREQ/) + 8);
            const fm = tail.match(/^\s*(SEE SID|\d{3}\.\d{1,3})/);
            if (fm) { r.depFreq = fm[1]; tail = tail.slice(fm[0].length); }
            // The route token closes the message: ORIG.SID.FIX...DEST
            const rt = tail.match(/\s(K?[A-Z0-9]{3,4}\.[A-Z0-9./*+-]+)\s*$/);
            if (rt) { r.route = rt[1]; tail = tail.slice(0, rt.index); }
            Object.assign(r, splitInfo(tail));
        }
        const ex = s.match(/\bEXP(?:ECT)? (\S+ )?(\d+ (?:MIN|NM)) AFT(?:ER)? (?:DP|DEP)/);
        if (ex) { r.expectAlt = (ex[1] || '').trim(); r.expect = ex[2] + ' AFT DP'; }
        return r;
    }

    function parsePdc(body, r) {
        r.kind = 'PDC';
        const flat = String(body).replace(/\t/g, ' ');
        const h = flat.match(/^\s*(\d{3})\s+(\S+)\s+([0-7]{4})\s+([A-Z0-9]{3,4})\s+(\S+)\s+P(\d{4})\s+(?:(\d{1,3})\s+)?(\d{3})\s+([\s\S]*)$/);
        if (!h) { r.kind = 'OTHER'; return r; }
        r.seq = h[1]; r.acid = h[2]; r.beacon = h[3]; r.origin = h[4]; r.type = h[5]; r.ptime = h[6];
        r.cid = h[7] || ''; r.alt = h[8];
        let rest = h[9];
        const c = rest.search(/\b(?:CLEARED|RSFD)\b/);
        const routeTxt = c >= 0 ? rest.slice(0, c) : rest;
        const rtoks = squash(routeTxt).split(' ').filter(Boolean);
        // The route repeats its destination as a closing field ("... CEGRM8 KCVG KCVG").
        while (rtoks.length > 1 && rtoks[rtoks.length - 1] === rtoks[rtoks.length - 2]) rtoks.pop();
        if (rtoks.length && rtoks[0] === r.origin) rtoks.shift();
        if (rtoks.length) r.dest = rtoks[rtoks.length - 1];
        r.route = rtoks.join(' ');
        if (c < 0) return r;
        rest = rest.slice(c);

        const sid = rest.match(/CLEARED\s+(\S+)\s+DEPARTURE\b/);
        let after = rest;
        if (sid) { r.sid = sid[1]; after = rest.slice(sid.index + sid[0].length); }
        const tr = after.match(/^\s*(\S+)\s+TRSN\b/);
        if (tr) { r.trans = tr[1]; after = after.slice(tr[0].length); }

        const exAt = after.search(/\bEXP(?:ECT)?\b/);
        const pre = exAt >= 0 ? after.slice(0, exAt) : after;
        const climb = lastClimb(pre);
        Object.assign(r, splitClimb(climb && climb.text));
        r.climbOut = squash(climb ? pre.slice(0, climb.at) : (exAt >= 0 ? pre : ''));

        const ex = after.match(/\bEXP(?:ECT)?\s+(\d{3}\s+)?(\d+\s+(?:MIN|NM))\s+AFT(?:ER)?\s+(?:DP|DEP)/);
        if (ex) { r.expectAlt = (ex[1] || '').trim(); r.expect = squash(ex[2]) + ' AFT DP'; }
        const fq = after.match(/DPFRQ\s+(SEE SID|\d{3}\.\d{1,3})/);
        if (fq) {
            r.depFreq = fq[1];
            Object.assign(r, splitInfo(after.slice(fq.index + fq[0].length).replace(/^\s/, '')));
        }
        return r;
    }

    /** One TDLS message body, read into clearance fields. Never throws. */
    function parse(body) {
        const r = blank();
        r.raw = String(body || '');
        if (!r.raw.trim()) return r;
        try {
            const resp = r.raw.match(/PILOT RESPONSE\s*-\s*(\w+)/);
            if (resp) {
                const inner = parse(r.raw.slice(resp.index + resp[0].length));
                Object.assign(r, inner, { kind: 'RESP', response: resp[1], raw: r.raw });
                const head = r.raw.match(/^\s*(\d{3})\s+(\S+)\s+([A-Z0-9]{3,4})\s+\/AN\s+(\S+)/);
                if (head) { r.seq = head[1]; r.acid = r.acid || head[2]; r.origin = r.origin || head[3]; r.tail = r.tail || head[4]; }
                return r;
            }
            const seq = r.raw.match(/^\s*(\d{3})\s/);
            if (seq) r.seq = seq[1];
            if (/CPDLC DCL DISPATCH/.test(r.raw)) return parseDcl(r.raw, r);
            if (/\bCLEARED\b/.test(r.raw) && /[0-7]{4}/.test(r.raw)) return parsePdc(r.raw, r);
            // A request: "ACID 001 TAIL ORIG [GATE]"
            const q = r.raw.match(/^\s*(\S+)\s+(\d{3})\s+(N?[A-Z0-9]{2,6})\s+([A-Z0-9]{3,4})(?:\s+(\S+))?\s*$/);
            if (q) {
                Object.assign(r, { kind: 'REQ', acid: q[1], seq: q[2], tail: q[3], origin: q[4], gate: q[5] || '' });
                return r;
            }
        } catch (_) { /* leave what was read */ }
        return r;
    }

    /** The clearance a PDC would print from these fields (the ACARS PDC layout above). */
    function compose(f) {
        const sp = (a) => a.filter(Boolean).join(' ');
        const climb = f.climbVia || (f.maintain ? 'MAINTAIN ' + f.maintain + 'FT' : '');
        const exp = f.expect ? sp(['EXP', f.expectAlt || f.alt, f.expect]) : '';
        const lines = [
            sp([f.seq || '001', f.acid]) + '\t' + (f.beacon || '') + '\t' + sp([f.origin, f.type]) + '\t' +
                sp(['P' + (f.ptime || ''), f.cid]) + '\t' + sp([f.alt, f.origin, f.route, String(f.route || '').endsWith(f.dest || '\u0000') ? '' : f.dest]),
            sp(['CLEARED', f.sid, f.sid ? 'DEPARTURE' : '', f.trans ? f.trans + ' TRSN' : '', f.climbOut, climb]),
            sp([exp + (f.depFreq ? ',DPFRQ ' + f.depFreq : ''), f.contact]),
        ];
        if (f.local) lines.push(f.local);
        return lines.filter(l => l.trim()).join('\n');
    }

    const api = { parse, compose, splitInfo, lastClimb };
    root.TdlsPdc = api;
})(typeof window !== 'undefined' ? window : globalThis);
