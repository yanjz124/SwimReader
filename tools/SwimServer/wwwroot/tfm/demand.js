// ─────────────────────────────────────────────────────────────────────────────
// Airport demand vs capacity in the shape of the FSM bar graph, plus a GDP modeler.
//
// Bars are TFMS's own ETA (arrivals) and ETD (departures) in 15, 30 or 60 minute
// bins. The tabs split each bar the way FSM's do: Status (Arrived, Flight
// Active, EDCT Issued, Departing, Past Dept Time, Irregular, in FSM's colors),
// Arr/Dep Status (how firm the demand is: landed, airborne, filed, airline
// schedule only), Aircraft Category (jet/turbo/prop), Carrier,
// Afix, Dfix, Centers (the center at the far end of the route) and Control Type.
// The rate line is the AAR/ADR from whichever source has one (TFMS airport
// config, TFDM, a restricted TBFM AAR) or a what-if number. TFDM's own 15-minute
// forecast is drawn as dots so the two estimates can be compared.
//
// Bins before "now" undercount: TFMS forgets a flight ~30 min after its last
// message, so an older bin holds only what is still retained.
//
// The GDP section asks /api/tfms/gdp to ration the arrivals into slots at a
// program rate (GdpModel on the server) and draws the result as FSM shows a
// proposed program: demand by controlled arrival time, against the program rate.
// ─────────────────────────────────────────────────────────────────────────────

// A window lifted into its own desktop window (shared/ws-embed.js) is no longer in this document.
const $ = id => document.getElementById(id) || (window.WsDetach ? WsDetach.find(id) : null);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hhmm = t => new Date(t).toISOString().slice(11, 16).replace(':', '');
const ddhhmm = t => new Date(t).toISOString().slice(8, 10) + '/' + hhmm(t) + 'Z';
const SVGNS = 'http://www.w3.org/2000/svg';

// FSM's Status legend and colors, as the real bar graph draws them.
const STATUS = [
    { k: 'arrived',   arr: 'Arrived',        dep: 'Arrived',        col: '#000000' },
    { k: 'active',    arr: 'Flight Active',  dep: 'Flight Active',  col: '#ff0000' },
    { k: 'edct',      arr: 'EDCT Issued',    dep: 'EDCT Issued',    col: '#b06a42' },
    { k: 'irregular', arr: 'Irregular',      dep: 'Irregular',      col: '#ffff00' },
    { k: 'departing', arr: 'Departing',      dep: 'Departing',      col: '#00ff00' },
    { k: 'pastdep',   arr: 'Past Dept Time', dep: 'Past Dept Time', col: '#009a00' },
];
// How firm the demand is (the page's original split).
const FIRM = [
    { k: 'done',      arr: 'Landed',         dep: 'Departed',       col: '#000000' },
    { k: 'active',    arr: 'Airborne',       dep: 'Airborne',       col: '#ff0000' },
    { k: 'proposed',  arr: 'Filed',          dep: 'Filed',          col: '#00c000' },
    { k: 'scheduled', arr: 'No flight plan', dep: 'No flight plan', col: '#00ffff' },
];
const AC = { J: 'Jet', T: 'Turbo', P: 'Prop' };
// For the open-ended breakdowns (carrier, fixes, centers): top keys in these, the rest OTHER.
const PALETTE = ['#e8173a', '#1593d6', '#2ee07a', '#f0ec1a', '#f59d1a', '#a050e0', '#00d0d0',
                 '#ff70c0', '#8fbf20', '#d07030', '#7090ff', '#c0c0c0'];
const OTHER_COL = '#e06048', NONE_COL = '#808080';
const TOP_N = 10;

const TABS = [
    { k: 'status', label: 'Status' },
    { k: 'firm',   label: 'Arr/Dep Status' },
    { k: 'ac',     label: 'Aircraft Category' },
    { k: 'car',    label: 'Carrier' },
    { k: 'afix',   label: 'Afix' },
    { k: 'dfix',   label: 'Dfix' },
    { k: 'ctr',    label: 'Centers' },
    { k: 'ctl',    label: 'Control Type' },
];

const params = new URLSearchParams(location.search);
let data = null, picked = null, gdp = null;
let tab = TABS.some(t => t.k === params.get('tab')) ? params.get('tab') : 'status';
let binMin = [15, 30, 60].includes(+params.get('bin')) ? +params.get('bin') : 60;
let dirs = ['a', 'd', 'ad'].includes(params.get('dir')) ? params.get('dir') : 'ad';
// View > ADL AAR Line (Spring Training 2020, "Using FSM to find Arrival Fix Balancing Candidates").
let rateLine = params.get('rl') !== '0';

for (const [id, key] of [['hours', 'hours'], ['back', 'back'], ['src', 'rate']])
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
    if (binMin !== 60) p.set('bin', binMin);
    if (tab !== 'status') p.set('tab', tab);
    if (dirs !== 'ad') p.set('dir', dirs);
    if (!rateLine) p.set('rl', '0');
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
    const edcts = data.flights.filter(f => f.edct).length;
    h += cell('EDCTs', edcts ? edcts : '<span class="dim">none</span>', 'sm');
    $('strip').innerHTML = h;
}

// ── breakdown keys ──────────────────────────────────────────────────────────

/** The key one flight stacks under for the current tab. */
function keyOf(f, side) {
    switch (tab) {
        case 'status': return f.st || 'departing';
        case 'firm':   return f.cat;
        case 'ac':     return f.ac || '';
        case 'car':    return f.car || '';
        case 'afix':   return f.afix || '';
        case 'dfix':   return f.dfix || '';
        case 'ctr':    return f.ctr || '';
        case 'ctl':    return f.ctl || (f.edct ? 'EDCT' : '');
    }
    return '';
}

/** The stacks for a set of flights: [{k, label, col}], bottom first. */
function stacksFor(flights, side) {
    if (tab === 'status') return STATUS.map(c => ({ k: c.k, label: c[side === 'd' ? 'dep' : 'arr'], col: c.col }));
    if (tab === 'firm') return FIRM.map(c => ({ k: c.k, label: c[side === 'd' ? 'dep' : 'arr'], col: c.col }));
    if (tab === 'ac') return [...Object.entries(AC).map(([k, l], i) => ({ k, label: l, col: PALETTE[i] })),
                              { k: '', label: 'Unknown', col: NONE_COL }];
    // Open-ended: the busiest keys in the window, then OTHER, then none. Ranked over every
    // flight shown (both graphs), so a carrier keeps one color on the arrival and departure graph.
    const counts = new Map();
    for (const f of flights) { const k = keyOf(f, f.dir); if (k) counts.set(k, (counts.get(k) || 0) + 1); }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, TOP_N).map(e => e[0]);
    const none = tab === 'ctl' ? 'Uncontrolled' : tab === 'car' ? 'No carrier (GA)' : 'None';
    return [...top.map((k, i) => ({ k, label: k, col: PALETTE[i % PALETTE.length] })),
            { k: '__other', label: 'OTHER', col: OTHER_COL },
            { k: '', label: none, col: NONE_COL }];
}

function stackKey(f, side, stacks) {
    const k = keyOf(f, side);
    if (stacks.some(s => s.k === k)) return k;
    return stacks.some(s => s.k === '__other') ? '__other' : k;
}

// ── bins ────────────────────────────────────────────────────────────────────

/** Bins of binMin minutes over [from, to), whole bins only. */
function makeBins(from, to, flights, side, stacks, timeOf) {
    const w = binMin * 60000;
    const t0 = Math.ceil(from / w) * w, out = [];
    for (let t = t0; t + w <= to; t += w) out.push({ start: t, min: binMin, n: {}, total: 0, flights: [] });
    for (const f of flights) {
        const t = timeOf(f);
        const i = Math.floor((t - t0) / w);
        if (i < 0 || i >= out.length) continue;
        const k = stackKey(f, side, stacks);
        out[i].n[k] = (out[i].n[k] || 0) + 1;
        out[i].total++;
        out[i].flights.push(f);
    }
    return out;
}

/** TFDM's forecast per bin, summed the same way. */
function tfdmForecast(side) {
    const d = data.rates && data.rates.tfdm && data.rates.tfdm.demand;
    if (!d) return new Map();
    const m = new Map();
    const w = binMin * 60000;
    for (const q of d) {
        const v = +(side === 'a' ? q.arr : q.dep);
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

/**
 * One FSM-style graph. opts: {bins, stacks, rateOf(bin) -> per hour or null, forecast Map,
 * side, pickable}. Returns the number of future bins over the rate.
 */
function drawGraph(host, opts) {
    const bs = opts.bins;
    const W = Math.max(320, host.clientWidth), H = 264;
    const padL = 34, padR = 34, padT = 14, padB = 54;   // room for the rotated times above the axis title
    const now = Date.now();
    const perBin = (b, r) => r ? r * b.min / 60 : null;
    let max = 4;
    for (const b of bs) max = Math.max(max, b.total, perBin(b, opts.rateOf(b)) || 0, (opts.forecast && opts.forecast.get(b.start)) || 0);
    max = Math.ceil(max * 1.12);
    const bw = (W - padL - padR) / Math.max(1, bs.length);
    const y = v => padT + (H - padT - padB) * (1 - v / max);
    const svg = el('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
    svg.appendChild(el('rect', { x: padL, y: padT, width: W - padL - padR, height: H - padT - padB, class: 'plot' }));

    const step = max > 120 ? 40 : max > 60 ? 20 : max > 30 ? 10 : max > 12 ? 5 : 2;
    for (let v = 0; v <= max; v += step) {
        svg.appendChild(el('line', { x1: padL, x2: W - padR, y1: y(v), y2: y(v), class: 'grid' }));
        svg.appendChild(el('text', { x: padL - 4, y: y(v) + 3, class: 'ax', 'text-anchor': 'end' }, String(v)));
        svg.appendChild(el('text', { x: W - padR + 4, y: y(v) + 3, class: 'ax' }, String(v)));
    }
    svg.appendChild(el('text', { x: 10, y: (padT + H - padB) / 2, class: 'axl', transform: `rotate(-90 10 ${(padT + H - padB) / 2})`, 'text-anchor': 'middle' }, 'Demand'));
    svg.appendChild(el('text', { x: (padL + W - padR) / 2, y: H - 3, class: 'axl', 'text-anchor': 'middle' }, `Time in ${binMin}-Minute Increments`));

    let over = 0;
    bs.forEach((b, i) => {
        const x = padL + i * bw;
        const past = b.start + b.min * 60000 <= now;
        // FSM draws a vertical grid line at every hour.
        if (i > 0 && new Date(b.start).getUTCMinutes() === 0)
            svg.appendChild(el('line', { x1: x, x2: x, y1: padT, y2: H - padB, class: 'grid' }));
        const g = el('g', { class: 'bar' + (opts.pickable && picked && !picked.tl && picked.side === opts.side && b.start >= Math.min(picked.start, picked.end ?? picked.start) && b.start <= Math.max(picked.start, picked.end ?? picked.start) ? ' pick' : ''),
                            'data-i': i, 'data-side': opts.side });
        g.appendChild(el('rect', { x, y: padT, width: bw, height: H - padT - padB, class: 'hit' }));
        let acc = 0;
        const gap = Math.min(10, bw * 0.12);
        for (const c of opts.stacks) {
            const v = b.n[c.k] || 0;
            if (!v) continue;
            g.appendChild(el('rect', { x: x + gap, y: y(acc + v), width: Math.max(1, bw - 2 * gap), height: y(acc) - y(acc + v),
                                       fill: c.col, class: 'seg' }));
            acc += v;
        }
        const cap = perBin(b, opts.rateOf(b));
        if (cap && acc > cap && !past) over++;
        if (acc && bw >= 18) g.appendChild(el('text', { x: x + bw / 2, y: y(acc) - 3, class: 'cnt', 'text-anchor': 'middle' }, String(acc)));
        const lbl = b.min === 60 || new Date(b.start).getUTCMinutes() === 0 || bw >= 26;
        if (lbl) {
            const tx = x + 3, ty = H - padB + 4;
            svg.appendChild(el('text', { x: tx, y: ty, class: 'ax', transform: `rotate(-90 ${tx} ${ty})`, 'text-anchor': 'end', 'dominant-baseline': 'hanging' }, hhmm(b.start)));
        }
        svg.appendChild(g);
        const f = opts.forecast && opts.forecast.get(b.start);
        if (f != null) svg.appendChild(el('circle', { cx: x + bw / 2, cy: y(f), r: 3, class: 'fc' }));
    });

    // The rate, stepped per bin (it can change hour to hour in a program).
    let prev = null, path = '';
    bs.forEach((b, i) => {
        const r = perBin(b, opts.rateOf(b));
        const x0 = padL + i * bw, x1 = x0 + bw;
        if (r == null) { prev = null; return; }
        path += (prev == null ? `M${x0},${y(r)}` : `L${x0},${y(r)}`) + `L${x1},${y(r)}`;
        prev = r;
    });
    if (path && rateLine) svg.appendChild(el('path', { d: path, class: 'rate' }));
    const r0 = rateLine && bs.length && opts.rateOf(bs[bs.length - 1]);
    if (r0) svg.appendChild(el('text', { x: W - padR - 4, y: y(perBin(bs[bs.length - 1], r0)) - 4, class: 'ratel', 'text-anchor': 'end' },
        `${opts.rateLabel || 'RATE'} ${r0}/h`));
    // now
    if (bs.length) {
        const t0 = bs[0].start, t1 = bs[bs.length - 1].start + bs[bs.length - 1].min * 60000;
        if (now > t0 && now < t1) {
            const xn = padL + (now - t0) / (t1 - t0) * (W - padL - padR);
            svg.appendChild(el('line', { x1: xn, x2: xn, y1: padT, y2: H - padB, class: 'now' }));
        }
    }
    host.replaceChildren(svg);
    return over;
}

function legendHtml(stacks, extra) {
    return stacks.map(c => `<span><i style="background:${c.col}"></i>${esc(c.label)}</span>`).join('') + (extra || '');
}

function sideFlights(side) { return data.flights.filter(f => f.dir === side); }

function render() {
    if (!data) return;
    renderStrip();
    $('tabs').innerHTML = TABS.map(t => `<button type="button" data-tab="${t.k}" class="${t.k === tab ? 'on' : ''}">${t.label}</button>`).join('');
    for (const b of $('bins').querySelectorAll('button')) b.classList.toggle('on', +b.dataset.min === binMin);
    for (const b of $('dirs').querySelectorAll('button')) b.classList.toggle('on', b.dataset.dir === dirs);
    const rate = pickRate();
    const from = Date.parse(data.from), to = Date.parse(data.to);
    const stamp = new Date(data.ts);
    const date = `${String(stamp.getUTCMonth() + 1).padStart(2, '0')}/${String(stamp.getUTCDate()).padStart(2, '0')}/${stamp.getUTCFullYear()}`;
    // The window title as FSM writes it: "Bar Graph: EWR 2011/Dec/27 1700".
    $('fsmWt').textContent = `Bar Graph: ${data.apt} ${fsmStamp(data.ts)}`;
    const allStacks = new Map();
    for (const [side, host, note, gEl, title, perHour, lab] of [
        ['a', $('arrChart'), $('arrNote'), $('graphA'), $('titleA'), rate.aar, 'AAR'],
        ['d', $('depChart'), $('depNote'), $('graphD'), $('titleD'), rate.adr, 'ADR']]) {
        gEl.hidden = !dirs.includes(side);
        if (gEl.hidden) continue;
        const fl = sideFlights(side);
        const stacks = stacksFor(data.flights.filter(f => dirs.includes(f.dir)), side);
        for (const s of stacks) if (!allStacks.has(s.k)) allStacks.set(s.k, s);
        const bins = makeBins(from, to, fl, side, stacks, f => Date.parse(f.t));
        if (side === 'a') window._binsA = bins; else window._binsD = bins;
        title.innerHTML = `<b>${esc(data.apt)}</b><span>${date}</span><span>${hhmm(data.ts)}Z</span><span>${side === 'a' ? 'ETA' : 'ETD'}</span>`;
        const over = drawGraph(host, { bins, stacks, rateOf: () => perHour, forecast: tfdmForecast(side), side, pickable: true, rateLabel: lab });
        note.textContent = !perHour ? 'no rate'
            : over ? `${over} ${binMin === 60 ? 'hour' : 'bin'}${over > 1 ? 's' : ''} ahead over the ${lab}`
            : `within the ${lab}`;
        note.className = 'fsm-sub' + (perHour && over ? ' bad' : '');
    }
    // One legend: the arrival stacks first, then anything only the departures have.
    $('legend').innerHTML = legendHtml([...allStacks.values()],
        '<span><i class="lrate"></i>Rate</span>'
        + (data.rates && data.rates.tfdm && data.rates.tfdm.demand ? '<span><i class="lfc"></i>TFDM forecast</span>' : '')
        + '<span><i class="lnow"></i>Now</span>');
    renderMain();
    renderTimeLine();
    renderList();
}

// ── FSM main window and Time Line ───────────────────────────────────────────

// The main window's toolbar: Search By Callsign, GDT Mode and Update need a data set, as in
// the screenshots. The element buttons (APT/E, APT/G) switch between the live data set and
// GDT Setup; which one is active is drawn as FSM draws it.
let mainElem = 'E', gdtOpened = false;
function renderMain() {
    const has = !!data;
    for (const id of ['mbSearch', 'mbGdt', 'mbUpdate']) $(id).disabled = !has;
    const gOpen = gdtOpened || !!gdp;
    $('mbElems').hidden = !has;
    if (has) {
        const btns = [['E', `${data.apt}/E`]].concat(gOpen ? [['G', `${data.apt}/G`]] : []);
        if (!gOpen && mainElem === 'G') mainElem = 'E';
        $('mbElems').innerHTML = btns.map(([k, t]) => `<button type="button" data-el="${k}" class="${k === mainElem ? 'on' : ''}">${esc(t)}</button>`).join('');
    }
    $('mbStatus').textContent = 'Connected Servers: SWIM (TFMS, TFDM, TBFM)'
        + (has ? `   Data Set: ${data.apt} ${fsmStamp(data.ts)} ${mainElem === 'G' ? 'GDT' : 'LIVE'}` : '');
}
$('mbOpen').addEventListener('click', () => showDlg('dlgOpen'));
$('mbGdt').addEventListener('click', () => { mainElem = 'G'; openGdt(); renderMain(); });
$('mbUpdate').addEventListener('click', () => load());
$('mbSearch').addEventListener('click', () => { $('sMsg').textContent = ''; showDlg('dlgSearch'); });
$('mbElems').addEventListener('click', e => {
    const b = e.target.closest('[data-el]');
    if (!b) return;
    mainElem = b.dataset.el;
    if (mainElem === 'G') openGdt(); else scrollTo({ top: 0, behavior: 'smooth' });
    renderMain();
});
$('formSearch').addEventListener('submit', e => {
    e.preventDefault();
    const cs = $('sCs').value.trim().toUpperCase(), orig = $('sOrig').value.trim().toUpperCase().replace(/^K(?=[A-Z0-9]{3}$)/, '');
    if (!data || !cs) return;
    const hits = data.flights.filter(f => (f.cs || '').toUpperCase() === cs
        && (!orig || String(f.dir === 'a' ? f.other || '' : data.apt).toUpperCase().replace(/^K(?=[A-Z0-9]{3}$)/, '') === orig));
    if (!hits.length) { $('sMsg').textContent = `${cs} is not in the ${data.apt} data set.`; return; }
    $('dlgSearch').hidden = true;
    const t = hits.map(f => Math.floor(Date.parse(f.t) / 60000) * 60000);
    picked = { tl: true, side: hits[0].dir, start: Math.min(...t), end: Math.max(...t) };
    picked.search = cs;
    render();
});

FsmTimeLine.init($('tl'), {
    color: f => (STATUS.find(x => x.k === f.st) || STATUS[STATUS.length - 1]).col,
    rate: () => { const r = pickRate(); return (dirs === 'd' ? r.adr : r.aar) || null; },
    onSelect: s => { picked = { tl: true, side: dirs === 'd' ? 'd' : 'a', start: s.start, end: s.end }; render(); },
});
function renderTimeLine() {
    if (!data || !FsmTimeLine.open) return;
    const side = dirs === 'd' ? 'd' : 'a';
    FsmTimeLine.update({ apt: data.apt, stamp: fsmStamp(data.ts), arr: side === 'a', from: data.from, to: data.to,
        flights: data.flights.filter(f => f.dir === side) });
}
function openTimeLine() {
    if (!data) return showDlg('dlgOpen');
    const side = dirs === 'd' ? 'd' : 'a';
    FsmTimeLine.show({ apt: data.apt, stamp: fsmStamp(data.ts), arr: side === 'a', from: data.from, to: data.to,
        flights: data.flights.filter(f => f.dir === side) });
    if ($('tl')._ws) $('tl')._ws.focus?.(); else $('tl').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// FSM's window-title date: "2011/Dec/27 1700".
function fsmStamp(ts) {
    const d = new Date(ts);
    const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return `${d.getUTCFullYear()}/${MON[d.getUTCMonth()]}/${String(d.getUTCDate()).padStart(2, '0')} ${hhmm(ts)}`;
}
// FSM writes ETD and ETA with a one-letter prefix (ADL items 7 and 10: S N R P L T E A M / E L C A).
// A prefix worked out here rather than sent by TFMS is drawn in italics (em, since td i is a swatch here) with a tooltip.
function preTime(pre, fed, t) {
    if (!pre) return ddhm(t);
    const p = fed ? esc(pre) : `<em class="pre-ours" title="Prefix worked out from the feeds, not sent by TFMS">${esc(pre)}</em>`;
    return p + ddhm(t);
}

const ddhm = t => `${new Date(t).toISOString().slice(8, 10)}/${hhmm(t)}`;

/** An FSM Flight List table: a numbered gray row header, then the columns (2012 FSM refresher). */
function fsmTable(cols, rows) {
    return `<table class="fl-t"><tr><th class="rn"></th>${cols.map(c => `<th>${c}</th>`).join('')}</tr>
        ${rows.map((r, i) => `<tr><td class="rn">${i + 1}</td>${r}</tr>`).join('')}</table>`;
}

// ── flight list for a clicked bar ───────────────────────────────────────────

function renderList() {
    if (!picked || !data) { FsmFlightList.hide(); return; }
    if (picked.tl) {
        const fl = data.flights.filter(f => {
            if (f.dir !== picked.side) return false;
            if (picked.search && (f.cs || '').toUpperCase() !== picked.search) return false;
            const m = Math.floor(Date.parse(f.t) / 60000) * 60000;
            return m >= picked.start && m <= picked.end;
        });
        FsmFlightList.show({ apt: data.apt, ts: data.ts, arr: picked.side === 'a', start: picked.start, end: picked.end, flights: fl });
        return;
    }
    const bins = picked.side === 'a' ? window._binsA : window._binsD;
    const b = bins && bins.find(x => x.start === picked.start);
    if (!b) { FsmFlightList.hide(); return; }
    // Shift-click on a second bar extends the list over every bin between the two.
    const lo = Math.min(picked.start, picked.end ?? picked.start), hi = Math.max(picked.start, picked.end ?? picked.start);
    const span = bins.filter(x => x.start >= lo && x.start <= hi);
    const last = span[span.length - 1];
    FsmFlightList.show({ apt: data.apt, ts: data.ts, arr: picked.side === 'a',
        start: lo, end: last.start + last.min * 60000 - 60000, flights: span.flatMap(x => x.flights) });
}

for (const id of ['arrChart', 'depChart']) {
    $(id).addEventListener('click', e => {
        const g = e.target.closest('.bar');
        if (!g) return;
        const bins = g.dataset.side === 'a' ? window._binsA : window._binsD;
        const b = bins[+g.dataset.i];
        if (e.shiftKey && picked && picked.side === g.dataset.side) picked = { side: picked.side, start: picked.start, end: b.start };
        else picked = { side: g.dataset.side, start: b.start };
        render();
        if (!$('list')._ws) $('list').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
}
// Toolbar save: the graphs shown, as an SVG file (what FSM's own save writes is not documented).
function saveGraphs() {
    const svgs = ['graphA', 'graphD'].filter(id => !$(id).hidden).map(id => $(id).querySelector('svg')).filter(Boolean);
    if (!svgs.length || !data) return;
    const w = Math.max(...svgs.map(v => +v.getAttribute('width')));
    let y = 0, body = '';
    for (const v of svgs) { body += `<g transform="translate(0 ${y})">${v.innerHTML}</g>`; y += +v.getAttribute('height'); }
    const css = '.plot{fill:#fff;stroke:#000}.grid{stroke:#000;stroke-width:.5}.ax,.axl,.cnt,.ratel{font:11px sans-serif}.rate{fill:none;stroke:#fff;stroke-width:3}.now{stroke:#f0b000;stroke-width:3}.hit{fill:none}';
    const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${y}"><style>${css}</style><rect width="100%" height="100%" fill="#c0c0c0"/>${body}</svg>`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([doc], { type: 'image/svg+xml' }));
    a.download = `bargraph-${data.apt}-${hhmm(data.ts)}Z.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('tbSave').addEventListener('click', saveGraphs);
$('tbPrint').addEventListener('click', () => window.print());
$('tabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    tab = b.dataset.tab; saveUrl(); render(); renderGdp();
});
$('bins').addEventListener('click', e => {
    const b = e.target.closest('button[data-min]');
    if (!b) return;
    binMin = +b.dataset.min; picked = null; saveUrl(); render(); renderGdp();
});
$('dirs').addEventListener('click', e => {
    const b = e.target.closest('button[data-dir]');
    if (!b) return;
    dirs = b.dataset.dir; saveUrl(); render();
});

// ── GDP modeler ─────────────────────────────────────────────────────────────

const isGs = () => $('gType').value === 'gs';
const isAfp = () => $('gType').value === 'afp';
function gdpTypeUi() {
    const gs = isGs(), afp = isAfp();
    document.querySelectorAll('.gdp-only').forEach(e => { e.hidden = gs; });
    document.querySelectorAll('.gs-only').forEach(e => { e.hidden = !gs; });
    document.querySelectorAll('.afp-only').forEach(e => { e.hidden = !afp; });
    document.querySelectorAll('.no-afp').forEach(e => { if (afp) e.hidden = true; else if (!e.classList.contains('gdp-only') || !gs) e.hidden = false; });
    if ((gs || afp) && $('gScope').value === 'dist') { $('gScope').value = 'all'; gdpScopeUi(); }
    if (afp) loadFcas();
    // An FCA has no published capacity: with no rate entered, the AFP runs at its own demand.
    $('gRates').placeholder = afp ? 'demand/h' : (pickRate().aar ? String(pickRate().aar) : '30/30/36');
    $('gSub').textContent = gs
        ? 'FSM ground stop: flights departing in the window are held to its end + 1 minute; modeled on the arrivals above'
        : afp ? 'airspace flow program: the GDP rules on FCA entry times (FSM C.4)'
        : 'rationing by schedule, simplified; modeled on the arrivals above';
    // FSM's GS defaults to Now+0, a GDP's exempt buffer is commonly 45.
    $('gPlus').value = gs ? '0' : ($('gPlus').value === '0' ? '45' : $('gPlus').value);
}
$('gType').addEventListener('change', () => { gdp = null; $('gdpOut').hidden = true; gdpTypeUi(); });
const EX_LABEL = { ctl: 'controlled by another program', arrapt: 'exempt arrival airport', active: 'airborne', departing: 'departs before now+plus', scope: 'outside scope', after: 'after program end', sched: 'scheduled before start, delayed in', excl: 'not included, holds its slot' };

function gdpScopeUi() {
    const s = $('gScope').value;
    $('gCtrL').hidden = s !== 'ctr';
    $('gDistL').hidden = s !== 'dist';
}
$('gScope').addEventListener('change', gdpScopeUi);

function gdpDefaults() {
    // Next whole hour for four hours, at the AAR in use: a place to start, not a recommendation.
    const now = new Date();
    const s = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours() + 1));
    if (!$('gStart').value) $('gStart').value = hhmm(s);
    if (!$('gEnd').value) $('gEnd').value = hhmm(s.getTime() + 4 * 3600000);
    const r = pickRate();
    if (!$('gRates').value && r.aar) $('gRates').placeholder = String(r.aar);
}

/** The Arrival Fix list: ALL, then the fixes of the arrivals in the data set, busiest first. */
function fillAfixes() {
    const sel = $('gAfix'), keep = sel.value;
    const n = {};
    for (const f of (data && data.flights) || []) if (f.dir === 'a' && f.afix) n[f.afix.toUpperCase()] = (n[f.afix.toUpperCase()] || 0) + 1;
    if (keep && keep !== 'ALL' && !n[keep]) n[keep] = 0;
    const ids = Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b));
    const want = ['ALL', ...ids].join(',');
    if (sel.dataset.ids === want) return;
    sel.dataset.ids = want;
    sel.innerHTML = ['ALL', ...ids].map(id => `<option>${esc(id)}</option>`).join('');
    sel.value = keep || 'ALL';
}

/** Include Only Options into the query (FSM C.3 inputs d-f; ALL sends nothing). */
function setInclude(p) {
    if ($('gAfix').value && $('gAfix').value !== 'ALL') p.set('afix', $('gAfix').value);
    if ($('gAcType').value !== 'ALL') p.set('actype', $('gAcType').value);
    const c = $('gCarrier').value.trim().toUpperCase();
    if (c && c !== 'ALL') p.set('carrier', c);
}

/** The FEA/FCA list for an AFP: TFMS areas with a shape whose window has not ended. */
async function loadFcas() {
    const sel = $('gFca');
    try {
        const j = await (await fetch('/api/tfms/fca?all=1', { cache: 'no-store' })).json();
        const now = Date.now();
        const areas = (j.areas || []).filter(a => !a.end || Date.parse(a.end) > now)
            .sort((a, b) => (a.type === b.type ? 0 : a.type === 'FCA' ? -1 : 1) || String(a.id).localeCompare(String(b.id)));
        const keep = sel.value;
        sel.innerHTML = areas.length
            ? areas.map(a => `<option value="${esc(a.id)}">${esc(a.name || a.id)} (${esc(a.type || '?')}${a.start ? ' ' + hhmm(a.start) : ''}${a.end ? '-' + hhmm(a.end) : ''}${a.flights ? ', ' + a.flights + ' on list' : ''})</option>`).join('')
            : '<option value="">(no FEA/FCA from TFMS)</option>';
        if (keep && areas.some(a => a.id === keep)) sel.value = keep;
    } catch { sel.innerHTML = '<option value="">(could not load)</option>'; }
}

async function runAfp(p) {
    const id = $('gFca').value;
    if (!id) { $('gdpOut').hidden = false; $('gNote').textContent = 'No FEA/FCA to model: TFMS has none in force or ahead.'; return; }
    const rates = $('gRates').value.trim();
    if (rates && /\d/.test(rates)) p.set('rates', rates);
    if ($('gAfter').value) p.set('after', $('gAfter').value);
    if ($('gScope').value === 'ctr' && $('gCtr').value.trim()) p.set('centers', $('gCtr').value.trim().toUpperCase());
    if ($('gExArr').value.trim()) p.set('exarr', $('gExArr').value.trim().toUpperCase());
    p.delete('afix');
    p.set('plus', $('gPlus').value || '0');
    if (+$('gCeil').value > 0) p.set('ceiling', $('gCeil').value);
    if (/[1-9]/.test($('gPop').value)) p.set('popup', $('gPop').value.trim());
    $('gNote').textContent = 'modeling…';
    try {
        const r = await fetch(`/api/tfms/afp/${encodeURIComponent(id)}?${p}`, { cache: 'no-store' });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || r.status);
        gdp = j;
        $('gdpOut').hidden = false;
        renderGdp();
    } catch (e) {
        $('gdpOut').hidden = false;
        $('gNote').textContent = 'could not model: ' + e.message;
        $('gNote').className = 'fsm-sub bad';
    }
}

async function runGdp() {
    const apt = $('apt').value.trim().toUpperCase();
    const p0 = new URLSearchParams();
    if (isAfp()) {
        if ($('gStart').value) p0.set('start', $('gStart').value.trim());
        if ($('gEnd').value) p0.set('end', $('gEnd').value.trim());
        setInclude(p0);
        return runAfp(p0);
    }
    if (!apt) return;
    const p = p0;
    if ($('gStart').value) p.set('start', $('gStart').value.trim());
    if ($('gEnd').value) p.set('end', $('gEnd').value.trim());
    setInclude(p);
    if (isGs()) return runGs(apt, p);
    const rates = $('gRates').value.trim() || $('gRates').placeholder;
    if (rates && /\d/.test(rates)) p.set('rates', rates);
    if ($('gAfter').value) p.set('after', $('gAfter').value);
    if ($('gScope').value === 'ctr' && $('gCtr').value.trim()) p.set('centers', $('gCtr').value.trim().toUpperCase());
    if ($('gScope').value === 'dist' && $('gDist').value) p.set('dist', $('gDist').value);
    p.set('plus', $('gPlus').value || '0');
    if (+$('gCeil').value > 0) p.set('ceiling', $('gCeil').value);
    if (/[1-9]/.test($('gPop').value)) p.set('popup', $('gPop').value.trim());
    $('gNote').textContent = 'modeling…';
    try {
        const r = await fetch(`/api/tfms/gdp/${encodeURIComponent(apt)}?${p}`, { cache: 'no-store' });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || r.status);
        gdp = j;
        $('gdpOut').hidden = false;
        renderGdp();
    } catch (e) {
        $('gdpOut').hidden = false;
        $('gNote').textContent = 'could not model: ' + e.message;
        $('gNote').className = 'fsm-sub bad';
    }
}

async function runGs(apt, p) {
    if ($('gStmts').value.trim()) p.set('stmts', $('gStmts').value.trim());
    if ($('gScope').value === 'ctr' && $('gCtr').value.trim()) p.set('facilities', $('gCtr').value.trim().toUpperCase());
    p.set('plus', $('gPlus').value || '0');
    $('gNote').textContent = 'modeling…';
    try {
        const r = await fetch(`/api/tfms/gs/${encodeURIComponent(apt)}?${p}`, { cache: 'no-store' });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || r.status);
        gdp = j;
        $('gdpOut').hidden = false;
        renderGdp();
    } catch (e) {
        $('gdpOut').hidden = false;
        $('gNote').textContent = 'could not model: ' + e.message;
        $('gNote').className = 'fsm-sub bad';
    }
}

function renderGdpCenters() {
    // The departure centers feeding the program window, busiest first: click to toggle scope.
    const list = (gdp && gdp.depCenters) || [];
    if (!list.length) { $('gCtrs').innerHTML = ''; return; }
    const sel = new Set($('gCtr').value.toUpperCase().split(/[\s,/]+/).filter(Boolean));
    $('gCtrs').innerHTML = '<span class="k">DEP CENTERS IN WINDOW</span>' + list.map(c =>
        `<button type="button" data-ctr="${esc(c.id)}" class="${sel.has(c.id) ? 'on' : ''}">${esc(c.id)} <small>${c.n}</small></button>`).join('');
}
$('gCtrs').addEventListener('click', e => {
    const b = e.target.closest('button[data-ctr]');
    if (!b) return;
    const sel = new Set($('gCtr').value.toUpperCase().split(/[\s,/]+/).filter(Boolean));
    if (sel.has(b.dataset.ctr)) sel.delete(b.dataset.ctr); else sel.add(b.dataset.ctr);
    $('gCtr').value = [...sel].join(' ');
    $('gScope').value = 'ctr'; gdpScopeUi();
    renderGdpCenters();
});

function renderGdp() {
    if (!gdp) return;
    renderGdpCenters();
    const s = gdp.summary;
    const cell = (k, v, cls) => `<div class="cell"><span class="k">${k}</span><span class="v ${cls || ''}">${v}</span></div>`;
    const ex = s.exempt || {};
    const exTot = Object.values(ex).reduce((a, b) => a + b, 0);
    $('gStats').innerHTML =
        cell('PROGRAM', `${ddhhmm(gdp.start)} – ${ddhhmm(gdp.end)}`, 'sm')
        + (gdp.type === 'GS'
            ? cell('RELEASE', (gdp.statements || []).map(x => `${hhmm(x.start)}-${hhmm(x.end)}`).join(', '), 'sm')
            : cell('RATE', gdp.rates.join('/') + (gdp.popup ? `<small> less pop-up ${gdp.popup.join('/')}</small>` : ''), 'sm'))
        + cell('FLIGHTS', s.included + (s.excluded ? `<small> ${s.excluded} not included</small>` : ''))
        + (s.prevControlled ? cell('REVISION', `${s.prevControlled}<small> already had EDCTs</small>`) : '')
        + cell('CONTROLLED', s.controlled)
        + cell('EXEMPT', `${exTot}<small> ${Object.entries(ex).map(([k, v]) => `${v} ${EX_LABEL[k] || k}`).join(', ')}</small>`)
        + cell('DELAYED', s.delayed)
        + cell('TOTAL DELAY', `${(s.totalDelayMin / 60).toFixed(1)}<small> h</small>`)
        + cell('MAX', `${s.maxDelayMin}<small> min</small>`)
        + (gdp.type === 'GS' ? cell('MIN', `${s.minDelayMin}<small> min</small>`) : '')
        + cell('AVG', `${s.avgDelayMin}<small> min</small>`)
        + cell('PAST END', s.pastEnd ? `${s.pastEnd}<small> last ${hhmm(s.lastCta)}Z</small>` : '0', s.pastEnd ? 'warn' : '');

    // The proposed graph: every arrival at its controlled time, against the program rate.
    const t0 = Date.parse(gdp.start), t1 = Date.parse(gdp.end);
    const from = Math.min(t0 - 3600000, Date.now() - 3600000), to = Math.max(t1 + 3 * 3600000, Date.parse(s.lastCta || gdp.end) + 3600000);
    const gs = gdp.type === 'GS', afp = gdp.type === 'AFP';
    const prog = gs ? 'GS' : afp ? 'AFP' : 'GDP';
    const fl = gdp.flights.map(f => ({ ...f, dir: 'a', st: f.inc && !f.ex ? 'edct' : f.st, t: f.cta, cat: 'proposed', dfix: null, ctl: f.inc && !f.ex ? prog : null }));
    const stacks = stacksFor(fl, 'a');
    const bins = makeBins(Math.floor(from / 3600000) * 3600000, to, fl, 'a', stacks, f => Date.parse(f.cta));
    const rateOf = b => {
        if (gs) return gdp.aar || null;   // a stop holds departures; the field's AAR is unchanged
        if (b.start < t0) return afp ? null : gdp.aar || null;
        if (b.start >= t1) return gdp.after;
        const k = Math.floor((b.start - t0) / 3600000);
        return gdp.rates[Math.min(k, gdp.rates.length - 1)];
    };
    $('gdtWt').textContent = `GDT Setup: ${gdp.apt} ${fsmStamp(gdp.ts)} GDT`;
    $('gTitle').innerHTML = `<b>${esc(gdp.apt)}</b><span>PROPOSED ${prog}</span><span>${hhmm(gdp.ts)}Z</span><span>${afp ? 'ENTRY' : 'CTA'}</span>`;
    drawGraph($('gChart'), { bins, stacks, rateOf, side: 'g', pickable: false, rateLabel: gs ? 'AAR' : 'AFTER PROGRAM' });
    $('gNote').className = 'fsm-sub';
    $('gNote').textContent = (gs
        ? `Bars are arrivals at their modeled time: a held flight departs at the stop's end + 1 minute and arrives one en route time later (FSM C.5.7). The line is the AAR.`
        : afp ? `Bars are FCA entries at their modeled controlled time; the line is the program rate, then the after-program rate. ${gdp.rates.length === 1 && gdp.rates[0] === gdp.demandRate && !$('gRates').value.trim() ? `No rate entered, so the demand's own average (${gdp.demandRate}/h) was used. ` : ''}Entry times: ${gdp.entriesFromTfms} from TFMS's flight list, ${gdp.entriesFromRoute} from the route crossing the area.`
        : `Bars are arrivals at their modeled controlled time (CTA); the line is the program rate, then the after-program rate.`)
        + (gdp.distUnplaced ? ' Distance scope: this airport has no NASR position, so every flight was treated as outside it.' : '');
    $('gLegend').innerHTML = legendHtml(stacks, '<span><i class="lrate"></i>Program rate</span>');

    $('gAdvT').textContent = `ADVISORY (PROPOSED ${prog}, DRAFT)`;
    $('gAdv').textContent = gs ? gsAdvisory() : afp ? afpAdvisory() : advisory();
    renderGdpFlights();
}

function renderGdpFlights() {
    const mode = $('gFltFilter').value;
    const rows = gdp.flights.filter(f => mode === 'all' ? f.inc : mode === 'ex' ? f.inc && f.ex : f.inc && !f.ex)
        .sort((a, b) => Date.parse(a.cta) - Date.parse(b.cta));
    $('gFltNote').textContent = `${rows.length}`;
    const afp = gdp.type === 'AFP';
    $('gFlts').innerHTML = fsmTable(['ACID', 'TYPE', 'ORIG', ...(afp ? ['DEST'] : []), 'CENTER', 'ETD', afp ? 'ENTRY' : 'ETA', gdp.type === 'GS' ? 'NEW ETD' : 'EDCT', 'CTA', 'DELAY', 'ExemptStatus'],
        rows.map(f => `<td>${f.cs ? `<a href="/track/${encodeURIComponent(f.cs)}">${esc(f.cs)}</a>` : ''}</td><td>${esc(f.type || '')}</td>
        <td>${esc(f.orig || '')}</td>${afp ? `<td>${esc(f.dest || '')}</td>` : ''}<td>${esc(f.ctr || '')}</td><td>${f.etd ? ddhm(f.etd) : '-'}</td><td>${ddhm(f.eta)}</td>
        <td class="edct">${f.edct ? ddhm(f.edct) : '-'}</td><td>${ddhm(f.cta)}</td>
        <td class="${f.delay >= 60 ? 'bad' : ''}">${f.ex ? '' : f.delay}</td>
        <td class="dim">${f.ex ? esc(EX_LABEL[f.ex] || f.ex) + (f.edctNow ? ', keeps EDCT ' + hhmm(f.edctNow) : '') : f.capped ? 'at delay limit' : f.prevEdct ? 'revised from EDCT ' + hhmm(f.prevEdct) : f.edctNow ? 'has EDCT ' + hhmm(f.edctNow) : ''}</td>`));
}
$('gFltFilter').addEventListener('change', () => gdp && renderGdpFlights());

/**
 * FLT INCL lines (Advisories and General Messages v1.3, GDP lines 10a-d and GS lines 7a-c): one
 * per Include Only Option, joined by AND. The spec prints "FLI INCL" on 10c/10d and 7b, which
 * reads as a typo for FLT INCL; we write FLT INCL throughout.
 */
function fltIncl(inc, us) {
    if (!inc) return [`FLT INCL: ALL ${us}`.trim()];
    const pre = us ? us + ' ' : '';
    const l = [];
    if (inc.carrier) l.push(`${pre}DEP CARRIER ${inc.carrier} ONLY`);
    if (inc.actype) l.push(us ? `CONTIGUOUS US ${inc.actype} DEP ONLY` : `${inc.actype} DEP ONLY`);
    if (inc.afix) l.push(us ? `${pre}DEP OVER ARR FIX ${inc.afix} ONLY` : `OVER ARR FIX ${inc.afix} ONLY`);
    return l.map((t, i) => `FLT INCL: ${us ? t : t.replace(/^DEP CARRIER/, 'CARRIER')}${i < l.length - 1 ? ' AND' : ''}`);
}

/** The GDP proposed advisory in the ATCSCC format (68-column, upper case). */
function advisory() {
    const g = gdp, s = g.summary, now = new Date(g.ts);
    const md = `${String(now.getUTCMonth() + 1).padStart(2, '0')}/${String(now.getUTCDate()).padStart(2, '0')}/${now.getUTCFullYear()}`;
    const dd = t => new Date(t).toISOString().slice(8, 10);
    const lastMin = Date.parse(g.end) - 60000;
    const scope = g.centers && g.centers.length ? g.centers.join(' ')
        : g.dist ? `${g.dist}` : 'ALL';
    const lines = [
        `ATCSCC ADVZY ### ${g.apt}/${g.center || 'ZZZ'} ${md} CDM PROPOSED GROUND DELAY PROGRAM`,
        `CTL ELEMENT: ${g.apt}`,
        `ELEMENT TYPE: APT`,
        `ADL TIME: ${hhmm(g.ts)}Z`,
        `DELAY ASSIGNMENT MODE: DAS`,
        `ARRIVALS ESTIMATED FOR: ${dd(g.start)}/${hhmm(g.start)}Z - ${dd(lastMin)}/${hhmm(lastMin)}Z`,
        `ANTICIPATED CUMULATIVE PROGRAM PERIOD: ${dd(g.start)}/${hhmm(g.start)}Z - ${dd(lastMin)}/${hhmm(lastMin)}Z`,
        `ANTICIPATED PROGRAM RATE: ${g.rates.every(r => r === g.rates[0]) ? g.rates[0] : g.rates.join('/')}`,
        ...fltIncl(g.include, 'CONTIGUOUS US DEP'),
        `DEP SCOPE: ${scope}`,
    ];
    if (g.ceiling) lines.push(`DELAY LIMIT: ${g.ceiling}`);
    lines.push(`ANTICIPATED MAXIMUM DELAY: ${s.maxDelayMin}`,
               `ANTICIPATED AVERAGE DELAY: ${Math.round(s.avgDelayMin)}`,
               `IMPACTING CONDITION: `,
               `COMMENTS: MODELED ON SWIM DATA, NOT AN FSM RUN`);
    // The header center is where the arrivals' routes end; ZZZ if TFMS gave no route traversal.
    return lines.join('\n').toUpperCase();
}
/** The proposed AFP advisory (Advisories and General Messages v1.3, "AFP Advisory - Proposed"). */
function afpAdvisory() {
    const g = gdp, s = g.summary, now = new Date(g.ts);
    const md = `${String(now.getUTCMonth() + 1).padStart(2, '0')}/${String(now.getUTCDate()).padStart(2, '0')}/${now.getUTCFullYear()}`;
    const dd = t => new Date(t).toISOString().slice(8, 10);
    const lastMin = Date.parse(g.end) - 60000;
    const fl = ft => ft == null ? null : ft <= 0 ? 'SFC' : 'FL' + String(Math.round(ft / 100)).padStart(3, '0');
    const lines = [
        `ATCSCC ADVZY ### ${g.element} ${md} CDM PROPOSED AIRSPACE FLOW PROGRAM`,
        `CTL ELEMENT: ${g.element}`,
        `ELEMENT TYPE: ${g.elementType || 'FCA'}`,
    ];
    if (g.floorFt != null || g.ceilingFt != null) lines.push(`ALTITUDES INCLUDED: ${fl(g.floorFt) || 'SFC'} TO ${fl(g.ceilingFt) || 'FL600'}`);
    lines.push(
        `ADL TIME: ${hhmm(g.ts)}Z`,
        `DELAY ASSIGNMENT MODE: DAS`,
        `ENTRY ESTIMATED FOR: ${dd(g.start)}/${hhmm(g.start)}Z - ${dd(lastMin)}/${hhmm(lastMin)}Z`,
        `ANTICIPATED CUMULATIVE PROGRAM PERIOD: ${dd(g.start)}/${hhmm(g.start)}Z - ${dd(lastMin)}/${hhmm(lastMin)}Z`,
        `ANTICIPATED PROGRAM RATE: ${g.rates.every(r => r === g.rates[0]) ? g.rates[0] : g.rates.join('/')}`);
    if (g.popup && g.popup.some(v => v > 0)) lines.push(`ANTICIPATED POP-UP FACTOR: ${g.popup.join('/')}`);
    lines.push(`FLT INCL: ALL FLIGHTS IN ${g.element} DYNAMIC FLIGHT LIST`,
               `DEP SCOPE: ${g.centers && g.centers.length ? 'MANUAL ' + g.centers.join(' ') : 'ALL'}`);
    if (g.exarr && g.exarr.length) lines.push(`EXEMPT ARR FACILITIES: ${g.exarr.join(' ')}`);
    if (g.ceiling) lines.push(`DELAY LIMIT: ${g.ceiling}`);
    lines.push(`ANTICIPATED MAXIMUM DELAY: ${s.maxDelayMin}`,
               `ANTICIPATED AVERAGE DELAY: ${Math.round(s.avgDelayMin)}`,
               `IMPACTING CONDITION: `,
               `COMMENTS: MODELED ON SWIM DATA, NOT AN FSM RUN`);
    const f = new Date(g.ts), e = new Date(g.end);
    lines.push(`${dd(f)}${hhmm(f)}-${dd(e)}${hhmm(e)}`);
    return lines.join('\n').toUpperCase();
}
/** The proposed GS advisory (Advisories and General Messages v1.3, "GS Advisory - Proposed"). */
function gsAdvisory() {
    const g = gdp, s = g.summary, now = new Date(g.ts);
    const md = `${String(now.getUTCMonth() + 1).padStart(2, '0')}/${String(now.getUTCDate()).padStart(2, '0')}/${now.getUTCFullYear()}`;
    const dd = t => new Date(t).toISOString().slice(8, 10);
    const dh = t => `${dd(t)}/${hhmm(t)}Z`;
    const lines = [
        `ATCSCC ADVZY ### ${g.apt}/${g.center || 'ZZZ'} ${md} CDM PROPOSED GROUND STOP`,
        `CTL ELEMENT: ${g.apt}`,
        `ELEMENT TYPE: APT`,
        `ADL TIME: ${hhmm(g.ts)}Z`,
        `ANTICIPATED GROUND STOP PERIOD: ${dh(g.start)} - ${dh(g.end)}`,
        ...(g.include ? fltIncl(g.include, '') : []),
        `DEP FACILITIES INCLUDED: ${g.centers && g.centers.length ? g.centers.join(' ') : 'ALL'}`,
        `ANTICIPATED TOTAL, MAXIMUM, AVERAGE DELAYS: ${s.totalDelayMin} / ${s.maxDelayMin} / ${Math.round(s.avgDelayMin)}`,
        `PROBABILITY OF EXTENSION: `,
        `IMPACTING CONDITION: `,
        `COMMENTS: MODELED ON SWIM DATA, NOT AN FSM RUN`,
    ];
    const f = new Date(g.ts), e = new Date(g.end);
    lines.push(`${dd(f)}${hhmm(f)}-${dd(e)}${hhmm(e)}`);
    return lines.join('\n').toUpperCase();
}
$('gCopy').addEventListener('click', () => {
    navigator.clipboard && navigator.clipboard.writeText($('gAdv').textContent).catch(() => {});
});
$('gdpForm').addEventListener('submit', e => { e.preventDefault(); runGdp(); });
$('gClear').addEventListener('click', () => { gdp = null; $('gdpOut').hidden = true; $('gCtrs').innerHTML = ''; });

// ── load ────────────────────────────────────────────────────────────────────

const p2 = n => String(n).padStart(2, '0');
function setStatus(text, bad) {
    $('status').textContent = text || '\u00a0';
    $('status').classList.toggle('bad', !!bad);
}

async function load() {
    const apt = $('apt').value.trim().toUpperCase();
    if (!apt) {
        setStatus('No data set open. File > Open Data Set.');
        $('fsmWt').textContent = 'Bar Graph';
        $('note').textContent = 'Open an airport (ATL or KATL) with File > Open Data Set.';
        showDlg('dlgOpen');
        return;
    }
    try {
        const r = await fetch(`/api/tfms/demand/${encodeURIComponent(apt)}?hours=${$('hours').value}&back=${$('back').value}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(r.status);
        data = await r.json();
        fillAfixes();
        const now = new Date(data.ts || Date.now());
        if (!gdp) $('gdtWt').textContent = `GDT Setup: ${data.apt}`;
        document.title = `Bar Graph: ${data.apt}`;
        const rate = pickRate();
        const edcts = data.flights.filter(f => f.edct).length;
        setStatus(`AAR ${rate.aar || '--'}${rate.srcA ? ' (' + rate.srcA.toUpperCase() + ')' : ''}   ` +
                  `ADR ${rate.adr || '--'}${rate.srcD ? ' (' + rate.srcD.toUpperCase() + ')' : ''}   ` +
                  `EDCTs ${edcts}   Flights ${data.flights.length}   Updated ${p2(now.getUTCHours())}${p2(now.getUTCMinutes())}Z`);
        const n = data.flights.length;
        $('note').innerHTML =
            `${n} TFMS flights in the window. Bars are TFMS ETA (arrivals) and ETD (departures); ` +
            `arrived and departed flights are binned at the actual runway time. <b>Status</b> uses FSM's legend: ` +
            `EDCT Issued comes from the controlled departure time SFDPS carries, Irregular from TFMS's diversion flag, ` +
            `Past Dept Time is a flight not yet off whose ETD has passed. <b>Arr/Dep Status</b> here is how firm the demand is ` +
            `(no flight plan = airline schedule only). <b>Centers</b> is the center at the far end of the route: where an ` +
            `arrival departs from, where a departure is going. Bins before now undercount: TFMS drops a flight about ` +
            `${data.pastRetainedMin} minutes after its last message. A TFMS rate of 0 and TBFM's 3600 "no restriction" ` +
            `default are not shown as rates. Click a bar for its flights.`;
        gdpDefaults();
        render();
    } catch (err) {
        console.error(err);
        setStatus(data ? 'Data is stale: the last update failed.' : `No demand data for ${apt}.`, true);
    }
}

// ── FSM menus and dialogs ───────────────────────────────────────────────────

function showDlg(id) {
    const d = $(id);
    d.hidden = false;
    if (!d.dataset.placed) {
        d.style.left = Math.max(10, (innerWidth - d.offsetWidth) / 2) + 'px';
        d.style.top = Math.max(10, (innerHeight - d.offsetHeight) / 3) + 'px';
        d.dataset.placed = '1';
    }
    const f = d.querySelector('input, select');
    if (f) f.focus();
}
document.querySelectorAll('.fsm-dlg').forEach(d => {
    d.addEventListener('click', e => { if (e.target.closest('[data-close]')) d.hidden = true; });
    const t = d.querySelector('.fsm-wt');
    t.addEventListener('pointerdown', e => {
        const r = d.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
        t.setPointerCapture(e.pointerId);
        const mv = ev => { d.style.left = (ev.clientX - dx) + 'px'; d.style.top = Math.max(0, ev.clientY - dy) + 'px'; };
        const up = () => { t.removeEventListener('pointermove', mv); t.removeEventListener('pointerup', up); };
        t.addEventListener('pointermove', mv); t.addEventListener('pointerup', up);
    });
});
const clickIn = (id, sel) => () => { const b = $(id).querySelector(sel); if (b) b.click(); };
const MENUS = {
    file: { label: 'File', items: [
        ['Open Data Set...', () => showDlg('dlgOpen')],
        ['Refresh', () => load()],
        null,
        ['Save...', saveGraphs],
        ['Print...', () => window.print()],
    ] },
    view: { label: 'View', items: [
        ['Arrivals', clickIn('dirs', '[data-dir=a]')],
        ['Departures', clickIn('dirs', '[data-dir=d]')],
        ['Arrivals and Departures', clickIn('dirs', '[data-dir=ad]')],
        null,
        [() => (rateLine ? '\u2713 ' : '\u2003') + 'ADL AAR Line', () => { rateLine = !rateLine; saveUrl(); render(); }],
        null,
        ['GDT Setup', openGdt],
        ['Time Line', () => openTimeLine()],
        ['Bar Graph', () => scrollTo({ top: 0, behavior: 'smooth' })],
    ] },
    bargraph: { label: 'Bar Graph', items: [
        ['Rates...', () => { renderStripSafe(); showDlg('dlgRates'); }],
        null,
        ...TABS.map(t => [t.label, clickIn('tabs', `[data-tab="${t.k}"]`)]),
    ] },
    display: { label: 'Display', items: [
        ['15 Minute Bins', clickIn('bins', '[data-min="15"]')],
        ['30 Minute Bins', clickIn('bins', '[data-min="30"]')],
        ['60 Minute Bins', clickIn('bins', '[data-min="60"]')],
    ] },
    // The main window's menu bar (Figure of the FSM main window). What each of Reports,
    // Alerts, Utilities and Window holds is not in any source here, so they are grayed.
    mfile: { label: 'File', items: [
        ['Open Data Set...', () => showDlg('dlgOpen')],
        ['Update', () => load()],
    ] },
    mview: { label: 'View', items: [
        ['Bar Graph', () => scrollTo({ top: 0, behavior: 'smooth' })],
        ['Time Line', () => openTimeLine()],
        ['GDT Setup', () => { mainElem = 'G'; openGdt(); renderMain(); }],
    ] },
    reports: { label: 'Reports', items: [['(not documented)', null]] },
    alerts: { label: 'Alerts', items: [['(not documented)', null]] },
    utilities: { label: 'Utilities', items: [['(not documented)', null]] },
    window: { label: 'Window', items: [['(not documented)', null]] },
    gdtfile: { label: 'File', items: [
        ['Model', () => runGdp()],
        ['Clear Model', () => $('gClear').click()],
    ] },
    help: { label: 'Help', items: [['About This Data...', () => showDlg('dlgHelp')]] },
};
function renderStripSafe() { if (data) renderStrip(); }

// Inside the TMU workstation FSM's windows are separate desktop windows, as on the real FSM:
// the Bar Graph is this window, and GDT Setup, the Flight List and the dialogs open their own
// (unless the user keeps dialogs inside the tool: System > Preferences > Tool Dialogs).
// Each opens when the page shows it and closes when the page hides it.
FsmFlightList.init($('list'), {
    status: k => STATUS.find(x => x.k === k) || STATUS[STATUS.length - 1],
    preTime,
    onClose: () => { picked = null; render(); },
});
const WS_WINDOWS = !!(window.WsDetach && WsDetach.enabled());
if (window.WsDetach) {
    for (const id of ['dlgOpen', 'dlgRates', 'dlgHelp', 'dlgSearch']) WsDetach.watch($(id), { bar: '.fsm-wt' });
    WsDetach.watch($('list'), { bar: '.fsm-wt', width: 900, onClose: () => { picked = null; render(); } });
    WsDetach.watch($('tl'), { bar: '.fsm-wt', width: 560, onClose: () => { if (picked && picked.tl) { picked = null; FsmTimeLine.clear(); render(); } } });
    if (WS_WINDOWS) $('gdp').hidden = true;
    WsDetach.watch($('gdp'), { bar: '#gdtWt', width: 1000 });
}
function openGdt() {
    gdtOpened = true;
    const g = $('gdp');
    if (WS_WINDOWS) { g.hidden = false; g._ws?.focus(); return; }
    g.hidden = false;
    g.scrollIntoView({ behavior: 'smooth' });
}
const fsmMenu = $('fsmMenu');
let menuOpen = null;
function closeMenu() { fsmMenu.hidden = true; if (menuOpen) menuOpen.classList.remove('on'); menuOpen = null; }
function openMenu(btn) {
    closeMenu();
    const m = MENUS[btn.dataset.m];
    fsmMenu.innerHTML = '';
    for (const it of m.items) {
        if (!it) { fsmMenu.appendChild(document.createElement('hr')); continue; }
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = typeof it[0] === 'function' ? it[0]() : it[0];
        if (!it[1]) b.disabled = true;
        else b.addEventListener('click', () => { closeMenu(); it[1](); });
        fsmMenu.appendChild(b);
    }
    const r = btn.getBoundingClientRect();
    fsmMenu.style.left = (r.left + scrollX) + 'px';
    fsmMenu.style.top = (r.bottom + scrollY) + 'px';
    fsmMenu.hidden = false;
    btn.classList.add('on');
    menuOpen = btn;
}
document.querySelectorAll('.fsm-mb[data-menus]').forEach(mb => {
    for (const k of mb.dataset.menus.split(' ')) {
        const key = (k === 'file' && mb.closest('.gdt-win')) ? 'gdtfile' : k;
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'fsm-mi'; b.dataset.m = key; b.textContent = MENUS[key].label;
        b.addEventListener('click', e => { e.stopPropagation(); menuOpen === b ? closeMenu() : openMenu(b); });
        b.addEventListener('mouseenter', () => { if (menuOpen && menuOpen !== b) openMenu(b); });
        mb.appendChild(b);
    }
});
document.addEventListener('click', e => { if (menuOpen && !fsmMenu.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (menuOpen) return closeMenu();
    const open = [...document.querySelectorAll('.fsm-dlg')].filter(d => !d.hidden).pop();
    if (open) open.hidden = true;
});

$('form').addEventListener('submit', e => { e.preventDefault(); $('dlgOpen').hidden = true; picked = null; gdp = null; $('gdpOut').hidden = true; saveUrl(); load(); });
$('src').addEventListener('change', () => { $('whatif').hidden = $('src').value !== 'custom'; saveUrl(); render(); load(); });
for (const id of ['cAar', 'cAdr']) $(id).addEventListener('input', () => { saveUrl(); render(); });
let rz = null;
window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { render(); renderGdp(); }, 120); });

gdpScopeUi();
gdpTypeUi();
load();
SwimLive.every(load, 60000);
