// ─────────────────────────────────────────────────────────────────────────────
// TGUI-style timelines for one airport ("the ladder").
//
// Same data as the arrival board (/api/tbfm/airport/{apt}), drawn the way TBFM's own timeline
// display draws it: one vertical time axis per runway, meter fix or scheduled point, time running
// UP from "now" at the bottom, a flight's ETA on one side and its STA on the other. The gap between
// a flight's two tags is its delay, which is the thing the display exists to show at a glance.
//
// What this is not: a copy of the real TGUI's look. Its colors and tag fields are site-adapted and
// not published, so the colors here are our own and say so in the legend.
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
const TAG_H = 17;             // one tag line, px
const SVGNS = 'http://www.w3.org/2000/svg';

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

/** key → { key, label, sub, items:[{f, sta, eta}] } for the current mode. */
function timelines() {
    const out = new Map();
    const add = (key, label, sub, f, sta, eta) => {
        if (isNaN(sta) && isNaN(eta)) return;
        let t = out.get(key);
        if (!t) out.set(key, t = { key, label, sub, items: [] });
        t.items.push({ f, sta, eta });
    };
    for (const f of (board && board.flights) || []) {
        if (state.mode === 'rwy') {
            if (!f.staRwy && !f.etaRwy) continue;
            const r = f.rwy || '?';
            add(r, 'RWY ' + r, f.cfg || '', f, ms(f.staRwy), ms(f.etaRwy));
        } else if (state.mode === 'mfx') {
            const l = terminalLink(f);
            if (!l) continue;
            const name = l.meterFix || l.point || '?';
            add(name, name, l.point && l.point !== name ? 'scheduled at ' + l.point : (l.ctr || ''),
                f, ms(l.sta), ms(l.eta));
        } else {
            for (const l of f.chain || []) {
                if (l.point) add(l.ctr + ' ' + l.point, l.point, l.ctr + (l.pointType ? ' · ' + l.pointType : ''),
                    f, ms(l.sta), ms(l.eta));
                for (const [kind, a] of Object.entries(l.arcs || {})) {
                    if (!a || !a.name) continue;
                    add(l.ctr + ' ' + a.name, a.name, l.ctr + ' · ' + kind.toUpperCase(), f, ms(a.sta), ms(a.eta));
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
                title="${esc(t.sub)}">${esc(state.mode === 'pt' ? t.key : t.label)} <b>${n}</b></button>`).join('')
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

// TBFM's typ is equipment-suffixed and sometimes wake-prefixed: "A321/L", "H/B763/L". The type
// is the part that is not a one-letter code.
function acType(t) {
    return String(t || '').split('/').find(p => p.length > 1) || '';
}

function delayOf(it) {
    return (isNaN(it.sta) || isNaN(it.eta)) ? null : (it.sta - it.eta) / 60000;
}

function matches(f) {
    if (!state.q) return true;
    const q = state.q;
    return [f.aid, f.type, f.dep].some(v => v && String(v).toUpperCase().includes(q));
}

/**
 * Place tags on one side. Sorted bottom-up (earliest first, because time runs up), each tag is
 * pushed up past the one below it rather than drawn on top of it; a leader joins the tag to its
 * true time on the axis, so a pushed tag never misstates when the flight arrives.
 */
function placeTags(list, yOf) {
    const placed = [];
    let prev = Infinity;
    for (const it of list.sort((a, b) => a.t - b.t)) {
        const y = yOf(it.t);
        const py = Math.min(y, prev - TAG_H);
        placed.push({ it, y, py });
        prev = py;
    }
    return placed;
}

function drawColumn(t, W, H, t0, t1, refName, sideSub) {
    const svg = el('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'tg-svg' });
    const compact = W < 430;
    const top = 12, bot = H - 50;                 // the bottom 50 px carry the timeline's labels
    const yOf = v => bot - (v - t0) / (t1 - t0) * (bot - top);
    const ax = Math.round(W / 2);
    const half = compact ? 24 : 38;               // half the width of the minute strip
    const tick = compact ? 22 : 36;               // how far a five-minute line reaches outward
    const railL = ax - half + 0.5, railR = ax + half - 0.5;

    // Two rails with the minute strip between them, ticks on the outside of each: a long line
    // every five minutes, a short dash every minute. Minutes are labeled in the strip.
    svg.appendChild(el('line', { x1: railL, x2: railL, y1: top, y2: bot, class: 'tg-rail' }));
    svg.appendChild(el('line', { x1: railR, x2: railR, y1: top, y2: bot, class: 'tg-rail' }));
    const m0 = Math.ceil(t0 / 60000) * 60000;
    for (let m = m0; m <= t1; m += 60000) {
        const y = Math.round(yOf(m)) + 0.5;
        const min = new Date(m).getUTCMinutes();
        if (min % 5 === 0) {
            svg.appendChild(el('line', { x1: railL - tick, x2: railL, y1: y, y2: y, class: 'tg-tick5' }));
            svg.appendChild(el('line', { x1: railR, x2: railR + tick, y1: y, y2: y, class: 'tg-tick5' }));
            if (y > top + 20 && y < bot - 4) {
                svg.appendChild(el('text', { x: ax, y: y - 7, class: 'tg-min', 'text-anchor': 'middle' },
                    String(min).padStart(2, '0')));
                if (min === 0 && y < bot - 16) svg.appendChild(el('text', { x: ax, y: y + 13, class: 'tg-hr', 'text-anchor': 'middle' },
                    hhmm(m).replace(':', '') + 'Z'));
            }
        } else {
            const d = Math.round(tick * 0.45);
            svg.appendChild(el('line', { x1: railL - d - 5, x2: railL - 5, y1: y, y2: y, class: 'tg-tick' }));
            svg.appendChild(el('line', { x1: railR + 5, x2: railR + d + 5, y1: y, y2: y, class: 'tg-tick' }));
        }
    }
    // Base line at "now", spanning both tick fields.
    const yn = Math.round(yOf(now())) + 0.5;
    svg.appendChild(el('line', { x1: railL - tick, x2: railR + tick, y1: yn, y2: yn, class: 'tg-base' }));

    // Labels under the ladder: the reference point in the middle, each side's time and stream.
    const leftKey = state.left, rightKey = state.left === 'eta' ? 'sta' : 'eta';
    const lx = (railL - tick) / 2, rx = (railR + tick + W) / 2;
    svg.appendChild(el('text', { x: ax, y: bot + 20, class: 'tg-ref', 'text-anchor': 'middle' }, refName));
    svg.appendChild(el('text', { x: lx, y: bot + 20, class: 'tg-side', 'text-anchor': 'middle' }, leftKey.toUpperCase()));
    svg.appendChild(el('text', { x: rx, y: bot + 20, class: 'tg-side', 'text-anchor': 'middle' }, rightKey.toUpperCase()));
    if (sideSub) {
        svg.appendChild(el('text', { x: lx, y: bot + 38, class: 'tg-sidesub', 'text-anchor': 'middle' }, sideSub));
        svg.appendChild(el('text', { x: rx, y: bot + 38, class: 'tg-sidesub', 'text-anchor': 'middle' }, sideSub));
    }

    // Tags. Each is pushed clear of the one below it (placeTags) and joined by a leader to its
    // true time at the end of the tick field, so a pushed tag never misstates the time.
    for (const [side, key] of [[-1, leftKey], [1, rightKey]]) {
        const list = [];
        for (const it of t.items) {
            const v = it[key];
            if (isNaN(v) || v < t0 || v > t1) continue;
            list.push({ ...it, t: v });
        }
        const edge = side < 0 ? railL - tick : railR + tick;
        for (const { it, y, py } of placeTags(list, yOf)) {
            if (py < top - 2) continue;              // pushed off the top: past the range
            const f = it.f;
            const d = delayOf(it);
            const cls = ['tg-tag', key,
                f.frozen ? 'frz' : 'unfrz',
                matches(f) ? '' : 'dim',
                state.q && matches(f) ? 'hit' : '',
                state.hover === f.aid ? 'hov' : '',
                state.pick === f.aid ? 'pick' : ''].join(' ');
            const g = el('g', { class: cls, 'data-aid': f.aid });
            const yy = Math.round(y) + 0.5, pp = Math.round(py) + 0.5;
            const x1 = edge + side * 6;
            if (Math.abs(pp - yy) > 1) g.appendChild(el('polyline', { points: `${edge},${yy} ${x1},${pp}`, class: 'tg-lead' }));
            const tx = el('text', { x: x1 + side * 2, y: pp + 5, 'text-anchor': side < 0 ? 'end' : 'start' });
            const parts = [['chev', side < 0 ? '\u203A' : '\u2039'], ['cs', f.aid]];
            const ty = acType(f.type);
            if (ty && !compact) parts.push(['ty', ty]);
            if (key === 'sta' && d != null && Math.abs(d) >= 0.5) {
                parts.push([d >= 10 ? 'dly big' : d >= 1 ? 'dly' : d <= -1 ? 'dly neg' : 'dly sm',
                    (d > 0 ? '+' : '') + Math.round(d)]);
            }
            if (key === 'sta' && f.suspended) parts.push(['fl', 'S']);
            if (key === 'sta' && f.manual) parts.push(['fl', 'M']);
            const seq = side < 0 ? parts.slice().reverse() : parts;
            seq.forEach(([c, s], i) => tx.appendChild(el('tspan', { class: c, dx: i ? 5 : 0 }, s)));
            g.appendChild(tx);
            svg.appendChild(g);
        }
    }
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
    // Narrow screens get one full-width column at a time and scroll sideways; a column narrower
    // than ~290 px cuts the delay off the end of the tags.
    const W = !cols.length ? 0
        : avail < 600 ? Math.max(330, avail - 8)
        : Math.max(400, Math.min(520, Math.floor(avail / cols.length) - 6));

    const frag = document.createDocumentFragment();
    let shown = 0;
    for (const t of cols) {
        const n15 = inWindow(t, now(), now() + 15 * 60000), n60 = inWindow(t, now(), now() + 60 * 60000);
        let dly = 0;
        for (const it of t.items) {
            const v = isNaN(it.sta) ? it.eta : it.sta;
            if (v >= t0 && v <= t1) { shown++; const d = delayOf(it); if (d > 0) dly += d; }
        }
        const col = document.createElement('div');
        col.className = 'tg-col';
        col.style.width = W + 'px';
        col.innerHTML = `<div class="tg-head"><span class="tg-name">${esc(t.label)}</span>
            <span class="tg-sub">${esc(t.sub)}</span>
            <span class="tg-stats">15m <b>${n15}</b> · 60m <b>${n60}</b> · dly <b>${Math.round(dly)}</b>m</span></div>`;
        col.appendChild(drawColumn(t, W, H - 26, t0, t1, t.label.replace(/^RWY /, ''),
            state.q ? 'FIND ' + state.q : 'ALL FLIGHTS'));
        frag.appendChild(col);
    }
    wrap.replaceChildren(frag);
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
    pop.innerHTML = `<div class="tg-pophead"><b>${esc(f.aid)}</b> ${esc(f.type || '')}
        <span class="dim">${esc(f.dep || '?')} &rarr; ${esc(f.apt)}</span>
        <button type="button" class="tg-x" id="tg-x">&times;</button></div>
        <div class="tg-popline">${esc(f.status || '')}${f.trackedBy ? ' · tracked by ' + esc(f.trackedBy) : ''}${f.rwy ? ' · RWY ' + esc(f.rwy) : ''}${f.frozen ? ' · frozen' : ''}${f.suspended ? ' · suspended' : ''}</div>
        ${f.staRwy ? `<div class="tg-popline">runway STA ${hhmmss(ms(f.staRwy))} · ETA ${f.etaRwy ? hhmmss(ms(f.etaRwy)) : '--'} · ${dly(f.rwyDelayMin)}</div>` : ''}
        <table class="tg-chain"><tr><th>CTR</th><th>POINT</th><th>STA</th><th>ETA</th><th>DLY</th></tr>
        ${(f.chain || []).map(l => `<tr><td>${esc(l.ctr)}</td><td>${esc(l.point || '')}</td>
            <td>${l.sta ? hhmm(ms(l.sta)) : ''}</td><td>${l.eta ? hhmm(ms(l.eta)) : ''}</td>
            <td class="num">${dly(l.delayMin)}${l.frozen ? ' F' : ''}</td></tr>`).join('')}</table>
        ${f.route ? `<div class="tg-route">${esc(f.route)}</div>` : ''}
        <a href="/track/${encodeURIComponent(f.aid)}">TRACK THIS FLIGHT</a>`;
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
    `Each column is one TBFM timeline, time running up from now. A flight's <b>ETA</b> and ` +
    `<b>STA</b> sit on opposite sides; the number after the type is its delay at that point in ` +
    `minutes (STA minus ETA). <span class="frz-k">White</span> tags are frozen, ` +
    `<span class="unfrz-k">cyan</span> ones can still be rescheduled. The bottom of each ladder is now; the reference point is in green. ` +
    `Colors are ours: the real ` +
    `TGUI's are site-adapted and not published. Data is TBFM MIS, refreshed every 10 s; ` +
    `click a tag for the flight's whole metering chain.`;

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
