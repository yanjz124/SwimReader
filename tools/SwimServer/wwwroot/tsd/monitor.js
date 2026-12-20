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
   VATSIM-sized number that would paint every real center red). Right-click a cell for its
   flights, right-click a TRACON label to remove it.

   Combined sectors: typed in the Combine Sectors dialog, as in vTSD, or (where a center has no
   typed rule) taken from the AIXM position data, i.e. what is open right now. A combined row
   "05+" is followed by its other member sectors, grayed. */
'use strict';

window.TsdMonitor = (() => {
const KEY = 'tsdmon.v1';
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
const write = v => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private window */ } };

function initial() {
    const st = { enabled: true, horizon: 60, view: 'summary', artcc: 'ZDC', live: true, rules: {},
        hideBaselines: false, hideTracons: false, thresholds: {}, tracons: [] };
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

let w = null, data = null, plain = null, tracons = null, timer = null, err = '';

// A row's MAP On/Off: its own, else (sector view) its center's default for sectors. Off is never
// above On.
function levels(name, artcc) {
    const own = st.thresholds[name];
    const ctr = artcc ? st.thresholds['*' + artcc] : null;
    const v = own?.on != null ? own : ctr?.on != null ? ctr : null;
    if (!v) return { on: null, off: null };
    return { on: v.on, off: Math.min(v.on, v.off ?? v.on) };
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
    }
    return s;
}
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
    const base = st.view === 'summary' ? `level=center&hours=${hours}` : `level=sector&artcc=${st.artcc}&hours=${hours}`;
    try {
        const reqs = [fetch('/api/tfms/sector-load?' + base).then(r => r.json())];
        if (combineOn()) reqs.push(fetch('/api/tfms/sector-load?' + base + combineQuery()).then(r => r.json()));
        const out = await Promise.all(reqs);
        plain = out[0]; data = out[1] || out[0];
        err = '';
    } catch { err = 'Sector load unavailable'; }
    if (st.tracons.length && !st.hideTracons) {
        try {
            const f = st.tracons.map(t => `${t.id}:${Math.min(999, Math.round(t.ceil / 100))}`).join(',');
            tracons = await fetch('/api/tfms/tracon-load?f=' + encodeURIComponent(f)).then(r => r.json());
        } catch { tracons = null; }
    }
    render();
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
    const tds = nums.map((c, k) => {
        if (!st.enabled || c == null) return '<td class="off"></td>';
        if (opts.child) return `<td>${c.p}</td>`;
        return `<td class="${alertState(name, c.t, c.p, c.a, lv)}" data-cell="${E(name)}" data-k="${k}">${c.p}</td>`;
    }).join('');
    const tip = opts.child ? '' : (opts.tip || 'Double-click to set MAP On/Off');
    return `<tr class="${trCls}"><td class="lbl" ${opts.child ? '' : `data-row="${E(name)}" data-label="${E(label)}"`} ${opts.tracon ? `data-tracon="${E(opts.tracon)}"` : ''} title="${E(tip)}">${E(label)}</td>${tds}</tr>`;
}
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
        const byName = new Map((data?.rows || []).map(r => [r.name, r]));
        const names = [...new Set([...ARTCCS, ...byName.keys()].filter(n => US.has(n)))];
        for (const n of names.sort()) rows += cellRow('', n, n, pick(byName.get(n)), levels(n));
    } else if (data) {
        const art = st.artcc;
        const byName = new Map((plain?.rows || []).map(r => [r.name, r]));
        // Numbered ERAM sectors in order, then terminal and other named ones.
        const ord = s => { const t = shortName(s, art); return /^\d+$/.test(t) ? +t : 1000 + t.charCodeAt(0); };
        const all = [...(data.rows || [])].sort((a, b) => ord(a.name) - ord(b.name) || a.name.localeCompare(b.name));
        for (const r of all) {
            const kids = r.combined ? (r.members || []).filter(m => m !== r.name) : [];
            if (kids.length) {
                rows += cellRow('comb', shortName(r.name, art) + '+', r.name, pick(r), levels(r.name, art));
                if (!st.hideBaselines)
                    for (const m of kids.sort((a, b) => ord(a) - ord(b)))
                        rows += cellRow('child', `(${shortName(m, art)})`, m, pick(byName.get(m)), {}, { child: true });
            } else rows += cellRow('', shortName(r.name, art), r.name, pick(r), levels(r.name, art));
        }
    }
    if (!st.hideTracons) {
        for (const t of st.tracons) {
            // Live STARS counts: there is no TRACON prediction, so only the first column fills.
            const r = tracons?.rows?.find(x => x.fac === t.id);
            // A live count is all active flights.
            const nums = c.map((_, k) => k === 0 && r && r.live ? { p: r.n, a: r.n, t: 0 } : null);
            rows += cellRow('tracon', t.id, 'TRACON:' + t.id, nums, levels('TRACON:' + t.id),
                { tracon: t.id, tip: `${t.id} at or below ${t.ceil} ft (live STARS count). Double-click for alert levels, right-click to remove.` });
        }
    }
    return rows;
}
function render() {
    if (!w) return;
    const E = TSD.esc;
    const c = cols();
    const sector = st.view === 'sector';
    const head = `<tr><th>${sector ? 'Sector' : 'Center'}</th>${c.map(x => `<th>${x.label}</th>`).join('')}</tr>`;
    const aixm = sector && st.live && !hasRules(st.artcc) && data?.aixm ? (data.aixm.find(a => a.artcc === st.artcc)?.updatedAt || null) : null;
    const msg = st.enabled && !data ? (err || 'Loading...') : '';
    w.body.innerHTML = `
      <div class="mon-bar">
        <span class="split"><button type="button" id="mEn">${st.enabled ? 'Disable' : 'Enable'}</button><button type="button" id="mEnDrop" class="drop" title="More" aria-label="More">&#9662;</button></span>
        <label>Horizon: <input type="range" id="mHz" min="60" max="480" step="15" value="${st.horizon}"></label><span id="mHzV" class="hzv">${st.horizon} min</span>
        <span class="mon-warn" id="mWarn" ${st.horizon > 180 ? '' : 'hidden'}>&gt;3hr: high resource usage</span>
      </div>
      <div class="mon-bar">
        <span>View:</span>
        <label><input type="radio" name="mView" value="summary" ${sector ? '' : 'checked'}> Summary</label>
        <label><input type="radio" name="mView" value="sector" ${sector ? 'checked' : ''}> Sector</label>
        <select id="mArt" ${sector ? '' : 'hidden'}>${ARTCCS.map(a => `<option ${a === st.artcc ? 'selected' : ''}>${a}</option>`).join('')}</select>
      </div>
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
      <div class="mon-wrap"><table class="mon">${head}${tableRows(c)}</table>
        ${msg ? `<div class="mon-msg">${E(msg)}</div>` : ''}</div>
      ${aixm ? `<div class="mon-src">Combined from the position data, ${E(aixm.slice(11, 16))}Z</div>` : ''}`;
    wire();
    TSD.fit(w);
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
    b.querySelectorAll('[data-row]').forEach(td => td.ondblclick = () => thresholdDialog(td.dataset.row, td.dataset.label));
    b.querySelectorAll('[data-tracon]').forEach(td => td.oncontextmenu = e => {
        e.preventDefault();
        st.tracons = st.tracons.filter(t => t.id !== td.dataset.tracon); save(); render();
    });
    b.querySelectorAll('[data-cell]').forEach(td => td.oncontextmenu = e => {
        e.preventDefault();
        cellDialog(td.dataset.cell, +td.dataset.k);
    });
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
        const art = st.view === 'sector' && !name.startsWith('TRACON:') ? st.artcc : null;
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

async function cellDialog(name, k) {
    if (name.startsWith('TRACON:') || !data) return;
    const col = cols()[k]; if (!col) return;
    const bin = (data.bin || 15) * 60000, from = Date.parse(data.from) + col.i * bin, to = from + bin;
    const lvl = st.view === 'summary' ? 'center' : 'sector';
    const label = shortName(name, st.view === 'sector' ? st.artcc : null);
    const d = TSD.win('cell:' + name + k, `${name} \u2014 ${col.label}`, x => {
        x.el.classList.add('cell-win');
        x.body.innerHTML = '<textarea class="cell-text" readonly>Loading...</textarea>';
    }, { refresh: false });
    try {
        const hours = Math.max(1, Math.ceil(st.horizon / 60));
        const comb = lvl === 'sector' && combineOn() ? combineQuery() : '';
        const r = await fetch(`/api/tfms/sector-load/${encodeURIComponent(name)}?level=${lvl}&hours=${hours}${comb}`).then(r => r.json());
        const fl = (r.flights || []).filter(f => Date.parse(f.in) < to && Date.parse(f.out) > from)
            .sort((a, b) => Date.parse(a.in) - Date.parse(b.in));
        const t = s => s ? s.slice(11, 16).replace(':', '') : '';
        const pad = (s, n) => String(s ?? '').padEnd(n).slice(0, n), lpad = (s, n) => String(s ?? '').padStart(n).slice(-n);
        const line = '-'.repeat(60);
        const txt = [`${label} at ${col.label}`, line,
            `${pad('Callsign', 10)} ${pad('Type', 5)} ${lpad('Alt', 6)} ${pad('Dep', 5)} ${pad('Arr', 5)} ${pad('In', 5)} ${pad('Out', 5)}`, line,
            ...fl.map(f => `${pad(f.cs, 10)} ${pad(f.type, 5)} ${lpad(f.alt || '', 6)} ${pad(f.dep, 5)} ${pad(f.arr, 5)} ${pad(t(f.in), 5)} ${pad(t(f.out), 5)}${f.air ? '' : ' not airborne'}`),
            '', `${fl.length} flights`].join('\n');
        d.body.querySelector('textarea').value = txt;
    } catch { d.body.querySelector('textarea').value = 'Flight list unavailable.'; }
}

function open(opts = {}) {
    if (opts.view) { st.view = opts.view; save(); }
    w = TSD.win('monitor', 'NAS Monitor', x => {
        w = x;
        if (!opts.fill) x.el.classList.add('mon-win');
        x.onClose = () => { clearInterval(timer); timer = null; w = null; };
        render();
    }, { fill: !!opts.fill, refresh: false });
    render(); load();
    // vTSD recomputes on every traffic refresh; the TFMS prediction changes on its own clock,
    // so once a minute is plenty. The columns' clock label advances with it.
    clearInterval(timer); timer = setInterval(load, 60000);
}
return { open, levels, alertState };
})();
