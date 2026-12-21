// TDLS clearance delivery position (/tdls/{airport}/position).
//
// What it simulates, and from where (full ledger in docs/tdls-sim.md):
//  - Screen layout, colors, the DCL / PDC / CPDLC lists, the flight plan window and its
//    dropdowns, the keys (Up/Down, Tab or `, Enter, F4 dump, F10 close, F12 send,
//    Ctrl+Alt+Left/Right facility, Esc facility menu) and the 2-hour list rules follow the vNAS
//    vTDLS documentation. No FAA TDLS manual is published or in the owner's reference folder.
//  - Flights are live: departures with a flight plan come from the FDIO terminal API (SFDPS with
//    TFMS times and the PDC beacon code, the same plans FDIO prints), clearances from the TDES
//    TDLSCSPMessage text, departures from TowerDepartureEventMessage.
//  - A real facility's DCL configuration (the dropdown choices per SID) is adapted locally and
//    not published, so the choices are learned from this airport's own recent clearances.
//  - Send and Dump act in this browser only. Nothing is sent to an aircraft.
(function () {
    'use strict';
    const P = window.TdlsPdc;
    const $ = (id) => document.getElementById(id);
    const HOUR = 3600e3;
    const LIST_MS = 2 * HOUR;          // vTDLS: a flight leaves the PDC/CPDLC lists after 2 h
    const DEP_LEAD = 45;               // minutes before P-time a plan reaches the DCL list (ours)
    const FIELDS = ['sid', 'trans', 'climbOut', 'climbVia', 'maintain', 'expect', 'depFreq', 'contact', 'local'];
    const SEL = { sid: 'fSid', trans: 'fTrans', climbOut: 'fClimbOut', climbVia: 'fClimbVia', maintain: 'fMaintain', expect: 'fExpect', depFreq: 'fDepFreq', contact: 'fContact', local: 'fLocal' };
    const BLANK = '- - - -';

    const seg = ((location.pathname.match(/^\/tdls\/([a-z0-9]{3,4})\/position/i) || [])[1] ||
        new URLSearchParams(location.search).get('apt') || '').toUpperCase();
    const lidOf = (a) => { const u = String(a || '').toUpperCase(); return u.length === 4 && u[0] === 'K' ? u.slice(1) : u; };
    const z = (s) => String(s == null ? '' : s).replace(/0/g, '\u00d8');
    const hhmm = (d) => d ? String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0') : '';

    let LID = lidOf(seg);
    let KEY = seg;                     // the airport id TDES uses (usually ICAO)
    let directory = [];
    const acft = new Map();            // acid -> { acType, destination, beaconCode, messages: [] }
    const plans = new Map();           // acid -> FDIO departure strip
    const seenPlan = new Set();
    let plansOk = false, plansAt = 0, wsOpen = false, atis = null;
    const parsed = new WeakMap();
    const pages = { dcl: 0, pdc: 0, cpdlc: 0 };
    const lists = { dcl: [], pdc: [], cpdlc: [] };
    let focus = 'dcl';
    const hl = { dcl: null, pdc: null, cpdlc: null };
    let open = null;                   // { list, acid, f, edited:Set, readOnly }

    // ── local state ────────────────────────────────────────────────────────
    const storeKey = () => 'tdls.v1.' + LID;
    let store = { sent: {}, dumped: {}, cfg: 'LIVE', cpdlcHidden: false };
    function loadStore() {
        try { store = Object.assign(store, JSON.parse(localStorage.getItem(storeKey()) || '{}')); } catch (e) { /* defaults */ }
        const cut = Date.now() - 3 * HOUR;
        for (const k of ['sent', 'dumped']) for (const a of Object.keys(store[k] || {})) {
            const v = store[k][a]; if ((v && v.at ? v.at : v) < cut) delete store[k][a];
        }
    }
    function saveStore() { try { localStorage.setItem(storeKey(), JSON.stringify(store)); } catch (e) { /* private mode */ } }

    // ── messages ───────────────────────────────────────────────────────────
    function pm(m) {
        let p = parsed.get(m);
        if (!p) { p = m.type === 'CPDLC' ? P.parse(m.dataBody || '') : { kind: m.type }; parsed.set(m, p); }
        return p;
    }
    function addMsg(m) {
        const id = String(m.aircraftId || '').toUpperCase();
        if (!id) return;
        let a = acft.get(id);
        if (!a) { a = { messages: [] }; acft.set(id, a); }
        if (m.acType) a.acType = m.acType;
        if (m.destination) a.destination = m.destination;
        if (m.beaconCode) a.beaconCode = m.beaconCode;
        if (a.messages.some(x => x.time === m.time && x.type === m.type && x.dataBody === m.dataBody)) return;
        a.messages.push(m);
        a.messages.sort((x, y) => (x.time < y.time ? -1 : x.time > y.time ? 1 : 0));
    }
    // What TDES says about one aircraft: its latest clearance, pilot response, request, takeoff.
    function state(acid) {
        const a = acft.get(acid);
        const s = { clr: null, resp: null, req: null, takeoff: null, a };
        if (!a) return s;
        for (const m of a.messages) {
            if (m.type === 'DEPART') { if (m.takeoffTime) s.takeoff = new Date(m.takeoffTime); continue; }
            const p = pm(m);
            const t = new Date(m.time);
            if (p.kind === 'DCL' || p.kind === 'PDC') { s.clr = { p, m, t }; s.resp = null; }
            else if (p.kind === 'RESP') { s.resp = { p, m, t }; if (!s.clr) s.clr = { p, m, t }; }
            else if (p.kind === 'REQ') s.req = { p, m, t };
        }
        return s;
    }

    // ── lists ──────────────────────────────────────────────────────────────
    function rebuild() {
        const now = Date.now();
        const dcl = [], pdc = [], cp = [];
        const listed = new Set();
        const departed = (s, acid, since) => {
            if (s.takeoff && (!since || s.takeoff >= since - 10 * 60e3)) return true;
            // No departure message at many airports: a plan FDIO stopped returning has departed.
            return plansOk && seenPlan.has(acid) && !plans.has(acid) && since && now - since > 10 * 60e3;
        };
        for (const acid of acft.keys()) {
            const s = state(acid);
            if (!s.clr || now - s.clr.t > LIST_MS || departed(s, acid, +s.clr.t)) continue;
            const isCp = s.clr.p.kind === 'DCL' || s.clr.p.kind === 'RESP';
            const resp = s.resp ? s.resp.p.response : '';
            (isCp ? cp : pdc).push({ acid, t: +s.clr.t, resp });
            listed.add(acid);
        }
        for (const [acid, v] of Object.entries(store.sent || {})) {
            if (listed.has(acid) || now - v.at > LIST_MS) continue;
            const s = state(acid);
            if (departed(s, acid, v.at)) continue;
            pdc.push({ acid, t: v.at, local: true });
            listed.add(acid);
        }
        const dumped = store.dumped || {};
        for (const [acid, pl] of plans) {
            if (listed.has(acid) || dumped[acid]) continue;
            if (state(acid).takeoff) continue;
            dcl.push({ acid, t: pl.eventAt ? Date.parse(pl.eventAt) : now });
            listed.add(acid);
        }
        // A request from a flight whose plan FDIO does not have (yet).
        for (const acid of acft.keys()) {
            if (listed.has(acid) || dumped[acid]) continue;
            const s = state(acid);
            if (s.req && !s.clr && !s.takeoff && now - s.req.t < LIST_MS) dcl.push({ acid, t: +s.req.t, req: true });
        }
        dcl.sort((a, b) => a.t - b.t || a.acid.localeCompare(b.acid));
        pdc.sort((a, b) => a.t - b.t);
        cp.sort((a, b) => a.t - b.t);
        lists.dcl = dcl; lists.pdc = pdc; lists.cpdlc = cp;
        render();
    }

    function geometry(el) {
        const lh = parseFloat(getComputedStyle(el).fontSize) * 1.45;
        const rows = Math.max(1, Math.floor((el.clientHeight - 8) / lh));
        const chars = el.dataset.list === 'pdc' ? 11 : 15; // DCL and CPDLC rows carry a 4-character prefix
        const colW = parseFloat(getComputedStyle(el).fontSize) * 0.6 * (chars + 2) + 2;
        const cols = Math.max(1, Math.floor((el.clientWidth - 20) / colW));
        return { rows, per: rows * cols };
    }
    function renderList(name, el) {
        const items = lists[name];
        const g = geometry(el);
        el.style.setProperty('--rows', g.rows);
        const nPages = Math.max(1, Math.ceil(items.length / g.per));
        // keep the highlighted flight on screen
        const hi = items.findIndex(x => x.acid === hl[name]);
        if (hi < 0) hl[name] = null;
        else if (focus === name) pages[name] = Math.floor(hi / g.per);
        pages[name] = Math.min(pages[name], nPages - 1);
        el.textContent = '';
        for (const it of items.slice(pages[name] * g.per, (pages[name] + 1) * g.per)) {
            const d = document.createElement('div');
            d.className = 'it';
            // Prefixes as on the real PHL screen (photos, 2017): the open DCL flight is "> [box]",
            // a CPDLC row is the pilot's response letter (W = WILCO) and a box.
            let pre = '';
            if (name === 'dcl') pre = open && open.list === 'dcl' && open.acid === it.acid ? '> \u25A1 ' : '    ';
            else if (name === 'cpdlc') pre = (it.resp ? it.resp[0] : ' ') + ' \u25A0 ';
            d.textContent = pre + z(it.acid);
            d.dataset.acid = it.acid;
            if (it.acid === hl[name]) d.classList.add('sel');
            if (it.local) { d.classList.add('local'); d.title = 'PDC composed here (not sent to the aircraft)'; }
            if (it.resp === 'WILCO' || it.resp === 'ROGER') { if (name !== 'cpdlc') d.classList.add('wilco'); d.title = 'Pilot response: ' + it.resp; }
            if (it.resp && it.resp !== 'WILCO' && it.resp !== 'ROGER') { d.classList.add('unable'); d.title = 'Pilot response: ' + it.resp; }
            if (it.req) d.title = 'Clearance requested; no flight plan in FDIO yet';
            el.appendChild(d);
        }
        return nPages;
    }
    function render() {
        const nD = renderList('dcl', $('dclList'));
        $('dclPrev').disabled = pages.dcl <= 0;
        $('dclNext').disabled = pages.dcl >= nD - 1;
        renderList('pdc', $('pdcList'));
        if (!store.cpdlcHidden) {
            const nC = renderList('cpdlc', $('cpdlcList'));
            $('cpPrev').disabled = pages.cpdlc <= 0;
            $('cpNext').disabled = pages.cpdlc >= nC - 1;
        }
        $('lower').classList.toggle('nocp', !!store.cpdlcHidden);
        $('cpdlcBtn').classList.toggle('off', !!store.cpdlcHidden);
        $('indFdio').classList.toggle('down', !plansOk || Date.now() - plansAt > 120e3);
        $('indDcl').classList.toggle('live', wsOpen);
    }

    // ── learned DCL configuration ─────────────────────────────────────────
    function learn() {
        const cut = store.cfg === 'ALL DAY' ? 0 : Date.now() - 3 * HOUR;
        const mk = () => Object.fromEntries(FIELDS.map(f => [f, new Map()]));
        const all = mk(), bySid = new Map();
        for (const a of acft.values()) for (const m of a.messages) {
            if (m.type !== 'CPDLC' || Date.parse(m.time) < cut) continue;
            const p = pm(m);
            if (p.kind !== 'DCL' && p.kind !== 'PDC') continue;
            if (p.sid && !bySid.has(p.sid)) bySid.set(p.sid, mk());
            for (const f of FIELDS) {
                const v = p[f];
                if (!v) continue;
                all[f].set(v, (all[f].get(v) || 0) + 1);
                if (p.sid) { const b = bySid.get(p.sid)[f]; b.set(v, (b.get(v) || 0) + 1); }
            }
        }
        return { all, bySid };
    }
    const ranked = (map) => map ? [...map.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]) : [];

    function routeParts(pl) {
        const toks = String(pl.route || '').split(' ').filter(Boolean);
        const dest = pl.destIcao || pl.dest || '';
        if (toks.length && (toks[toks.length - 1] === dest || lidOf(toks[toks.length - 1]) === lidOf(dest))) toks.pop();
        return toks;
    }
    function defaults(f, L, edited) {
        const sidStats = f.sid && L.bySid.get(f.sid);
        for (const k of FIELDS) {
            if (k === 'sid' || edited.has(k)) continue;
            if (k === 'trans') {
                const known = sidStats ? sidStats.trans : null;
                f.trans = known && f._r1 && known.has(f._r1) ? f._r1 : '';
                continue;
            }
            const top = ranked(sidStats && sidStats[k])[0];
            f[k] = top || (sidStats ? '' : ranked(L.all[k])[0] || '');
        }
        if (f.climbVia && !edited.has('maintain') && !(sidStats && ranked(sidStats.maintain)[0])) f.maintain = '';
    }

    // ── flight plan window ────────────────────────────────────────────────
    function planFor(acid) {
        const pl = plans.get(acid);
        if (pl) return pl;
        const a = acft.get(acid) || {};
        const s = state(acid);
        return { acid, beacon: a.beaconCode, type: a.acType || '', destIcao: a.destination || '', origIcao: KEY, route: '', reqAlt: '', cid: '', remarks: s.req ? 'GATE ' + (s.req.p.gate || '') : '' };
    }
    function openFp(list, acid) {
        const L = learn();
        const s = state(acid);
        let f, ro = list !== 'dcl', text = '';
        if (list === 'dcl') {
            const pl = planFor(acid);
            const r = routeParts(pl);
            f = {
                acid, beacon: pl.beacon || (s.a && s.a.beaconCode) || '', type: pl.type || '', ptime: (pl.pTime || '').replace(/^P/, ''),
                cid: pl.cid || '', alt: pl.reqAlt || '', remarks: pl.remarks || '', origin: pl.origIcao || KEY,
                dest: pl.destIcao || pl.dest || '', routeToks: r, _r1: r[1] || '',
                sid: /^[A-Z]{2,6}\d{1,2}$/.test(r[0] || '') ? r[0] : '',
            };
            defaults(f, L, new Set());
        } else if (store.sent[acid] && !(s.clr && list !== 'pdc-local')) {
            const v = store.sent[acid];
            f = Object.assign({}, v.f);
            text = 'COMPOSED HERE ' + hhmm(new Date(v.at)) + 'Z (NOT SENT TO THE AIRCRAFT)\n' + v.text;
        } else {
            const p = s.clr ? s.clr.p : {};
            const pl = plans.get(acid) || {};
            f = {
                acid, beacon: p.beacon || pl.beacon || (s.a && s.a.beaconCode) || '', type: p.type || pl.type || '',
                ptime: p.ptime || (pl.pTime || '').replace(/^P/, ''), cid: p.cid || pl.cid || '', alt: p.alt || pl.reqAlt || '',
                remarks: pl.remarks || '', tail: p.tail || '', origin: p.origin || KEY, dest: p.dest || pl.destIcao || '',
                routeToks: p.route ? p.route.replace(/^[A-Z0-9]{3,4}\./, '').split(/[ .]+/).filter(Boolean) : routeParts(pl),
            };
            for (const k of FIELDS) f[k] = p[k] || '';
            const lines = [];
            if (s.a) for (const m of s.a.messages) {
                if (m.type !== 'CPDLC') continue;
                const q = pm(m);
                if (q.kind === 'OTHER') continue;
                lines.push(hhmm(new Date(m.time)) + 'Z ' + (q.kind === 'RESP' ? 'PILOT RESPONSE ' + q.response : q.kind) + '\n' + String(m.dataBody || '').trim());
            }
            text = lines.join('\n\n');
        }
        open = { list, acid, f, edited: new Set(), readOnly: ro, L };
        fillFp(text);
        $('fp').hidden = false;
        requestAnimationFrame(render);
    }
    function setOpts(k, values, cur, ro) {
        const sel = $(SEL[k]);
        sel.textContent = '';
        const add = (v) => { const o = document.createElement('option'); o.value = v; o.textContent = v ? z(v) : BLANK; sel.appendChild(o); };
        if (ro) add(cur || '');
        else {
            add('');
            const seen = new Set(['']);
            for (const v of [cur, ...values]) if (v && !seen.has(v)) { seen.add(v); add(v); }
        }
        sel.value = cur || '';
        sel.disabled = ro;
    }
    function fillFp(text) {
        const { f, readOnly: ro, L } = open;
        $('fpAcid').textContent = z(f.acid);
        $('fpBcn').textContent = z(f.beacon);
        const rt = (f.routeToks || []).join('.');
        $('fpRoute').textContent = z((f.origin || '') + (rt ? '.' + rt : '') + (f.dest ? '.' + f.dest : ''));
        $('fpType').textContent = z(f.type);
        $('fpPtime').textContent = z(f.ptime ? 'P' + f.ptime : '');
        $('fpRmk').textContent = z('RMK: ' + (f.remarks || ''));
        const reg = f.tail || ((/(?:^|\s)(?:REG\/|\/AN\s+)([A-Z0-9-]{2,8})/.exec(f.remarks || '') || [])[1]) || '';
        $('fpReg').textContent = z(reg);
        $('fpCid').textContent = z(f.cid);
        $('fpAlt').textContent = z(f.alt);
        const sidStats = f.sid && L.bySid.get(f.sid);
        setOpts('sid', [...L.bySid.keys()].sort(), f.sid, ro);
        for (const k of FIELDS) {
            if (k === 'sid') continue;
            const vals = k === 'trans' ? [f._r1].concat(ranked(sidStats && sidStats.trans)) : ranked(sidStats && sidStats[k]).concat(ranked(L.all[k]));
            setOpts(k, vals, f[k], ro);
        }
        $('fpText').hidden = !text;
        $('fpText').textContent = z(text);
        $('btnSend').disabled = ro;
        $('btnDump').disabled = ro;
        validate();
    }
    function missing() {
        if (!open || open.readOnly) return [];
        const f = open.f, out = [];
        if (!f.climbVia && !f.maintain) out.push('climbVia', 'maintain');
        if (!f.depFreq) out.push('depFreq');
        return out;
    }
    function validate() {
        for (const k of FIELDS) $(SEL[k]).parentElement.classList.remove('miss');
        if (!open) { msg(''); return; }
        if (open.readOnly) { msg('CLEARANCE TYPE: ' + (open.list === 'cpdlc' ? 'CPDLC' : 'PDC')); return; }
        const miss = missing();
        for (const k of miss) $(SEL[k]).parentElement.classList.add('miss');
        msg(miss.length ? 'MANDATORY FIELD NOT SET' : 'CLEARANCE TYPE: PDC', miss.length > 0);
        $('btnSend').disabled = miss.length > 0;
    }
    function closeFp() { open = null; $('fp').hidden = true; validate(); requestAnimationFrame(render); }
    function send() {
        if (!open || open.readOnly || missing().length) return;
        const f = open.f;
        const text = P.compose(Object.assign({}, f, { route: (f.routeToks || []).join(' ') }));
        const saved = Object.assign({}, f); delete saved._r1;
        store.sent[f.acid] = { at: Date.now(), text, f: saved };
        saveStore();
        const acid = f.acid;
        closeFp();
        hl.pdc = acid;
        rebuild();
        msg('PDC ' + z(acid) + ' COMPOSED (NOT SENT TO THE AIRCRAFT)');
    }
    function dump() {
        if (!open || open.readOnly) return;
        store.dumped[open.acid] = Date.now();
        saveStore();
        const acid = open.acid;
        closeFp();
        msg(z(acid) + ' DUMPED');
        rebuild();
    }
    function msg(t, err) { $('msg').textContent = t; $('msg').classList.toggle('err', !!err); }

    for (const k of FIELDS) {
        $(SEL[k]).addEventListener('change', (e) => {
            if (!open || open.readOnly) return;
            open.f[k] = e.target.value;
            open.edited.add(k);
            if (k === 'sid') { defaults(open.f, open.L, open.edited); fillFp(''); }
            validate();
        });
    }

    // ── keys and clicks ───────────────────────────────────────────────────
    const ORDER = () => store.cpdlcHidden ? ['dcl', 'pdc'] : ['dcl', 'pdc', 'cpdlc'];
    function move(d) {
        const items = lists[focus];
        if (!items.length) return;
        let i = items.findIndex(x => x.acid === hl[focus]);
        i = i < 0 ? (d > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, i + d));
        hl[focus] = items[i].acid;
        render();
    }
    function anyDialog() { return ['facMenu', 'facDlg', 'opsDlg', 'atisDlg', 'aboutDlg'].find(id => !$(id).hidden); }
    function closeDialogs() { for (const id of ['facMenu', 'facDlg', 'opsDlg', 'atisDlg', 'aboutDlg']) $(id).hidden = true; }

    document.addEventListener('keydown', (e) => {
        const inField = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT');
        if (e.key === 'Escape') {
            e.preventDefault();
            if (anyDialog()) closeDialogs(); else $('facMenu').hidden = false;
            return;
        }
        if (anyDialog()) { if (e.key === 'Enter' && !$('facDlg').hidden) { e.preventDefault(); goFac($('facInput').value); } return; }
        if (e.ctrlKey && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); stepFac(e.key === 'ArrowRight' ? 1 : -1); return; }
        if (e.key === 'F4') { e.preventDefault(); if (!open && focus === 'dcl' && hl.dcl) openFp('dcl', hl.dcl); dump(); return; }
        if (e.key === 'F10') { e.preventDefault(); closeFp(); return; }
        if (e.key === 'F12') { e.preventDefault(); send(); return; }
        if (inField) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); return; }
        if (e.key === 'Tab' || e.key === '`') {
            e.preventDefault();
            const o = ORDER();
            focus = o[(o.indexOf(focus) + (e.shiftKey ? o.length - 1 : 1)) % o.length];
            $(focus === 'dcl' ? 'dclList' : focus === 'pdc' ? 'pdcList' : 'cpdlcList').focus();
            if (!hl[focus] && lists[focus][0]) hl[focus] = lists[focus][0].acid;
            render();
            return;
        }
        if (e.key === 'Enter' && hl[focus]) { e.preventDefault(); openFp(focus, hl[focus]); }
    });
    for (const [name, id] of [['dcl', 'dclList'], ['pdc', 'pdcList'], ['cpdlc', 'cpdlcList']]) {
        $(id).addEventListener('click', (e) => {
            const it = e.target.closest('.it');
            focus = name;
            if (!it) { render(); return; }
            hl[name] = it.dataset.acid;
            openFp(name, it.dataset.acid);
        });
    }
    const page = (name, d) => { pages[name] = Math.max(0, pages[name] + d); hl[name] = null; render(); };
    $('dclPrev').addEventListener('click', () => page('dcl', -1));
    $('dclNext').addEventListener('click', () => page('dcl', 1));
    $('cpPrev').addEventListener('click', () => page('cpdlc', -1));
    $('cpNext').addEventListener('click', () => page('cpdlc', 1));
    $('btnSend').addEventListener('click', send);
    $('btnDump').addEventListener('click', dump);
    $('btnCancel').addEventListener('click', closeFp);
    $('cpdlcBtn').addEventListener('click', () => {
        store.cpdlcHidden = !store.cpdlcHidden; saveStore();
        if (store.cpdlcHidden && focus === 'cpdlc') focus = 'dcl';
        requestAnimationFrame(render);
    });
    $('facBtn').addEventListener('click', () => { $('facMenu').hidden = !$('facMenu').hidden; });
    $('indFdio').addEventListener('click', () => { location.href = '/fdio'; });
    $('indDatis').addEventListener('click', showAtis);
    $('facMenu').addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        $('facMenu').hidden = true;
        const act = b.dataset.act;
        if (act === 'fac') showFacDlg();
        else if (act === 'atis') showAtis();
        else if (act === 'fdio') location.href = '/fdio';
        else if (act === 'explorer') location.href = '/tdls/' + KEY.toLowerCase();
        else if (act === 'about') $('aboutDlg').hidden = false;
    });
    document.addEventListener('pointerdown', (e) => {
        if (!$('facMenu').hidden && !e.target.closest('#facMenu') && !e.target.closest('#facBtn')) $('facMenu').hidden = true;
    });
    $('aboutClose').addEventListener('click', () => { $('aboutDlg').hidden = true; });
    $('atisClose').addEventListener('click', () => { $('atisDlg').hidden = true; });

    // Ops Config
    const CFGS = ['LIVE', 'ALL DAY'];
    function cfgName() { return LID + ' ' + store.cfg; }
    function showCfg() { $('opsBtn').textContent = 'Ops Config: ' + cfgName(); $('dclCfg').textContent = 'DCL Config: ' + cfgName(); }
    $('opsBtn').addEventListener('click', () => {
        const s = $('opsSel'); s.textContent = '';
        for (const c of CFGS) { const o = document.createElement('option'); o.value = c; o.textContent = LID + ' ' + c; s.appendChild(o); }
        s.value = store.cfg; $('opsDlg').hidden = false;
    });
    $('opsCancel').addEventListener('click', () => { $('opsDlg').hidden = true; });
    $('opsSave').addEventListener('click', () => { store.cfg = $('opsSel').value; saveStore(); showCfg(); $('opsDlg').hidden = true; });

    // Facility
    function showFacDlg() {
        const box = $('facList'); box.textContent = '';
        for (const d of directory) {
            const b = document.createElement('button');
            b.type = 'button'; b.textContent = lidOf(d.airport);
            b.title = d.aircraftCount + ' aircraft';
            b.addEventListener('click', () => goFac(d.airport));
            box.appendChild(b);
        }
        $('facInput').value = '';
        $('facDlg').hidden = false;
        $('facInput').focus();
    }
    $('facOk').addEventListener('click', () => goFac($('facInput').value));
    $('facCancel').addEventListener('click', () => { $('facDlg').hidden = true; });
    function goFac(a) {
        const l = lidOf(String(a || '').trim());
        if (!/^[A-Z0-9]{3,4}$/.test(l)) return;
        location.href = '/tdls/' + l.toLowerCase() + '/position';
    }
    function stepFac(d) {
        const ids = directory.map(x => lidOf(x.airport)).sort();
        if (!ids.length) return;
        const i = ids.indexOf(LID);
        goFac(ids[(i + d + ids.length) % ids.length]);
    }

    // D-ATIS
    function showAtis() {
        const t = atis ? (atis.letter ? 'INFO ' + atis.letter + '  ' : '') + (atis.issuedAt || '') + '\n\n' + (atis.text || '') : 'NO D-ATIS RECEIVED FOR ' + LID;
        $('atisText').textContent = z(t);
        $('atisDlg').hidden = false;
    }

    // ── data ──────────────────────────────────────────────────────────────
    async function getJson(u) { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); return r.json(); }
    async function loadDirectory() {
        try { directory = await getJson('/api/tdls'); } catch (e) { directory = []; }
        const hit = directory.find(d => d.airport === seg) || directory.find(d => lidOf(d.airport) === LID);
        if (hit) KEY = hit.airport;
        else if (/^[A-Z]{3}$/.test(seg)) KEY = 'K' + seg;
    }
    async function loadPlans() {
        try {
            const j = await getJson('/api/fdio/terminal?apts=' + encodeURIComponent(LID) + '&dep=' + DEP_LEAD + '&arr=0');
            plans.clear();
            for (const s of j.strips || []) if (s.kind === 'dep') { plans.set(s.acid, s); seenPlan.add(s.acid); }
            plansOk = true; plansAt = Date.now();
        } catch (e) { plansOk = false; }
        rebuild();
    }
    async function loadAtis() {
        try {
            const j = await getJson('/api/datis/' + encodeURIComponent(LID));
            const list = j.atis || [];
            atis = list.find(x => x.type === 'DEP') || list.find(x => x.type === 'COMBINED') || list[0] || null;
        } catch (e) { atis = null; }
        $('atisLtr').textContent = atis && atis.letter ? atis.letter : '';
        $('indDatis').classList.toggle('none', !atis || atis.stale);
    }
    let ws = null, wsDelay = 2000;
    function connect() {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(proto + '//' + location.host + '/tdls/ws/' + encodeURIComponent(KEY));
        ws.onopen = () => { wsOpen = true; wsDelay = 2000; render(); };
        ws.onmessage = (ev) => {
            let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
            if (m.type === 'snapshot') {
                acft.clear();
                for (const a of (m.data && m.data.aircraft) || []) for (const x of a.messages || []) addMsg(x);
            } else if (m.type === 'new') for (const x of m.data || []) addMsg(x);
            rebuild();
        };
        ws.onclose = () => { wsOpen = false; render(); setTimeout(connect, wsDelay); wsDelay = Math.min(30000, wsDelay * 2); };
    }
    function tick() {
        const d = new Date();
        $('clock').textContent = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
    }

    async function start() {
        tick(); setInterval(tick, 1000);
        if (!LID) { await loadDirectory(); showCfg(); showFacDlg(); return; }
        loadStore();
        document.title = 'TDLS ' + LID;
        $('facBtn').textContent = LID.toLowerCase() + 'a';
        $('facBtnB').textContent = LID.toLowerCase() + 'b';
        showCfg();
        await loadDirectory();
        connect();
        loadPlans(); SwimLive.every(loadPlans, 30000);
        loadAtis(); SwimLive.every(loadAtis, 60000);
        setInterval(rebuild, 30000);
        window.addEventListener('resize', () => requestAnimationFrame(render));
    }
    start();
})();
