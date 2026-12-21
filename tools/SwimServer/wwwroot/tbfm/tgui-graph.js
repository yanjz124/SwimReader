// ─────────────────────────────────────────────────────────────────────────────
// TGUI load graphs: the Graphs window (F2), Graph Setup (Shift+F2) and Plot Controls.
//
// After TI 6480.10G 2.3.24-2.3.26 (Graph Controls, Graph Setup, Graphs and "Understanding
// Loadgraph Values"), 2.3.38-2.3.39 (Plot, Plot Controls) and Figures A-4/A-5, plus the TMA
// brochure's load graph (blue expected, yellow scheduled, red acceptance rate). Behavior only;
// nothing is copied. Counting rules are TguiModel.loadSeries.
//
// Ours or approximate, all in docs/fidelity/tbfm.md: up to four graphs (the TGUI allows nine),
// the graph label opens Graph Setup on that graph rather than a separate Graph Controls dialog,
// reference points are this airport's runways (THD) and the terminal link's meter fix, outer arc
// and outer-outer arc (MP / OP / OOP), and the past side counts only flights TBFM still
// schedules (landed flights leave the feed), so it undercounts.
// ─────────────────────────────────────────────────────────────────────────────
(() => {
'use strict';
const H = window.TguiHost, M = window.TguiModel;
const $ = id => document.getElementById(id);
const esc = H.esc;
const MIN = 60000;
const KEY = 'tgui.graph.v1';
const COLORS = { Green: '#00ff00', Yellow: '#ffff00', Blue: '#4a8cff', Red: '#ff3030', Cyan: '#00ffff',
    Magenta: '#ff00ff', White: '#ffffff', Orange: '#ffa500' };
const CATS = [['small', 'Small'], ['large', 'Large'], ['heavy', 'Heavy'], ['b757', '757'], ['super', 'Super']];
const ENGS = [['jet', 'Jet'], ['tp', 'Turboprop'], ['prop', 'Prop']];
const REFS = [['THD', 'THD'], ['MP', 'MP'], ['OP', 'OP'], ['OOP', 'OOP']];

const newPlot = (i, info) => ({
    on: i < 2, info: info || (i === 1 ? 'sta' : 'eta'),
    cats: { small: true, large: true, heavy: true, b757: true, super: true },
    eng: { jet: true, tp: true, prop: true }, traffic: { active: true, proposed: true },
    numbers: false, color: i === 1 ? 'Yellow' : i === 0 ? 'Green' : ['Cyan', 'Magenta'][i - 2], points: null, legend: '',
});
const newGraph = () => ({
    type: 'line', ref: 'THD', win: 10, start: 'fixed', minus: 30, plus: 60, ymax: 30,
    limit: 'aar', limitVal: 10, plots: [0, 1, 2, 3].map(i => newPlot(i)),
});
let cfg = { n: 1, graphs: [newGraph(), newGraph(), newGraph(), newGraph()] };
try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s && Array.isArray(s.graphs)) cfg = s;
} catch (e) { /* first run */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { /* private window */ } };
let gSel = 0, pSel = 0, pGraph = 0;

// ── data: one crossing time per flight at a reference point ─────────────────
const engOf = f => {
    const e = String(f.eng || '').toUpperCase();
    return e === 'PISTON' ? 'prop' : e.startsWith('TURBO') ? 'tp' : 'jet';
};
// The size class, with Super told apart where the type says so (the timeline draws it as heavy).
const catOf = f => /^(A388|A38|B748|AN22|A124|A225)/.test(M.acType(f.type)) ? 'super' : M.sizeClass(f.type, f.eng);

function crossings(ref) {
    const out = [];
    const b = H.board();
    for (const f of (b && b.flights) || []) {
        if (ref === 'THD') {
            if (f.staRwy || f.etaRwy) out.push({ f, key: f.rwy || '?', sta: H.ms(f.staRwy), eta: H.ms(f.etaRwy) });
            continue;
        }
        const l = H.terminalLink(f);
        if (!l) continue;
        if (ref === 'MP') out.push({ f, key: l.meterFix || l.point || '?', sta: H.ms(l.sta), eta: H.ms(l.eta) });
        else {
            const a = (l.arcs || {})[ref === 'OP' ? 'oma' : 'ooa'];
            if (a && a.name) out.push({ f, key: a.name, sta: H.ms(a.sta), eta: H.ms(a.eta) });
        }
    }
    return out;
}
const pointsOf = ref => [...new Set(crossings(ref).map(c => c.key))].sort();

function plotTimes(g, p) {
    return crossings(g.ref).filter(c =>
        p.cats[catOf(c.f)] !== false && p.eng[engOf(c.f)] !== false &&
        (H.isTracked(c.f) ? p.traffic.active : p.traffic.proposed) &&
        (!p.points || p.points.includes(c.key)))
        .map(c => p.info === 'sta' ? c.sta : c.eta);
}

// The acceptance rate in force for this airport, per hour, when TBFM publishes a restricted one.
function aarPerHour() {
    const b = H.board();
    const r = ((b && b.rates) || []).find(x => x.kind === 'aar' && x.restricted && x.rate > 0);
    return r ? r.rate : null;
}
function limitOf(g) {
    if (g.limit === 'user') return +g.limitVal || 0;
    if (g.limit === 'aar') { const a = aarPerHour(); return a == null ? null : a * g.win / 60; }
    return null;
}

// ── drawing ─────────────────────────────────────────────────────────────────
function legendText(g, p) {
    if (p.legend) return p.legend;
    const apt = (H.board() && H.board().airport) || '';
    return `${apt} ${p.info === 'sta' ? 'Scheduled' : 'Expected'}`.trim();
}

function drawGraph(cv, g, gi) {
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, Ht = cv.clientHeight;
    cv.width = W * dpr; cv.height = Ht * dpr;
    const c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#000'; c.fillRect(0, 0, W, Ht);
    const L = 30, R = 8, T = 22, B = 18, w = W - L - R, h = Ht - T - B;
    const now = H.now(), t0 = now - g.minus * MIN, t1 = now + g.plus * MIN;
    const ymax = Math.max(1, +g.ymax || 1);
    const X = t => L + (t - t0) / (t1 - t0) * w, Y = n => T + h - Math.min(n, ymax) / ymax * h;
    c.font = '10px monospace'; c.textBaseline = 'middle';
    // Y axis, labels every step that keeps them apart.
    const green = '#00ff00';
    c.strokeStyle = green; c.fillStyle = green; c.lineWidth = 1;
    c.beginPath(); c.moveTo(L + 0.5, T); c.lineTo(L + 0.5, T + h); c.lineTo(L + w, T + h + 0.5); c.stroke();
    const ystep = [1, 2, 5, 10, 20, 25, 50, 100].find(s => ymax / s <= 6) || 100;
    c.textAlign = 'right';
    for (let n = 0; n <= ymax; n += ystep) {
        c.fillText(String(n), L - 6, Y(n));
        c.beginPath(); c.moveTo(L - 3, Math.round(Y(n)) + 0.5); c.lineTo(L, Math.round(Y(n)) + 0.5); c.stroke();
    }
    // X axis: minutes after the hour every 5, the reference point's name at the current time.
    c.textAlign = 'center'; c.textBaseline = 'top';
    for (let t = Math.ceil(t0 / MIN) * MIN; t <= t1; t += MIN) {
        const mm = new Date(t).getUTCMinutes(), x = Math.round(X(t)) + 0.5;
        c.beginPath(); c.moveTo(x, T + h); c.lineTo(x, T + h + (mm % 5 ? 2 : 4)); c.stroke();
        if (mm % 5 === 0 && Math.abs(x - X(now)) > 20) c.fillText(String(mm).padStart(2, '0'), x, T + h + 5);
    }
    c.fillText(g.ref, X(now), T + h + 5);
    c.save(); c.setLineDash([2, 3]); c.strokeStyle = '#2f7f2f';
    c.beginPath(); c.moveTo(Math.round(X(now)) + 0.5, T); c.lineTo(Math.round(X(now)) + 0.5, T + h); c.stroke(); c.restore();
    // Load limit line.
    const lim = limitOf(g);
    if (lim != null && lim > 0) {
        c.strokeStyle = COLORS.Red; c.lineWidth = 1.5;
        c.beginPath(); c.moveTo(L, Math.round(Y(lim)) + 0.5); c.lineTo(L + w, Math.round(Y(lim)) + 0.5); c.stroke();
    }
    // Plots.
    const on = g.plots.filter(p => p.on);
    c.save(); c.beginPath(); c.rect(L, T - 2, w, h + 2); c.clip();
    on.forEach((p, k) => {
        const col = COLORS[p.color] || '#0f0';
        const series = M.loadSeries(plotTimes(g, p), { type: g.type, start: g.type === 'line' ? 'sliding' : g.start, win: g.win, now, t0, t1 });
        c.strokeStyle = col; c.fillStyle = col; c.lineWidth = 1.5; c.textAlign = 'center'; c.textBaseline = 'bottom';
        if (g.type === 'line') {
            c.beginPath();
            series.forEach((s, i) => { const x = X(s.t), y = Y(s.n); if (i) c.lineTo(x, y); else c.moveTo(x, y); });
            c.stroke();
            if (p.numbers) series.forEach(s => { if (new Date(s.t).getUTCMinutes() % 5 === 0) c.fillText(String(s.n), X(s.t), Y(s.n) - 1); });
        } else {
            // Side-by-side bars when several plots share a block.
            series.forEach(s => {
                const xa = X(s.a), xb = X(s.b), bw = (xb - xa) / on.length;
                const x = xa + k * bw + 1, y = Y(s.n);
                c.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.max(1, bw - 2), T + h - Math.round(y));
                if (p.numbers && s.n) c.fillText(String(s.n), x + bw / 2 - 1, y - 1);
            });
        }
    });
    c.restore();
    // Reader lines (2.3.26): vertical while the middle button is held, horizontal while the
    // right one is, both with both.
    const rd = reader.get(gi);
    if (rd && (rd.v || rd.h)) {
        c.strokeStyle = '#ffffff'; c.lineWidth = 1;
        if (rd.v && rd.x >= L && rd.x <= L + w) { const x = Math.round(rd.x) + 0.5; c.beginPath(); c.moveTo(x, T); c.lineTo(x, T + h); c.stroke(); }
        if (rd.h && rd.y >= T && rd.y <= T + h) { const y = Math.round(rd.y) + 0.5; c.beginPath(); c.moveTo(L, y); c.lineTo(L + w, y); c.stroke(); }
    }
    // Legend: one plot-line sample per plot, top left; the graph label, top right.
    return on.map(p => ({ p, i: g.plots.indexOf(p), gi }));
}

function render() {
    const win = $('w-graph');
    if (!win || win.hidden) return;
    const body = $('lg-body');
    const n = Math.max(1, Math.min(4, cfg.n));
    if (body.childElementCount !== n || body.dataset.sig !== JSON.stringify(cfg)) {
        body.dataset.sig = JSON.stringify(cfg);
        body.innerHTML = cfg.graphs.slice(0, n).map((g, gi) => `<div class="lg-g">
            <div class="lg-head"><span class="lg-leg" data-g="${gi}"></span>
              <button type="button" class="lg-lbl" data-g="${gi}" title="Graph Setup for this graph">${gi + 1}</button></div>
            <canvas class="lg-cv" data-g="${gi}"></canvas></div>`).join('');
    }
    body.classList.toggle('two', n > 1);
    body.querySelectorAll('canvas').forEach(cv => {
        const gi = +cv.dataset.g, g = cfg.graphs[gi];
        const legs = drawGraph(cv, g, gi);
        body.querySelector(`.lg-leg[data-g="${gi}"]`).innerHTML = legs.map(l =>
            `<button type="button" class="lg-sample" data-g="${gi}" data-p="${l.i}" title="Plot Controls">` +
            `<i style="background:${COLORS[l.p.color] || '#0f0'}"></i>${esc(legendText(g, l.p))}</button>`).join('');
    });
    const aar = aarPerHour();
    $('lg-note').textContent = 'Past side: only flights TBFM still schedules.' + (aar ? ` AAR ${aar}/hr.` : '');
}

// Reader lines: middle button (buttons bit 4) vertical, right button (bit 2) horizontal, kept
// while held and following the pointer (TI 6480.10G 2.3.26).
const reader = new Map();
function readerFrom(e) {
    const cv = e.target.closest && e.target.closest('canvas.lg-cv');
    if (!cv) return;
    const gi = +cv.dataset.g, r = cv.getBoundingClientRect();
    const st = { x: e.clientX - r.left, y: e.clientY - r.top, v: !!(e.buttons & 4), h: !!(e.buttons & 2) };
    const old = reader.get(gi);
    if (!st.v && !st.h && !(old && (old.v || old.h))) return;
    reader.set(gi, st);
    drawGraph(cv, cfg.graphs[gi], gi);
}
for (const ev of ['pointerdown', 'pointermove', 'pointerup']) {
    $('lg-body').addEventListener(ev, e => {
        if (!e.target.closest || !e.target.closest('canvas.lg-cv')) return;
        if (ev === 'pointerdown' && e.button !== 0) { e.preventDefault(); e.target.setPointerCapture(e.pointerId); }
        readerFrom(e);
    });
}
$('lg-body').addEventListener('mousedown', e => { if (e.button === 1 && e.target.closest('canvas.lg-cv')) e.preventDefault(); });
$('lg-body').addEventListener('contextmenu', e => { if (e.target.closest('canvas.lg-cv')) e.preventDefault(); });

$('lg-body').addEventListener('click', e => {
    const s = e.target.closest('.lg-sample');
    if (s) { openPlot(+s.dataset.g, +s.dataset.p); return; }
    const l = e.target.closest('.lg-lbl');
    if (l) setup(+l.dataset.g);
});
$('lg-setup').onclick = () => setup(0);

// ── Graph Setup ─────────────────────────────────────────────────────────────
// Steps 3 and 4 of the real window: the selected graph's settings, then its plots.
const radio = (name, val, cur, lbl, dis) =>
    `<span class="lg-r"><input type="radio" name="${name}" value="${val}"${val === cur ? ' checked' : ''}${dis ? ' disabled' : ''}>${lbl}</span>`;
const num = (id, v, lo, hi) => `<input type="number" id="${id}" value="${v}" min="${lo}" max="${hi}" class="lg-num">`;

function renderSetup() {
    const g = cfg.graphs[gSel];
    $('gs-title').textContent = `Graph Setup`;
    const desc = p => {
        const cats = CATS.filter(([k]) => p.cats[k] !== false).map(([, l]) => l).join(' ');
        const eng = ENGS.filter(([k]) => p.eng[k] !== false).map(([, l]) => l).join(' ');
        const tr = [p.traffic.active && 'Active', p.traffic.proposed && 'Proposed'].filter(Boolean).join(' ');
        return { info: p.info === 'sta' ? 'Scheduled' : 'Estimated', cats, eng, tr, pts: p.points ? p.points.join(' ') || 'None' : 'All' };
    };
    const rows = g.plots.map(desc);
    $('gs-body').innerHTML = `
      <div class="lg-step">Graphs displayed: ${[1, 2, 3, 4].map(k => radio('gs-n', String(k), String(cfg.n), String(k))).join('')}</div>
      <div class="lg-step">Select graph: ${[0, 1, 2, 3].map(k => radio('gs-g', String(k), String(gSel), 'Graph ' + (k + 1))).join('')}</div>
      <fieldset class="mo-grp"><legend>Step 3: View or modify Graph ${gSel + 1} settings.</legend>
        <div class="lg-row">Graph Type: ${radio('gs-type', 'line', g.type, 'Line')}${radio('gs-type', 'bar', g.type, 'Bar')}</div>
        <div class="lg-row">Reference Point: ${REFS.map(([v, l]) => radio('gs-ref', v, g.ref, l)).join('')}</div>
        <div class="lg-row">Traffic Count Window: Count traffic in ${num('gs-win', g.win, 1, 20)} min blocks</div>
        <div class="lg-row lg-ind">Window Start Time: ${radio('gs-start', 'sliding', g.type === 'line' ? 'sliding' : g.start, 'Sliding', g.type === 'line')}${radio('gs-start', 'fixed', g.type === 'line' ? 'sliding' : g.start, 'Fixed Hourly', g.type === 'line')}</div>
        <div class="lg-row">X-axis Range: Current time minus ${num('gs-minus', g.minus, 0, 180)} min to Current time plus ${num('gs-plus', g.plus, 5, 240)} min</div>
        <div class="lg-row">Y-axis Range (Height of Graph): 0 to ${num('gs-ymax', g.ymax, 1, 300)}</div>
        <div class="lg-row">Load Limit Line setting: ${radio('gs-lim', 'off', g.limit, 'Off')}${radio('gs-lim', 'aar', g.limit, 'AAR')}${radio('gs-lim', 'user', g.limit, 'User Defined')} ${num('gs-limv', g.limitVal, 0, 300)}</div>
      </fieldset>
      <fieldset class="mo-grp"><legend>Step 4: Modify Graph ${gSel + 1} plots.</legend>
        <table class="lg-tab"><tr><th></th>${g.plots.map((p, i) => `<th>Plot ${i + 1} (${esc(p.color)})${p.on ? '' : ' Off'}</th>`).join('')}</tr>
          ${[['Info', 'info'], ['Category', 'cats'], ['Engine', 'eng'], ['Traffic', 'tr'], ['Points', 'pts']].map(([lbl, k]) =>
              `<tr><th>${lbl}</th>${rows.map(r => `<td>${esc(r[k])}</td>`).join('')}</tr>`).join('')}
          <tr><th></th>${g.plots.map((_, i) => `<td><button type="button" class="mo-btn" data-mp="${i}">Modify Plot ${i + 1}</button></td>`).join('')}</tr>
        </table>
      </fieldset>`;
    $('gs-body').querySelectorAll('input[name=gs-g]').forEach(r => r.onchange = () => { readSetup(); gSel = +r.value; renderSetup(); });
    $('gs-body').querySelectorAll('input[name=gs-type]').forEach(r => r.onchange = () => { readSetup(); renderSetup(); });
    $('gs-body').querySelectorAll('[data-mp]').forEach(b => b.onclick = () => { readSetup(); openPlot(gSel, +b.dataset.mp); });
}
function readSetup() {
    const g = cfg.graphs[gSel], v = n => ($('gs-body').querySelector(`input[name=${n}]:checked`) || {}).value;
    const clamp = (id, lo, hi, d) => { const x = Math.round(+$(id).value); return isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d; };
    cfg.n = +v('gs-n') || cfg.n;
    g.type = v('gs-type') || g.type; g.ref = v('gs-ref') || g.ref;
    if (g.type === 'bar') g.start = v('gs-start') || g.start;
    g.win = clamp('gs-win', 1, 20, g.win); g.minus = clamp('gs-minus', 0, 180, g.minus); g.plus = clamp('gs-plus', 5, 240, g.plus);
    g.ymax = clamp('gs-ymax', 1, 300, g.ymax); g.limit = v('gs-lim') || g.limit; g.limitVal = clamp('gs-limv', 0, 300, g.limitVal);
}
$('gs-apply').onclick = () => { readSetup(); save(); open(); H.openWin('w-gsetup'); renderSetup(); };
function setup(gi) {
    if (gi != null) gSel = gi;
    H.openWin('w-gsetup');
    renderSetup();
}

// ── Plot Controls ───────────────────────────────────────────────────────────
const chk = (id, on, lbl, dis) => `<span class="lg-r"><input type="checkbox" id="${id}"${on ? ' checked' : ''}${dis ? ' disabled' : ''}>${lbl}</span>`;
function renderPlot() {
    const g = cfg.graphs[pGraph], p = g.plots[pSel];
    $('pc-title').textContent = `Plot Controls for Graph ${pGraph + 1}`;
    const pts = pointsOf(g.ref);
    $('pc-body').innerHTML = `
      <div class="lg-row">Select Plot: ${[0, 1, 2, 3].map(i => radio('pc-p', String(i), String(pSel), 'Plot ' + (i + 1))).join('')}
        <span class="lg-sp">Plot ${pSel + 1} Status: ${radio('pc-on', '1', p.on ? '1' : '0', 'On')}${radio('pc-on', '0', p.on ? '1' : '0', 'Off')}</span></div>
      <div class="lg-row">Information: ${radio('pc-info', 'eta', p.info, 'Estimated')}${radio('pc-info', 'sta', p.info, 'Scheduled')}</div>
      <fieldset class="mo-grp">
        <div class="lg-row">Category: ${CATS.map(([k, l]) => chk('pc-c-' + k, p.cats[k] !== false, l)).join('')}</div>
        <div class="lg-row">Engine: ${ENGS.map(([k, l]) => chk('pc-e-' + k, p.eng[k] !== false, l)).join('')}</div>
        <div class="lg-row">Traffic: ${chk('pc-t-a', p.traffic.active, 'Active')}${chk('pc-t-p', p.traffic.proposed, 'Proposed')}</div>
      </fieldset>
      <div class="lg-row">Numbers: ${radio('pc-num', '1', p.numbers ? '1' : '0', 'On')}${radio('pc-num', '0', p.numbers ? '1' : '0', 'Off')}
        <span class="lg-sp">Plot Color: <select id="pc-col">${Object.keys(COLORS).map(k => `<option${k === p.color ? ' selected' : ''}>${k}</option>`).join('')}</select></span></div>
      <fieldset class="mo-grp"><legend>${esc(g.ref === 'THD' ? 'Runways' : 'Reference Points')}
        <button type="button" class="mo-btn" id="pc-all">All</button><button type="button" class="mo-btn" id="pc-none">None</button></legend>
        <div class="lg-pts">${pts.length ? pts.map(k => chk('pc-pt-' + k, !p.points || p.points.includes(k), esc(k))).join('') : '<span class="mo-foot">None scheduled now.</span>'}</div>
      </fieldset>
      <label>Plot Legend: <input type="text" id="pc-leg" value="${esc(p.legend)}" placeholder="${esc(legendText(g, { ...p, legend: '' }))}" maxlength="30"></label>`;
    $('pc-body').querySelectorAll('input[name=pc-p]').forEach(r => r.onchange = () => { readPlot(); pSel = +r.value; renderPlot(); });
    $('pc-all').onclick = () => $('pc-body').querySelectorAll('.lg-pts input').forEach(i => { i.checked = true; });
    $('pc-none').onclick = () => $('pc-body').querySelectorAll('.lg-pts input').forEach(i => { i.checked = false; });
}
function readPlot() {
    const g = cfg.graphs[pGraph], p = g.plots[pSel], q = s => $('pc-body').querySelector(s);
    const v = n => (q(`input[name=${n}]:checked`) || {}).value;
    p.on = v('pc-on') === '1'; p.info = v('pc-info') || p.info; p.numbers = v('pc-num') === '1';
    for (const [k] of CATS) p.cats[k] = $('pc-c-' + k).checked;
    for (const [k] of ENGS) p.eng[k] = $('pc-e-' + k).checked;
    p.traffic = { active: $('pc-t-a').checked, proposed: $('pc-t-p').checked };
    p.color = $('pc-col').value; p.legend = $('pc-leg').value.trim();
    const boxes = [...$('pc-body').querySelectorAll('.lg-pts input')];
    if (boxes.length) {
        const sel = boxes.filter(b => b.checked).map(b => b.id.slice(6));
        p.points = sel.length === boxes.length ? null : sel;
    }
}
$('pc-apply').onclick = () => { readPlot(); save(); renderPlot(); render(); if (!$('w-gsetup').hidden) renderSetup(); };
function openPlot(gi, pi) {
    pGraph = gi; pSel = pi;
    H.openWin('w-plot');
    renderPlot();
}

function open() { H.openWin('w-graph'); render(); }

window.TguiGraph = { open, setup, render };
setInterval(render, 10000);
window.addEventListener('resize', render);
})();
