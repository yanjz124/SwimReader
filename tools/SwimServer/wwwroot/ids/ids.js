// Tower information display (/ids/{apt}), laid out after photos of fielded tower and TRACON
// information displays. Live data only from existing APIs; every panel's source, and every
// control that is grayed because no feed carries its data, is in docs/fidelity/ids.md.
(function () {
'use strict';
const M = window.IdsModel;
const P = window.DatisParse;

// ── state ───────────────────────────────────────────────────────────────
const q = new URLSearchParams(location.search);
const pathApt = (location.pathname.match(/^\/ids\/([a-z0-9]{3,4})\/?$/i) || [])[1];
let APT = M.lid(pathApt || q.get('apt') || localStorage.getItem('ids.apt') || '');
let page = 'home';
const D = { info: null, apt: null, sats: [], satAtis: {}, metars: {}, edct: null, idac: null, restr: null, programs: null, reroutes: null, taf: '' };

const $ = id => document.getElementById(id);
function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
}
async function getJson(url) {
    try { const r = await fetch(url); return r.ok ? await r.json() : null; } catch { return null; }
}
async function getText(url) {
    try { const r = await fetch(url); return r.ok ? await r.text() : ''; } catch { return ''; }
}

// ── scaling: the display is a fixed 1600x900 surface ────────────────────
function fit() {
    const s = Math.min(innerWidth / 1600, innerHeight / 900);
    const st = $('stage');
    st.style.transform = `scale(${s})`;
    st.style.left = Math.max(0, (innerWidth - 1600 * s) / 2) + 'px';
    st.style.top = Math.max(0, (innerHeight - 900 * s) / 2) + 'px';
}
addEventListener('resize', fit);

// ── system bar ──────────────────────────────────────────────────────────
function buildSys() {
    const sys = $('sys');
    sys.replaceChildren();
    const left = el('div');
    const menus = el('div', 'menus');
    for (const [name, items] of MENUS()) {
        const m = el('span', null, name);
        m.addEventListener('click', ev => openMenu(ev, items));
        menus.append(m);
    }
    left.append(menus, el('div', 'who', 'ids01'), el('div', 'who', 'IDS-' + (APT || '---') + '-W-01'));
    const tools = el('div', 'tools');
    for (let i = 0; i < 11; i++) { const t = el('i'); t.title = 'Not available: local tools'; tools.append(t); }
    const msg = el('div', 'msg');
    const txt = el('div', 'txt'); txt.id = 'msgtxt';
    const v = el('button', null, 'View'), a = el('button', null, 'Ack');
    v.disabled = a.disabled = true;
    msg.append(txt, v, a);
    const clock = el('div', 'clock'); clock.id = 'clock';
    const wrap = el('div'); wrap.style.display = 'flex'; wrap.style.alignItems = 'center';
    wrap.append(left, tools);
    sys.append(wrap, el('div'), msg, clock);
}
function tick() {
    const d = new Date();
    $('clock').textContent = [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()].map(n => String(n).padStart(2, '0')).join(':');
}

function MENUS() {
    return [
        ['File', [
            ['Open Airport...', openAirportDlg],
            ['Satellite Airports...', satDlg],
            ['Print', null],
            ['Quit', () => { if (window.WsHost && window.WsHost.close) window.WsHost.close(window); else location.href = '/'; }],
        ]],
        ['User', [['Log Off', null], ['Change Password', null], ['User Preferences', null]]],
        ['Tools', [['Edit Panels', null], ['Message Composer', null], ['Timers', null]]],
        ['Help', [['About IDS', aboutDlg]]],
    ];
}
function openMenu(ev, items) {
    closeMenus();
    const m = el('div', 'menu');
    for (const [label, fn] of items) {
        const it = el('div', fn ? null : 'off', label);
        if (fn) it.addEventListener('click', () => { closeMenus(); fn(); });
        else it.title = 'Not available: local IDS functions are not simulated';
        m.append(it);
    }
    const r = ev.target.getBoundingClientRect();
    m.style.left = r.left + 'px';
    m.style.top = r.bottom + 'px';
    document.body.append(m);
    setTimeout(() => addEventListener('click', closeMenus, { once: true }), 0);
}
function closeMenus() { document.querySelectorAll('.menu').forEach(m => m.remove()); }

function dialog(title, body, onOk) {
    $('dlgs').replaceChildren();
    const d = el('div', 'dlg');
    const b = el('div', 'b');
    b.append(body);
    const btns = el('div', 'btns');
    const ok = el('button', null, 'OK'), cancel = el('button', null, 'Cancel');
    ok.addEventListener('click', () => { if (!onOk || onOk() !== false) d.remove(); });
    cancel.addEventListener('click', () => d.remove());
    btns.append(ok, cancel);
    d.append(el('div', 't', title), b, btns);
    $('dlgs').append(d);
    const inp = d.querySelector('input');
    if (inp) { inp.focus(); inp.addEventListener('keydown', e => { if (e.key === 'Enter') ok.click(); if (e.key === 'Escape') d.remove(); }); }
}
function openAirportDlg() {
    const inp = el('input'); inp.value = APT; inp.placeholder = 'Airport (e.g. BUR)';
    const box = el('div'); box.append(el('div', null, 'Airport identifier:'), inp);
    dialog('Open Airport', box, () => {
        const v = M.lid(inp.value);
        if (!/^[A-Z0-9]{3,4}$/.test(v)) return false;
        location.href = '/ids/' + v.toLowerCase();
    });
}
function satDlg() {
    const inp = el('input');
    inp.value = D.sats.map(s => s.lid).join(' ');
    const box = el('div');
    box.append(el('div', null, 'Satellite airports (up to 3, blank for the nearest towered fields):'), inp);
    dialog('Satellite Airports', box, () => {
        const list = inp.value.toUpperCase().split(/[\s,]+/).map(M.lid).filter(x => /^[A-Z0-9]{3,4}$/.test(x)).slice(0, 3);
        if (list.length) localStorage.setItem('ids.sat.' + APT, list.join(','));
        else localStorage.removeItem('ids.sat.' + APT);
        loadSats().then(render);
    });
}
function aboutDlg() {
    dialog('About IDS', el('div', null,
        'A tower information display built from live SWIM, TFMS and NWS data. Panels that hold local, typed-in '
        + 'information (binders, timers, phone lists, publications) are grayed: no feed carries them.'));
}

// ── page buttons ────────────────────────────────────────────────────────
const NAV = [
    ['SCT MAIN', null, 'sct'], ['PUBS', null], ['FREQS', null], ['PHONE', null], ['ARPT INFO', 'arpt', 'small'],
    ['EQUIP', null], ['WX', 'wx'], ['MAPS', null], ['CHARTS', null], ['WAKE', null], ['RSTN', 'rstn'],
    ['APCHs/ SIDs', null, 'small'], ['EMERGENCY', null, 'emerg'], ['HOME', 'home', 'homeb'],
];
function buildNav() {
    const nav = $('nav');
    nav.replaceChildren();
    // The real bar has 14 buttons; ours puts APCHs/SIDs in the 12th slot as on the photo.
    nav.style.gridTemplateColumns = '104px repeat(11, 1fr) 210px 110px';
    for (const [label, key, cls] of NAV) {
        const b = el('button', cls || null, label);
        if (!key) { b.disabled = true; b.title = 'Not available: local information, not in any feed'; }
        else {
            if (key === page) b.classList.add('sel');
            b.addEventListener('click', () => { page = key; buildNav(); render(); if (key === 'wx') loadAll(); });
        }
        nav.append(b);
    }
}

// ── data ────────────────────────────────────────────────────────────────
async function loadSats() {
    const typed = (q.get('sat') || localStorage.getItem('ids.sat.' + APT) || '').toUpperCase()
        .split(/[\s,]+/).map(M.lid).filter(Boolean).slice(0, 3);
    D.sats = typed.length ? typed.map(l => ({ lid: l })) : ((D.info && D.info.satellites) || []).slice(0, 3);
    const ids = D.sats.map(s => s.lid);
    if (!ids.length) { D.metars = {}; D.satAtis = {}; return; }
    const [met, ...atis] = await Promise.all([
        getText('/api/metars?ids=' + ids.join(',')),
        ...ids.map(l => getJson('/api/datis/' + (l.length === 3 ? 'K' + l : l))),
    ]);
    D.metars = M.metarsByLid(met);
    D.satAtis = {};
    ids.forEach((l, i) => { D.satAtis[l] = atis[i]; });
}
async function loadAll() {
    if (!APT) return;
    const icao = APT.length === 3 ? 'K' + APT : APT;
    const [apt, edct, idac, restr, programs, reroutes] = await Promise.all([
        getJson('/api/airport/' + APT),
        getJson('/api/edct'),
        getJson('/api/tbfm/airport/' + APT + '/departures'),
        getJson('/api/tfms/restrictions'),
        getJson('/api/tfms/programs'),
        getJson('/api/tfm/reroutes'),
    ]);
    Object.assign(D, { apt, edct, idac, restr, programs, reroutes });
    if (page === 'wx') D.taf = await getText('/api/taf/' + icao);
    render();
}

// ── home page ───────────────────────────────────────────────────────────
function panel(title, lines, opts) {
    const o = opts || {};
    const p = el('div', 'panel');
    if (o.flex) p.style.flex = o.flex;
    p.append(el('div', 'ph' + (o.red ? ' red' : ''), title));
    const b = el('div', 'pb' + (o.wrap ? ' wrap' : '') + (o.gray ? ' gray' : '') + (o.dim ? ' dim' : ''));
    if (o.gray) b.title = o.why || 'Not available: local information, not in any feed';
    else if (lines == null) b.append(el('div', 'none', 'NO DATA'));
    else for (const l of lines) b.append(el('div', null, l));
    p.append(b);
    return p;
}

function mainAtis() {
    const list = (D.apt && D.apt.datis) || [];
    return list.find(a => a.type === 'COMBINED') || list.find(a => a.type === 'ARR') || list[0] || null;
}
function depAtis() {
    const list = (D.apt && D.apt.datis) || [];
    return list.find(a => a.type === 'DEP') || null;
}

function renderHome() {
    const root = el('div', 'home');
    const a = D.apt || {};
    const info = a.airport || {};
    const atis = mainAtis();
    const atisText = [atis && atis.text, depAtis() && depAtis().text].filter(Boolean).join(' ');
    const segs = atisText ? P.parseAtis(atisText) : [];
    const rwText = M.runwayText(P, atisText);
    const ends = (a.runways || []).flatMap(r => (r.ends || []).map(e => e.id));
    const inUse = M.runwaysInUse(rwText, ends);

    // left column
    const left = el('div', 'col');
    const edct = D.edct ? M.edctList(D.edct.flights, APT) : null;
    const idac = D.idac ? M.idacList(D.idac) : null;
    const cfr = D.restr ? M.cfrList(D.restr, APT) : null;
    const flow = D.restr ? M.flowList(D.restr, APT) : null;
    const gs = D.programs ? M.gsList(D.programs) : null;
    const rte = D.reroutes ? M.rteList(D.reroutes, APT, info.artcc) : null;
    left.append(
        panel('CFR', cfr, { wrap: true, flex: '0 0 152px' }),
        panel('IDAC', idac, { wrap: true, flex: '0 0 152px' }),
        panel('EDCT', edct, { wrap: true, flex: '0 0 128px' }),
        panel('FLOW', flow, { flex: '1' }),
    );
    const split = el('div', 'split');
    split.style.flex = '0 0 96px';
    split.append(panel('GS', gs, { red: true, wrap: true }), panel('RTE CHECK', rte));
    left.append(split);

    // center column
    const mid = el('div', 'col');
    mid.append(el('div', 'title', (info.name ? info.name + ' AIR TRAFFIC CONTROL TOWER' : APT + ' TOWER').toUpperCase()));
    const main = el('div', 'mainrow');
    const ap = el('div', 'apt');
    ap.append(el('div', 'id', APT), el('div', 'ltr', atis && atis.letter ? atis.letter : ''));
    const progs = M.fieldPrograms(D.programs, APT);
    const banner = el('div', 'banner' + (progs.length ? ' alert' : ''));
    banner.textContent = progs.length ? progs.join('  ') : rwText;
    const xb = el('div', 'xbox' + (!atis || atis.stale ? ' nodata' : ''));
    if (atis && !atis.stale) { xb.append(el('div', null, 'D-ATIS'), el('div', null, atis.issuedAt ? M.hhmm(atis.issuedAt) + 'Z' : '')); }
    xb.title = atis ? (atis.stale ? 'D-ATIS is stale' : 'D-ATIS received') : 'No D-ATIS for this field';
    main.append(ap, banner, xb);
    mid.append(main);

    for (let i = 0; i < 3; i++) {
        const s = D.sats[i];
        const row = el('div', 'sat' + (s ? '' : ' empty'));
        const sid = el('div', 'sid');
        const sa = s ? D.satAtis[s.lid] : null;
        const sAtis = sa && sa.atis && (sa.atis.find(x => x.type === 'COMBINED') || sa.atis.find(x => x.type === 'ARR') || sa.atis[0]);
        const sRw = sAtis ? M.runwaysInUse(M.runwayText(P, sAtis.text), [])[0] || '' : '';
        sid.append(el('div', 'n', s ? s.lid : ''), el('div', 'l', sAtis && sAtis.letter ? sAtis.letter : ''), el('div', 'r', sRw));
        const met = el('div', 'met', s ? M.metarBody(D.metars[s.lid] || '') : '');
        row.append(sid, met);
        mid.append(row);
    }

    const lower = el('div', 'lower');
    const lcol = el('div', 'left');
    const notams = segs.filter(s => s.kind === 'notam' && !/closed|navaid/.test(s.category || '')).map(s => s.text);
    const closures = segs.filter(s => s.kind === 'notam' && /closed|navaid/.test(s.category || '')).map(s => s.text);
    lcol.append(panel('NOTAMS', atis ? notams : null, { dim: true, flex: '1' }), panel('OUTAGES / CLOSURES', atis ? closures : null, { flex: '1' }));
    const rcol = el('div', 'left');
    rcol.append(panel('SPECIAL / INFO', null, { gray: true, flex: '1', why: 'Not available: typed in by the facility' }));
    const flags = el('div', 'flags');
    for (const f of ['LASER', 'BIRD', 'LLWS']) {
        const d = el('div', 'flag off');
        d.append(el('b', null, f), el('span'));
        d.title = 'Not available: ' + (f === 'LLWS' ? 'ITWS wind shear alerts reach us for PHL only' : 'reported to the tower, not in any feed');
        flags.append(d);
    }
    rcol.append(flags);
    lower.append(lcol, rcol);
    mid.append(lower);

    // right column
    const right = el('div', 'col');
    const met = a.metar;
    const hdr = el('div', 'hdr2');
    hdr.append(el('div', 'ph', 'ALT'), el('div', 'v', ''), el('div', 'ph', 'ATIS'));
    hdr.children[1].title = 'Not available: meaning of this field not documented';
    const altrow = el('div', 'altrow');
    altrow.append(el('div', 'alt', met && met.altimeterInHg ? met.altimeterInHg.toFixed(2) : ''),
        el('div', 'atis', atis && atis.letter ? atis.letter : ''));
    const rw = el('div', 'rwys');
    for (const r of inUse.slice(0, 3)) rw.append(el('div', 'rw', r));
    const wb = el('div', 'windbox' + (met ? '' : ' nodata-x'));
    wb.style.setProperty('--xa', '17deg');
    if (met) wb.append(el('div', 'w', M.windText(met)), el('div', 's', met.obsTime ? 'METAR ' + M.hhmm(met.obsTime) + 'Z' : ''));
    const apch = el('div', 'apch');
    for (const t of M.approaches(rwText).slice(0, 2)) apch.append(el('div', null, t));
    right.append(hdr, altrow, rw, wb, el('div', 'ph', 'APCHs  IN  USE'), apch);
    const comps = runwayWinds(a, inUse);
    for (let i = 0; i < 2; i++) {
        const c = comps[i];
        right.append(el('div', 'ph', c ? 'RWY ' + c.id + ' WIND' : 'RWY WIND'), el('div', 'rwind', c ? c.text : ''));
        if (i === 0) { const t = el('div', 'timers', 'RESERVED FOR TIMERS'); t.title = 'Not available: local timers'; right.append(t); }
    }
    const sun = el('div', 'sun');
    let rise = '', set = '';
    if (info.lat != null) {
        const st = M.sunTimes(new Date(), info.lat, info.lon);
        if (st) { rise = M.localHhmm(st.rise, D.info && D.info.timeZone); set = M.localHhmm(st.set, D.info && D.info.timeZone); }
    }
    sun.append(el('b', null, 'RISE'), el('span', null, rise), el('span', null, set), el('b', null, 'SET'));
    const bh = el('div', 'ph', 'POSITION BINDERS');
    const binders = el('div', 'binders');
    for (const p of ['AL', 'LC', 'CD', 'FD', 'GC', 'HC', 'FLM/ CIC', 'RB']) {
        const d = el('div', null, p);
        d.title = 'Not available: facility binders are local documents';
        binders.append(d);
    }
    right.append(sun, bh, binders);

    root.append(left, mid, right);
    return root;
}

function runwayWinds(a, inUse) {
    const out = [];
    for (const id of inUse) {
        for (const r of a.runways || []) {
            const e = (r.ends || []).find(x => String(x.id).replace(/^0+/, '').toUpperCase() === id);
            if (!e) continue;
            const c = e.components;
            let text = M.windText(a.metar || {});
            if (c && c.headKt != null) {
                const h = Math.round(c.headKt), x = Math.round(c.crossKt || 0);
                text += '  ' + (h >= 0 ? 'H' + h : 'T' + -h) + ' ' + (x === 0 ? 'X0' : (x > 0 ? 'XR' : 'XL') + Math.abs(x));
            }
            out.push({ id, text });
        }
    }
    return out;
}

// ── sub pages ───────────────────────────────────────────────────────────
function renderWx() {
    const s = el('div', 'sub');
    const a = D.apt || {};
    s.append(el('div', 'title', APT + '  WEATHER'));
    const g = el('div', 'grid2');
    const m = a.metar;
    const rows = [m ? m.raw : null, '', D.taf || ''].filter(x => x != null);
    g.append(panel('METAR / TAF', m || D.taf ? rows : null, { flex: '1' }));
    const rv = el('div', 'panel');
    rv.append(el('div', 'ph', 'RVR'));
    const b = el('div', 'pb');
    const list = (a.rvr && a.rvr.runways) || [];
    if (!list.length) b.append(el('div', 'none', 'NO RVR FOR THIS FIELD'));
    else {
        const t = el('table');
        const hr = el('tr');
        for (const h of ['RWY', 'TD', 'MP', 'RO', 'E', 'C']) hr.append(el('th', null, h));
        t.append(hr);
        const v = (ft, tr, code) => code ? code : ft == null ? '' : String(Math.round(ft / 100)).padStart(2, '0') + (tr || '');
        const rk = r => { const m = /^(\d+)(.*)$/.exec(String(r.runway || r.rwy || '')); return m ? [+m[1], m[2]] : [99, '']; };
        const sorted = [...list].sort((x, y) => rk(x)[0] - rk(y)[0] || rk(x)[1].localeCompare(rk(y)[1]));
        for (const r of sorted) {
            const tr = el('tr');
            for (const c of [r.runway, v(r.touchdownFt, r.touchdownTrend, r.touchdownCode), v(r.midpointFt, r.midpointTrend, r.midpointCode),
                v(r.rolloutFt, r.rolloutTrend, r.rolloutCode), r.edgeLights ?? '', r.centerlineLights ?? '']) tr.append(el('td', null, String(c)));
            t.append(tr);
        }
        b.append(t);
    }
    rv.append(b);
    g.append(rv);
    s.append(g);
    const atis = ((a.datis) || []).map(x => (x.type || '') + ' ' + (x.letter || '') + '\n' + x.text);
    s.append(panel('D-ATIS', atis.length ? atis : null, { flex: '0 0 220px' }));
    return s;
}
function renderArpt() {
    const s = el('div', 'sub');
    const a = D.apt || {};
    const i = a.airport || {};
    s.append(el('div', 'title', APT + '  AIRPORT INFORMATION'));
    const lines = [
        [i.name, i.city && i.state ? i.city + ', ' + i.state : ''].filter(Boolean).join('  '),
        'IDENT ' + (i.lid || APT) + ' / ' + (i.icao || '') + '   ARTCC ' + (i.artcc || '') + '   ELEV ' + (i.elevFt != null ? Math.round(i.elevFt) + ' FT' : ''),
        'MAG VAR ' + (i.magVarDeg != null ? Math.abs(i.magVarDeg).toFixed(0) + (i.magVarDeg >= 0 ? 'E' : 'W') : ''),
        '',
    ];
    for (const r of a.runways || []) {
        lines.push('RWY ' + r.id + '  ' + (r.lenFt || '') + ' X ' + (r.widthFt || '') + '  ' + (r.surface || '') + '  ' + (r.lights || ''));
        for (const e of r.ends || []) lines.push('   ' + e.id + '  ' + (e.magAlignDeg != null ? Math.round(e.magAlignDeg) + ' MAG' : '') + (e.ils ? '  ILS' : '') + (e.displacedThrFt ? '  DTHR ' + e.displacedThrFt : ''));
    }
    s.append(panel('NASR ' + (a.nasrCycle || ''), lines, { flex: '1' }));
    return s;
}
function renderRstn() {
    const s = el('div', 'sub');
    s.append(el('div', 'title', 'RESTRICTIONS'));
    const all = ((D.restr && D.restr.restrictions) || []).filter(r => M.namesField(r, APT));
    const lines = all.map(r => [r.type, r.category || '', r.value != null ? r.value : '', r.element ? 'ELEMENT ' + r.element : '',
        r.requesting ? 'REQ ' + r.requesting : '', r.providing ? 'PROV ' + r.providing : '',
        r.start ? M.hhmm(r.start) + '-' + (r.stop ? M.hhmm(r.stop) : '') + 'Z' : '', r.reason || ''].filter(x => x !== '').join('  '));
    s.append(panel('TFMS RESTRICTIONS FOR ' + APT, D.restr ? (lines.length ? lines : ['NONE IN FORCE']) : null, { flex: '1' }));
    return s;
}

function render() {
    const root = $('page');
    if (!APT) { root.replaceChildren(); openAirportDlg(); return; }
    root.replaceChildren(page === 'wx' ? renderWx() : page === 'arpt' ? renderArpt() : page === 'rstn' ? renderRstn() : renderHome());
    document.title = 'IDS ' + APT;
    // A long facility name tightens its letter spacing, then its size, to stay on one line.
    for (const t of root.querySelectorAll('.title')) {
        let sp = 9, fs = 28;
        while (t.scrollWidth > t.clientWidth && fs > 14) {
            if (sp > 2) sp--; else fs--;
            t.style.letterSpacing = sp + 'px';
            t.style.fontSize = fs + 'px';
        }
    }
}

// ── start ───────────────────────────────────────────────────────────────
async function start() {
    fit();
    buildSys();
    buildNav();
    tick();
    setInterval(tick, 1000);
    if (!APT) { render(); return; }
    localStorage.setItem('ids.apt', APT);
    D.info = await getJson('/api/ids/' + APT);
    await loadSats();
    await loadAll();
    setInterval(loadAll, 60000);
    setInterval(() => loadSats().then(render), 300000);
}
start();
})();
