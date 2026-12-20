/* NAS Monitor: the TSD's sector load matrix, as a TSD dialog window (Alerts > Show NAS Monitor),
   and as the whole of /tfm/sectors. Laid out after vTSD's NAS Monitor, which models the real
   TFMS one (behavior only; vTSD is CC BY-NC-SA and none of its code is used here):

     [Enable v]  Horizon: ----o---- 60 min    >3hr: high resource usage
     View: (o) Summary ( ) Sector [ZDC]
     [Combine Sectors] [Hide All Baselines] [Hide All TRACONs]
     TRACON: [    ] Ceiling: [99999] ft [Add]
     Center | 1937 | 1945 | 2000 | ...

   The first column is now, then each quarter hour inside the horizon. A cell is the PEAK
   one-minute count TFMS predicts for that sector or center in the quarter hour (the greatest
   number in it at any instant), which is what the real Monitor Alert compares to the MAP
   (TSD-C Reference Manual 9.6, "Alerts" and "Map On and Map Off Parameters"). The cell is red
   when the active (airborne) flights alone peak above MAP On, yellow when all flights do, else
   green; an interval once alerted stays alerted until its peak falls to MAP Off or below. MAP
   values are not in the SWIM feed, so they are the user's: double-click a row label. A row with
   none set stays green whatever its count, rather than guessing (vTSD defaults to 12 and 20, a
   VATSIM-sized number that would paint every real center red).

   Functions and Customize menus, the right-click menu and the quick keys follow the manual
   ("NAS Monitor Right-Click Menu", "NAS Monitor Functions Menu", "NAS Monitor Customize Menu"):
   select a cell, a range (drag or Shift+click) or a row (its label), then Time in Sector, Bar
   Chart (C), Alerts Report (R), Show/Hide Examined Flights (=) or Turn Green (G). Items that
   need what is not built here (Select Elements, Manual sort, Area sort, Canadian centers, the
   per-row Show Flights checkbox) are grayed. docs/fidelity/tsd.md lists each.

   Combined sectors: typed in the Combine Sectors dialog, as in vTSD, or (where a center has no
   typed rule) taken from the AIXM position data, i.e. what is open right now. A combined row
   "05+" is followed by its other member sectors, grayed.

   Summary view is the System Summary (TSD-C Reference Manual 9.6, "System Summary"): one row per
   center, each cell colored by the worst alert of any sector in that center in the interval,
   showing the yellow count, or red/yellow ("1/2") when any sector is red, blank when green.
   Rows are the Top center, then its 1st and 2nd tier neighbors (separated by a thick line,
   alphabetical within each), then the rest. Clicking a center opens its Sector view. The tier
   table is ours (adjacent centers), not FAA adaptation. Canadian centers are not offered: TFMS
   sector names do not say which are Canadian.

   Airports (manual, "Show Alerts"): a row for arrivals, ATL(A), above one for departures,
   ATL(D), because "excessive arrivals or departures trigger alerts independently". Unlike a
   sector, the count is every flight projected to arrive or depart in the interval; red when
   the active ones alone exceed MAP On, yellow when all do. The MAP is the user's, else the
   published AAR/ADR as a per-interval count (TFMS airport configuration, else TFDM). */
'use strict';

window.TsdMonitor = (() => {
const KEY = 'tsdmon.v1';
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
const write = v => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private window */ } };

function initial() {
    const st = { enabled: true, horizon: 60, view: 'summary', artcc: 'ZDC', live: true, rules: {},
        hideBaselines: false, hideTracons: false, thresholds: {}, tracons: [],
        top: 'ZDC', tier: 'all', defMap: null, airports: [], rateMaps: true };
    // Carry over what the previous sector-load page stored, so nobody re-types their levels.
    try {
        const old = JSON.parse(localStorage.getItem('tfm.sectorAlert.v1') || 'null');
        if (old?.sector) for (const [n, v] of Object.entries(old.sector)) st.thresholds[n] = { y: v.y ?? null, r: v.r ?? null };
        if (old?.artcc) for (const [n, v] of Object.entries(old.artcc)) st.thresholds['*' + n] = { y: v.y ?? null, r: v.r ?? null };
        // (normalize() turns those yellow/red levels into MAP On/Off.)
        const tr = JSON.parse(localStorage.getItem('tfm.tracons.v1') || 'null');
        if (Array.isArray(tr)) st.tracons = tr.map(t => ({ id: t.fac || t.id, ceil: (t.ceil ?? 170) * 100 })).filter(t => t.id);
    } catch { /* ignore */ }
    return st;
}
function normalize(st) {
    st.horizon = Math.min(480, Math.max(60, Math.round((+st.horizon || 60) / 15) * 15));
    if (typeof st.live !== 'boolean') st.live = st.combine !== false;   // the earlier toggle
    delete st.combine;
    if (!st.rules || typeof st.rules !== 'object') st.rules = {};
    if (!Array.isArray(st.tracons)) st.tracons = [];
    if (!st.thresholds || typeof st.thresholds !== 'object') st.thresholds = {};
    if (!Array.isArray(st.airports)) st.airports = [];
    if (typeof st.rateMaps !== 'boolean') st.rateMaps = true;
    if (!['all', '1', '2'].includes(st.tier)) st.tier = 'all';
    if (typeof st.top !== 'string' || !st.top) st.top = 'ZDC';
    st.defMap = Number.isFinite(+st.defMap) && +st.defMap > 0 ? +st.defMap : null;
    if (!st.baseRow || typeof st.baseRow !== 'object') st.baseRow = {};
    st.hidePanel = !!st.hidePanel;
    st.absolute = !!st.absolute;
    // Earlier versions stored a yellow and a red level; the real monitor has one MAP (On/Off)
    // and colors by active vs total flights. The red level, else the yellow, becomes the MAP.
    for (const [k, v] of Object.entries(st.thresholds)) {
        if (!v || typeof v !== 'object') { delete st.thresholds[k]; continue; }
        if (v.on == null && ('y' in v || 'r' in v)) {
            const on = v.r ?? v.y ?? null;
            if (on == null) { delete st.thresholds[k]; continue; }
            st.thresholds[k] = { on, off: on };
        }
    }
    return st;
}
let st = normalize(Object.assign(initial(), read() || {}));
const save = () => write(st);
const ARTCCS = ['ZAB', 'ZAU', 'ZBW', 'ZDC', 'ZDV', 'ZFW', 'ZHU', 'ZID', 'ZJX', 'ZKC', 'ZLA', 'ZLC', 'ZMA', 'ZME', 'ZMP', 'ZNY', 'ZOA', 'ZOB', 'ZSE', 'ZTL', 'ZAN', 'ZHN'];
// Summary rows: the US centers, including the oceanic ones and San Juan, not the foreign FIRs
// TFMS also predicts.
const US = new Set([...ARTCCS, 'ZAK', 'ZWY', 'ZSU', 'ZUA']);

// Adjacent centers, for the System Summary's tiers. Ours (from the ARTCC boundaries), not FAA
// adaptation; made symmetric below so a pair needs listing only once.
const NEIGHBORS = {
    ZAB: 'ZLA ZDV ZFW ZHU ZKC', ZAU: 'ZMP ZOB ZID ZKC', ZBW: 'ZNY ZOB', ZDC: 'ZNY ZOB ZID ZTL ZJX',
    ZDV: 'ZLC ZMP ZKC ZAB', ZFW: 'ZAB ZKC ZME ZHU', ZHU: 'ZAB ZFW ZME ZJX ZMA', ZID: 'ZAU ZOB ZDC ZTL ZME ZKC',
    ZJX: 'ZDC ZTL ZHU ZMA ZNY', ZKC: 'ZDV ZMP ZAU ZID ZME ZFW ZAB', ZLA: 'ZOA ZLC ZAB', ZLC: 'ZSE ZOA ZLA ZDV ZMP',
    ZMA: 'ZJX ZHU', ZME: 'ZKC ZID ZTL ZHU ZFW', ZMP: 'ZLC ZDV ZKC ZAU ZOB', ZNY: 'ZBW ZDC ZOB ZJX',
    ZOA: 'ZSE ZLC ZLA', ZOB: 'ZBW ZNY ZDC ZID ZAU ZMP', ZSE: 'ZOA ZLC', ZTL: 'ZDC ZID ZME ZJX',
};
const ADJ = new Map();
for (const [a, list] of Object.entries(NEIGHBORS))
    for (const b of list.split(' ')) {
        if (!ADJ.has(a)) ADJ.set(a, new Set());
        if (!ADJ.has(b)) ADJ.set(b, new Set());
        ADJ.get(a).add(b); ADJ.get(b).add(a);
    }
// Top, its 1st tier (adjacent) and 2nd tier (adjacent to the 1st, not already listed).
function tiers(top) {
    const t1 = [...(ADJ.get(top) || [])].sort();
    const seen = new Set([top, ...t1]), t2 = new Set();
    for (const a of t1) for (const b of ADJ.get(a) || []) if (!seen.has(b)) t2.add(b);
    return { t1, t2: [...t2].sort() };
}

let w = null, data = null, plain = null, tracons = null, apts = null, timer = null, err = '';

// A row's MAP On/Off: its own, else (sector view) its center's default for sectors. Off is never
// above On.
function levels(name, artcc) {
    const own = st.thresholds[name];
    const ctr = artcc ? st.thresholds['*' + artcc] : null;
    const def = artcc && st.defMap ? { on: st.defMap, off: st.defMap } : null;
    const v = own?.on != null ? own : ctr?.on != null ? ctr : def;
    if (!v) return { on: null, off: null };
    return { on: v.on, off: Math.min(v.on, v.off ?? v.on) };
}
// An airport side's MAP: the user's, else (when allowed) the published rate per interval.
// side is 'A' (arrivals) or 'D' (departures); row is the /api/tfms/airport-load row.
function aptLevels(apt, side, row) {
    const own = st.thresholds[`APT:${apt}:${side}`];
    if (own?.on != null) return { on: own.on, off: Math.min(own.on, own.off ?? own.on), src: 'set' };
    const m = side === 'A' ? row?.aarMap : row?.adrMap;
    if (st.rateMaps && m) return { on: m, off: m, src: row.rateSrc || 'rate' };
    return { on: null, off: null, src: null };
}
// Alert status of one interval, with the manual's hysteresis: alerted when the peak exceeds MAP
// On, unalerted only once it is at or below MAP Off. Red is the active (airborne) peak, yellow
// the total. Remembered per row and interval start, shared with the TSD's map alerts.
const mem = new Map();
function alertState(name, t, peak, peakAir, lv) {
    if (lv.on == null || peak == null) return 'g';
    const key = name + '|' + t, prev = mem.get(key) || 'g';
    const off = lv.off ?? lv.on;
    const red = peakAir > lv.on || (prev === 'r' && peakAir > off);
    const any = peak > lv.on || (prev !== 'g' && peak > off);
    const s = red ? 'r' : any ? 'y' : 'g';
    mem.set(key, s);
    if (mem.size > 20000) {
        const cut = Date.now() - 2 * 3600000;
        for (const k of mem.keys()) if (+k.slice(k.lastIndexOf('|') + 1) < cut) mem.delete(k);
        for (const k of resolved) if (+k.slice(k.lastIndexOf('|') + 1) < cut) resolved.delete(k);
    }
    // Turn Green (RM "Alerted Element Colors"): an alert a TMU has resolved shows green with a
    // yellow or red stripe ('gy' / 'gr'), and no longer counts as an alert on the map.
    return s !== 'g' && resolved.has(key) ? 'g' + s : s;
}
const resolved = new Set();
const shortName = (name, artcc) => artcc && name.toUpperCase().startsWith(artcc) && name.length > artcc.length ? name.slice(artcc.length) : name;
const num2 = s => { const t = String(s ?? '').trim(); return /^\d+$/.test(t) ? String(+t).padStart(2, '0') : null; };

// The typed rules for every center, as the server takes them: ZDC:05=07,72;ZDC:10=11
function rulesParam() {
    const out = [];
    for (const [a, list] of Object.entries(st.rules))
        for (const r of list || []) {
            const p = num2(r.p); if (!p) continue;
            const kids = String(r.c || '').split(/[\s,]+/).map(num2).filter(Boolean);
            out.push(`${a}:${p}=${kids.join(',')}`);
        }
    return out.join(';');
}
const hasRules = a => (st.rules[a] || []).some(r => num2(r.p));
const combineOn = () => st.view === 'sector' && (st.live || hasRules(st.artcc));
function combineQuery() {
    const r = rulesParam();
    return `&combine=true${r ? '&rules=' + encodeURIComponent(r) : ''}${st.live ? '' : '&live=false'}`;
}

async function load() {
    if (!st.enabled) { render(); return; }
    const hours = Math.max(1, Math.ceil(st.horizon / 60));
    try {
        if (st.view === 'summary') {
            // Every center's sectors, combined as they are worked (or by the typed rules), since
            // an alert is a sector's: a combined position alerts once, not once per member.
            const comb = st.live || rulesParam();
            data = await fetch(`/api/tfms/sector-load?level=sector&hours=${hours}${comb ? combineQuery() : ''}`).then(r => r.json());
            plain = null;
        } else {
            const base = `level=sector&artcc=${st.artcc}&hours=${hours}`;
            const reqs = [fetch('/api/tfms/sector-load?' + base).then(r => r.json())];
            if (combineOn()) reqs.push(fetch('/api/tfms/sector-load?' + base + combineQuery()).then(r => r.json()));
            const out = await Promise.all(reqs);
            plain = out[0]; data = out[1] || out[0];
        }
        err = '';
    } catch { err = 'Sector load unavailable'; }
    if (st.airports.length) {
        try { apts = await fetch(`/api/tfms/airport-load?hours=${hours}&apts=${encodeURIComponent(st.airports.join(','))}`).then(r => r.json()); }
        catch { apts = null; }
    } else apts = null;
    if (st.tracons.length && !st.hideTracons) {
        try {
            const f = st.tracons.map(t => `${t.id}:${Math.min(999, Math.round(t.ceil / 100))}`).join(',');
            tracons = await fetch('/api/tfms/tracon-load?f=' + encodeURIComponent(f)).then(r => r.json());
        } catch { tracons = null; }
    }
    render();
    refreshExamined();
}

// Columns: now, then each quarter-hour mark strictly inside the horizon. Each maps to the bin of
// the response it falls in (now is inside bin 0, the mark t starts its own bin).
function cols() {
    const now = Date.now(), bin = (data?.bin || 15) * 60000;
    const from = data ? Date.parse(data.from) : Math.floor(now / bin) * bin;
    const hhmm = t => new Date(t).toISOString().slice(11, 16).replace(':', '');
    const out = [{ label: hhmm(now), i: 0, t: now }];
    for (let t = from + bin, i = 1; t - now < st.horizon * 60000; t += bin, i++) out.push({ label: hhmm(t), i, t });
    return out;
}
function cellRow(trCls, label, name, nums, lv, opts = {}) {
    const E = TSD.esc;
    const on = !opts.child && sel?.name === name;
    if (!opts.child) rowInfo.set(name, { label, lv, nums, kind: opts.kind || 'sector', combined: !!opts.combined, tracon: opts.tracon, apt: opts.apt });
    const tds = nums.map((c, k) => {
        if (!st.enabled || c == null) return `<td class="off"${opts.child ? '' : ` data-cell="${E(name)}" data-k="${k}"`}></td>`;
        if (opts.child) return `<td>${c.p}</td>`;
        const s = alertState(name, c.t, c.p, c.a, lv);
        const picked = on && k >= sel.k0 && k <= sel.k1 ? ' sel' : '';
        return `<td class="${s}${picked}" data-cell="${E(name)}" data-k="${k}">${c.p}</td>`;
    }).join('');
    const tip = opts.child ? '' : (opts.tip || 'Click to select, double-click to set MAP On/Off, right-click for the row menu');
    return `<tr class="${trCls}"><td class="lbl${on ? ' sel' : ''}" ${opts.child ? '' : `data-row="${E(name)}" data-label="${E(label)}"`} title="${E(tip)}">${E(label)}</td>${tds}</tr>`;
}
// What the last render drew, per row name: label, MAP, the cells and the kind of element.
const rowInfo = new Map();
function tableRows(c) {
    // Peak 1-minute counts, all flights and airborne only; the in-interval count from a server
    // that predates them. t is the interval start, the key the alert memory uses.
    const bin = (data?.bin || 15) * 60000, from = data ? Date.parse(data.from) : 0;
    const pick = r => c.map(x => {
        const t = from + x.i * bin;
        if (!r) return { p: 0, a: 0, t };
        const p = (r.peak || r.n)[x.i] ?? 0;
        return { p, a: (r.peakAir || r.air || [])[x.i] ?? 0, t };
    });
    let rows = '';
    if (st.view === 'summary') {
        rows += summaryRows(c);
    } else if (data) {
        const art = st.artcc;
        const byName = new Map((plain?.rows || []).map(r => [r.name, r]));
        // Numbered ERAM sectors in order, then terminal and other named ones.
        const ord = s => { const t = shortName(s, art); return /^\d+$/.test(t) ? +t : 1000 + t.charCodeAt(0); };
        const all = [...(data.rows || [])].sort((a, b) => ord(a.name) - ord(b.name) || a.name.localeCompare(b.name));
        for (const r of all) {
            const kids = r.combined ? (r.members || []).filter(m => m !== r.name) : [];
            if (kids.length) {
                rows += cellRow('comb', shortName(r.name, art) + '+', r.name, pick(r), levels(r.name, art),
                    { combined: true, tip: `${shortName(r.name, art)}+${kids.map(m => shortName(m, art)).join(',')}` });
                if (baselineShown(r.name))
                    for (const m of kids.sort((a, b) => ord(a) - ord(b)))
                        rows += cellRow('child', `(${shortName(m, art)})`, m, pick(byName.get(m)), {}, { child: true });
            } else rows += cellRow('', shortName(r.name, art), r.name, pick(r), levels(r.name, art));
        }
    }
    rows += airportRows(c);
    if (!st.hideTracons) {
        for (const t of st.tracons) {
            // Live STARS counts: there is no TRACON prediction, so only the first column fills.
            const r = tracons?.rows?.find(x => x.fac === t.id);
            // A live count is all active flights.
            const nums = c.map((_, k) => k === 0 && r && r.live ? { p: r.n, a: r.n, t: 0 } : null);
            rows += cellRow('tracon', t.id, 'TRACON:' + t.id, nums, levels('TRACON:' + t.id),
                { kind: 'tracon', tracon: t.id, tip: `${t.id} at or below ${t.ceil} ft (live STARS count). Double-click for alert levels, right-click for the row menu.` });
        }
    }
    return rows;
}
// System Summary: per center and column, how many of its sectors are red and yellow.
function summaryCounts(c) {
    const out = new Map();
    if (!data) return out;
    const bin = (data.bin || 15) * 60000, from = Date.parse(data.from);
    for (const r of data.rows || []) {
        const a = r.artcc;
        if (!a || !US.has(a)) continue;
        let row = out.get(a);
        if (!row) out.set(a, row = c.map(() => ({ r: 0, y: 0, list: [] })));
        const lv = levels(r.name, a);
        c.forEach((x, k) => {
            const t = from + x.i * bin;
            const p = (r.peak || r.n)[x.i] ?? 0, pa = (r.peakAir || r.air || [])[x.i] ?? 0;
            const s = alertState(r.name, t, p, pa, lv);
            if (s[0] === 'g') return;
            row[k][s]++;
            row[k].list.push({ name: r.name, s, p, pa, on: lv.on });
        });
    }
    return out;
}
let sumCache = null;
function summaryRows(c) {
    const E = TSD.esc;
    const counts = summaryCounts(c);
    sumCache = counts;
    const { t1, t2 } = tiers(st.top);
    const all = [...new Set([...ARTCCS, ...counts.keys()].filter(n => US.has(n)))];
    const listed = new Set([st.top, ...t1, ...t2]);
    const rest = all.filter(n => !listed.has(n)).sort();
    const groups = [[st.top], t1, t2];
    if (st.tier === '1') groups.length = 2;
    if (st.tier === 'all') groups.push(rest);
    let out = '';
    groups.forEach((g, gi) => g.forEach((n, ni) => {
        const cells = c.map((_, k) => {
            if (!st.enabled) return '<td class="off"></td>';
            const x = counts.get(n)?.[k];
            const cls = !x ? 'g' : x.r ? 'r' : x.y ? 'y' : 'g';
            const txt = !x ? '' : x.r ? `${x.r}/${x.y}` : x.y ? String(x.y) : '';
            return `<td class="${cls} sum" data-sum="${E(n)}" data-k="${k}">${txt}</td>`;
        }).join('');
        const sep = gi > 0 && ni === 0 ? ' class="tsep"' : '';
        out += `<tr${sep}><td class="lbl ctr" data-ctr="${E(n)}" title="Open ${E(n)} in the Sector view">${E(n)}</td>${cells}</tr>`;
    }));
    return out;
}
// Airport rows, arrivals then departures, for each airport added.
function airportRows(c) {
    if (!st.airports.length) return '';
    const bin = 15 * 60000, from = data ? Date.parse(data.from) : null;
    const afrom = apts ? Date.parse(apts.from) : null;
    let out = '';
    for (const a of st.airports) {
        const r = apts?.rows?.find(x => x.apt === a);
        for (const side of ['A', 'D']) {
            const lv = aptLevels(a, side, r);
            const tot = side === 'A' ? r?.arr : r?.dep, act = side === 'A' ? r?.arrAct : r?.depAct;
            const nums = c.map(x => {
                if (!r || from == null) return null;
                const t = from + x.i * bin, j = Math.round((t - afrom) / bin);
                if (j < 0 || j >= (tot?.length || 0)) return null;
                return { p: tot[j], a: act[j], t };
            });
            const word = side === 'A' ? 'arrivals' : 'departures';
            const src = lv.src === 'set' ? `MAP ${lv.on} (set here)`
                : lv.on != null ? `MAP ${lv.on} = published ${side === 'A' ? 'AAR ' + r.aar : 'ADR ' + r.adr}/hr per quarter hour (${lv.src})`
                : 'No MAP: no published rate and none set';
            out += cellRow('apt', `${a}(${side})`, `APT:${a}:${side}`, nums, lv,
                { kind: 'apt', apt: a, tip: `${a} ${word} projected in each quarter hour. ${src}. Double-click to set MAP On/Off, right-click for the row menu.` });
        }
    }
    return out;
}
function render() {
    if (!w) return;
    const E = TSD.esc;
    const c = cols();
    adjustSel(c);
    const sector = st.view === 'sector';
    const head = `<tr><th>${sector ? 'Sector' : 'Center'}</th>${c.map(x => `<th>${x.label}</th>`).join('')}</tr>`;
    const upd = data?.ts ? Date.parse(data.ts) : null;
    const stale = upd != null && Date.now() - upd > 5 * 60000;
    const noMaps = !sector && !st.defMap && !Object.keys(st.thresholds).some(k => /^(\*)?Z/.test(k));
    const aixm = sector && st.live && !hasRules(st.artcc) && data?.aixm ? (data.aixm.find(a => a.artcc === st.artcc)?.updatedAt || null) : null;
    const msg = st.enabled && !data ? (err || 'Loading...') : '';
    rowInfo.clear();
    const table = tableRows(c);   // before the panel: it fills rowInfo and moves an absolute selection
    titleBar();
    w.body.innerHTML = `
      <div class="mon-menubar"><button type="button" data-menu="f"><u>F</u>unctions</button><button type="button" data-menu="c"><u>C</u>ustomize</button></div>
      <div id="mPanel" ${st.hidePanel ? 'hidden' : ''}>
      <div class="mon-bar">
        <span class="split"><button type="button" id="mEn">${st.enabled ? 'Disable' : 'Enable'}</button><button type="button" id="mEnDrop" class="drop" title="More" aria-label="More">&#9662;</button></span>
        <label>Horizon: <input type="range" id="mHz" min="60" max="480" step="15" value="${st.horizon}"></label><span id="mHzV" class="hzv">${st.horizon} min</span>
        <span class="mon-warn" id="mWarn" ${st.horizon > 180 ? '' : 'hidden'}>&gt;3hr: high resource usage</span>
      </div>
      <div class="mon-bar">
        <span>View:</span>
        <label><input type="radio" name="mView" value="summary" ${sector ? '' : 'checked'}> Summary</label>
        <label><input type="radio" name="mView" value="sector" ${sector ? 'checked' : ''}> Sector</label>
        <select id="mArt" ${sector ? '' : 'hidden'}>${[...new Set([...ARTCCS, st.artcc])].map(a => `<option ${a === st.artcc ? 'selected' : ''}>${E(a)}</option>`).join('')}</select>
        ${upd != null ? `<span class="mon-upd${stale ? ' stale' : ''}" title="When TFMS's prediction was last read">Updated: ${new Date(upd).toISOString().slice(11, 16).replace(':', '')}</span>` : ''}
      </div>
      ${sector ? '' : `<div class="mon-bar">
        <span>Top:</span><select id="mTop">${ARTCCS.map(a => `<option ${a === st.top ? 'selected' : ''}>${a}</option>`).join('')}</select>
        <span>Tier:</span><select id="mTier"><option value="all" ${st.tier === 'all' ? 'selected' : ''}>All</option><option value="1" ${st.tier === '1' ? 'selected' : ''}>1st Tier</option><option value="2" ${st.tier === '2' ? 'selected' : ''}>2nd Tier</option></select>
        <span title="MAP On and Off for every sector with none set here or for its center">Sector MAP:</span><input type="number" class="ceil" id="mDef" min="1" max="99" value="${st.defMap ?? ''}" placeholder="none">
      </div>`}
      <div class="mon-bar">
        <button type="button" id="mComb" ${sector ? '' : 'disabled'}>Combine Sectors</button>
        <button type="button" id="mBase" ${sector ? '' : 'disabled'}>${st.hideBaselines ? 'Show All Baselines' : 'Hide All Baselines'}</button>
        <button type="button" id="mTr">${st.hideTracons ? 'Show All TRACONs' : 'Hide All TRACONs'}</button>
      </div>
      <div class="mon-bar">
        <span>TRACON:</span><input type="text" class="tr" id="mTrId" maxlength="4">
        <span>Ceiling:</span><input type="number" class="ceil" id="mTrCeil" value="99999" min="0" max="99999" step="100"><span>ft</span>
        <button type="button" id="mTrAdd">Add</button>
      </div>
      <div class="mon-bar">
        <span>Airport:</span><input type="text" class="tr" id="mApId" maxlength="4">
        <button type="button" id="mApAdd">Add</button>
        <label title="With no MAP set for an airport, alert against its published AAR/ADR (TFMS airport configuration, else TFDM), per quarter hour"><input type="checkbox" id="mRate" ${st.rateMaps ? 'checked' : ''}> MAP from AAR/ADR</label>
      </div>
      </div>
      <div class="mon-wrap"><table class="mon">${head}${table}</table>
        ${msg ? `<div class="mon-msg">${E(msg)}</div>` : ''}</div>
      ${noMaps ? `<div class="mon-src">No sector MAP is set, so every center reads green. MAPs are local adaptation and are not in the SWIM feed: set a Sector MAP above, or per sector in the Sector view.</div>` : ''}
      ${!sector ? `<div class="mon-src">Cells: yellow sectors, or red/yellow when any is red. Tiers are adjacent centers (ours, not FAA adaptation). Click a center to open it.</div>` : ''}
      ${aixm ? `<div class="mon-src">Combined from the position data, ${E(aixm.slice(11, 16))}Z</div>` : ''}`;
    wire();
    TSD.fit(w);
    for (const n of charts.keys()) drawChart(n);
    for (const n of tis.keys()) drawTis(n);
}
function wire() {
    const b = w.body, q = s => b.querySelector(s);
    q('#mEn').onclick = toggle;
    q('#mEnDrop').onclick = e => fileMenu(e.currentTarget);
    q('#mHz').oninput = e => {
        q('#mHzV').textContent = e.target.value + ' min';
        q('#mWarn').hidden = +e.target.value <= 180;
    };
    q('#mHz').onchange = e => { st.horizon = +e.target.value; save(); render(); load(); };
    b.querySelectorAll('[name=mView]').forEach(r => r.onchange = () => { st.view = r.value; data = null; plain = null; save(); render(); load(); });
    q('#mArt').onchange = e => { st.artcc = e.target.value; data = null; plain = null; save(); render(); load(); };
    q('#mComb').onclick = combineDialog;
    q('#mBase').onclick = () => { st.hideBaselines = !st.hideBaselines; save(); render(); };
    q('#mTr').onclick = () => { st.hideTracons = !st.hideTracons; save(); load(); render(); };
    q('#mTrAdd').onclick = () => {
        const id = q('#mTrId').value.trim().toUpperCase();
        const v = parseInt(q('#mTrCeil').value, 10), ceil = Number.isFinite(v) && v >= 0 ? Math.min(99999, v) : 99999;
        if (!/^[A-Z0-9]{2,4}$/.test(id)) return;
        st.tracons = st.tracons.filter(t => t.id !== id).concat({ id, ceil }); save(); load();
    };
    q('#mTrId').onkeydown = e => { if (e.key === 'Enter') q('#mTrAdd').click(); };
    q('#mApAdd').onclick = () => {
        let id = q('#mApId').value.trim().toUpperCase();
        if (/^K[A-Z]{3}$/.test(id)) id = id.slice(1);
        if (!/^[A-Z0-9]{3,4}$/.test(id) || st.airports.includes(id)) return;
        st.airports = st.airports.concat(id); save(); load();
    };
    q('#mApId').onkeydown = e => { if (e.key === 'Enter') q('#mApAdd').click(); };
    q('#mRate').onchange = e => { st.rateMaps = e.target.checked; save(); render(); };
    if (q('#mTop')) {
        q('#mTop').onchange = e => { st.top = e.target.value; save(); render(); };
        q('#mTier').onchange = e => { st.tier = e.target.value; save(); render(); };
        q('#mDef').onchange = e => { const v = parseInt(e.target.value, 10); st.defMap = v > 0 ? Math.min(99, v) : null; save(); render(); };
    }
    b.querySelectorAll('[data-ctr]').forEach(td => td.onclick = () => {
        st.view = 'sector'; st.artcc = td.dataset.ctr; data = null; plain = null; save(); render(); load();
    });
    b.querySelectorAll('[data-sum]').forEach(td => td.oncontextmenu = e => { e.preventDefault(); summaryCellDialog(td.dataset.sum, +td.dataset.k); });
    b.querySelectorAll('[data-row]').forEach(td => td.ondblclick = () => thresholdDialog(td.dataset.row, td.dataset.label));
    b.querySelectorAll('[data-menu]').forEach(btn => btn.onclick = e => { e.stopPropagation(); (btn.dataset.menu === 'f' ? functionsMenu : customizeMenu)(btn); });
    wireSelection(b.querySelector('table.mon'));
}
function toggle() { st.enabled = !st.enabled; save(); render(); load(); }

// The split button's menu: Enable/Disable, then the monitor's settings as a file.
function fileMenu(anchor) {
    document.querySelector('.mon-menu')?.remove();
    const m = document.createElement('div'); m.className = 'menu mon-menu';
    const item = (text, fn) => { const d = document.createElement('div'); d.className = 'mi'; d.textContent = text; d.onclick = () => { m.remove(); fn(); }; m.appendChild(d); };
    item(st.enabled ? 'Disable' : 'Enable', toggle);
    const sep = document.createElement('div'); sep.className = 'sep'; m.appendChild(sep);
    item('Save', () => download('nas-monitor.json'));
    item('Save As', () => { const n = prompt('Save NAS Monitor settings as:', 'nas-monitor.json'); if (n) download(/\.json$/i.test(n) ? n : n + '.json'); });
    item('Load', upload);
    const r = anchor.getBoundingClientRect();
    m.style.left = r.left + 'px'; m.style.top = r.bottom + 'px'; m.style.zIndex = 1000;
    document.body.appendChild(m);
    setTimeout(() => document.addEventListener('pointerdown', function off(e) {
        if (!m.contains(e.target)) { m.remove(); document.removeEventListener('pointerdown', off, true); }
    }, true));
}
function download(name) {
    const out = { horizon: st.horizon, thresholds: st.thresholds, rules: st.rules, tracons: st.tracons, live: st.live };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function upload() {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
    inp.onchange = async () => {
        try {
            const v = JSON.parse(await inp.files[0].text());
            for (const k of ['horizon', 'thresholds', 'rules', 'tracons', 'live']) if (k in v) st[k] = v[k];
            st = normalize(st); save(); data = null; plain = null; render(); load();
        } catch { alert('Not a NAS Monitor settings file.'); }
    };
    inp.click();
}

function thresholdDialog(name, label) {
    TSD.win('thr:' + name, `${label} Monitor Alert Parameters`, d => {
        const cur = st.thresholds[name] || {};
        const art = st.view === 'sector' && !/^(TRACON|APT):/.test(name) ? st.artcc : null;
        const ctr = art ? (st.thresholds['*' + art] || {}) : null;
        // MAP On: alerted when the peak count exceeds it. MAP Off: stays alerted until the peak is
        // at or below it (blank = same as On).
        d.body.innerHTML = `
          <div class="row"><span class="lbl">MAP On:</span><input type="number" class="thr" id="tOn" min="1" value="${cur.on ?? ''}"></div>
          <div class="row"><span class="lbl">MAP Off:</span><input type="number" class="thr" id="tOff" min="0" value="${cur.on != null && cur.off !== cur.on ? cur.off ?? '' : ''}" placeholder="= On"></div>
          ${art ? `<fieldset><legend>Every ${art} sector without its own</legend>
            <div class="row"><span class="lbl">MAP On:</span><input type="number" class="thr" id="cOn" min="1" value="${ctr.on ?? ''}"></div>
            <div class="row"><span class="lbl">MAP Off:</span><input type="number" class="thr" id="cOff" min="0" value="${ctr.on != null && ctr.off !== ctr.on ? ctr.off ?? '' : ''}" placeholder="= On"></div></fieldset>` : ''}`;
        const v = id => { const x = d.body.querySelector(id); const n = x && x.value.trim() !== '' ? parseInt(x.value, 10) : NaN; return Number.isFinite(n) && n >= 0 ? n : null; };
        const pair = (on, off) => on > 0 ? { on, off: off == null ? on : Math.min(on, off) } : null;
        TSD.foot(d, [['OK', () => {
            const own = pair(v('#tOn'), v('#tOff'));
            if (!own) delete st.thresholds[name]; else st.thresholds[name] = own;
            if (art) {
                const c = pair(v('#cOn'), v('#cOff'));
                if (!c) delete st.thresholds['*' + art]; else st.thresholds['*' + art] = c;
            }
            save(); render(); d.close();
        }], ['Cancel', () => d.close()]]);
    });
}

function combineDialog() {
    const art = st.artcc;
    TSD.win('combine', 'Combine Sectors', d => {
        const rules = (st.rules[art] || []).map(r => ({ ...r }));
        let live = st.live;
        const draw = () => {
            const E = TSD.esc;
            d.body.innerHTML = `
              <div class="comb-rules">${rules.map((r, i) => `<div class="row">
                <input type="text" class="cp" data-i="${i}" data-f="p" placeholder="Parent" value="${E(r.p || '')}">
                <input type="text" class="cc" data-i="${i}" data-f="c" placeholder="Children (space separated)" value="${E(r.c || '')}">
                <button type="button" data-del="${i}" title="Remove rule" aria-label="Remove rule">X</button></div>`).join('')}</div>
              <button type="button" id="cAdd">+ Add Rule</button>
              <div class="row" style="margin-top:8px"><label><input type="checkbox" id="cLive" ${live ? 'checked' : ''}> With no rule, combine as the positions are open now</label></div>`;
            d.body.querySelectorAll('[data-f]').forEach(x => x.oninput = () => { rules[+x.dataset.i][x.dataset.f] = x.value; });
            d.body.querySelectorAll('[data-del]').forEach(x => x.onclick = () => { rules.splice(+x.dataset.del, 1); draw(); });
            d.body.querySelector('#cAdd').onclick = () => { rules.push({ p: '', c: '' }); draw(); d.body.querySelector('.comb-rules .row:last-child .cp')?.focus(); };
            d.body.querySelector('#cLive').onchange = e => { live = e.target.checked; };
        };
        if (!rules.length) rules.push({ p: '', c: '' });
        draw();
        TSD.foot(d, [['OK', () => {
            const kept = rules.filter(r => num2(r.p));
            if (kept.length) st.rules[art] = kept; else delete st.rules[art];
            st.live = live; save(); d.close(); load();
        }], ['Cancel', () => d.close()]]);
    }, { refresh: false });
}

// ── Selection, menus and the timeline functions (TSD-C Reference Manual 9.6, "NAS Monitor
// Right-Click Menu", "NAS Monitor Functions Menu", "NAS Monitor Customize Menu") ──────────────
// One selection: a row and a range of its cells. A click selects a cell, a drag or Shift+click
// a range in the same row, a click on the label the whole row. The real monitor has two levels
// of highlighting tied to each row's Show Flights checkbox; that checkbox is not built here, so
// there is one level.
let sel = null;   // { name, k0, k1, s0, s1 }: column indices and the interval starts they were
let hov = null;   // { name, k } under the pointer (k null on the label)
const binMs = () => (data?.bin || 15) * 60000;
const startOf = (c, k) => (data ? Date.parse(data.from) : 0) + c[k].i * binMs();
function setSel(name, k0, k1, c = cols()) {
    const last = c.length - 1;
    k0 = Math.max(0, Math.min(last, k0)); k1 = Math.max(k0, Math.min(last, k1));
    sel = { name, k0, k1, s0: startOf(c, k0), s1: startOf(c, k1) };
}
// Relative Time Range keeps the same columns selected as time moves; Absolute keeps the same
// intervals, until they drop off the left, then the current interval (RM "Relative/Absolute
// Time Range").
function adjustSel(c) {
    if (!sel || !data) return;
    if (!st.absolute) { setSel(sel.name, sel.k0, sel.k1, c); return; }
    const starts = c.map((_, k) => startOf(c, k));
    let k0 = starts.findIndex(t => t >= sel.s0), k1 = -1;
    starts.forEach((t, k) => { if (t <= sel.s1) k1 = k; });
    if (k0 < 0 || k1 < 0 || k1 < k0) { k0 = 0; k1 = 0; }
    sel = { ...sel, k0, k1 };
}
function titleBar() {
    const span = w?.el.querySelector('.win-title span');
    if (!span) return;
    const what = st.view === 'summary' ? 'System Summary' : st.artcc;
    span.textContent = `NAS Monitor - ${what} (${st.absolute ? 'Absolute' : 'Relative'} Time Range)`;
}
// A combined sector's baseline rows: the per-row choice (right-click Show/Hide Baseline), else
// Show/Hide All Baselines.
const baselineShown = name => name in st.baseRow ? st.baseRow[name] : !st.hideBaselines;

function wireSelection(tbl) {
    if (!tbl) return;
    let drag = null;
    const hit = e => {
        const td = e.target.closest('td[data-cell], td[data-row]');
        if (!td) return null;
        return td.dataset.row != null ? { name: td.dataset.row, k: null } : { name: td.dataset.cell, k: +td.dataset.k };
    };
    tbl.addEventListener('pointerover', e => { hov = hit(e); });
    tbl.addEventListener('pointerleave', () => { hov = null; });
    tbl.addEventListener('pointerdown', e => {
        const h = hit(e); if (!h || e.button !== 0) return;
        if (h.k == null) { setSel(h.name, 0, cols().length - 1); paintSel(tbl); return; }
        if (e.shiftKey && sel?.name === h.name) setSel(h.name, Math.min(sel.k0, h.k), Math.max(sel.k1, h.k));
        else setSel(h.name, h.k, h.k);
        drag = { name: h.name, k: e.shiftKey ? sel.k0 : h.k };
        paintSel(tbl);
    });
    tbl.addEventListener('pointerover', e => {
        if (!drag || !(e.buttons & 1)) { drag = null; return; }
        const h = hit(e); if (!h || h.k == null || h.name !== drag.name) return;
        setSel(h.name, Math.min(drag.k, h.k), Math.max(drag.k, h.k)); paintSel(tbl);
    });
    tbl.addEventListener('pointerup', () => { drag = null; });
    tbl.addEventListener('contextmenu', e => {
        const h = hit(e); if (!h) return;
        e.preventDefault();
        hov = h; pointerSel(); paintSel(tbl);
        rowMenu(e.clientX, e.clientY, tbl.ownerDocument);
    });
}
// Repaint only the selection highlight, so a drag does not rebuild the table.
function paintSel(tbl) {
    tbl.querySelectorAll('.sel').forEach(x => x.classList.remove('sel'));
    if (!sel) return;
    const esc = (window.CSS && CSS.escape) ? CSS.escape(sel.name) : sel.name;
    tbl.querySelector(`td[data-row="${esc}"]`)?.classList.add('sel');
    tbl.querySelectorAll(`td[data-cell="${esc}"]`).forEach(td => {
        const k = +td.dataset.k;
        if (k >= sel.k0 && k <= sel.k1 && !td.classList.contains('off')) td.classList.add('sel');
    });
}
// The pointer rules of the right-click menu and the C, R and G quick keys: on the selected row
// inside the selection, keep it; on a cell outside it (or in another row), select that cell; on
// an unselected row's label, select the whole row.
function pointerSel() {
    if (!hov) return false;
    const c = cols();
    if (hov.k == null) { if (sel?.name !== hov.name) setSel(hov.name, 0, c.length - 1, c); return true; }
    if (sel?.name === hov.name && hov.k >= sel.k0 && hov.k <= sel.k1) return true;
    setSel(hov.name, hov.k, hov.k, c);
    return true;
}
const selInfo = () => sel ? rowInfo.get(sel.name) : null;

// Menus drawn in the monitor's own document (a desktop window of its own in the workstation).
function popup(items, x, y, doc = w?.el.ownerDocument || document, depth = 0) {
    const all = doc.querySelectorAll('.mon-menu');
    if (depth === 0) all.forEach(m => m.remove()); else [...all].filter(m => +m.dataset.depth >= depth).forEach(m => m.remove());
    const m = doc.createElement('div'); m.className = 'menu mon-menu'; m.dataset.depth = depth;
    for (const it of items) {
        if (it === '-') { const s2 = doc.createElement('div'); s2.className = 'sep'; m.appendChild(s2); continue; }
        const [text, act, o = {}] = it;
        const d = doc.createElement('div');
        const dis = o.dis || !act;
        d.className = 'mi' + (dis ? ' dis' : '');
        if (o.title) d.title = o.title;
        d.innerHTML = (o.check ? `<span class="chk">${o.check() ? '&#10003;' : ''}</span>` : '') + `<span>${TSD.esc(text)}</span>`
            + (o.key ? `<span class="key">${TSD.esc(o.key)}</span>` : '') + (Array.isArray(act) ? '<span class="sub">&#9656;</span>' : '');
        if (Array.isArray(act)) {
            const sub = () => { const r = d.getBoundingClientRect(); popup(act, r.right - 2, r.top - 3, doc, depth + 1); };
            d.addEventListener('pointerenter', sub); d.addEventListener('click', sub);
        } else {
            d.addEventListener('pointerenter', () => [...doc.querySelectorAll('.mon-menu')].filter(x => +x.dataset.depth > depth).forEach(x => x.remove()));
            if (!dis) d.addEventListener('click', () => { doc.querySelectorAll('.mon-menu').forEach(x => x.remove()); act(); });
        }
        m.appendChild(d);
    }
    m.style.zIndex = 2000;
    doc.body.appendChild(m);
    const vw = doc.defaultView?.innerWidth || innerWidth, vh = doc.defaultView?.innerHeight || innerHeight;
    const r = m.getBoundingClientRect();
    m.style.left = Math.max(0, Math.min(x, vw - r.width - 2)) + 'px';
    m.style.top = Math.max(0, Math.min(y, vh - r.height - 2)) + 'px';
    if (depth === 0) setTimeout(() => doc.addEventListener('pointerdown', function off(e) {
        if (!e.target.closest('.mon-menu')) { doc.querySelectorAll('.mon-menu').forEach(x => x.remove()); doc.removeEventListener('pointerdown', off, true); }
    }, true));
    return m;
}
const below = btn => { const r = btn.getBoundingClientRect(); return [r.left, r.bottom]; };

// What each function needs, and why it is unavailable when it is.
const NEED_ROW = 'Select a row or cells first';
function can(what) {
    const i = selInfo();
    if (!i) return NEED_ROW;
    if (what === 'tis' && i.kind !== 'sector') return 'Time in Sector is for sectors';
    if (what === 'flights' && i.kind === 'tracon') return 'TRACON rows are live STARS counts, with no flight list';
    if (what === 'examine' && TSD.sectorsPage) return 'Open the NAS Monitor from the TSD to draw flights on the map';
    return null;
}
const fItem = (text, fn, what, key) => { const why = can(what); return [text, why ? null : fn, { dis: !!why, title: why || '', key }]; };

function functionsMenu(btn) {
    const [x, y] = below(btn);
    if (st.view === 'summary') {
        // The System Summary's own Functions menu (RM "System Summary").
        popup([
            ['Show NAS Monitor', [
                ['Custom', null, { dis: true, title: 'Custom monitors (Select Elements) are not built' }],
                ['ARTCC', ARTCCS.map(a => [a, () => { st.view = 'sector'; st.artcc = a; data = null; plain = null; save(); render(); load(); }])],
                ['Canadian', null, { dis: true, title: 'TFMS sector names do not say which are Canadian' }],
            ]],
            '-',
            ['Close', () => w?.close(), { dis: !!TSD.sectorsPage }],
        ], x, y);
        return;
    }
    popup([
        ['Show System Summary', () => { st.view = 'summary'; data = null; plain = null; save(); render(); load(); }, { key: 'S' }],
        fItem('Time in Sector', () => timeInSector(sel.name, sel.k0), 'tis'),
        fItem('Bar Chart', () => barChart(sel.name), 'chart', 'C'),
        fItem('Alerts Report', () => alertsReport(sel.name, sel.k0, sel.k1), 'flights', 'R'),
        examined ? ['Hide Examined Flights', toggleExamined, { key: '=' }] : fItem('Show Examined Flights', toggleExamined, 'examine', '='),
        fItem('Turn Green', () => turnGreen(sel.name, sel.k0, sel.k1), 'green', 'G'),
        '-',
        ['Close', () => w?.close(), { dis: !!TSD.sectorsPage }],
    ], x, y);
}
function customizeMenu(btn) {
    const [x, y] = below(btn);
    const panel = [st.hidePanel ? 'Show Options Panel' : 'Hide Options Panel', () => { st.hidePanel = !st.hidePanel; save(); render(); }];
    if (st.view === 'summary') {
        popup([
            ['Top', ARTCCS.map(a => [a, () => { st.top = a; save(); render(); }, { check: () => st.top === a }])],
            ['Tier', [['All', 'all'], ['1st Tier', '1'], ['2nd Tier', '2']].map(([t, v]) => [t, () => { st.tier = v; save(); render(); }, { check: () => st.tier === v }])],
            ['Show Canadian', null, { dis: true, title: 'TFMS sector names do not say which are Canadian' }],
            panel,
        ], x, y);
        return;
    }
    const i = selInfo();
    popup([
        ['Select Elements', null, { dis: true, key: 'E', title: 'The Select Monitored Elements dialog is not built: add airports and TRACONs in the options panel' }],
        [st.hideBaselines ? 'Show All Baselines' : 'Hide All Baselines', () => { st.hideBaselines = !st.hideBaselines; st.baseRow = {}; save(); render(); }, { key: 'B' }],
        '-',
        ['Move Row Up', null, { dis: true, key: 'U', title: 'Sort By is not Manual' }],
        ['Move Row Down', null, { dis: true, key: 'D', title: 'Sort By is not Manual' }],
        [`Remove Row`, removable(i) ? () => removeRow(i) : null, { key: 'R', title: removable(i) ? '' : 'Only added airports and TRACONs can be removed' }],
        '-',
        [st.absolute ? 'Relative Time Range' : 'Absolute Time Range', () => { st.absolute = !st.absolute; save(); render(); }, { key: 'T' }],
        ['Sort By', [
            ['Area', null, { dis: true, title: 'Sector area names are not in the feed' }],
            ['Alphanumeric', () => {}, { check: () => true, key: 'L' }],
            ['Manual', null, { dis: true, title: 'Manual order needs Select Elements, which is not built' }],
        ]],
        panel,
    ], x, y);
}
const removable = i => i && (i.kind === 'apt' || i.kind === 'tracon');
function removeRow(i) {
    if (i.kind === 'apt') st.airports = st.airports.filter(a => a !== i.apt);
    if (i.kind === 'tracon') st.tracons = st.tracons.filter(t => t.id !== i.tracon);
    sel = null; save(); render();
}
// The right-click menu (RM "NAS Monitor Right-Click Menu").
function rowMenu(x, y, doc) {
    const i = selInfo();
    popup([
        fItem('Time in Sector', () => timeInSector(sel.name, sel.k0), 'tis'),
        [baselineShown(sel.name) ? 'Hide Baseline' : 'Show Baseline', i?.combined ? () => { st.baseRow[sel.name] = !baselineShown(sel.name); save(); render(); } : null,
            { title: i?.combined ? '' : 'Not a combined sector' }],
        fItem('Bar Chart', () => barChart(sel.name), 'chart'),
        fItem('Alerts Report', () => alertsReport(sel.name, sel.k0, sel.k1), 'flights'),
        '-',
        ['Remove Row', removable(i) ? () => removeRow(i) : null, { title: removable(i) ? '' : 'Only added airports and TRACONs can be removed' }],
        ['Move Row Up', null, { dis: true, title: 'Sort By is not Manual' }],
        ['Move Row Down', null, { dis: true, title: 'Sort By is not Manual' }],
    ], x, y, doc);
}

// ── Turn Green (key G): mark an alerted interval as being resolved by the TMU ──
function turnGreen(name, k0, k1) {
    const i = rowInfo.get(name); if (!i) return;
    for (let k = k0; k <= k1; k++) {
        const c = i.nums[k]; if (!c) continue;
        const key = name + '|' + c.t;
        if (resolved.has(key)) resolved.delete(key);
        else if ((mem.get(key) || 'g') !== 'g') resolved.add(key);
    }
    render();
}

// ── Flights of a row over a range of intervals ──
async function rowFlights(name, k0, k1) {
    const c = cols(), i = rowInfo.get(name);
    const from = startOf(c, k0), to = startOf(c, k1) + binMs();
    const hours = Math.max(1, Math.ceil(st.horizon / 60));
    if (i?.kind === 'apt') {
        const side = name.endsWith(':A') ? 'a' : 'd';
        const r = await fetch(`/api/tfms/demand/${encodeURIComponent(i.apt)}?hours=${hours}&back=0`).then(r => r.json());
        return { from, to, kind: 'apt', flights: (r.flights || []).filter(f => f.dir === side && Date.parse(f.t) >= from && Date.parse(f.t) < to)
            .map(f => ({ cs: f.cs, type: f.type, dep: side === 'd' ? i.apt : f.other, arr: side === 'a' ? i.apt : f.other, in: f.t, out: f.t,
                air: f.cat === 'active' || f.cat === 'done' })) };
    }
    const lvl = st.view === 'summary' ? 'center' : 'sector';
    const comb = lvl === 'sector' && combineOn() ? combineQuery() : '';
    const r = await fetch(`/api/tfms/sector-load/${encodeURIComponent(name)}?level=${lvl}&hours=${hours}${comb}`).then(r => r.json());
    return { from, to, kind: 'sector', load: r,
        flights: (r.flights || []).filter(f => Date.parse(f.in) < to && Date.parse(f.out) > from).sort((a, b) => Date.parse(a.in) - Date.parse(b.in)) };
}
const hhmm = ms => new Date(ms).toISOString().slice(11, 16).replace(':', '');
const pad = (s, n) => String(s ?? '').padEnd(n).slice(0, n), lpad = (s, n) => String(s ?? '').padStart(n).slice(-n);

// ── Alerts Report (key R): the flights of the element in each interval of the selection ──
async function alertsReport(name, k0, k1) {
    const i = rowInfo.get(name); if (!i) return;
    const c = cols();
    const title = `Alerts Report - ${i.label} ${hhmm(startOf(c, k0))}-${hhmm(startOf(c, k1) + binMs())}`;
    const d = TSD.win('rep:' + name + k0 + '-' + k1, title, x => {
        x.el.classList.add('cell-win');
        x.body.innerHTML = '<textarea class="cell-text" readonly>Request sent...</textarea>';
        TSD.foot(x, [['Print', () => printText(title, x.body.querySelector('textarea').value)], ['Close', () => x.close()]]);
    }, { refresh: false });
    try {
        const r = await rowFlights(name, k0, k1);
        const out = [title, ''];
        for (let k = k0; k <= k1; k++) {
            const a = startOf(c, k), b = a + binMs(), cell = i.nums[k];
            const fl = r.flights.filter(f => r.kind === 'apt' ? Date.parse(f.in) >= a && Date.parse(f.in) < b : Date.parse(f.in) < b && Date.parse(f.out) > a);
            const s = cell ? alertState(name, cell.t, cell.p, cell.a, i.lv) : 'g';
            const word = { r: 'RED', y: 'YELLOW', gr: 'RESOLVED (was RED)', gy: 'RESOLVED (was YELLOW)' }[s] || 'NO ALERT';
            out.push(`${hhmm(a)}-${hhmm(b)}  ${word}  ${r.kind === 'apt' ? 'count' : 'peak'} ${cell?.p ?? '-'}  active ${cell?.a ?? '-'}  MAP ${i.lv.on ?? 'none'}`);
            out.push('-'.repeat(64));
            out.push(`${pad('ACID', 9)} ${pad('Type', 5)} ${lpad('Alt', 6)} ${pad('Orig', 5)} ${pad('Dest', 5)} ${pad(r.kind === 'apt' ? 'Time' : 'In', 5)} ${pad(r.kind === 'apt' ? '' : 'Out', 5)} Status`);
            for (const f of fl)
                out.push(`${pad(f.cs, 9)} ${pad(f.type, 5)} ${lpad(f.alt || '', 6)} ${pad(f.dep, 5)} ${pad(f.arr, 5)} ${pad(hhmm(Date.parse(f.in)), 5)} ${pad(r.kind === 'apt' ? '' : hhmm(Date.parse(f.out)), 5)} ${f.air ? 'ACTIVE' : 'PROPOSED'}`);
            out.push(`${fl.length} flights`, '');
        }
        d.body.querySelector('textarea').value = out.join('\n');
    } catch { d.body.querySelector('textarea').value = 'Alerts Report unavailable.'; }
}
function printText(title, text) {
    const pw = window.open('', '_blank');
    if (!pw) return;
    pw.document.title = title;
    const pre = pw.document.createElement('pre'); pre.textContent = text;
    pw.document.body.appendChild(pre);
    pw.focus(); pw.print();
}

// ── Bar Chart (key C): active and proposed flights per interval against MAP On / Off ──
const charts = new Map();   // name -> window, redrawn on every refresh
function barChart(name) {
    const i = rowInfo.get(name); if (!i) return;
    const ttl = `NAS Monitor Bar Chart - ${i.label}`;
    const d = TSD.win('bar:' + name, ttl, x => {
        x.el.classList.add('bar-win');
        x.body.innerHTML = `<div class="mon-menubar"><button type="button" class="bf"><u>F</u>unctions</button><button type="button" class="bc"><u>C</u>ustomize</button></div>
          <div class="bar-opts">Display Range: ${(st.horizon / 60).toFixed(2)} hours (the monitor's)</div>
          <canvas width="620" height="300"></canvas>
          <div class="bar-legend"><span class="lg act"></span>Active <span class="lg pro"></span>Proposed <span class="lg on"></span>MAP On ${i.kind === 'sector' ? '<span class="lg off"></span>MAP Off' : ''}</div>`;
        x.body.querySelector('.bf').onclick = e => { const [px, py] = below(e.currentTarget); popup([['Show Flights', null, { dis: true, title: 'Use Show Examined Flights in the NAS Monitor' }], '-', ['Close', () => x.close()]], px, py, x.el.ownerDocument); };
        x.body.querySelector('.bc').onclick = e => { const [px, py] = below(e.currentTarget); popup([[x.body.querySelector('.bar-opts').hidden ? 'Show Options Panel' : 'Hide Options Panel', () => { const o = x.body.querySelector('.bar-opts'); o.hidden = !o.hidden; }]], px, py, x.el.ownerDocument); };
        x.onClose = () => charts.delete(name);
    }, { refresh: false });
    charts.set(name, d);
    drawChart(name);
}
function drawChart(name) {
    const d = charts.get(name), i = rowInfo.get(name);
    const cv = d?.body.querySelector('canvas');
    if (!cv || !i) return;
    const g = cv.getContext('2d'), W = cv.width, H = cv.height, c = cols();
    const L = 34, R = 8, T = 10, B = 26, pw = W - L - R, ph = H - T - B;
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
    const vals = i.nums.map(n => n ? { a: n.a ?? 0, p: Math.max(0, (n.p ?? 0) - (n.a ?? 0)) } : null);
    const top = Math.max(5, i.lv.on ?? 0, ...vals.map(v => v ? v.a + v.p : 0));
    const ymax = Math.ceil(top * 1.15 / 5) * 5;
    const y = v => T + ph - v / ymax * ph;
    g.strokeStyle = '#000'; g.lineWidth = 1; g.font = '10px Arial'; g.fillStyle = '#000';
    g.beginPath(); g.moveTo(L, T); g.lineTo(L, T + ph); g.lineTo(L + pw, T + ph); g.stroke();
    for (let v = 0; v <= ymax; v += Math.max(1, Math.round(ymax / 5))) { g.fillText(String(v), 4, y(v) + 3); g.beginPath(); g.moveTo(L - 3, y(v)); g.lineTo(L, y(v)); g.stroke(); }
    const n = vals.length, bw = pw / Math.max(1, n);
    vals.forEach((v, k) => {
        const x0 = L + k * bw + bw * 0.15, wd = bw * 0.7;
        if (v) {
            g.fillStyle = '#ff0000'; g.fillRect(x0, y(v.a), wd, y(0) - y(v.a));
            g.fillStyle = '#ffff00'; g.fillRect(x0, y(v.a + v.p), wd, y(v.a) - y(v.a + v.p));
            g.strokeStyle = '#000'; g.strokeRect(x0, y(v.a + v.p), wd, y(0) - y(v.a + v.p));
        }
        g.fillStyle = '#000'; g.fillText(c[k]?.label || '', L + k * bw + bw / 2 - 12, H - 10);
    });
    // MAP On: a thick black line with red dots. MAP Off: a thin red line with green diamonds.
    const line = (val, width, color, mark) => {
        if (val == null) return;
        g.strokeStyle = color; g.lineWidth = width; g.beginPath(); g.moveTo(L, y(val)); g.lineTo(L + pw, y(val)); g.stroke(); g.lineWidth = 1;
        for (let k = 0; k < n; k++) mark(L + k * bw + bw / 2, y(val));
    };
    line(i.lv.on, 3, '#000', (px, py) => { g.fillStyle = '#ff0000'; g.beginPath(); g.arc(px, py, 3, 0, 7); g.fill(); });
    if (i.kind === 'sector') line(i.lv.off, 1, '#ff0000', (px, py) => { g.fillStyle = '#00aa00'; g.beginPath(); g.moveTo(px, py - 4); g.lineTo(px + 4, py); g.lineTo(px, py + 4); g.lineTo(px - 4, py); g.fill(); });
    if (i.lv.on == null) { g.fillStyle = '#000'; g.fillText('No MAP set for this element', L + 8, T + 12); }
}

// ── Time in Sector: each flight's time in the sector, minute by minute, for one interval ──
const tis = new Map();   // name -> { w, start, sort, flights, load }
function timeInSector(name, k) {
    const i = rowInfo.get(name); if (!i) return;
    const start = startOf(cols(), k);
    const t = tis.get(name) || { start, sort: 'entry' };
    t.start = start;
    t.w = TSD.win('tis:' + name, `Time in Sector - ${i.label}`, x => {
        x.el.classList.add('tis-win');
        x.body.innerHTML = `<div class="mon-menubar"><button type="button" class="tf"><u>F</u>unctions</button></div>
          <div class="tis-wrap"><canvas width="640" height="320"></canvas></div>
          <div class="tis-nav"><button type="button" data-m="-15" title="Previous 15-minute interval">&laquo;</button><button type="button" data-m="-1" title="Back one minute">&lsaquo;</button><span class="tis-when"></span><button type="button" data-m="1" title="Forward one minute">&rsaquo;</button><button type="button" data-m="15" title="Next 15-minute interval">&raquo;</button></div>`;
        x.body.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { t.start += +b.dataset.m * 60000; drawTis(name); });
        x.body.querySelector('.tf').onclick = e => {
            const [px, py] = below(e.currentTarget);
            const so = (label, key) => [label, () => { t.sort = key; drawTis(name); }, { check: () => t.sort === key }];
            popup([
                ['Sort', [so('Entry Time', 'entry'), so('Active/Inactive', 'active'), so('ACID', 'acid'), so('Origin', 'orig'), so('Destination', 'dest'),
                    ['Center', null, { dis: true, title: 'The flight list carries no center' }], ['RVSM', null, { dis: true, title: 'No RVSM conformance data' }]]],
                ['Display', [['ACID', () => {}, { check: () => true }], ['Truncated Route', null, { dis: true, title: 'The flight list carries no route' }], ['Full Route', null, { dis: true, title: 'The flight list carries no route' }]]],
                '-',
                ['Close', () => x.close()],
            ], px, py, x.el.ownerDocument);
        };
        x.onClose = () => tis.delete(name);
    }, { refresh: false });
    tis.set(name, t);
    rowFlights(name, k, k).then(r => { t.load = r.load; t.all = r.load?.flights || []; drawTis(name); }).catch(() => {});
    drawTis(name);
}
function drawTis(name) {
    const t = tis.get(name), i = rowInfo.get(name);
    const cv = t?.w?.body.querySelector('canvas');
    if (!cv || !i) return;
    const g = cv.getContext('2d');
    const a = t.start, b = a + 15 * 60000;
    let fl = (t.all || []).filter(f => Date.parse(f.in) < b && Date.parse(f.out) > a);
    const by = { entry: (x, y) => Date.parse(x.in) - Date.parse(y.in), active: (x, y) => (y.air ? 1 : 0) - (x.air ? 1 : 0) || Date.parse(x.in) - Date.parse(y.in),
        acid: (x, y) => String(x.cs).localeCompare(y.cs), orig: (x, y) => String(x.dep).localeCompare(y.dep), dest: (x, y) => String(x.arr).localeCompare(y.arr) }[t.sort];
    fl = fl.sort(by);
    const rowH = 14, L = 80, T = 30, W = cv.width;
    cv.height = Math.max(120, T + fl.length * rowH + 10);
    const pw = W - L - 8, mx = m => L + (m - a) / (b - a) * pw;
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, cv.height);
    g.font = '10px Arial';
    // Per-minute interval colors: red when active flights in the sector that minute exceed MAP
    // On, yellow when all flights do, else green.
    for (let m = 0; m < 15; m++) {
        const t0 = a + m * 60000, t1 = t0 + 60000;
        const inn = (t.all || []).filter(f => Date.parse(f.in) < t1 && Date.parse(f.out) > t0);
        const act = inn.filter(f => f.air).length, on = i.lv.on;
        g.fillStyle = on == null ? '#ccc' : act > on ? '#ff0000' : inn.length > on ? '#ffff00' : '#00aa00';
        g.fillRect(mx(t0), 4, mx(t1) - mx(t0) - 1, 12);
        g.fillStyle = '#000'; if (m % 5 === 0) g.fillText(hhmm(t0), mx(t0), 26);
    }
    fl.forEach((f, k) => {
        const yy = T + k * rowH;
        g.fillStyle = f.air ? '#000' : '#888';   // dark active, light inactive
        g.fillText(f.cs || '', 4, yy + 10);
        const x0 = mx(Math.max(a, Date.parse(f.in))), x1 = mx(Math.min(b, Date.parse(f.out)));
        g.fillStyle = f.air ? '#3060c0' : '#a0b8e0';
        g.fillRect(x0, yy + 2, Math.max(1, x1 - x0), rowH - 4);
    });
    if (!fl.length) { g.fillStyle = '#000'; g.fillText(t.all ? 'No flights in the sector in this interval.' : 'Loading...', L, T + 12); }
    const when = t.w.body.querySelector('.tis-when'); if (when) when.textContent = `${hhmm(a)}-${hhmm(b)}`;
}

// ── Show/Hide Examined Flights (key =): draw the element's flights on the TSD ──
let examined = null;   // { name, k0, k1 } while on
async function toggleExamined() {
    if (examined) { examined = null; TSD.examine?.(null); render(); return; }
    if (!sel || can('examine')) return;
    examined = { name: sel.name, k0: sel.k0, k1: sel.k1 };
    await refreshExamined();
    render();
}
async function refreshExamined() {
    if (!examined || !rowInfo.has(examined.name)) return;
    try {
        const r = await rowFlights(examined.name, examined.k0, examined.k1);
        TSD.examine?.(new Set(r.flights.map(f => f.cs).filter(Boolean)));
    } catch { /* keep the last set */ }
}

// ── Quick keys over the monitor: C bar chart, R alerts report, G turn green, = examined ──
function quickKey(e) {
    if (!w || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target?.closest?.('input, textarea, select')) return;
    const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (k === '=') { toggleExamined(); e.preventDefault(); return; }
    if (!['C', 'R', 'G'].includes(k) || !hov || st.view === 'summary') return;
    if (k === 'G') {
        if (hov.k == null) return;   // G works on a cell, not a label
        const i = rowInfo.get(hov.name), c = i?.nums[hov.k];
        if (!c || (mem.get(hov.name + '|' + c.t) || 'g') === 'g') return;   // only an alerted cell
        pointerSel(); turnGreen(hov.name, hov.k, hov.k);
    } else {
        pointerSel(); render();
        if (k === 'C') { if (!can('chart')) barChart(sel.name); }
        else if (!can('flights')) alertsReport(sel.name, sel.k0, sel.k1);
    }
    e.preventDefault();
}
document.addEventListener('keydown', quickKey);

// A System Summary cell: the center's alerted sectors in that interval.
function summaryCellDialog(ctr, k) {
    const col = cols()[k], x = sumCache?.get(ctr)?.[k];
    if (!col) return;
    const rows = (x?.list || []).sort((a, b) => (b.s === 'r') - (a.s === 'r') || b.p - a.p);
    TSD.win('sum:' + ctr + k, `${ctr} \u2014 ${col.label}`, d => {
        d.el.classList.add('cell-win');
        const pad = (s, n) => String(s ?? '').padEnd(n).slice(0, n), lpad = (s, n) => String(s ?? '').padStart(n).slice(-n);
        const txt = rows.length
            ? [`${pad('Sector', 10)} ${pad('Alert', 7)} ${lpad('Peak', 5)} ${lpad('Air', 5)} ${lpad('MAP', 5)}`, '-'.repeat(36),
               ...rows.map(r => `${pad(r.name, 10)} ${pad(r.s === 'r' ? 'RED' : 'YELLOW', 7)} ${lpad(r.p, 5)} ${lpad(r.pa, 5)} ${lpad(r.on, 5)}`)].join('\n')
            : 'No sector in alert.';
        d.body.innerHTML = '<textarea class="cell-text" readonly></textarea>';
        d.body.querySelector('textarea').value = txt;
    }, { refresh: false });
}

function open(opts = {}) {
    if (opts.view) { st.view = opts.view; save(); }
    w = TSD.win('monitor', 'NAS Monitor', x => {
        w = x;
        if (!opts.fill) x.el.classList.add('mon-win');
        x.onClose = () => { clearInterval(timer); timer = null; w = null; hov = null; if (examined) { examined = null; TSD.examine?.(null); } };
        render();
    }, { fill: !!opts.fill, refresh: false });
    render(); load();
    // vTSD recomputes on every traffic refresh; the TFMS prediction changes on its own clock,
    // so once a minute is plenty. The columns' clock label advances with it.
    clearInterval(timer); timer = setInterval(load, 60000);
}
return { open, levels, alertState, aptLevels, airports: () => st.airports.slice() };
})();
