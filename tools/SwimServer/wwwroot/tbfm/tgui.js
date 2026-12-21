// ─────────────────────────────────────────────────────────────────────────────
// TGUI-style timelines for one airport ("the ladder").
//
// Same data as the arrival board (/api/tbfm/airport/{apt}), drawn the way TBFM's own timeline
// display draws it: one vertical time axis per runway, meter fix or scheduled point, time running
// UP from "now" at the bottom, a flight's ETA on one side and its STA on the other. The gap between
// a flight's two tags is its delay, which is the thing the display exists to show at a glance.
//
// The look and the tag rules follow the TBFM training material and TI 6480.10 (behavior only):
// green ETA tags on one side, yellow (unfrozen) or blue (frozen) STA tags on the other, a size
// symbol for the wake class, color-coded delay notation, scheduling symbols (m, [ ], ?, NF),
// orange leaders for a flight TBFM has no radar track on, freeze horizon marks, two-digit minute
// numbers in a double-railed timeline, and the reference point under each one. Rules live in
// tgui-model.js. What the feed cannot say (site colors, the freeze horizon itself, priority,
// broadcast state) is estimated or left out, and the note under the page says which.
//
// Three timeline sources, because TBFM meters a flight at several places at once:
//   runways      the terminal link's runway STA/ETA (one per flight at most)
//   meter fixes  the terminal link's scheduled point, labeled by its meter fix
//   every point  every center's own point and arcs, so upstream metering is visible too
// ─────────────────────────────────────────────────────────────────────────────

const APT = decodeURIComponent((location.pathname.split('/').filter(Boolean)[1]) || '').toUpperCase();

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ms = iso => iso ? Date.parse(iso) : NaN;
const hhmm = t => new Date(t).toISOString().slice(11, 16);
const hhmmss = t => new Date(t).toISOString().slice(11, 19);
const TAG_H = 15;             // one tag line, px
const SVGNS = 'http://www.w3.org/2000/svg';
const M = window.TguiModel;

let board = null;
let clockOffset = 0;          // server clock minus ours, so "now" is the feed's now
let lastOk = 0;
const params = new URLSearchParams(location.search);
// The view (timeline type, range, offset, sides and which timelines) is kept per airport, so the
// TGUI reopens as it was left, in the TMU workstation (which opens the bare URL) and standalone.
// A link that carries its own view in the query wins.
const VIEW_KEY = 'tgui.view.v1';
const VIEW_PARAMS = ['mode', 'win', 'off', 'left', 'tl'];
let savedView = null;
if (!VIEW_PARAMS.some(k => params.has(k))) {
    try { savedView = (JSON.parse(localStorage.getItem(VIEW_KEY) || '{}') || {})[APT] || null; } catch (e) { savedView = null; }
    if (savedView) {
        for (const k of ['mode', 'win', 'off', 'left']) if (savedView[k] != null) params.set(k, savedView[k]);
    }
}
const state = {
    mode: ['rwy', 'mfx', 'pt'].includes(params.get('mode')) ? params.get('mode') : 'rwy',
    win: +params.get('win') || 60,
    off: Math.max(0, Math.min(30, +params.get('off') || 0)),   // minutes shown below the reference line
    left: params.get('left') === 'sta' ? 'sta' : 'eta',
    sel: { rwy: null, mfx: null, pt: null },   // null = not chosen yet, pick defaults
    chosen: new Set(),        // modes whose timelines the user picked (only these are saved)
    found: null,              // Find Aircraft's matches, shown in reverse video for a while
    hover: null,
    pick: null,
};
if (params.get('tl')) { state.sel[state.mode] = new Set(params.get('tl').split(',').filter(Boolean)); state.chosen.add(state.mode); }
else if (savedView && savedView.sel) {
    for (const m of ['rwy', 'mfx', 'pt']) {
        if (Array.isArray(savedView.sel[m])) { state.sel[m] = new Set(savedView.sel[m]); state.chosen.add(m); }
    }
}

const now = () => Date.now() + clockOffset;

// ── timeline entries ────────────────────────────────────────────────────────

function terminalLink(f) {
    const ch = f.chain || [];
    return ch.find(l => l.staRwy) || ch[ch.length - 1] || null;
}

/**
 * key → { key, label, sub, ref, items:[{f, sta, eta, frozen, nf}] } for the current mode.
 * frozen is THIS timeline's: a flight's runway STA can be frozen while an upstream center's
 * point is not, so the flight-wide flag would color most tags wrong.
 */
function timelines() {
    const out = new Map();
    const add = (key, label, sub, ref, f, sta, eta, frozen, nf) => {
        if (isNaN(sta) && isNaN(eta)) return;
        let t = out.get(key);
        if (!t) out.set(key, t = { key, label, sub, ref, items: [] });
        t.items.push({ f, sta, eta, frozen: !!frozen, nf: !!nf });
    };
    for (const f of (board && board.flights) || []) {
        if (state.mode === 'rwy') {
            if (!f.staRwy && !f.etaRwy) continue;
            const r = f.rwy || '?';
            const tl = (f.chain || []).find(l => l.staRwy) || {};
            add(r, r, f.cfg || '', 'THD', f, ms(f.staRwy), ms(f.etaRwy), tl.rwyFrozen || tl.frozen, !tl.meterFix);
        } else if (state.mode === 'mfx') {
            const l = terminalLink(f);
            if (!l) continue;
            const name = l.meterFix || l.point || '?';
            add(name, name, l.point && l.point !== name ? 'sched at ' + l.point : (l.ctr || ''),
                l.pointType || 'MFX', f, ms(l.sta), ms(l.eta), l.frozen, !l.meterFix);
        } else {
            for (const l of f.chain || []) {
                if (l.point) add(l.ctr + ' ' + l.point, l.point, l.ctr, l.pointType || 'MFX',
                    f, ms(l.sta), ms(l.eta), l.frozen, false);
                for (const [kind, a] of Object.entries(l.arcs || {})) {
                    if (!a || !a.name) continue;
                    add(l.ctr + ' ' + a.name, a.name, l.ctr, kind.toUpperCase(), f, ms(a.sta), ms(a.eta), l.frozen, false);
                }
            }
        }
    }
    return out;
}

/** How many of a timeline's flights fall inside the visible window — what the chips sort on. */
function inWindow(t, t0, t1) {
    let n = 0;
    for (const it of t.items) {
        const v = isNaN(it.sta) ? it.eta : it.sta;
        if (v >= t0 && v <= t1) n++;
    }
    return n;
}

// Runway mode defaults to the runways of the configuration the schedules say is running,
// which is what a TMU would put up; the others default to the busiest few.
function defaultSel(all, t0, t1) {
    if (state.mode === 'rwy' && board) {
        const cfg = (board.activeConfigs || [])[0];
        if (cfg) {
            for (const c of board.configs || []) {
                const rw = c.configs && c.configs[cfg.cfg];
                if (rw && rw.length) {
                    const set = new Set(rw.filter(r => all.has(r)));
                    if (set.size) return set;
                }
            }
        }
    }
    const max = state.mode === 'pt' ? 4 : 6;
    return new Set([...all.values()]
        .map(t => [t.key, inWindow(t, t0, t1)])
        .filter(x => x[1] > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, max).map(x => x[0]));
}

// ── chips ───────────────────────────────────────────────────────────────────

function renderChips(all, t0, t1) {
    if (!state.sel[state.mode]) state.sel[state.mode] = defaultSel(all, t0, t1);
    const sel = state.sel[state.mode];
    const rows = [...all.values()].map(t => ({ t, n: inWindow(t, t0, t1) }))
        .sort((a, b) => state.mode === 'rwy'
            ? a.t.key.localeCompare(b.t.key)
            : (b.n - a.n) || a.t.key.localeCompare(b.t.key));
    $('tg-chips').innerHTML = rows.length
        ? rows.map(({ t, n }) =>
            `<button type="button" class="tg-chip${sel.has(t.key) ? ' on' : ''}${n ? '' : ' idle'}" data-k="${esc(t.key)}"
                title="${esc(t.sub)}">${esc(state.mode === 'pt' ? t.key : state.mode === 'rwy' ? 'RWY ' + t.label : t.label)} <b>${n}</b></button>`).join('')
        : '<span class="dim">No schedules for this kind of timeline.</span>';
}

$('tg-chips').addEventListener('click', e => {
    const b = e.target.closest('.tg-chip');
    if (!b) return;
    const sel = state.sel[state.mode] || new Set();
    const k = b.dataset.k;
    sel.has(k) ? sel.delete(k) : sel.add(k);
    state.sel[state.mode] = sel;
    state.chosen.add(state.mode);
    saveUrl();
    render();
});

// ── one timeline ────────────────────────────────────────────────────────────

function el(name, attrs, text) {
    const n = document.createElementNS(SVGNS, name);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
}

function delayOf(it) {
    return (isNaN(it.sta) || isNaN(it.eta)) ? null : (it.sta - it.eta) / 60000;
}


// TBFM has radar on a flight only once its track status says TRACKED; anything else
// (PROPOSED, ACTIVE, LOST) is flight-plan-only as far as this timeline goes, which the
// real TGUI shows as an orange size symbol and leader.
const isTracked = f => String(f.status || '').toUpperCase() === 'TRACKED';

const CHAR_W = 7.8;       // 13px monospace

/** The size symbol, pointing toward the timeline (dir +1 = right, -1 = left), its tip at x. */
function sizeSymbol(cls, x, y, dir, color) {
    const w = 7, h = 4.5;
    const back = x - dir * w;
    if (cls === 'small') {
        return el('rect', { x: Math.min(x, back), y: y - 2, width: w, height: 4, fill: color });
    }
    if (cls === 'large') {
        return el('polyline', { points: `${back},${y - h} ${x},${y} ${back},${y + h}`,
            fill: 'none', stroke: color, 'stroke-width': 1.4 });
    }
    const hollow = cls === 'b757';
    return el('polygon', { points: `${back},${y - h} ${x},${y} ${back},${y + h}`,
        fill: hollow ? 'none' : color, stroke: color, 'stroke-width': hollow ? 1.2 : 0.6 });
}

/** One flight's tag on one side: leader, size symbol, callsign with scheduling symbols, delay. */
function drawTag(g, p, key, side, geo, staOnRight) {
    const { it, y, py } = p;
    const f = it.f;
    const tracked = isTracked(f);
    const color = key === 'eta' ? 'var(--tg-eta)' : it.frozen ? 'var(--tg-frz)' : 'var(--tg-unfrz)';
    const lead = tracked ? color : 'var(--tg-orange)';
    const yy = Math.round(y) + 0.5, pp = Math.round(py) + 0.5;

    // Leader: out from the tick at the true time, then to the tag wherever it was stacked.
    const xT = side < 0 ? geo.railL - 10 : geo.railR + 10;
    const xB = xT + side * 7;
    const xS = xT + side * 20;              // tip of the size symbol
    g.appendChild(el('polyline', { points: `${xT},${yy} ${xB},${yy} ${xS},${pp}`,
        fill: 'none', stroke: lead, 'stroke-width': 1, class: 'tg-lead' }));
    const sym = M.sizeClass(f.type, f.eng);
    g.appendChild(sizeSymbol(sym, xS + side * 2, pp, -side, lead));

    // Callsign with its scheduling symbols: m manual, [ ] suspended, ? stale ETA, NF no meter fix.
    let cs = f.aid;
    if (key === 'sta' && f.suspended) cs = '[' + cs + ']';
    if (key === 'sta' && f.manual) cs = 'm' + cs;
    if (String(f.status || '').toUpperCase() === 'LOST') cs = '?' + cs;
    if (key === 'sta' && it.nf) cs += ' NF';
    const xText = xS + side * 13;
    const anchor = side < 0 ? 'end' : 'start';
    const wText = cs.length * CHAR_W;
    const rev = state.pick === f.aid || !!(state.found && state.found.has(f.aid));
    if (rev) {   // reverse video: the TGUI's highlight for a picked or found flight
        g.appendChild(el('rect', { x: side < 0 ? xText - wText - 1 : xText - 1, y: pp - 7,
            width: wText + 2, height: 14, fill: color, class: 'tg-rev' }));
    }
    g.appendChild(el('text', { x: xText, y: pp + 4, 'text-anchor': anchor, fill: rev ? '#000' : color,
        class: 'cs' }, cs));

    // Delay notation: its own column at the outside edge of the STA side.
    if (key === 'sta') {
        const n = M.delayNote(delayOf(it));
        if (n) {
            const xd = staOnRight ? geo.W - 4 : 4;
            g.appendChild(el('text', { x: xd, y: pp + 4, 'text-anchor': staOnRight ? 'end' : 'start',
                class: 'dly ' + n.cls }, n.text));
        }
    }
}

function drawColumn(t, idx, W, H, t0, t1) {
    const svg = el('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'tg-svg' });
    const top = 8, bot = H - 40;                  // the bottom 40 px carry the timeline's labels
    const yOf = v => bot - (v - t0) / (t1 - t0) * (bot - top);
    const ax = Math.round(W / 2);
    const railL = ax - 11.5, railR = ax + 11.5;
    const geo = { railL, railR, W };

    // The timeline: two rails, a short tick outside each every minute and a longer one every five,
    // the five-minute numbers between the rails (two digits, minutes after the hour, not minutes
    // to go), and the hour over its 00.
    svg.appendChild(el('line', { x1: railL, x2: railL, y1: top, y2: bot, class: 'tg-rail' }));
    svg.appendChild(el('line', { x1: railR, x2: railR, y1: top, y2: bot, class: 'tg-rail' }));
    const m0 = Math.ceil(t0 / 60000) * 60000;
    for (let m = m0; m <= t1; m += 60000) {
        const y = Math.round(yOf(m)) + 0.5;
        const min = new Date(m).getUTCMinutes();
        const five = min % 5 === 0;
        const len = five ? 8 : 4;
        svg.appendChild(el('line', { x1: railL - len, x2: railL, y1: y, y2: y, class: 'tg-tick' }));
        svg.appendChild(el('line', { x1: railR, x2: railR + len, y1: y, y2: y, class: 'tg-tick' }));
        if (five && y > top + 8 && y < bot - 6) {
            svg.appendChild(el('text', { x: ax, y: y + 4, class: 'tg-min', 'text-anchor': 'middle' },
                String(min).padStart(2, '0')));
            if (min === 0 && y > top + 22) svg.appendChild(el('text', { x: ax, y: y - 9, class: 'tg-min tg-hr',
                'text-anchor': 'middle' }, String(new Date(m).getUTCHours()).padStart(2, '0')));
        }
    }
    // Reference line: now, at the reference point.
    const yn = Math.round(yOf(now())) + 0.5;
    svg.appendChild(el('line', { x1: railL - 14, x2: railR + 14, y1: yn, y2: yn, class: 'tg-refline' }));

    const leftKey = state.left, rightKey = state.left === 'eta' ? 'sta' : 'eta';
    const staOnRight = rightKey === 'sta';

    // Freeze horizons, on the STA side: one mark for jets, one for props (stream classes split
    // that way). Estimated, see TguiModel.estimateHorizon.
    const fh = [];
    for (const prop of [false, true]) {
        const samples = t.items.filter(it => M.isProp(it.f.eng) === prop && !isNaN(it.eta) && !isNaN(it.sta))
            .map(it => ({ lead: (it.eta - now()) / 60000, frozen: it.frozen }));
        const h = M.estimateHorizon(samples);
        if (h != null && h * 60000 <= t1 - now()) fh.push({ prop, h });
    }
    for (const { prop, h } of fh) {
        const y = Math.round(yOf(now() + h * 60000)) + 0.5;
        const x0 = staOnRight ? railR + 2 : railL - 2, x1 = staOnRight ? railR + 11 : railL - 11;
        const ln = el('line', { x1: x0, x2: x1, y1: y, y2: y, class: 'tg-fh' + (prop ? ' prop' : '') });
        ln.appendChild(el('title', {}, `Freeze horizon, ${prop ? 'props' : 'jets'}: about ${Math.round(h)} min ` +
            `(estimated from which STAs on this timeline are frozen; the real setting is site adaptation)`));
        svg.appendChild(ln);
    }

    // Tags.
    for (const [side, key] of [[-1, leftKey], [1, rightKey]]) {
        const list = [];
        for (const it of t.items) {
            const v = it[key];
            if (isNaN(v) || v < t0 || v > t1) continue;
            list.push({ ...it, t: v });
        }
        for (const p of M.placeTags(list, yOf, TAG_H)) {
            if (p.py < top - 2) continue;            // pushed off the top: past the range
            const f = p.it.f;
            const cls = ['tg-tag', key,
                state.hover === f.aid ? 'hov' : ''].join(' ');
            const g = el('g', { class: cls, 'data-aid': f.aid });
            drawTag(g, p, key, side, geo, staOnRight);
            svg.appendChild(g);
        }
    }

    // Labels under the reference line, the TGUI's two rows: what feeds the timeline on each side
    // with the timeline's number boxed between them, then the runways and the reference type.
    let feed, sub;
    if (state.mode === 'rwy') {
        const fixes = [...new Set(t.items.map(it => (it.f.chain || []).find(l => l.staRwy)?.meterFix).filter(Boolean))];
        feed = fixes.length && fixes.length <= 3 ? fixes.join(',') : 'ALL MFX';
        sub = t.label;
    } else if (state.mode === 'mfx') {
        feed = t.label; sub = 'ALL RWY';
    } else {
        feed = t.label; sub = t.sub;
    }
    const lx = railL - 16, rx = railR + 16;
    const y1 = bot + 16, y2 = bot + 32;
    svg.appendChild(el('text', { x: lx, y: y1, class: 'tg-lbl', 'text-anchor': 'end' }, feed));
    svg.appendChild(el('text', { x: rx, y: y1, class: 'tg-lbl', 'text-anchor': 'start' }, feed));
    // The number at the base opens that timeline's Timeline Controls (TI 6480.10 3.2).
    const num = el('g', { class: 'tg-num', 'data-tl': t.key });
    num.appendChild(el('rect', { x: ax - 9, y: y1 - 12, width: 18, height: 15, class: 'tg-numbox' }));
    num.appendChild(el('text', { x: ax, y: y1, class: 'tg-lbl', 'text-anchor': 'middle' }, String(idx)));
    num.appendChild(el('title', {}, 'Timeline Controls'));
    svg.appendChild(num);
    svg.appendChild(el('text', { x: lx, y: y2, class: 'tg-lbl', 'text-anchor': 'end' }, sub));
    svg.appendChild(el('text', { x: rx, y: y2, class: 'tg-lbl', 'text-anchor': 'start' }, sub));
    svg.appendChild(el('text', { x: ax, y: y2, class: 'tg-reftype', 'text-anchor': 'middle' }, t.ref));
    return svg;
}

// ── page ────────────────────────────────────────────────────────────────────

function render() {
    if (!board) return;
    const t0 = now() - state.off * 60000, t1 = now() + state.win * 60000;
    const all = timelines();
    renderChips(all, t0, t1);
    const sel = state.sel[state.mode];
    const cols = [...all.values()].filter(t => sel.has(t.key))
        .sort((a, b) => a.key.localeCompare(b.key));

    const wrap = $('tg-wrap');
    const H = Math.max(300, window.innerHeight - wrap.getBoundingClientRect().top - 6);
    const avail = wrap.clientWidth - 4;
    // TGUI columns are narrow, six to a screen. Below ~280 px an eight-character callsign plus
    // NF and its delay no longer fit; narrow screens get one column at a time and scroll sideways.
    const W = !cols.length ? 0
        : avail < 600 ? Math.max(290, avail - 8)
        : Math.max(280, Math.min(380, Math.floor(avail / cols.length) - 2));

    const frag = document.createDocumentFragment();
    let shown = 0;
    cols.forEach((t, i) => {
        for (const it of t.items) {
            const v = isNaN(it.sta) ? it.eta : it.sta;
            if (v >= t0 && v <= t1) shown++;
        }
        const col = document.createElement('div');
        col.className = 'tg-col';
        col.style.width = W + 'px';
        const side = k => `<span class="tg-sidek">${k.toUpperCase()}</span>`;
        col.innerHTML = `<div class="tg-head">${side(state.left)}
            <span class="tg-stats"></span>
            ${side(state.left === 'eta' ? 'sta' : 'eta')}</div>`;
        col.appendChild(drawColumn(t, i + 1, W, H - 22, t0, t1));
        frag.appendChild(col);
    });
    wrap.replaceChildren(frag);
    // The window's own title and its message line, as on the TGUI ("Timelines for TMA ..."
    // above the clock and "PHL  27R_35 / UR"): the airport, its runway configuration, the mode.
    const cfgName = board && (board.activeConfigs || [])[0] && board.activeConfigs[0].cfg;
    $('tg-wm').textContent = 'Timelines for TMA ' + APT;
    // The checked airports of the Airport Configuration Summary (F7), this one by default.
    const summary = window.TguiReports ? window.TguiReports.summaryLine() : APT + '  ' + (cfgName || '');
    $('tg-cfg').textContent = summary + ' / ' + ({ rwy: 'RWY', mfx: 'MFX', pt: 'ALL' }[state.mode] || '');
    if (!cols.length) wrap.innerHTML = '<div class="tg-empty">No timelines displayed. Display &gt; Timeline Setup (F9).</div>';
    renderSS();

    const omitted = state.mode === 'rwy'
        ? (board.flights || []).filter(f => !f.staRwy && !f.etaRwy).length : 0;
    $('tg-count').textContent = `${board.metered} metered · ${shown} on screen` +
        (omitted ? ` · ${omitted} with no runway schedule yet` : '');
    renderPop();
}

// ── Motif windows ───────────────────────────────────────────────────────────
// Every TGUI window is its own movable Motif window over the timelines (TI 6480.10 ch. 2).
// Positions persist per window; Esc or Alt+F4 closes the one in front.

const WIN_KEY = 'tgui.win.v1';
let winPos = {};
try { winPos = JSON.parse(localStorage.getItem(WIN_KEY) || '{}') || {}; } catch (e) { winPos = {}; }
let zTop = 20;
const DEFAULT_POS = {
    'w-ss': [40, 70], 'w-setup': [90, 110], 'w-ctl': [140, 150], 'w-find': [120, 90],
    'tg-pop': [null, 80], 'w-help': [60, 60],
    'w-graph': [30, 40], 'w-gsetup': [120, 60], 'w-plot': [200, 80],
    'w-tc': [60, 120], 'w-tcs': [160, 90], 'w-tch': [100, 60], 'w-drs': [140, 100], 'w-drv': [80, 50],
    'w-drn': [null, 120], 'w-acs': [50, 50],
};

function saveWinPos() { try { localStorage.setItem(WIN_KEY, JSON.stringify(winPos)); } catch (e) {} }

function place(w) {
    const p = winPos[w.id] || DEFAULT_POS[w.id] || [80, 80];
    let [x, y] = p;
    if (x == null) x = window.innerWidth - w.offsetWidth - 30;
    x = Math.max(0, Math.min(x, window.innerWidth - 60));
    y = Math.max(0, Math.min(y, window.innerHeight - 30));
    w.style.left = x + 'px';
    w.style.top = y + 'px';
}

function raise(w) { w.style.zIndex = ++zTop; }

function openWin(id) {
    const w = $(id);
    const was = !w.hidden;
    w.hidden = false;
    if (!was) place(w);
    raise(w);
    if (id === 'w-ss') { try { localStorage.setItem('tgui.ss', '1'); } catch (e) {} }
    return w;
}

function closeWin(w) {
    if (typeof w === 'string') w = $(w);
    if (!w || w.hidden) return;
    w.hidden = true;
    if (w.id === 'tg-pop') { state.pick = null; render(); }
    if (w.id === 'w-ss') { try { localStorage.setItem('tgui.ss', '0'); } catch (e) {} }
}

function topWin() {
    let best = null;
    document.querySelectorAll('.mo-win').forEach(w => {
        if (!w.hidden && (!best || (+w.style.zIndex || 0) > (+best.style.zIndex || 0))) best = w;
    });
    return best;
}

document.addEventListener('pointerdown', e => {
    const w = e.target.closest('.mo-win');
    if (w) raise(w);
    if (!e.target.closest('.mo-menu') && !e.target.closest('.mo-mb')) hideMenu();
    const t = e.target.closest('.mo-title');
    if (!t || !w || e.button !== 0) return;
    e.preventDefault();
    const r = w.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = ev => {
        w.style.left = Math.max(0, Math.min(ev.clientX - dx, window.innerWidth - 60)) + 'px';
        w.style.top = Math.max(0, Math.min(ev.clientY - dy, window.innerHeight - 24)) + 'px';
    };
    const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        winPos[w.id] = [parseInt(w.style.left, 10), parseInt(w.style.top, 10)];
        saveWinPos();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
});

document.addEventListener('click', e => {
    if (e.target.closest('[data-close]')) closeWin(e.target.closest('.mo-win'));
    else if (e.target.closest('[data-help]')) openHelp();
});

// ── pull-down and pop-up menus ──────────────────────────────────────────────
// The Status and Schedule window's two menus, with the real items in the manual's order.
// Items this read-only display can carry out are live; the rest are grayed, as a TGUI grays
// what a position may not use. Accelerators are the manual's.

const MENUS = {
    control: [
        ['QuickSet'], ['Find Aircraft', '@', () => openFind()],
        ['Airport Configuration Summary', 'F7', () => window.TguiReports.acs()],
        ['Freeze Horizons'], ['Special Use Airspace'], ['Delay Reporting', 'F6', () => window.TguiReports.delaySettings()],
        ['Print/View Delay Report', '', () => window.TguiReports.delayReport()], ['System Settings Recording'], ['Print/View System Settings'],
    ],
    display: [
        ['Graphs', 'F2', () => window.TguiGraph.open()], ['Internal Departures'], ['Traffic Count', 'F5', () => window.TguiReports.count()],
        ['Aircraft Data', 'Ctrl+A', () => openPop()], ['Browse Aircraft'], ['Local Display'],
        ['Remote Display'], ['Timeline Setup', 'F9', () => openWin('w-setup')],
        ['Graph Setup', 'Shift+F2', () => window.TguiGraph.setup()],
    ],
};

// Right-click on a tag: the Scheduling pop-up menu (TI 6480.10 4.3). Every item changes the
// schedule, and nothing here writes back to TBFM, so all of them are grayed.
const SCHED_MENU = [
    ['Reschedule'], ['Broadcast'], ['Suspend'], ['Freeze'], ['Priority'], ['Reset'], ['Runway'],
    ['Allocate Runway'], ['Propose MFX'], ['Find First Slot'], ['AutoSwap'], ['Departure Runway'],
    ['Swap'], ['ETD Hovering'], ['Schedule a Departure'],
];

let menuItems = [];
function showMenu(items, x, y, title) {
    const m = $('mo-menu');
    menuItems = items;
    m.innerHTML = (title ? `<div class="mo-mtitle">${esc(title)}</div>` : '') +
        items.map((it, i) => `<div class="mo-mi${it[2] ? '' : ' off'}" data-i="${i}"><span>${esc(it[0])}</span>` +
            `<span class="mo-acc">${esc(it[1] || '')}</span></div>`).join('');
    m.hidden = false;
    m.style.zIndex = ++zTop + 100;
    m.style.left = Math.min(x, window.innerWidth - m.offsetWidth - 4) + 'px';
    m.style.top = Math.min(y, window.innerHeight - m.offsetHeight - 4) + 'px';
}
function hideMenu() { $('mo-menu').hidden = true; document.querySelectorAll('.mo-mb.on').forEach(b => b.classList.remove('on')); }

$('mo-menu').addEventListener('click', e => {
    const mi = e.target.closest('.mo-mi');
    if (!mi || mi.classList.contains('off')) return;
    const it = menuItems[+mi.dataset.i];
    hideMenu();
    if (it && it[2]) it[2]();
});

document.querySelectorAll('.mo-mb').forEach(b => b.addEventListener('click', e => {
    const open = b.classList.contains('on');
    hideMenu();
    if (open) return;
    b.classList.add('on');
    const r = b.getBoundingClientRect();
    showMenu(MENUS[b.dataset.menu], r.left, r.bottom);
}));

// ── Status and Schedule (F1) ────────────────────────────────────────────────

function renderSS() {
    if (!board || $('w-ss').hidden) return;
    const cfg = (board.activeConfigs || [])[0];
    const aar = (board.rates || []).filter(r => r.kind === 'aar' || r.kind === 'tar');
    const rate = r => r.rate == null ? '--' : r.restricted ? String(r.rate) : 'NONE';
    const age = lastOk ? Math.round((Date.now() - lastOk) / 1000) : null;
    const row = (k, v) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`;
    $('ss-body').innerHTML = `<table class="mo-kv">
        ${row('TMA', esc(APT) + (board.tracon ? ' / ' + esc(board.tracon) : ''))}
        ${row('Configuration', cfg ? esc(cfg.cfg) : '--')}
        ${row('Acceptance', aar.length ? aar.map(r => `${esc(r.kind.toUpperCase())} ${esc(r.id)} ${esc(rate(r))}`).join('<br>') : '--')}
        ${row('Scheduled', `${board.metered} (${board.arriving} to runway)`)}
        ${row('Delayed', `${board.delayed} · ${board.delayMin} min total · max ${board.maxDelayMin}`)}
        ${row('Frozen / Suspended', `${board.frozen} / ${board.suspended}`)}
        ${row('Centers', esc((board.centers || []).join(' ')) || '--')}
        ${row('Data', age == null ? '--' : age < 30 ? 'current' : `<span class="mo-warn">delayed ${age} s</span>`)}
    </table>`;
}

// ── Aircraft Data (click a tag, Ctrl+A) ─────────────────────────────────────

function openPop(aid) {
    if (aid) state.pick = aid;
    if (!state.pick) { openFind('Aircraft Data'); return; }
    openWin('tg-pop');
    renderPop();
    render();
}

function renderPop() {
    const pop = $('tg-pop');
    if (pop.hidden) return;
    const f = state.pick && board && (board.flights || []).find(x => x.aid === state.pick);
    const dly = d => d == null ? '' : (d > 0 ? '+' : '') + d.toFixed(1);
    if (!f) {
        pop.innerHTML = `<div class="mo-title">Aircraft Data</div><div class="mo-body">` +
            `${esc(state.pick || '')} is no longer scheduled.</div>` +
            `<div class="mo-btns"><button type="button" class="mo-btn" data-close>Close</button></div>`;
        return;
    }
    pop.innerHTML = `<div class="mo-title">Aircraft Data: ${esc(f.aid)}</div>
        <div class="mo-body"><table class="mo-kv">
        <tr><th>ACID</th><td>${esc(f.aid)}</td><th>Type</th><td>${esc(f.type || '')}</td></tr>
        <tr><th>Origin</th><td>${esc(f.dep || '?')}</td><th>Dest</th><td>${esc(f.apt)}</td></tr>
        <tr><th>Status</th><td>${esc(f.status || '')}</td><th>Runway</th><td>${esc(f.rwy || '')}</td></tr>
        ${f.staRwy ? `<tr><th>STA RWY</th><td>${hhmmss(ms(f.staRwy))}</td><th>ETA RWY</th><td>${f.etaRwy ? hhmmss(ms(f.etaRwy)) : '--'}</td></tr>` : ''}
        <tr><th>Sched</th><td colspan="3">${[f.frozen && 'FROZEN', f.suspended && 'SUSPENDED', f.manual && 'MANUAL'].filter(Boolean).join(' ') || 'UNFROZEN'}${f.trackedBy ? ' · tracked by ' + esc(f.trackedBy) : ''}</td></tr>
        </table>
        <table class="tg-chain"><tr><th>CTR</th><th>POINT</th><th>STA</th><th>ETA</th><th>DLY</th></tr>
        ${(f.chain || []).map(l => `<tr><td>${esc(l.ctr)}</td><td>${esc(l.point || '')}</td>
            <td>${l.sta ? hhmm(ms(l.sta)) : ''}</td><td>${l.eta ? hhmm(ms(l.eta)) : ''}</td>
            <td class="num">${dly(l.delayMin)}${l.frozen ? ' F' : ''}</td></tr>`).join('')}</table>
        ${f.route ? `<div class="tg-route">${esc(f.route)}</div>` : ''}
        </div><div class="mo-btns"><button type="button" class="mo-btn" data-close>Close</button></div>`;
}

// ── Timeline Controls (the number under a timeline) ─────────────────────────

let ctlKey = null;
function openCtl(key) {
    ctlKey = key;
    const all = timelines();
    const sel = state.sel[state.mode] || new Set();
    const opts = [...all.values()].sort((a, b) => a.key.localeCompare(b.key));
    $('ctl-tl').innerHTML = opts.map(t => `<option value="${esc(t.key)}"${t.key === key ? ' selected' : ''}>` +
        `${esc(state.mode === 'rwy' ? 'RWY ' + t.label : t.key)}${sel.has(t.key) && t.key !== key ? ' (shown)' : ''}</option>`).join('');
    const cols = [...all.values()].filter(t => sel.has(t.key)).sort((a, b) => a.key.localeCompare(b.key));
    const idx = cols.findIndex(t => t.key === key) + 1;
    $('ctl-title').textContent = `Timeline Controls: ${idx || ''}`;
    const t = all.get(key);
    const t0 = now(), n15 = t ? inWindow(t, t0, t0 + 15 * 60000) : 0, n60 = t ? inWindow(t, t0, t0 + 60 * 60000) : 0;
    $('ctl-info').textContent = t ? `${t.items.length} scheduled · next 15 min ${n15} · next 60 min ${n60} · ` +
        `reference ${t.ref}${t.sub ? ' · ' + t.sub : ''}` : '';
    openWin('w-ctl');
}
$('ctl-apply').onclick = () => {
    const v = $('ctl-tl').value;
    const sel = state.sel[state.mode] || new Set();
    if (v && v !== ctlKey) { if (ctlKey) sel.delete(ctlKey); sel.add(v); }
    state.sel[state.mode] = sel;
    state.chosen.add(state.mode);
    saveUrl(); render(); openCtl(v);
};
$('ctl-remove').onclick = () => {
    const sel = state.sel[state.mode];
    if (sel && ctlKey) sel.delete(ctlKey);
    state.chosen.add(state.mode);
    saveUrl(); closeWin('w-ctl'); render();
};

// ── Find Aircraft (@) ───────────────────────────────────────────────────────
// Highlights the flight's tags on every timeline for a while, as the TGUI does.

let findThen = null, foundTimer = 0;
function openFind(then) {
    findThen = then || null;
    $('find-msg').textContent = '';
    openWin('w-find');
    $('tg-q').focus();
    $('tg-q').select();
}
function doFind() {
    const q = $('tg-q').value.trim().toUpperCase();
    if (!q || !board) return;
    const hits = (board.flights || []).filter(f => f.aid && f.aid.toUpperCase().includes(q));
    if (!hits.length) { $('find-msg').textContent = `${q} NOT FOUND`; return; }
    const exact = hits.find(f => f.aid.toUpperCase() === q);
    if (findThen === 'Aircraft Data') {
        closeWin('w-find');
        openPop((exact || hits[0]).aid);
        return;
    }
    state.found = new Set((exact ? [exact] : hits).map(f => f.aid));
    $('find-msg').textContent = exact ? '' : `${hits.length} found`;
    clearTimeout(foundTimer);
    foundTimer = setTimeout(() => { state.found = null; render(); }, 15000);
    closeWin('w-find');
    render();
}
$('find-go').onclick = doFind;
$('tg-q').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doFind(); } });

// ── Help (F12) ──────────────────────────────────────────────────────────────

function openHelp() { openWin('w-help'); }

// ── timelines: pointer ──────────────────────────────────────────────────────

$('tg-wrap').addEventListener('click', e => {
    const n = e.target.closest('.tg-num');
    if (n) { openCtl(n.dataset.tl); return; }
    const g = e.target.closest('.tg-tag');
    if (g) openPop(g.dataset.aid);
});
$('tg-wrap').addEventListener('contextmenu', e => {
    const g = e.target.closest('.tg-tag');
    e.preventDefault();
    if (g) showMenu(SCHED_MENU, e.clientX, e.clientY, g.dataset.aid);
    else if (e.target.closest('.tg-svg')) showMenu([['Create Slot']], e.clientX, e.clientY);
});
$('tg-wrap').addEventListener('mouseover', e => {
    const g = e.target.closest('.tg-tag');
    const aid = g ? g.dataset.aid : null;
    if (aid === state.hover) return;
    state.hover = aid;
    // Highlight the same flight wherever it appears, without a full redraw.
    document.querySelectorAll('.tg-tag.hov').forEach(n => n.classList.remove('hov'));
    if (aid) document.querySelectorAll(`.tg-tag[data-aid="${CSS.escape(aid)}"]`).forEach(n => n.classList.add('hov'));
});
$('tg-ssbtn').onclick = () => { $('w-ss').hidden ? (openWin('w-ss'), renderSS()) : closeWin('w-ss'); };

// What the load graphs (tgui-graph.js) read from this page.
window.TguiHost = {
    board: () => board, now, openWin, closeWin, terminalLink, isTracked, esc, ms,
    apt: APT, rerender: () => render(),
};

// ── keys (TI 6480.10 Table 2-11: F1 Status and Schedule, F2 Graphs, Shift+F2 Graph Setup,
//    F5 Traffic Count, F6 Delay Reporting Settings, F7 Airport Summary, F9 Timeline Setup;
//    @ Find, Ctrl+A Aircraft Data, F12 Help, Alt+F4 close) ───────────────────────────────

document.addEventListener('keydown', e => {
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
    if (e.key === 'Escape' || (e.altKey && e.key === 'F4')) {
        if (!$('mo-menu').hidden) { hideMenu(); e.preventDefault(); return; }
        const w = topWin();
        if (w) { closeWin(w); e.preventDefault(); }
        return;
    }
    if (e.key === 'F1') { e.preventDefault(); openWin('w-ss'); renderSS(); }
    else if (e.key === 'F2' && e.shiftKey) { e.preventDefault(); window.TguiGraph.setup(); }
    else if (e.key === 'F2') { e.preventDefault(); window.TguiGraph.open(); }
    else if (e.key === 'F5') { e.preventDefault(); window.TguiReports.count(); }
    else if (e.key === 'F6') { e.preventDefault(); window.TguiReports.delaySettings(); }
    else if (e.key === 'F7') { e.preventDefault(); window.TguiReports.acs(); }
    else if (e.key === 'F9') { e.preventDefault(); openWin('w-setup'); }
    else if (e.key === 'F12') { e.preventDefault(); openHelp(); }
    else if (e.ctrlKey && !e.altKey && (e.key === 'a' || e.key === 'A') && !typing) { e.preventDefault(); openPop(); }
    else if (e.key === '@' && !typing) { e.preventDefault(); openFind(); }
});

// ── controls ────────────────────────────────────────────────────────────────

function saveUrl() {
    const p = new URLSearchParams();
    if (state.mode !== 'rwy') p.set('mode', state.mode);
    if (state.win !== 60) p.set('win', state.win);
    if (state.off) p.set('off', state.off);
    if (state.left !== 'eta') p.set('left', state.left);
    const sel = state.sel[state.mode];
    if (sel && sel.size) p.set('tl', [...sel].join(','));
    const qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
    try {
        const all = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}') || {};
        const selOut = {};
        // Only timelines the user picked: a default chosen while traffic was light would
        // otherwise be kept as if it were a choice.
        for (const m of state.chosen) if (state.sel[m]) selOut[m] = [...state.sel[m]];
        all[APT] = { mode: state.mode, win: state.win, off: state.off, left: state.left, sel: selOut };
        localStorage.setItem(VIEW_KEY, JSON.stringify(all));
    } catch (e) { /* private window */ }
}

$('tg-mode').value = state.mode;
$('tg-win').value = String(state.win);
$('tg-off').value = String(state.off);
$('tg-left').value = state.left;
$('tg-mode').onchange = e => { state.mode = e.target.value; saveUrl(); render(); };
$('tg-win').onchange = e => { state.win = +e.target.value; saveUrl(); render(); };
$('tg-off').onchange = e => { state.off = +e.target.value; saveUrl(); render(); };
$('tg-left').onchange = e => { state.left = e.target.value; saveUrl(); render(); };
window.addEventListener('resize', () => render());

document.title = `Timelines for TMA ${APT}`;
$('tg-wm').textContent = 'Timelines for TMA ' + APT;

$('tg-note').innerHTML =
    `<p>Each column is one TBFM timeline, time running up from now (the reference line). Numbers are ` +
    `minutes after the hour, not minutes to go. <span class="k-eta">Green</span> tags are ETAs, ` +
    `<span class="k-unfrz">yellow</span> STAs can still be rescheduled, <span class="k-frz">blue</span> ` +
    `STAs are frozen. The symbol by the callsign is the wake class: filled bar small, &gt; large, ` +
    `filled triangle heavy, hollow triangle B757. An <span class="k-orange">orange</span> symbol and ` +
    `leader mean TBFM has no radar track on the flight yet. The number after an STA is its delay in ` +
    `minutes: <span class="d-green">green</span> up to 5, <span class="d-yellow">yellow</span> 6-10, ` +
    `<span class="d-orange">orange</span> 11-14, <span class="d-red">red</span> 15 or more, ` +
    `<span class="d-gray">gray</span> ahead of schedule (x is 10 or more ahead, ++ over 99). ` +
    `m is a manual schedule, [ ] suspended, ? a lost track, NF no meter fix in the flight plan.</p>` +
    `<p><span class="k-fh">Short marks</span> beside the STA side are the jet and prop freeze horizons, ` +
    `<b>estimated</b> from which STAs are frozen: the real setting is site adaptation and is not in ` +
    `the feed, and so are the exact colors, priority (PR) and broadcast (!) state.</p>` +
    `<p>The green button at top left (F1) opens Status and Schedule, whose Control and Display menus ` +
    `hold Find Aircraft (@), Aircraft Data (Ctrl+A), Timeline Setup (F9), Graphs (F2), Graph Setup ` +
    `(Shift+F2), Traffic Count (F5), Delay Reporting (F6), Print/View Delay Report and the Airport ` +
    `Configuration Summary (F7). Delay reports and the past 24 hours of traffic counts come from ` +
    `recorded flights, so they reach back only to when recording began. Click a timeline's number ` +
    `for its Timeline Controls, click a tag for Aircraft Data, right-click a tag for the Scheduling ` +
    `menu. Esc or Alt+F4 closes the window in front. This display is read only: scheduling actions ` +
    `are grayed. A yellow X on the message line means the data is delayed, a red X that it failed.</p>` +
    `<p>Data is TBFM MIS, refreshed every 10 s.</p>`;

// The message line's X (TI 6480.10 Figs 3-1 and 3-2): yellow for delayed data, red for an
// update failure.
function setX(kind, why) {
    const x = $('tg-xbox');
    x.hidden = !kind;
    x.className = 'tg-x' + (kind ? ' ' + kind : '');
    x.textContent = kind ? 'X' : '';
    x.title = why || '';
}

async function load() {
    try {
        const r = await fetch(`/api/tbfm/airport/${encodeURIComponent(APT)}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(r.status);
        const d = await r.json();
        if (d.ts) clockOffset = Date.parse(d.ts) - Date.now();
        board = d;
        lastOk = Date.now();
        setX(null);
        render();
        renderPop();
        window.TguiGraph?.render();
        window.TguiReports?.render();
    } catch (e) {
        if (lastOk) setX(Date.now() - lastOk > 60000 ? 'red' : 'yellow',
            `No update for ${Math.round((Date.now() - lastOk) / 1000)} s`);
        else setX('red', 'Update failure');
        if (!board) $('tg-wrap').innerHTML = `<div class="tg-empty">No TBFM data for ${esc(APT)}.</div>`;
    }
}

// Status and Schedule opens on a first visit so the menus are found; closing it is remembered.
let ssPref = null;
try { ssPref = localStorage.getItem('tgui.ss'); } catch (e) {}
if (ssPref !== '0') openWin('w-ss');

load();
SwimLive.every(load, 10000);
// The axis moves with the clock between refreshes, so "now" never sits still on screen.
setInterval(() => { if (board) render(); }, 2000);
// The TGUI's clock, top left: HHMM:SS UTC.
function tick() { const d = hhmmss(now()); $('tg-clock').textContent = d.slice(0, 2) + d.slice(3, 5) + d.slice(5); }
tick();
setInterval(tick, 1000);
