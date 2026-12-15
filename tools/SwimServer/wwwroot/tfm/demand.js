// ─────────────────────────────────────────────────────────────────────────────
// Airport demand vs capacity, in the shape of the FSM bar graph.
//
// Bars are TFMS's own ETA (arrivals) and ETD (departures) in quarter hours or
// hours, stacked by how firm the demand is: already landed/departed, airborne,
// filed, and airline-schedule-only. The rate line is the AAR/ADR from whichever
// source has one (TFMS airport config, TFDM, or a restricted TBFM AAR), or a
// what-if number typed in. "No flight plan" is TFMS PLANNED with no route of
// flight: airline schedule data that has not filed yet. TFDM's own 15-minute forecast is drawn as dots so the
// two estimates can be compared.
//
// Bins before "now" undercount: TFMS forgets a flight ~30 min after its last
// message, so an older bin holds only what is still retained.
// ─────────────────────────────────────────────────────────────────────────────

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hhmm = t => new Date(t).toISOString().slice(11, 16).replace(':', '');
const SVGNS = 'http://www.w3.org/2000/svg';

const CATS = [
    { k: 'done',      arr: 'landed',    dep: 'departed', col: '#59606b' },
    { k: 'active',    arr: 'airborne',  dep: 'airborne', col: '#4fb86a' },
    { k: 'proposed',  arr: 'filed',     dep: 'filed',    col: '#4a8fd6' },
    { k: 'scheduled', arr: 'no flight plan', dep: 'no flight plan', col: '#2b4a6e' },
];

const params = new URLSearchParams(location.search);
let data = null, picked = null;

for (const [id, key] of [['hours', 'hours'], ['back', 'back'], ['binsz', 'bin'], ['src', 'rate']])
    if (params.get(key)) $(id).value = params.get(key);
$('apt').value = (params.get('apt') || '').toUpperCase();
if (params.get('aar')) $('cAar').value = params.get('aar');
if (params.get('adr')) $('cAdr').value = params.get('adr');
$('whatif').hidden = $('src').value !== 'custom';

function saveUrl() {
    const p = new URLSearchParams();
    p.set('apt', $('apt').value.trim().toUpperCase());
    if ($('hours').value !== '6') p.set('hours', $('hours').value);
    if ($('back').value !== '1') p.set('back', $('back').value);
    if ($('binsz').value !== '15') p.set('bin', $('binsz').value);
    if ($('src').value !== 'auto') p.set('rate', $('src').value);
    if ($('src').value === 'custom') {
        if ($('cAar').value) p.set('aar', $('cAar').value);
        if ($('cAdr').value) p.set('adr', $('cAdr').value);
    }
    history.replaceState(null, '', location.pathname + '?' + p);
}

// ── rates ───────────────────────────────────────────────────────────────────

/** {aar, adr, src} for the chosen source; auto takes the first with a real number. */
function pickRate() {
    const r = (data && data.rates) || {};
    const s = $('src').value;
    const of = k => {
        if (k === 'tfms') return r.tfms && { aar: r.tfms.aar, adr: r.tfms.adr };
        if (k === 'tfdm') return r.tfdm && { aar: r.tfdm.aar, adr: r.tfdm.adr };
        if (k === 'tbfm') return r.tbfm && { aar: r.tbfm.aar, adr: null };
        if (k === 'custom') return { aar: +$('cAar').value || null, adr: +$('cAdr').value || null };
        return null;
    };
    if (s !== 'auto') { const v = of(s) || {}; return { aar: v.aar || null, adr: v.adr || null, src: s, srcA: s, srcD: s }; }
    let aar = null, adr = null, srcA = null, srcD = null;
    for (const k of ['tfms', 'tfdm', 'tbfm']) {
        const v = of(k);
        if (!v) continue;
        if (!aar && v.aar) { aar = v.aar; srcA = k; }
        if (!adr && v.adr) { adr = v.adr; srcD = k; }
    }
    return { aar, adr, src: 'auto', srcA, srcD };
}

function renderStrip() {
    const r = data.rates || {};
    const cell = (k, v, cls) => `<div class="cell"><span class="k">${k}</span><span class="v ${cls || ''}">${v}</span></div>`;
    const n = v => v == null ? '<span class="dim">—</span>' : v;
    const rate = pickRate();
    let h = cell('AAR IN USE', rate.aar ? `${rate.aar}<small> ${(rate.srcA || '').toUpperCase()}</small>` : '<span class="dim">none</span>')
          + cell('ADR IN USE', rate.adr ? `${rate.adr}<small> ${(rate.srcD || '').toUpperCase()}</small>` : '<span class="dim">none</span>');
    h += cell('TFMS AAR / ADR', r.tfms ? `${n(r.tfms.aar)} / ${n(r.tfms.adr)}` : '<span class="dim">no config</span>', 'sm');
    if (r.tfms && (r.tfms.arrRwy || r.tfms.depRwy))
        h += cell('TFMS RUNWAYS', `${esc(r.tfms.arrRwy || '?')} | ${esc(r.tfms.depRwy || '?')}`, 'sm');
    if (r.tfms && r.tfms.weather) h += cell('WX', esc(r.tfms.weather), 'sm');
    h += cell('TFDM AAR / ADR', r.tfdm ? `${n(r.tfdm.aar)} / ${n(r.tfdm.adr)}` : '<span class="dim">not TFDM</span>', 'sm');
    if (r.tfdm && r.tfdm.config) h += cell('TFDM CONFIG', esc(r.tfdm.config), 'sm');
    if (r.tfdm && r.tfdm.closed && r.tfdm.closed.length) h += cell('CLOSED', esc(r.tfdm.closed.join(' ')), 'sm warn');
    h += cell('TBFM AAR', r.tbfm ? (r.tbfm.aar ? r.tbfm.aar : '<span class="dim">unrestricted</span>') : '<span class="dim">not metered</span>', 'sm');
    $('strip').innerHTML = h;
}

// ── bins ────────────────────────────────────────────────────────────────────

/** Bins at the chosen width: the 15-minute ones as served, or summed per clock hour. */
function bins() {
    const raw = data.bins.map(b => ({ start: Date.parse(b.start), min: 15, arr: b.arr, dep: b.dep }));
    if ($('binsz').value !== '60') return raw;
    const by = new Map();
    for (const b of raw) {
        const h = Math.floor(b.start / 3600000) * 3600000;
        let o = by.get(h);
        if (!o) by.set(h, o = { start: h, min: 60, arr: {}, dep: {}, parts: 0 });
        o.parts++;
        for (const side of ['arr', 'dep'])
            for (const c of CATS) o[side][c.k] = (o[side][c.k] || 0) + (b[side][c.k] || 0);
    }
    // An hour the window only partly covers would undercount, so only whole hours are drawn.
    return [...by.values()].filter(o => o.parts === 4).sort((a, b) => a.start - b.start);
}

/** TFDM's forecast per bin, summed the same way. */
function tfdmForecast(side) {
    const d = data.rates && data.rates.tfdm && data.rates.tfdm.demand;
    if (!d) return new Map();
    const m = new Map();
    const w = +$('binsz').value === 60 ? 3600000 : 900000;
    for (const q of d) {
        const v = +(side === 'arr' ? q.arr : q.dep);
        if (!isFinite(v)) continue;
        const k = Math.floor(Date.parse(q.start) / w) * w;
        m.set(k, (m.get(k) || 0) + v);
    }
    return m;
}

// ── chart ───────────────────────────────────────────────────────────────────

function el(name, attrs, text) {
    const n = document.createElementNS(SVGNS, name);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
}

function drawChart(host, side, perHour, noteEl) {
    const bs = bins();
    const W = Math.max(320, host.clientWidth), H = 220;
    const padL = 30, padR = 8, padT = 10, padB = 22;
    const now = Date.now();
    const perBin = b => perHour ? perHour * b.min / 60 : null;
    const tot = b => CATS.reduce((s, c) => s + (b[side][c.k] || 0), 0);
    const fc = tfdmForecast(side);
    let max = 4;
    for (const b of bs) {
        max = Math.max(max, tot(b), perBin(b) || 0, fc.get(b.start) || 0);
    }
    max = Math.ceil(max * 1.1);
    const bw = (W - padL - padR) / bs.length;
    const y = v => padT + (H - padT - padB) * (1 - v / max);
    const svg = el('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });

    // gridlines
    const step = max > 60 ? 20 : max > 30 ? 10 : max > 12 ? 5 : 2;
    for (let v = 0; v <= max; v += step) {
        svg.appendChild(el('line', { x1: padL, x2: W - padR, y1: y(v), y2: y(v), class: 'grid' }));
        svg.appendChild(el('text', { x: padL - 4, y: y(v) + 3, class: 'ax', 'text-anchor': 'end' }, String(v)));
    }

    let over = 0;
    bs.forEach((b, i) => {
        const x = padL + i * bw;
        const past = b.start + b.min * 60000 <= now;
        const g = el('g', { class: 'bar' + (past ? ' past' : '') + (picked && picked.side === side && picked.start === b.start ? ' pick' : ''),
                            'data-i': i, 'data-side': side });
        g.appendChild(el('rect', { x, y: padT, width: bw, height: H - padT - padB, class: 'hit' }));
        let acc = 0;
        for (const c of CATS) {
            const v = b[side][c.k] || 0;
            if (!v) continue;
            g.appendChild(el('rect', { x: x + 1, y: y(acc + v), width: Math.max(1, bw - 2), height: y(acc) - y(acc + v), fill: c.col }));
            acc += v;
        }
        const cap = perBin(b);
        if (cap && acc > cap && !past) {
            over++;
            g.appendChild(el('rect', { x: x + 1, y: y(acc), width: Math.max(1, bw - 2), height: y(cap) - y(acc), class: 'over' }));
        }
        if (acc && bw >= 16) g.appendChild(el('text', { x: x + bw / 2, y: y(acc) - 3, class: 'cnt', 'text-anchor': 'middle' }, String(acc)));
        // time labels: each hour, or each bin if hourly
        const d = new Date(b.start);
        if (b.min === 60 || d.getUTCMinutes() === 0)
            svg.appendChild(el('text', { x: x + 2, y: H - 6, class: 'ax' }, hhmm(b.start)));
        svg.appendChild(g);
        const f = fc.get(b.start);
        if (f != null) svg.appendChild(el('circle', { cx: x + bw / 2, cy: y(f), r: 2.6, class: 'fc' }));
    });

    // the rate
    if (perHour) {
        const v = perHour * (bs[0] ? bs[0].min : 15) / 60;
        svg.appendChild(el('line', { x1: padL, x2: W - padR, y1: y(v), y2: y(v), class: 'rate' }));
        svg.appendChild(el('text', { x: W - padR - 2, y: y(v) - 3, class: 'ratel', 'text-anchor': 'end' },
            `${side === 'arr' ? 'AAR' : 'ADR'} ${perHour}/h = ${+(v.toFixed(1))} per ${bs[0] ? bs[0].min : 15} min`));
    }
    // now
    if (bs.length) {
        const t0 = bs[0].start, t1 = bs[bs.length - 1].start + bs[bs.length - 1].min * 60000;
        if (now > t0 && now < t1) {
            const xn = padL + (now - t0) / (t1 - t0) * (W - padL - padR);
            svg.appendChild(el('line', { x1: xn, x2: xn, y1: padT, y2: H - padB, class: 'now' }));
        }
    }
    host.replaceChildren(svg);
    noteEl.textContent = !perHour ? '· no rate'
        : over ? `· ${over} ${bs[0] && bs[0].min === 60 ? 'hour' : 'bin'}${over > 1 ? 's' : ''} over the rate ahead`
        : '· within the rate';
    noteEl.className = perHour && over ? 'bad' : '';
}

function render() {
    if (!data) return;
    renderStrip();
    const rate = pickRate();
    drawChart($('arrChart'), 'arr', rate.aar, $('arrNote'));
    drawChart($('depChart'), 'dep', rate.adr, $('depNote'));
    $('legend').innerHTML = CATS.map(c => `<span><i style="background:${c.col}"></i>${c.arr === c.dep ? c.arr : c.arr + ' / ' + c.dep}</span>`).join('')
        + '<span><i class="lrate"></i>rate</span><span><i class="lover"></i>over the rate</span>'
        + (data.rates && data.rates.tfdm && data.rates.tfdm.demand ? '<span><i class="lfc"></i>TFDM forecast</span>' : '');
    renderList();
}

// ── flight list for a clicked bar ───────────────────────────────────────────

function renderList() {
    const box = $('list');
    if (!picked || !data) { box.hidden = true; return; }
    const t0 = picked.start, t1 = t0 + picked.min * 60000;
    const dir = picked.side === 'arr' ? 'a' : 'd';
    const rows = data.flights.filter(f => f.dir === dir && Date.parse(f.t) >= t0 && Date.parse(f.t) < t1);
    const lab = c => (CATS.find(x => x.k === c) || {})[picked.side] || c;
    box.hidden = false;
    box.innerHTML = `<div class="dm-lh">${picked.side === 'arr' ? 'ARRIVALS' : 'DEPARTURES'} ${hhmm(t0)}–${hhmm(t1)}Z · ${rows.length}
        <button type="button" id="lclose">&times;</button></div>
        <table><tr><th>CALLSIGN</th><th>TYPE</th><th>${picked.side === 'arr' ? 'FROM' : 'TO'}</th><th>${picked.side === 'arr' ? 'ETA' : 'ETD'}</th><th>STATE</th></tr>
        ${rows.map(f => `<tr><td>${f.cs ? `<a href="/track/${encodeURIComponent(f.cs)}">${esc(f.cs)}</a>` : ''}</td><td>${esc(f.type || '')}</td>
            <td>${esc(f.other || '')}</td><td>${hhmm(f.t)}</td>
            <td><i style="background:${(CATS.find(x => x.k === f.cat) || {}).col}"></i>${esc(lab(f.cat))}</td></tr>`).join('')}</table>`;
    $('lclose').onclick = () => { picked = null; render(); };
}

for (const id of ['arrChart', 'depChart']) {
    $(id).addEventListener('click', e => {
        const g = e.target.closest('.bar');
        if (!g) return;
        const b = bins()[+g.dataset.i];
        picked = { side: g.dataset.side, start: b.start, min: b.min };
        render();
        $('list').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
}

// ── load ────────────────────────────────────────────────────────────────────

async function load() {
    const apt = $('apt').value.trim().toUpperCase();
    if (!apt) {
        $('status').textContent = '';
        $('note').textContent = 'Type an airport (ATL or KATL) and press GO.';
        return;
    }
    window.AptNav.render(apt, 'demand');
    try {
        const r = await fetch(`/api/tfms/demand/${encodeURIComponent(apt)}?hours=${$('hours').value}&back=${$('back').value}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(r.status);
        data = await r.json();
        $('status').textContent = 'live';
        $('status').classList.add('ok');
        $('title').textContent = `${data.apt} DEMAND`;
        document.title = `${data.apt} demand`;
        if (window.AirportNames) AirportNames.lookup([data.apt]).then(() => {
            $('aptname').textContent = AirportNames.get(data.apt, null) || '';
        }).catch(() => {});
        const n = data.flights.length;
        $('note').innerHTML =
            `${n} TFMS flights in the window. Bars are TFMS ETA (arrivals) and ETD (departures); ` +
            `<b>landed/departed</b> is binned at the actual runway time. Bins before now undercount: TFMS ` +
            `drops a flight about ${data.pastRetainedMin} minutes after its last message. A TFMS rate of 0 ` +
            `and TBFM's 3600 "no restriction" default are not shown as rates. Click a bar for its flights.`;
        render();
    } catch {
        $('status').textContent = data ? 'stale' : 'no data';
        $('status').classList.remove('ok');
    }
}

$('form').addEventListener('submit', e => { e.preventDefault(); picked = null; saveUrl(); load(); });
for (const id of ['hours', 'back']) $(id).addEventListener('change', () => { saveUrl(); load(); });
$('binsz').addEventListener('change', () => { picked = null; saveUrl(); render(); });
$('src').addEventListener('change', () => { $('whatif').hidden = $('src').value !== 'custom'; saveUrl(); render(); });
for (const id of ['cAar', 'cAdr']) $(id).addEventListener('input', () => { saveUrl(); render(); });
window.addEventListener('resize', () => render());

load();
setInterval(load, 60000);
