/* NAS Monitor: the TSD's sector load matrix, as a TSD dialog window (Alerts > Show NAS Monitor),
   and as the whole of /tfm/sectors.

   Rows are ARTCCs (Summary) or one ARTCC's sectors (Sector); columns are quarter hours from now;
   each cell is TFMS's predicted count of flights in that sector during the quarter hour, shaded
   green, yellow or red against the row's alert levels. Alert levels (MAP values) are not in the
   SWIM feed, so they are the user's: double-click a row label to set them. A row with none set is
   shaded green whatever its count, rather than guessing.

   Combined sectors come from the AIXM position data (which position is working which sectors
   right now), not typed in: a combined row "05+" is followed by its member sectors, grayed. */
'use strict';

window.TsdMonitor = (() => {
const KEY = 'tsdmon.v1';
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
const write = v => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private window */ } };

function initial() {
    const st = { enabled: true, horizon: 120, view: 'summary', artcc: 'ZDC', combine: true,
        hideBaselines: false, hideTracons: false, thresholds: {}, tracons: [] };
    // Carry over what the previous sector-load page stored, so nobody re-types their levels.
    try {
        const old = JSON.parse(localStorage.getItem('tfm.sectorAlert.v1') || 'null');
        if (old?.sector) for (const [n, v] of Object.entries(old.sector)) st.thresholds[n] = { y: v.y ?? null, r: v.r ?? null };
        if (old?.artcc) for (const [n, v] of Object.entries(old.artcc)) st.thresholds['*' + n] = { y: v.y ?? null, r: v.r ?? null };
        const tr = JSON.parse(localStorage.getItem('tfm.tracons.v1') || 'null');
        if (Array.isArray(tr)) st.tracons = tr.map(t => ({ id: t.fac || t.id, ceil: (t.ceil ?? 170) * 100 })).filter(t => t.id);
    } catch { /* ignore */ }
    return st;
}
const st = Object.assign(initial(), read() || {});
const save = () => write(st);
const ARTCCS = ['ZAB', 'ZAU', 'ZBW', 'ZDC', 'ZDV', 'ZFW', 'ZHU', 'ZID', 'ZJX', 'ZKC', 'ZLA', 'ZLC', 'ZMA', 'ZME', 'ZMP', 'ZNY', 'ZOA', 'ZOB', 'ZSE', 'ZTL', 'ZAN', 'ZHN'];

let w = null, data = null, plain = null, tracons = null, timer = null, err = '';

// A row's levels: its own, else (sector view) its center's default for sectors.
function levels(name, artcc) {
    const own = st.thresholds[name] || {};
    const ctr = artcc ? (st.thresholds['*' + artcc] || {}) : {};
    return { y: own.y ?? ctr.y ?? null, r: own.r ?? ctr.r ?? null };
}
function cls(n, lv) {
    if (!st.enabled) return 'off';
    if (lv.r != null && n >= lv.r) return 'r';
    if (lv.y != null && n >= lv.y) return 'y';
    return 'g';
}
const shortName = (name, artcc) => artcc && name.toUpperCase().startsWith(artcc) && name.length > artcc.length ? name.slice(artcc.length) : name;

async function load() {
    if (!st.enabled) { render(); return; }
    const hours = Math.max(1, Math.ceil(st.horizon / 60));
    const base = st.view === 'summary' ? `level=center&hours=${hours}` : `level=sector&artcc=${st.artcc}&hours=${hours}`;
    try {
        const reqs = [fetch('/api/tfms/sector-load?' + base).then(r => r.json())];
        if (st.view === 'sector' && st.combine) reqs.push(fetch('/api/tfms/sector-load?' + base + '&combine=true').then(r => r.json()));
        const out = await Promise.all(reqs);
        plain = out[0]; data = out[1] || out[0];
        err = '';
    } catch (e) { err = 'Sector load unavailable'; }
    if (st.tracons.length && !st.hideTracons) {
        try {
            const f = st.tracons.map(t => `${t.id}:${Math.round(t.ceil / 100)}`).join(',');
            tracons = await fetch('/api/tfms/tracon-load?f=' + encodeURIComponent(f)).then(r => r.json());
        } catch { tracons = null; }
    }
    render();
}

function cols() {
    if (!data) return [];
    const from = Date.parse(data.from), n = Math.min(data.bins, Math.ceil(st.horizon / (data.bin || 15)));
    return Array.from({ length: n }, (_, i) => new Date(from + i * (data.bin || 15) * 60000).toISOString().slice(11, 16).replace(':', ''));
}
function cellRow(trCls, label, artcc, name, nums, lv, opts = {}) {
    const E = TSD.esc;
    const tds = nums.map((n, i) => {
        if (opts.child) return `<td>${n ?? ''}</td>`;
        if (n == null) return '<td class="off"></td>';
        return `<td class="${cls(n, lv)}" data-cell="${E(name)}" data-i="${i}" title="${E(name)} ${n}${lv.y != null || lv.r != null ? ` (yellow ${lv.y ?? '-'} / red ${lv.r ?? '-'})` : ''}">${st.enabled ? n : ''}</td>`;
    }).join('');
    return `<tr class="${trCls}"><td class="lbl" data-row="${E(name)}" data-artcc="${E(artcc || '')}" title="Double-click to set alert levels">${E(label)}</td>${tds}</tr>`;
}
function render() {
    if (!w) return;
    const E = TSD.esc;
    const c = cols();
    const bar = `
      <div class="mon-bar">
        <button type="button" id="mEn" class="${st.enabled ? '' : 'on'}">${st.enabled ? 'Disable' : 'Enable'}</button>
        <label>Horizon: <input type="range" id="mHz" min="30" max="360" step="15" value="${st.horizon}"> <span id="mHzV">${st.horizon} min</span></label>
        ${st.horizon > 180 ? '<span class="note">Horizons past 3 h mostly show flights that have not filed yet.</span>' : ''}
      </div>
      <div class="mon-bar">
        <span>View:</span>
        <label><input type="radio" name="mView" value="summary" ${st.view === 'summary' ? 'checked' : ''}> Summary</label>
        <label><input type="radio" name="mView" value="sector" ${st.view === 'sector' ? 'checked' : ''}> Sector</label>
        ${st.view === 'sector' ? `<select id="mArt">${ARTCCS.map(a => `<option ${a === st.artcc ? 'selected' : ''}>${a}</option>`).join('')}</select>
          <button type="button" id="mComb" class="${st.combine ? 'on' : ''}">Combine Sectors</button>
          <button type="button" id="mBase">${st.hideBaselines ? 'Show All Baselines' : 'Hide All Baselines'}</button>` : ''}
        <button type="button" id="mTr">${st.hideTracons ? 'Show All TRACONs' : 'Hide All TRACONs'}</button>
      </div>`;

    let rows = '';
    if (data && st.enabled) {
        const nb = c.length;
        // Summary: the US centers, including the oceanic ones (ZAK, ZWY) and San Juan (ZSU),
        // not the foreign FIRs TFMS also predicts.
        const US = new Set([...ARTCCS, 'ZAK', 'ZWY', 'ZSU', 'ZUA']);
        const all = (data.rows || []).filter(r => st.view === 'sector' || US.has(r.name));
        if (st.view === 'summary') {
            all.sort((a, b) => a.name.localeCompare(b.name));
            for (const r of all) rows += cellRow('sum', r.name, null, r.name, r.n.slice(0, nb), levels(r.name));
        } else {
            const byName = new Map((plain?.rows || []).map(r => [r.name, r]));
            const art = st.artcc;
            // Numbered ERAM sectors in order, then terminal and other named ones.
            const num = s => { const t = shortName(s, art); return /^\d+$/.test(t) ? +t : 1000 + t.charCodeAt(0); };
            all.sort((a, b) => num(a.name) - num(b.name) || a.name.localeCompare(b.name));
            for (const r of all) {
                const members = r.combined ? (r.members || []).filter(m => m !== r.name) : [];
                const label = shortName(r.name, art) + (members.length ? '+' : '');
                rows += cellRow(members.length ? 'comb' : '', label, art, r.name, r.n.slice(0, nb), levels(r.name, art));
                if (members.length && !st.hideBaselines) {
                    for (const m of [r.name, ...members].sort((a, b) => num(a) - num(b))) {
                        const p = byName.get(m);
                        rows += cellRow('child', `(${shortName(m, art)})`, art, m, p ? p.n.slice(0, nb) : Array(nb).fill(''), {}, { child: true });
                    }
                }
            }
        }
        if (!st.hideTracons) {
            for (const t of st.tracons) {
                const r = tracons?.rows?.find(x => x.fac === t.id);
                const nums = Array(nb).fill(null);
                if (r && r.live) nums[0] = r.n;
                rows += cellRow('tracon', `${t.id} ${Math.round(t.ceil / 100)}`, null, 'TRACON:' + t.id, nums, levels('TRACON:' + t.id));
            }
        }
    }
    const head = `<tr><th>${st.view === 'summary' ? 'Center' : 'Sector'}</th>${c.map(x => `<th>${x}</th>`).join('')}</tr>`;
    const aixm = st.view === 'sector' && st.combine && data?.aixm
        ? (data.aixm.find(a => a.artcc === st.artcc)?.updatedAt || null) : null;
    w.body.innerHTML = bar + `
      <div class="mon-wrap"><table class="mon">${head}${rows || ''}</table>
        ${!st.enabled ? '<div class="note" style="padding:6px">Monitor disabled.</div>' : !data ? `<div class="note" style="padding:6px">${E(err || 'Loading...')}</div>` : ''}</div>
      <div class="mon-bar" style="margin-top:6px">
        <span>TRACON:</span><input type="text" class="id" id="mTrId" placeholder="PCT">
        <span>Ceiling:</span><input type="number" id="mTrCeil" value="17000" min="1000" max="60000" step="500"><span>ft</span>
        <button type="button" id="mTrAdd">Add</button>
        ${st.tracons.length ? `<select id="mTrRm"><option value="">Remove...</option>${st.tracons.map(t => `<option>${E(t.id)}</option>`).join('')}</select>` : ''}
      </div>
      <div class="note">Counts are TFMS predictions, flights in the sector at any time during the quarter hour.
        ${st.view === 'sector' && st.combine ? `Combined rows follow the AIXM position data${aixm ? ', updated ' + E(aixm.slice(11, 16)) + 'Z' : ' (none published for ' + st.artcc + ')'}.` : ''}
        TRACON rows are live STARS counts at or below the ceiling, in the first column only.
        Double-click a row label to set its yellow and red levels; click a cell to list its flights.</div>`;
    wire();
    TSD.fit(w);
}
function wire() {
    const b = w.body, q = s => b.querySelector(s);
    q('#mEn').onclick = () => { st.enabled = !st.enabled; save(); load(); };
    q('#mHz').oninput = e => { q('#mHzV').textContent = e.target.value + ' min'; };
    q('#mHz').onchange = e => { st.horizon = +e.target.value; save(); load(); };
    b.querySelectorAll('[name=mView]').forEach(r => r.onchange = () => { st.view = r.value; data = null; save(); render(); load(); });
    q('#mArt') && (q('#mArt').onchange = e => { st.artcc = e.target.value; data = null; save(); render(); load(); });
    q('#mComb') && (q('#mComb').onclick = () => { st.combine = !st.combine; save(); load(); });
    q('#mBase') && (q('#mBase').onclick = () => { st.hideBaselines = !st.hideBaselines; save(); render(); });
    q('#mTr').onclick = () => { st.hideTracons = !st.hideTracons; save(); load(); };
    q('#mTrAdd').onclick = () => {
        const id = q('#mTrId').value.trim().toUpperCase(); const ceil = +q('#mTrCeil').value || 17000;
        if (!/^[A-Z0-9]{2,4}$/.test(id)) return;
        st.tracons = st.tracons.filter(t => t.id !== id).concat({ id, ceil }); save(); load();
    };
    q('#mTrRm') && (q('#mTrRm').onchange = e => { st.tracons = st.tracons.filter(t => t.id !== e.target.value); save(); load(); });
    b.querySelectorAll('[data-row]').forEach(td => td.ondblclick = () => thresholdDialog(td.dataset.row, td.textContent));
    b.querySelectorAll('[data-cell]').forEach(td => td.onclick = () => cellDialog(td.dataset.cell, +td.dataset.i));
}
function thresholdDialog(name, label) {
    TSD.win('thr:' + name, 'Alert Levels: ' + label, d => {
        const cur = st.thresholds[name] || {};
        const art = st.view === 'sector' ? st.artcc : null;
        const ctr = art ? (st.thresholds['*' + art] || {}) : null;
        d.body.innerHTML = `
          <div class="row"><span class="lbl">Yellow at:</span><input type="number" id="tY" min="1" value="${cur.y ?? ''}"></div>
          <div class="row"><span class="lbl">Red at:</span><input type="number" id="tR" min="1" value="${cur.r ?? ''}"></div>
          ${art ? `<fieldset><legend>Default for every ${art} sector</legend>
            <div class="row"><span class="lbl">Yellow at:</span><input type="number" id="cY" min="1" value="${ctr.y ?? ''}"></div>
            <div class="row"><span class="lbl">Red at:</span><input type="number" id="cR" min="1" value="${ctr.r ?? ''}"></div></fieldset>` : ''}
          <div class="note">Leave blank for none. A sector without its own level uses its center's default.</div>`;
        const v = id => { const x = d.body.querySelector(id); const n = x ? parseInt(x.value, 10) : NaN; return n > 0 ? n : null; };
        TSD.okApplyCancel(d, () => {
            const y = v('#tY'), r = v('#tR');
            if (y == null && r == null) delete st.thresholds[name]; else st.thresholds[name] = { y, r };
            if (art) {
                const cy = v('#cY'), cr = v('#cR');
                if (cy == null && cr == null) delete st.thresholds['*' + art]; else st.thresholds['*' + art] = { y: cy, r: cr };
            }
            save(); render();
        });
    });
}
async function cellDialog(name, i) {
    if (name.startsWith('TRACON:') || !data) return;
    const from = Date.parse(data.from) + i * (data.bin || 15) * 60000, to = from + (data.bin || 15) * 60000;
    const lvl = st.view === 'summary' ? 'center' : 'sector';
    const label = `${name} ${new Date(from).toISOString().slice(11, 16)}Z`;
    const d = TSD.win('cell:' + name + i, 'Flights: ' + label, x => { x.body.innerHTML = 'Loading...'; TSD.foot(x, [['Close', () => x.close()]]); }, { refresh: false });
    try {
        const hours = Math.max(1, Math.ceil(st.horizon / 60));
        const comb = lvl === 'sector' && st.combine ? '&combine=true' : '';
        const r = await fetch(`/api/tfms/sector-load/${encodeURIComponent(name)}?level=${lvl}&hours=${hours}${comb}`).then(r => r.json());
        const fl = (r.flights || []).filter(f => Date.parse(f.in) < to && Date.parse(f.out) > from)
            .sort((a, b) => Date.parse(a.in) - Date.parse(b.in));
        const t = s => s ? s.slice(11, 16).replace(':', '') : '';
        const E = TSD.esc;
        d.body.innerHTML = `<table class="grid"><tr><th>Callsign</th><th>Type</th><th>Dep</th><th>Arr</th><th>Alt</th><th>In</th><th>Out</th><th></th></tr>
          ${fl.map(f => `<tr><td class="l">${E(f.cs)}</td><td>${E(f.type || '')}</td><td>${E(f.dep || '')}</td><td>${E(f.arr || '')}</td>
            <td>${f.alt ? Math.round(f.alt / 100) : ''}</td><td>${t(f.in)}</td><td>${t(f.out)}</td><td>${f.air ? '' : 'not airborne'}</td></tr>`).join('')}</table>
          <div class="note">${fl.length} flights.</div>`;
    } catch { d.body.textContent = 'Flight list unavailable.'; }
}

function open(opts = {}) {
    if (opts.view) { st.view = opts.view; save(); }
    w = TSD.win('monitor', 'NAS Monitor', x => {
        w = x;
        x.onClose = () => { clearInterval(timer); timer = null; w = null; };
        render();
    }, { fill: !!opts.fill, refresh: false });
    render(); load();
    clearInterval(timer); timer = setInterval(load, 60000);
}
return { open };
})();
