// Demand vs. capacity after the fact: /api/tfm/demand-review[/{apt}]. With no airport in the path it
// ranks every recorded airport; with one it shows a local day hour by hour (forecast, rate, actual),
// the days of the window, and how the forecast did at each lead.
// Server values go in with textContent, never innerHTML.
(function () {
    'use strict';
    const m = location.pathname.match(/^\/tfm\/review\/([A-Za-z0-9]+)/);
    const APT = m ? AptNav.lid(m[1]) : null;
    const $ = id => document.getElementById(id);
    const content = $('content');
    const qs = new URLSearchParams(location.search);
    const FILTERS = ['side', 'lead', 'days'];
    for (const k of FILTERS) {
        const v = qs.get(k);
        if (v && [...$(k).options].some(o => o.value === v)) $(k).value = v;
    }
    let day = qs.get('day');
    let sort = { k: 'overHours', dir: -1 };
    let seq = 0;

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }
    function s(tag, attrs) {
        const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
        return e;
    }
    const num = v => v == null ? '–' : (Math.round(v * 10) / 10).toLocaleString('en-US');
    const pct = v => v == null ? '–' : Math.round(v) + '%';
    const signed = v => v == null ? '–' : (v > 0 ? '+' : '') + Math.round(v) + '%';
    const hh = h => String(h).padStart(2, '0') + '00';
    const arr = () => $('side').value === 'arr';
    const verb = () => arr() ? 'Landed' : 'Departed';
    const rateName = () => arr() ? 'AAR' : 'ADR';

    function cell(k, v, cls) {
        const c = el('div', 'cell');
        c.append(el('span', 'k', k), el('span', 'v' + (cls ? ' ' + cls : ''), v));
        return c;
    }
    function strip(t) {
        const e = el('div', 'strip');
        e.append(cell('HOURS SCORED', num(t.hours)), cell('FORECAST', num(t.fcst)),
            cell(verb().toUpperCase(), num(t.actual)), cell('DIFFERENCE', signed(t.diffPct)),
            cell('TYPICAL MISS', t.missPerHour == null ? '–' : num(t.missPerHour) + '/hr'),
            cell('HOURS OVER ' + rateName(), num(t.overHours), t.overHours ? 'warn' : ''),
            cell('OF RATE, THOSE HOURS', pct(t.delivered)), cell('SCORE', pct(t.score)));
        return e;
    }

    // cols: { h, k (sort key), f(row) -> text or node, l (left aligned), cls(row) }
    function table(cols, rows, opt = {}) {
        const t = el('table', 'rv-t'), hr = el('tr'), tb = el('tbody');
        for (const c of cols) {
            const th = el('th', c.l ? 'l' : '');
            if (opt.onSort) {
                const b = el('button', '', c.h + (sort.k === c.k ? (sort.dir < 0 ? ' ▼' : ' ▲') : ''));
                b.addEventListener('click', () => opt.onSort(c.k));
                th.appendChild(b);
                if (sort.k === c.k) th.setAttribute('aria-sort', sort.dir < 0 ? 'descending' : 'ascending');
            } else th.textContent = c.h;
            hr.appendChild(th);
        }
        for (const r of rows) {
            const tr = el('tr', opt.on && opt.on(r) ? 'on' : '');
            for (const c of cols) {
                const td = el('td', [c.l ? 'l' : '', c.cls ? c.cls(r) : ''].join(' ').trim());
                td.append(c.f(r));
                tr.appendChild(td);
            }
            tb.appendChild(tr);
        }
        const head = el('thead');
        head.appendChild(hr);
        t.append(head, tb);
        const w = el('div', 'scroll');
        w.appendChild(t);
        return w;
    }
    const statCols = () => [
        { h: 'Hours', k: 'hours', f: r => num(r.hours) },
        { h: 'Forecast', k: 'fcst', f: r => num(r.fcst) },
        { h: verb(), k: 'actual', f: r => num(r.actual) },
        { h: 'Difference', k: 'diffPct', f: r => signed(r.diffPct) },
        { h: 'Typical miss/hr', k: 'missPerHour', f: r => num(r.missPerHour) },
        { h: 'Hours over ' + rateName(), k: 'overHours', f: r => r.rateHours ? num(r.overHours) : 'no rate', cls: r => r.overHours ? 'over' : r.rateHours ? '' : 'none' },
        { h: '% of rate, those hours', k: 'delivered', f: r => pct(r.delivered) },
        { h: 'Score', k: 'score', f: r => pct(r.score) },
    ];

    // ── all airports ─────────────────────────────────────────────────────────
    function renderAll(d) {
        const rows = d.airports.map(a => Object.assign({ apt: a.apt }, a.s));
        if (!rows.length) { empty(); return; }
        const val = r => r[sort.k];
        rows.sort((a, b) => {
            const x = val(a), y = val(b);
            if (x == null || y == null) return (x == null) - (y == null);
            return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || b.actual - a.actual;
        });
        const box = el('div', 'rv');
        box.append(el('h2', '', `${rows.length} airports, last ${d.days === 1 ? 'day' : d.days + ' days'}`),
            el('p', 'hint', `"Over ${rateName()}" is an hour whose forecast was more than the rate then in force. Pick an airport to see it hour by hour.`),
            table([{ h: 'Airport', k: 'apt', f: r => {
                const a = el('a', '', r.apt);
                a.href = '/tfm/review/' + r.apt.toLowerCase() + query(false);
                return a;
            } }, ...statCols()], rows, { onSort: k => {
                sort = { k, dir: sort.k === k ? -sort.dir : k === 'apt' ? 1 : -1 };
                renderAll(d);
            } }));
        content.replaceChildren(box);
    }

    // ── one airport ──────────────────────────────────────────────────────────
    function renderAirport(d) {
        if (!d.byDay.length) { empty(); return; }
        const cur = d.byDay.find(x => x.day === day) || d.byDay[0];
        const tz = d.tz ? d.tz.split('/').pop().replace(/_/g, ' ') + ' time' : 'UTC';
        const box = el('div', 'rv');
        box.append(el('h2', '', `${cur.day}, by hour (${tz})`), legend(), chart(cur.hours, !!d.tz));
        const cols = el('div', 'rv-cols');

        const left = el('div');
        left.append(el('h2', '', 'Hours of ' + cur.day), table([
            { h: 'Local', f: r => hh(r.hour) },
            { h: 'UTC', f: r => r.t.slice(11, 13) + '00Z' },
            { h: 'Forecast', f: r => num(r.fcst) },
            { h: rateName(), f: r => num(r.rate) },
            { h: verb(), f: r => r.actual == null ? `feed ${r.min} min` : num(r.actual), cls: r => r.actual == null ? 'none' : '' },
            { h: 'Miss', f: r => r.actual == null || r.fcst == null ? '–' : (r.actual > r.fcst ? '+' : '') + (r.actual - r.fcst) },
            { h: '', l: true, f: r => isOver(r) ? 'over ' + rateName() : '', cls: () => 'over' },
        ], cur.hours));

        const right = el('div');
        right.append(el('h2', '', 'Days'), table([{ h: 'Day', f: r => {
            const b = el('button', 'day', r.day);
            b.addEventListener('click', () => { day = r.day; save(); renderAirport(d); });
            return b;
        } }, ...statCols()], d.byDay.map(x => Object.assign({ day: x.day }, x.s)), { on: r => r.day === cur.day }),
        el('h2', '', 'How the forecast did, by how far ahead it was made'),
        table([{ h: 'Made', f: r => r.lead + (r.lead === 1 ? ' hour' : ' hours') + ' ahead' }, ...statCols()],
            d.byLead.map(x => Object.assign({ lead: x.lead }, x.s)), { on: r => r.lead === d.lead }));
        cols.append(right, left);
        box.appendChild(cols);
        content.replaceChildren(strip(d.total), box);
    }
    const isOver = r => r.fcst != null && r.rate != null && r.fcst > r.rate;

    function legend() {
        const l = el('div', 'rv-legend');
        for (const [c, t] of [['a', verb()], ['f', `Forecast ${$('lead').value} h ahead`], ['r', rateName() + ' in force']]) {
            const i = el('span'); i.append(el('i', c), t); l.appendChild(i);
        }
        return l;
    }

    // Bars are what happened, the tick across each column is what was forecast, the dashed step is
    // the rate. A day has 24 columns whatever was recorded, so a gap shows as a gap.
    function chart(hours, local) {
        const W = 960, H = 260, L = 36, R = 8, T = 10, B = 24, n = 24;
        const plot = el('div', 'rv-plot');
        const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Forecast, rate and actual by hour; the same numbers are in the table below' });
        const max = Math.max(4, ...hours.flatMap(h => [h.fcst || 0, h.rate || 0, h.actual || 0]));
        const step = niceStep(max), top = Math.ceil(max / step) * step;
        const bw = (W - L - R) / n, x = i => L + i * bw, y = v => T + (H - T - B) * (1 - v / top);
        for (let v = 0; v <= top; v += step) {
            svg.appendChild(s('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }));
            const t = s('text', { x: L - 5, y: y(v) + 4, 'text-anchor': 'end' }); t.textContent = v; svg.appendChild(t);
        }
        for (let i = 0; i < n; i += 2) {
            const t = s('text', { x: x(i) + bw / 2, y: H - 7, 'text-anchor': 'middle' }); t.textContent = hh(i); svg.appendChild(t);
        }
        const tip = el('div', 'rv-tip'); tip.hidden = true;
        let path = '', lastHour = null;
        for (const h of hours) {
            const i = h.hour, g = 4, w = bw - 2 * g;
            if (h.actual) {
                const yt = y(h.actual), hgt = y(0) - yt, r = Math.min(4, hgt);
                svg.appendChild(s('path', { class: 'actual', d: `M${x(i) + g},${y(0)}v${-(hgt - r)}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}v${hgt - r}z` }));
            }
            if (h.rate != null) path += `${lastHour === i - 1 ? 'L' : 'M'}${x(i)},${y(h.rate)}H${x(i) + bw}`;
            lastHour = h.rate != null ? i : null;
        }
        if (path) svg.appendChild(s('path', { class: 'rate', d: path }));
        for (const h of hours) {
            const i = h.hour;
            if (h.fcst != null) svg.appendChild(s('rect', { class: 'fcst', x: x(i) + 1.5, y: y(h.fcst) - 2.5, width: bw - 3, height: 5 }));
            const hit = s('rect', { class: 'hit', x: x(i), y: T, width: bw, height: H - T - B, tabindex: 0 });
            const show = () => {
                tip.textContent = `${local ? `${hh(i)} local (${h.t.slice(11, 13)}00Z)` : hh(i) + 'Z'}\nForecast ${num(h.fcst)}\n${rateName()} ${num(h.rate)}${h.src && h.rate != null ? ' (' + h.src.toUpperCase() + ')' : ''}\n`
                    + (h.actual == null ? `${verb()}: feed alive ${h.min} min, not counted` : `${verb()} ${h.actual}${h.est ? ` (${h.est} at estimated time)` : ''}`);
                tip.hidden = false;
                const f = (x(i) + bw / 2) / W;
                tip.style.left = f < 0.6 ? `calc(${100 * (x(i) + bw) / W}% + 4px)` : '';
                tip.style.right = f < 0.6 ? '' : `calc(${100 * (1 - x(i) / W)}% + 4px)`;
            };
            const hide = () => { tip.hidden = true; };
            hit.addEventListener('mouseenter', show); hit.addEventListener('focus', show);
            hit.addEventListener('mouseleave', hide); hit.addEventListener('blur', hide);
            svg.appendChild(hit);
        }
        plot.append(svg, tip);
        const w = el('div', 'scroll');
        w.appendChild(plot);
        return w;
    }
    function niceStep(max) {
        const raw = max / 5, p = Math.pow(10, Math.floor(Math.log10(raw))), q = raw / p;
        return Math.max(1, (q <= 1 ? 1 : q <= 2 ? 2 : q <= 5 ? 5 : 10) * p);
    }

    // ── loading ──────────────────────────────────────────────────────────────
    function empty() {
        content.replaceChildren(el('div', 'empty', (APT ? `No scored hours for ${APT} in this window yet. ` : 'No scored hours in this window yet. ')
            + 'An hour is written about 45 minutes after it ends, and its forecast has to have been recorded beforehand, so the first ones appear a few hours after the recorder starts.'));
    }
    function query(withDay) {
        const q = new URLSearchParams();
        for (const k of FILTERS) q.set(k, $(k).value);
        if (withDay && day) q.set('day', day);
        return '?' + q;
    }
    const save = () => history.replaceState(null, '', location.pathname + query(true));

    async function load() {
        const my = ++seq;
        $('status').textContent = 'loading…';
        try {
            const r = await fetch('/api/tfm/demand-review' + (APT ? '/' + encodeURIComponent(APT) : '') + query(false));
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const d = await r.json();
            if (my !== seq) return;   // a newer filter choice is already loading
            if (d.enabled === false) content.replaceChildren(el('div', 'empty', 'Not recorded on this server.'));
            else (APT ? renderAirport : renderAll)(d);
            $('status').textContent = 'updated ' + new Date().toISOString().slice(11, 16) + 'Z';
        } catch (e) {
            if (my === seq) $('status').textContent = 'error: ' + e.message;
        }
    }

    if (APT) {
        $('aptname').textContent = APT;
        document.title = APT + ' Demand vs. Capacity Review';
        AptNav.render(APT, 'review');
        $('all').hidden = false;
    }
    for (const k of FILTERS) $(k).addEventListener('change', () => { save(); $('all').href = '/tfm/review' + query(false); load(); });
    $('all').href = '/tfm/review' + query(false);
    load();
    SwimLive.every(load, 10 * 60 * 1000);
})();
