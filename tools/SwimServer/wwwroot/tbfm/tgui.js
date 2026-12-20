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
const PAST_MIN = 0;           // the base of the ladder is "now"
const TAG_H = 15;             // one tag line, px
const SVGNS = 'http://www.w3.org/2000/svg';
const M = window.TguiModel;

let board = null;
let clockOffset = 0;          // server clock minus ours, so "now" is the feed's now
let lastOk = 0;
const params = new URLSearchParams(location.search);
const state = {
    mode: params.get('mode') || 'rwy',
    win: +params.get('win') || 60,
    left: params.get('left') === 'sta' ? 'sta' : 'eta',
    sel: { rwy: null, mfx: null, pt: null },   // null = not chosen yet, pick defaults
    q: '',
    hover: null,
    pick: null,
};
if (params.get('tl')) state.sel[state.mode] = new Set(params.get('tl').split(',').filter(Boolean));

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

function matches(f) {
    if (!state.q) return true;
    const q = state.q;
    return [f.aid, f.type, f.dep].some(v => v && String(v).toUpperCase().includes(q));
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
    if (state.pick === f.aid) {   // reverse video, the TGUI's highlight for a picked flight
        g.appendChild(el('rect', { x: side < 0 ? xText - wText - 1 : xText - 1, y: pp - 7,
            width: wText + 2, height: 14, fill: color, class: 'tg-rev' }));
    }
    g.appendChild(el('text', { x: xText, y: pp + 4, 'text-anchor': anchor, fill: state.pick === f.aid ? '#000' : color,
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
                matches(f) ? '' : 'dim',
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
    svg.appendChild(el('rect', { x: ax - 9, y: y1 - 12, width: 18, height: 15, class: 'tg-numbox' }));
    svg.appendChild(el('text', { x: ax, y: y1, class: 'tg-lbl', 'text-anchor': 'middle' }, String(idx)));
    svg.appendChild(el('text', { x: lx, y: y2, class: 'tg-lbl', 'text-anchor': 'end' }, sub));
    svg.appendChild(el('text', { x: rx, y: y2, class: 'tg-lbl', 'text-anchor': 'start' }, sub));
    svg.appendChild(el('text', { x: ax, y: y2, class: 'tg-reftype', 'text-anchor': 'middle' }, t.ref));
    return svg;
}

// ── page ────────────────────────────────────────────────────────────────────

function render() {
    if (!board) return;
    const t0 = now() - PAST_MIN * 60000, t1 = now() + state.win * 60000;
    const all = timelines();
    renderChips(all, t0, t1);
    const sel = state.sel[state.mode];
    const cols = [...all.values()].filter(t => sel.has(t.key))
        .sort((a, b) => a.key.localeCompare(b.key));

    const wrap = $('tg-wrap');
    const H = Math.max(360, window.innerHeight - wrap.getBoundingClientRect().top - 12);
    const avail = wrap.clientWidth - 4;
    // TGUI columns are narrow, six to a screen. Below ~280 px an eight-character callsign plus
    // NF and its delay no longer fit; narrow screens get one column at a time and scroll sideways.
    const W = !cols.length ? 0
        : avail < 600 ? Math.max(290, avail - 8)
        : Math.max(280, Math.min(380, Math.floor(avail / cols.length) - 2));

    const frag = document.createDocumentFragment();
    let shown = 0;
    cols.forEach((t, i) => {
        const n15 = inWindow(t, now(), now() + 15 * 60000), n60 = inWindow(t, now(), now() + 60 * 60000);
        let dly = 0;
        for (const it of t.items) {
            const v = isNaN(it.sta) ? it.eta : it.sta;
            if (v >= t0 && v <= t1) { shown++; const d = delayOf(it); if (d > 0) dly += d; }
        }
        const col = document.createElement('div');
        col.className = 'tg-col';
        col.style.width = W + 'px';
        const side = k => `<span class="tg-sidek">${k.toUpperCase()}</span>`;
        col.innerHTML = `<div class="tg-head">${side(state.left)}
            <span class="tg-stats" title="${esc(t.sub)}">15m <b>${n15}</b> · 60m <b>${n60}</b> · dly <b>${Math.round(dly)}</b>m</span>
            ${side(state.left === 'eta' ? 'sta' : 'eta')}</div>`;
        col.appendChild(drawColumn(t, i + 1, W, H - 22, t0, t1));
        frag.appendChild(col);
    });
    wrap.replaceChildren(frag);
    // The window's own title and its message line, as on the TGUI ("Timelines for TMA ..."
    // above the clock and "PHL  27R_35 / UR"): the airport, its runway configuration, the mode.
    const cfgName = board && (board.activeConfigs || [])[0] && board.activeConfigs[0].cfg;
    $('tg-wm').textContent = 'Timelines for TMA ' + APT;
    $('tg-cfg').textContent = APT + '  ' + (cfgName || '') + ' / '
        + ({ rwy: 'RWY', mfx: 'MFX', pt: 'ALL' }[state.mode] || '');
    if (!cols.length) wrap.innerHTML = '<div class="tg-empty">Pick a timeline above.</div>';

    const omitted = state.mode === 'rwy'
        ? (board.flights || []).filter(f => !f.staRwy && !f.etaRwy).length : 0;
    $('tg-count').textContent = `${board.metered} metered · ${shown} on screen` +
        (omitted ? ` · ${omitted} with no runway schedule yet` : '');
    renderPop();
}

// ── details popup ───────────────────────────────────────────────────────────

function renderPop() {
    const pop = $('tg-pop');
    const f = state.pick && board && (board.flights || []).find(x => x.aid === state.pick);
    if (!f) { pop.hidden = true; return; }
    const dly = d => d == null ? '' : (d > 0 ? '+' : '') + d.toFixed(1);
    pop.hidden = false;
    pop.innerHTML = `<div class="mo-title">Status and Schedule: ${esc(f.aid)}</div>
        <div class="mo-body"><div class="tg-pophead"><b>${esc(f.aid)}</b> ${esc(f.type || '')}
        <span class="dim">${esc(f.dep || '?')} &rarr; ${esc(f.apt)}</span></div>
        <div class="tg-popline">${esc(f.status || '')}${f.trackedBy ? ' · tracked by ' + esc(f.trackedBy) : ''}${f.rwy ? ' · RWY ' + esc(f.rwy) : ''}${f.frozen ? ' · frozen' : ''}${f.suspended ? ' · suspended' : ''}</div>
        ${f.staRwy ? `<div class="tg-popline">runway STA ${hhmmss(ms(f.staRwy))} · ETA ${f.etaRwy ? hhmmss(ms(f.etaRwy)) : '--'} · ${dly(f.rwyDelayMin)}</div>` : ''}
        <table class="tg-chain"><tr><th>CTR</th><th>POINT</th><th>STA</th><th>ETA</th><th>DLY</th></tr>
        ${(f.chain || []).map(l => `<tr><td>${esc(l.ctr)}</td><td>${esc(l.point || '')}</td>
            <td>${l.sta ? hhmm(ms(l.sta)) : ''}</td><td>${l.eta ? hhmm(ms(l.eta)) : ''}</td>
            <td class="num">${dly(l.delayMin)}${l.frozen ? ' F' : ''}</td></tr>`).join('')}</table>
        ${f.route ? `<div class="tg-route">${esc(f.route)}</div>` : ''}
        </div><div class="mo-btns"><a class="mo-btn" href="/track/${encodeURIComponent(f.aid)}">Track Flight</a>
        <button type="button" class="mo-btn" id="tg-x">Close</button></div>`;
    $('tg-x').onclick = () => { state.pick = null; render(); };
}

$('tg-wrap').addEventListener('click', e => {
    const g = e.target.closest('.tg-tag');
    state.pick = g ? g.dataset.aid : null;
    render();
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

// ── controls ────────────────────────────────────────────────────────────────

function saveUrl() {
    const p = new URLSearchParams();
    if (state.mode !== 'rwy') p.set('mode', state.mode);
    if (state.win !== 60) p.set('win', state.win);
    if (state.left !== 'eta') p.set('left', state.left);
    const sel = state.sel[state.mode];
    if (sel && sel.size) p.set('tl', [...sel].join(','));
    const qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
}

$('tg-mode').value = state.mode;
$('tg-win').value = String(state.win);
$('tg-left').value = state.left;
$('tg-mode').onchange = e => { state.mode = e.target.value; saveUrl(); render(); };
$('tg-win').onchange = e => { state.win = +e.target.value; saveUrl(); render(); };
$('tg-left').onchange = e => { state.left = e.target.value; saveUrl(); render(); };
$('tg-q').oninput = e => { state.q = e.target.value.trim().toUpperCase(); render(); };
window.addEventListener('resize', () => render());

$('title').textContent = `${APT} TIMELINE`;
document.title = `${APT} TBFM timeline`;
window.AptNav.render(APT, 'tgui');

$('tg-note').innerHTML =
    `Each column is one TBFM timeline, time running up from now (the reference line). Numbers are ` +
    `minutes after the hour, not minutes to go. <span class="k-eta">Green</span> tags are ETAs, ` +
    `<span class="k-unfrz">yellow</span> STAs can still be rescheduled, <span class="k-frz">blue</span> ` +
    `STAs are frozen. The symbol by the callsign is the wake class: filled bar small, &gt; large, ` +
    `filled triangle heavy, hollow triangle B757. An <span class="k-orange">orange</span> symbol and ` +
    `leader mean TBFM has no radar track on the flight yet. The number after an STA is its delay in ` +
    `minutes: <span class="d-green">green</span> up to 5, <span class="d-yellow">yellow</span> 6-10, ` +
    `<span class="d-orange">orange</span> 11-14, <span class="d-red">red</span> 15 or more, ` +
    `<span class="d-gray">gray</span> ahead of schedule (x is 10 or more ahead, ++ over 99). ` +
    `m is a manual schedule, [ ] suspended, ? a lost track, NF no meter fix in the flight plan. ` +
    `<span class="k-fh">Short marks</span> beside the STA side are the jet and prop freeze horizons, ` +
    `<b>estimated</b> from which STAs are frozen: the real setting is site adaptation and is not in ` +
    `the feed, and so are the exact colors, priority (PR) and broadcast (!) state. ` +
    `Data is TBFM MIS, refreshed every 10 s; click a tag for the flight's whole metering chain.`;

async function load() {
    try {
        const r = await fetch(`/api/tbfm/airport/${encodeURIComponent(APT)}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(r.status);
        const d = await r.json();
        if (d.ts) clockOffset = Date.parse(d.ts) - Date.now();
        board = d;
        lastOk = Date.now();
        $('status').textContent = 'live';
        $('status').classList.add('ok');
        if (window.AirportNames && !$('aptname').textContent) {
            AirportNames.lookup([APT]).then(() => {
                $('aptname').textContent = AirportNames.get(APT, null) || '';
            }).catch(() => {});
        }
        render();
    } catch (e) {
        $('status').textContent = lastOk ? 'stale' : 'no data';
        $('status').classList.remove('ok');
        if (!board) $('tg-wrap').innerHTML = `<div class="tg-empty">No TBFM data for ${esc(APT)}.</div>`;
    }
}

load();
setInterval(load, 10000);
// The axis moves with the clock between refreshes, so "now" never sits still on screen.
setInterval(() => { if (board) render(); }, 2000);
// The TGUI's clock, top left: HHMM:SS UTC.
function tick() { const d = hhmmss(now()); $('tg-clock').textContent = d.slice(0, 2) + d.slice(3, 5) + d.slice(5); }
tick();
setInterval(tick, 1000);
