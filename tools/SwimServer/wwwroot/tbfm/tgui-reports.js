// ─────────────────────────────────────────────────────────────────────────────
// TGUI Traffic Count (F5), Delay Reporting (F6, Print/View Delay Report) and the Airport
// Configuration Summary (F7).
//
// After TI 6480.10G Table 2-11 (hot keys), 2.3.62-2.3.63 (Traffic Count and its Setup), 2.3.15
// (Delay Reporting), 2.3.40 (Print/View Delay Report), 2.3.3 and Fig A-3 (Airport Configuration
// Summary), and TI 6480.4 Table A-13 (the delay reporting parameters and their "ALL" defaults:
// 15 min threshold, 60 min closeout, started/ended dialogs on). Behavior only; nothing copied.
// The manual draws neither the Traffic Count window nor a delay report, so their layouts are
// ours; each choice is a row in docs/fidelity/tbfm.md. Counting and period rules are
// TguiModel.countBins and TguiModel.delayPeriods.
//
// History (the past 24 hours, and delay reports for past days) comes from /api/tbfm/history,
// which reads the metering outcome recorder's day files: it starts the day that recorder did.
// ─────────────────────────────────────────────────────────────────────────────
(() => {
'use strict';
const H = window.TguiHost, M = window.TguiModel;
const $ = id => document.getElementById(id);
const esc = H.esc;
const MIN = 60000;
const APT = H.apt;
const hm = t => new Date(t).toISOString().slice(11, 16).replace(':', '');
const load = (k, d) => { try { return Object.assign(d, JSON.parse(localStorage.getItem(k) || '{}')); } catch (e) { return d; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private window */ } };
const toggle = (id, fn) => { if (!$(id).hidden) H.closeWin(id); else fn(); };
const CATS = [['super', 'SUP'], ['heavy', 'H'], ['b757', '757'], ['large', 'L'], ['small', 'S']];
const catOf = type => /^(A388|A38|B748|AN22|A124|A225)/.test(M.acType(type)) ? 'super' : M.sizeClass(type);

// A cold read of the day files can take a minute or two; the server answers "building" until
// it is done, so ask again. One loop per query, however many callers.
const histRuns = new Map();
function history(q) {
    if (!histRuns.has(q)) histRuns.set(q, fetchHistory(q).finally(() => histRuns.delete(q)));
    return histRuns.get(q);
}
async function fetchHistory(q) {
    for (let i = 0; i < 20; i++) {
        const r = await fetch(`/api/tbfm/history/${encodeURIComponent(APT)}?${q}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(r.status);
        const d = await r.json();
        if (d.enabled === false) throw new Error('recorder off');
        if (!d.building) return d;
        await new Promise(done => setTimeout(done, 3000));
    }
    throw new Error('timed out');
}

// Print: the report alone in a plain window, handed to the browser's print dialog.
function printText(title, text) {
    const w = window.open('', '_blank', 'width=760,height=600');
    if (!w) return;
    w.document.title = title;
    const pre = w.document.createElement('pre');
    pre.style.font = '12px monospace';
    pre.textContent = text;
    w.document.body.appendChild(pre);
    w.print();
}

// ══ Traffic Count (F5) and Traffic Count Setup ═══════════════════════════════

const TC_KEY = 'tgui.tc.v1';
const tc = load(TC_KEY, { ref: 'MFX', info: 'sta', step: 15, n: 4, fmt: 'total', points: null });

// One crossing per flight at the chosen reference: the terminal meter fix, or the runway.
function liveItems() {
    const b = H.board(), out = [];
    for (const f of (b && b.flights) || []) {
        let key, sta, eta;
        if (tc.ref === 'THD') { key = f.rwy; sta = f.staRwy; eta = f.etaRwy; }
        else { const l = H.terminalLink(f); if (!l) continue; key = l.meterFix || l.point; sta = l.sta; eta = l.eta; }
        if (!key) continue;
        out.push({ t: H.ms(tc.info === 'sta' ? sta : eta), key, cat: catOf(f.type) });
    }
    return out;
}
function pointsNow() { return [...new Set(liveItems().map(i => i.key))].sort(); }

function countTable(res, opts) {
    const { rows, total, bins } = res;
    const keep = r => !tc.points || tc.points.includes(r.key);
    const shown = rows.filter(keep);
    const tot = shown.length === rows.length ? total : shown.reduce((acc, r) => {
        r.n.forEach((v, i) => { acc.n[i] += v; });
        for (const [c, a] of Object.entries(r.cats)) a.forEach((v, i) => { (acc.cats[c] = acc.cats[c] || new Array(bins.length).fill(0))[i] += v; });
        return acc;
    }, { key: 'ALL', n: new Array(bins.length).fill(0), cats: {} });
    const line = (label, arr, cls) => `<tr class="${cls || ''}"><th>${esc(label)}</th>${arr.map(v => `<td>${v}</td>`).join('')}` +
        `<td class="tc-sum">${arr.reduce((s, v) => s + v, 0)}</td></tr>`;
    const block = r => line(r.key, r.n, r.key === 'ALL' ? 'tc-all' : '') + (opts.cats
        ? CATS.filter(([c]) => r.cats[c] && r.cats[c].some(v => v)).map(([c, l]) => line('  ' + l, r.cats[c], 'tc-cat')).join('') : '');
    return `<table class="tc-tab"><tr><th>${esc(opts.corner)}</th>${bins.map(t => `<th>${hm(t)}</th>`).join('')}<th>Total</th></tr>` +
        shown.map(block).join('') + block(tot) + '</table>';
}

function renderCount() {
    if ($('w-tc').hidden) return;
    const step = tc.step * MIN, now = H.now();
    const t0 = Math.floor(now / step) * step;
    const res = M.countBins(liveItems(), { t0, step: tc.step, n: tc.n });
    $('tc-title').textContent = `Traffic Count: ${APT} ${tc.ref} ${tc.info === 'sta' ? 'Scheduled' : 'Estimated'}`;
    $('tc-body').innerHTML = res.rows.length || res.total.n.some(v => v)
        ? countTable(res, { corner: tc.ref === 'THD' ? 'RWY' : 'MFX', cats: tc.fmt === 'cat' })
        : `<div class="mo-foot">Nothing scheduled to a ${tc.ref === 'THD' ? 'runway' : 'meter fix'} in the next ${tc.step * tc.n} min.</div>`;
    $('tc-note').textContent = `${tc.n} x ${tc.step} min from ${hm(t0)}Z`;
}
function openCount() { H.openWin('w-tc'); renderCount(); }

const radio = (name, v, cur, label) =>
    `<span class="lg-r"><input type="radio" name="${name}" value="${esc(v)}"${String(v) === String(cur) ? ' checked' : ''}>${esc(label)}</span>`;
function renderCountSetup() {
    const pts = pointsNow();
    $('tcs-body').innerHTML = `
      <div class="lg-row">Airport: <b>${esc(APT)}</b></div>
      <div class="lg-row">Reference: ${radio('tcs-ref', 'MFX', tc.ref, 'Meter Fixes')}${radio('tcs-ref', 'THD', tc.ref, 'Runways (THD)')}</div>
      <div class="lg-row">Information: ${radio('tcs-info', 'eta', tc.info, 'Estimated')}${radio('tcs-info', 'sta', tc.info, 'Scheduled')}</div>
      <div class="lg-row">Interval: ${[5, 10, 15, 20, 30, 60].map(v => radio('tcs-step', v, tc.step, v + ' min')).join('')}</div>
      <div class="lg-row">Intervals shown: <input type="number" class="lg-num" id="tcs-n" min="1" max="12" value="${tc.n}"></div>
      <div class="lg-row">Format: ${radio('tcs-fmt', 'total', tc.fmt, 'Totals')}${radio('tcs-fmt', 'cat', tc.fmt, 'By Category')}</div>
      <fieldset class="mo-grp"><legend>${tc.ref === 'THD' ? 'Runways' : 'Meter Fixes'}
        <button type="button" class="mo-btn" id="tcs-all">All</button><button type="button" class="mo-btn" id="tcs-none">None</button></legend>
        <div class="lg-pts">${pts.length ? pts.map(k => `<span class="lg-r"><input type="checkbox" data-pt="${esc(k)}"${!tc.points || tc.points.includes(k) ? ' checked' : ''}>${esc(k)}</span>`).join('')
            : '<span class="mo-foot">None scheduled now.</span>'}</div>
      </fieldset>
      <fieldset class="mo-grp"><legend>Past 24 Hours</legend>
        <button type="button" class="mo-btn" id="tcs-view">View</button> <button type="button" class="mo-btn" id="tcs-print">Print</button>
        <span class="mo-foot" id="tcs-msg"></span>
      </fieldset>`;
    $('tcs-body').querySelectorAll('input[name=tcs-ref]').forEach(r => r.onchange = () => { readCountSetup(); tc.points = null; renderCountSetup(); });
    $('tcs-all').onclick = () => $('tcs-body').querySelectorAll('[data-pt]').forEach(i => { i.checked = true; });
    $('tcs-none').onclick = () => $('tcs-body').querySelectorAll('[data-pt]').forEach(i => { i.checked = false; });
    $('tcs-view').onclick = () => { readCountSetup(); openPast(false); };
    $('tcs-print').onclick = () => { readCountSetup(); openPast(true); };
}
function readCountSetup() {
    const v = n => ($('tcs-body').querySelector(`input[name=${n}]:checked`) || {}).value;
    tc.ref = v('tcs-ref') || tc.ref; tc.info = v('tcs-info') || tc.info;
    tc.step = +v('tcs-step') || tc.step; tc.fmt = v('tcs-fmt') || tc.fmt;
    const n = Math.round(+$('tcs-n').value);
    tc.n = isFinite(n) ? Math.max(1, Math.min(12, n)) : tc.n;
    const boxes = [...$('tcs-body').querySelectorAll('[data-pt]')];
    if (boxes.length) {
        const sel = boxes.filter(b => b.checked).map(b => b.dataset.pt);
        tc.points = sel.length === boxes.length ? null : sel;
    }
}
$('tcs-apply').onclick = () => { readCountSetup(); store(TC_KEY, tc); renderCountSetup(); renderCount(); };
$('tc-setup').onclick = () => { H.openWin('w-tcs'); renderCountSetup(); };

// The past 24 hours, hour by hour, from the recorded flights. A flight's last STA stands for
// its crossing (it is the time TBFM held it to when it went by).
async function openPast(print) {
    $('tcs-msg').textContent = 'Loading...';
    let d;
    try { d = await history('hours=24'); } catch (e) { $('tcs-msg').textContent = 'No recorded data.'; return; }
    $('tcs-msg').textContent = '';
    const hr = 60 * MIN, end = Math.floor(H.now() / hr) * hr + hr, t0 = end - 24 * hr;
    const items = d.flights.map(f => {
        const key = tc.ref === 'THD' ? f.rwy : f.mfx;
        const t = H.ms(tc.ref === 'THD' ? (tc.info === 'sta' ? f.staRwy : f.etaRwy) : (tc.info === 'sta' ? f.staMfx : f.etaMfx));
        return key && t ? { t, key, cat: catOf(f.type) } : null;
    }).filter(Boolean);
    const res = M.countBins(items, { t0, step: 60, n: 24 });
    const keys = res.rows.map(r => r.key).filter(k => !tc.points || tc.points.includes(k));
    const head = `TRAFFIC COUNT  ${APT}  ${tc.ref}  ${tc.info === 'sta' ? 'SCHEDULED' : 'ESTIMATED'}  PAST 24 HOURS  ${hm(t0)}Z-${hm(end)}Z`;
    const pad = (s, n) => String(s).padStart(n);
    const w = Math.max(5, ...keys.map(k => k.length + 1));
    let text = head + '\n\n HOUR' + keys.map(k => pad(k, w)).join('') + pad('ALL', 6) + '\n';
    res.bins.forEach((b, i) => {
        const vals = keys.map(k => res.rows.find(r => r.key === k).n[i]);
        text += pad(hm(b), 5) + vals.map(v => pad(v, w)).join('') + pad(vals.reduce((s, v) => s + v, 0), 6) + '\n';
    });
    const sums = keys.map(k => res.rows.find(r => r.key === k).n.reduce((s, v) => s + v, 0));
    text += '\nTOTAL' + sums.map(v => pad(v, w)).join('') + pad(sums.reduce((s, v) => s + v, 0), 6) + '\n';
    if (!items.length) text += '\nNo recorded crossings in this period.\n';
    if (print) { printText(head, text); return; }
    $('tch-title').textContent = `Traffic Count: ${APT} Past 24 Hours`;
    $('tch-body').textContent = text;
    H.openWin('w-tch');
}
$('tch-print').onclick = () => printText($('tch-title').textContent, $('tch-body').textContent);

// ══ Delay Reporting (F6), Print/View Delay Report ════════════════════════════

const DR_KEY = 'tgui.dr.v1';
const dr = load(DR_KEY, { on: true, threshold: 15, closeout: 60, dialogs: true });
let drState = null;        // { open: bool, start } of the latest period at the last check
let drLast = null;         // the latest periods, for the settings window's status line

// Recorded flights to rows for TguiModel.delayPeriods. A flight became reportable when TBFM
// first had it over the threshold: at first sight if it already was, else at its peak (the
// recorder keeps those two moments, not every minute in between).
function toRows(flights) {
    return flights.map(f => ({
        aid: f.aid, type: f.type, mfx: f.mfx, rwy: f.rwy, ctr: f.peakCtr, live: f.live,
        delay: f.peakMin,
        start: H.ms(f.firstMin != null && f.firstMin > dr.threshold ? f.first : (f.peakAt || f.last)),
        cross: H.ms(f.staMfx || f.staRwy || f.last),
    }));
}

async function checkDelay() {
    if (!dr.on) return;
    let d;
    try { d = await history('hours=12'); } catch (e) { return; }
    const ps = M.delayPeriods(toRows(d.flights), { threshold: dr.threshold, closeout: dr.closeout, now: H.now() });
    drLast = ps;
    const cur = ps.length ? ps[ps.length - 1] : null;
    const st = { open: !!(cur && cur.open), start: cur ? cur.start : null, end: cur ? cur.end : null };
    if (drState && dr.dialogs) {
        if (st.open && (!drState.open || drState.start !== st.start)) notice('Delay Period Started', `Delay period started at ${APT} at ${hm(st.start)}Z.`);
        else if (!st.open && drState.open) notice('Delay Period Ended', `Delay period at ${APT} ended at ${hm(st.end || H.now())}Z.`);
    }
    drState = st;
    renderDelaySettings();
}
function notice(title, text) {
    $('drn-title').textContent = title;
    $('drn-body').textContent = text;
    H.openWin('w-drn');
}

function renderDelaySettings() {
    if ($('w-drs').hidden) return;
    const cur = drLast && drLast.length ? drLast[drLast.length - 1] : null;
    $('drs-status').textContent = !dr.on ? 'Delay reporting is off.'
        : !drLast ? 'Checking...'
        : cur && cur.open ? `Delay period in progress since ${hm(cur.start)}Z: ${cur.flights.length} aircraft, max ${Math.round(cur.max)} min.`
        : 'No delay period in progress.';
}
function openDelaySettings() {
    $('drs-on').checked = dr.on; $('drs-thr').value = dr.threshold; $('drs-close').value = dr.closeout;
    $('drs-dlg-on').checked = dr.dialogs; $('drs-dlg-off').checked = !dr.dialogs;
    H.openWin('w-drs');
    renderDelaySettings();
}
$('drs-apply').onclick = () => {
    const int = (id, d) => { const x = Math.round(+$(id).value); return isFinite(x) && x >= 0 ? Math.min(x, 240) : d; };
    const was = dr.on;
    dr.on = $('drs-on').checked; dr.threshold = int('drs-thr', dr.threshold); dr.closeout = int('drs-close', dr.closeout);
    dr.dialogs = $('drs-dlg-on').checked;
    store(DR_KEY, dr);
    drState = null;                  // new settings: the next check is a fresh baseline
    if (dr.on && !was) drLast = null;
    renderDelaySettings();
    checkDelay();
};

function reportText(day, ps, flights) {
    const pad = (s, n) => String(s == null ? '' : s).slice(0, n - 1).padEnd(n);
    const L = [`DELAY REPORT  ${APT}  ${day} UTC`,
        `REPORTABLE DELAY OVER ${dr.threshold} MIN, PERIOD CLOSEOUT ${dr.closeout} MIN AFTER LAST DELAYED AIRCRAFT AT METER FIX`, ''];
    if (!ps.length) L.push(flights ? 'NO DELAY PERIODS.' : 'NO RECORDED FLIGHTS.');
    ps.forEach((p, i) => {
        L.push(`PERIOD ${i + 1}  ${hm(p.start)}Z - ${p.open ? 'IN PROGRESS' : hm(p.end) + 'Z'}`);
        L.push(`  AIRCRAFT ${p.flights.length}   TOTAL ${Math.round(p.total)} MIN   AVERAGE ${p.avg.toFixed(1)} MIN   MAX ${Math.round(p.max)} MIN`);
        L.push('  ' + pad('ACID', 9) + pad('TYPE', 6) + pad('MFX', 8) + pad('RWY', 5) + pad('START', 7) + pad('MFX STA', 9) + pad('DELAY', 7) + 'CTR');
        for (const f of p.flights)
            L.push('  ' + pad(f.aid, 9) + pad(M.acType(f.type), 6) + pad(f.mfx, 8) + pad(f.rwy, 5) + pad(hm(f.start), 7) +
                pad(hm(f.cross), 9) + pad(Math.round(f.delay), 7) + (f.ctr || ''));
        L.push('');
    });
    return L.join('\n');
}
let drvDays = [];
async function openDelayReport() {
    H.openWin('w-drv');
    $('drv-body').textContent = 'Loading...';
    const today = new Date(H.now()).toISOString().slice(0, 10);
    try {
        const d = await history('hours=1');
        drvDays = [...new Set([today, ...(d.days || [])])].sort().reverse();
    } catch (e) { drvDays = [today]; }
    $('drv-day').innerHTML = drvDays.map(x => `<option>${esc(x)}</option>`).join('');
    viewReport();
}
async function viewReport() {
    const day = $('drv-day').value;
    $('drv-body').textContent = 'Loading...';
    let d;
    try { d = await history('date=' + encodeURIComponent(day)); } catch (e) { $('drv-body').textContent = 'No recorded data.'; return; }
    const ps = M.delayPeriods(toRows(d.flights), { threshold: dr.threshold, closeout: dr.closeout, now: H.now() });
    $('drv-body').textContent = reportText(day, ps, d.flights.length);
}
$('drv-day').onchange = viewReport;
$('drv-print').onclick = () => printText('Delay Report ' + APT, $('drv-body').textContent);

// ══ Airport Configuration Summary (F7) ═══════════════════════════════════════
// Fig A-3: "Select airports for continuous display on TGUI." with All / None, one check button
// per adapted airport. Ours: the airports listed are this TRACON's metered airports, since the
// TMA's adapted airport list is not on the feed; the columns are what TBFM MIS carries.

const ACS_KEY = 'tgui.acs.v1';
const acs = load(ACS_KEY, { [APT]: [APT] });
let acsRows = [];
const shownApts = () => acs[APT] || [APT];
const rateTxt = (r, restricted) => r == null ? '--' : restricted === false || r >= 3600 ? 'NONE' : String(Math.round(r));

function ownRow() {
    const b = H.board() || {};
    const cfg = (b.activeConfigs || [])[0];
    const aar = (b.rates || []).find(r => r.kind === 'aar' && r.id === APT);
    return { apt: APT, cfg: cfg && cfg.cfg, aar: aar && aar.rate, aarRestricted: aar && aar.restricted, aarEffective: aar && aar.effective };
}
async function loadAirports() {
    const tra = (H.board() || {}).tracon;
    let all = [];
    try { const r = await fetch('/api/tbfm/airports', { cache: 'no-store' }); if (r.ok) all = await r.json(); } catch (e) { /* keep own row */ }
    acsRows = [ownRow(), ...all.filter(a => a.apt !== APT && tra && a.tracon === tra)];
}
// TBFM MIS sends the latest rate with its effective time, so a rate that takes effect later is
// the scheduled change, and the one in force until then is not known.
const pending = a => { const t = H.ms(a.aarEffective); return t && t > H.now() ? t : null; };
const aarNow = a => pending(a) ? '--' : rateTxt(a.aar, a.aarRestricted);
function nextChange(a) {
    const t = pending(a);
    return t ? `AAR ${rateTxt(a.aar, a.aarRestricted)} at ${hm(t)}Z` : '';
}
function renderAcs() {
    if ($('w-acs').hidden) return;
    acsRows[0] = ownRow();
    const sel = new Set(shownApts());
    $('acs-rows').innerHTML = `<tr><th></th><th>ARPT</th><th>CONFIG</th><th>AAR</th><th>NEXT</th></tr>` + acsRows.map(a =>
        `<tr><td><input type="checkbox" data-apt="${esc(a.apt)}"${sel.has(a.apt) ? ' checked' : ''}></td><td>${esc(a.apt)}</td>` +
        `<td>${esc(a.cfg || '--')}</td><td>${esc(aarNow(a))}</td><td>${esc(nextChange(a))}</td></tr>`).join('');
    $('acs-rows').querySelectorAll('[data-apt]').forEach(c => c.onchange = saveAcs);
}
function saveAcs() {
    acs[APT] = [...$('acs-rows').querySelectorAll('[data-apt]')].filter(c => c.checked).map(c => c.dataset.apt);
    store(ACS_KEY, acs);
    H.rerender();
}
$('acs-all').onclick = () => { $('acs-rows').querySelectorAll('[data-apt]').forEach(c => { c.checked = true; }); saveAcs(); };
$('acs-none').onclick = () => { $('acs-rows').querySelectorAll('[data-apt]').forEach(c => { c.checked = false; }); saveAcs(); };
async function openAcs() {
    $('acs-title').textContent = `Airport Configuration Summaries for TGUI-${APT}`;
    H.openWin('w-acs');
    if (!acsRows.length) acsRows = [ownRow()];
    renderAcs();
    await loadAirports();
    renderAcs();
}

// The summary data at the top of the timelines, one entry per checked airport.
function summaryLine() {
    const by = new Map(acsRows.map(a => [a.apt, a]));
    by.set(APT, ownRow());
    return shownApts().map(apt => {
        const a = by.get(apt);
        if (!a) return apt;
        const aar = aarNow(a);
        return `${apt}  ${a.cfg || ''}${aar !== '--' && aar !== 'NONE' ? ' AAR ' + aar : ''}`.trimEnd();
    }).join('   ');
}

window.TguiReports = {
    count: () => toggle('w-tc', openCount),
    delaySettings: () => toggle('w-drs', openDelaySettings),
    delayReport: openDelayReport,
    acs: () => toggle('w-acs', openAcs),
    summaryLine,
    render: () => {
        renderCount(); renderAcs();
        // Other airports' rows matter only when one is on the top line; they load once, after
        // the board has said which TRACON this is.
        if (!acsLoaded && H.board() && shownApts().some(a => a !== APT)) {
            acsLoaded = true;
            loadAirports().then(() => H.rerender());
        }
    },
};
let acsLoaded = false;
checkDelay();
SwimLive.every(checkDelay, 60000);
})();
