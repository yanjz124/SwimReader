// Metering report: recorded TBFM outcomes, /api/tbfm/report[/{apt}]. With no airport in the path
// it lists every airport; with one it shows that field's hold by hour, by day, by center and
// point, the delay distribution, STA accuracy against TFMS landing times, and EDCT compliance.
// Every server value goes in with textContent (or a number), never innerHTML.
(function () {
    'use strict';
    const m = location.pathname.match(/^\/tbfm\/([A-Za-z0-9]+)\/report/);
    const APT = m ? m[1].toUpperCase() : null;
    const $ = id => document.getElementById(id);
    const content = $('content');
    const daysSel = $('days');
    const qs = new URLSearchParams(location.search);
    if (qs.get('days')) daysSel.value = qs.get('days');

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }
    const SVG = 'http://www.w3.org/2000/svg';
    function s(tag, attrs) {
        const e = document.createElementNS(SVG, tag);
        for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
        return e;
    }
    const fmt = (v, d = 1) => v == null ? '–' : (+v).toFixed(d);
    const int = v => v == null ? '–' : Math.round(v).toLocaleString('en-US');
    function hhmm(iso) {
        if (!iso) return '–';
        const d = new Date(iso);
        return d.toISOString().slice(5, 10) + ' ' + d.toISOString().slice(11, 16) + 'Z';
    }

    function cell(k, v, cls) {
        const c = el('div', 'cell');
        c.appendChild(el('span', 'k', k));
        c.appendChild(el('span', 'v' + (cls ? ' ' + cls : ''), v));
        return c;
    }

    function panel(title, hint) {
        const p = el('div', 'panel');
        p.appendChild(el('h2', 'sec', title));
        if (hint) p.appendChild(el('div', 'hint', hint));
        const b = el('div', 'body');
        p.appendChild(b);
        return { p, b };
    }

    // One single-series bar chart. Values on one axis only; a second measure gets its own chart.
    function bars(data, { label, value, tip, cls = '', height = 140 }) {
        const W = 600, H = height, L = 34, R = 6, T = 8, B = 20;
        const svg = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img' });
        const max = Math.max(1e-9, ...data.map(value));
        const step = niceStep(max);
        const top = Math.ceil(max / step) * step;
        const y = v => T + (H - T - B) * (1 - v / top);
        const g = s('g', { class: 'grid' }), ax = s('g', { class: 'axis' });
        for (let v = 0; v <= top + 1e-9; v += step) {
            g.appendChild(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v) }));
            const t = s('text', { x: L - 4, y: y(v) + 3, 'text-anchor': 'end' });
            t.textContent = step < 1 ? v.toFixed(1) : Math.round(v);
            ax.appendChild(t);
        }
        svg.appendChild(g);
        const n = data.length, bw = (W - L - R) / n, gap = Math.min(2, bw * 0.2);
        const labelEvery = Math.ceil(n / 24);
        data.forEach((d, i) => {
            const v = value(d) || 0, x = L + i * bw + gap / 2, w = Math.max(1, bw - gap);
            const h = Math.max(0, y(0) - y(v));
            // Hit target is the whole column, not just the (possibly tiny) bar.
            const hit = s('rect', { x: L + i * bw, y: T, width: bw, height: H - T - B, fill: 'transparent' });
            const title = s('title'); title.textContent = tip(d); hit.appendChild(title);
            const r = s('rect', { class: 'bar ' + cls, x, y: y(0) - h, width: w, height: h, rx: Math.min(3, w / 2) });
            const t2 = s('title'); t2.textContent = tip(d); r.appendChild(t2);
            svg.appendChild(r); svg.appendChild(hit);
            if (i % labelEvery === 0) {
                const t = s('text', { x: L + i * bw + bw / 2, y: H - 6, 'text-anchor': 'middle' });
                t.textContent = label(d);
                ax.appendChild(t);
            }
        });
        svg.appendChild(ax);
        return svg;
    }
    function niceStep(max) {
        const raw = max / 4, p = Math.pow(10, Math.floor(Math.log10(raw)));
        const n = raw / p;
        return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
    }

    // A table with an inline bar on one numeric column.
    function table(cols, rows, barKey, barCls) {
        const t = el('table', 'kv');
        const hr = el('tr');
        cols.forEach(c => { const th = el('th', c.num ? 'num' : '', c.h); hr.appendChild(th); });
        if (barKey) hr.appendChild(el('th', '', ''));
        t.appendChild(el('thead')).appendChild(hr);
        const tb = el('tbody');
        const max = barKey ? Math.max(1e-9, ...rows.map(r => r[barKey] || 0)) : 0;
        for (const r of rows) {
            const tr = el('tr');
            cols.forEach(c => {
                const v = c.f ? c.f(r) : r[c.k];
                const td = el('td', (c.num ? 'num ' : '') + (c.cls ? c.cls(r) : ''), v == null ? '–' : String(v));
                if (c.href) {
                    td.textContent = '';
                    const a = el('a', '', v == null ? '–' : String(v));
                    a.href = c.href(r);
                    td.appendChild(a);
                }
                tr.appendChild(td);
            });
            if (barKey) {
                const td = el('td', 'barcell');
                const b = el('div', 'hbar ' + (barCls || ''));
                b.style.width = (100 * (r[barKey] || 0) / max).toFixed(1) + '%';
                td.appendChild(b);
                tr.appendChild(td);
            }
            tb.appendChild(tr);
        }
        if (!rows.length) {
            const tr = el('tr'); const td = el('td', 'dim', 'none'); td.colSpan = cols.length + 1;
            tr.appendChild(td); tb.appendChild(tr);
        }
        t.appendChild(tb);
        return t;
    }

    const delayCls = v => v == null ? 'dim' : v >= 15 ? 'pos big' : v >= 5 ? 'pos' : '';

    // ── directory ────────────────────────────────────────────────────────────
    function renderDirectory(d) {
        content.replaceChildren();
        const strip = el('div', 'strip');
        const a = d.airports || [];
        strip.appendChild(cell('AIRPORTS', int(a.length)));
        strip.appendChild(cell('FLIGHTS', int(d.flights)));
        strip.appendChild(cell('METERED', int(a.reduce((s, r) => s + r.metered, 0))));
        strip.appendChild(cell('HOLD HOURS', fmt(a.reduce((s, r) => s + r.holdHours, 0)), 'warn'));
        content.appendChild(strip);
        if (!a.length) {
            content.appendChild(el('div', 'empty', 'No recorded flights yet. The recorder writes a flight '
                + 'about 15 minutes after TBFM stops scheduling it, so the first lines appear shortly after deploy.'));
            return;
        }
        const wrap = el('div', 'tablewrap');
        wrap.appendChild(table([
            { h: 'AIRPORT', k: 'apt', cls: () => 'cs', href: r => '/tbfm/' + r.apt.toLowerCase() + '/report?days=' + daysSel.value },
            { h: 'FLIGHTS', k: 'flights', num: true },
            { h: 'METERED', k: 'metered', num: true },
            { h: '% MET', f: r => fmt(r.meteredPct, 0), num: true },
            { h: 'HOLD H', f: r => fmt(r.holdHours), num: true },
            { h: 'MEAN', f: r => fmt(r.meanMin), num: true, cls: r => delayCls(r.meanMin) },
            { h: 'P90', f: r => fmt(r.p90Min), num: true, cls: r => delayCls(r.p90Min) },
            { h: 'MAX', f: r => fmt(r.maxMin), num: true, cls: r => delayCls(r.maxMin) },
            { h: '% FROZEN', f: r => fmt(r.frozenPct, 0), num: true },
        ], a, 'holdHours', 'hold'));
        content.appendChild(wrap);
    }

    // ── one airport ──────────────────────────────────────────────────────────
    function renderAirport(d) {
        content.replaceChildren();
        const strip = el('div', 'strip');
        strip.appendChild(cell('FLIGHTS', int(d.flights)));
        strip.appendChild(cell('METERED', int(d.metered) + ' (' + fmt(d.meteredPct, 0) + '%)'));
        strip.appendChild(cell('HOLD HOURS', fmt(d.holdHours), 'warn'));
        strip.appendChild(cell('MEAN HOLD', fmt(d.meanMin) + 'm'));
        strip.appendChild(cell('MEDIAN', fmt(d.medianMin) + 'm'));
        strip.appendChild(cell('P90', fmt(d.p90Min) + 'm', d.p90Min >= 10 ? 'bad' : ''));
        strip.appendChild(cell('MAX', fmt(d.maxMin) + 'm', d.maxMin >= 15 ? 'bad' : ''));
        strip.appendChild(cell('FROZEN', fmt(d.frozenPct, 0) + '%', 'sm'));
        strip.appendChild(cell('HOLD GREW', fmt(d.grewPct, 0) + '%', 'sm'));
        content.appendChild(strip);
        if (!d.flights) {
            content.appendChild(el('div', 'empty', 'No recorded metered flights into ' + d.apt + ' in this window.'));
            return;
        }
        const tz = d.tz ? d.tz.replace(/^America\//, '').replace('_', ' ') + ' local' : 'UTC';
        const grid = el('div', 'panels');
        content.appendChild(grid);

        let p = panel('ARRIVALS BY HOUR (' + tz + ')', 'Average per day over the window, by landing hour.');
        p.b.appendChild(bars(d.hours, {
            label: r => String(r.hour).padStart(2, '0'), value: r => r.flights,
            tip: r => `${String(r.hour).padStart(2, '0')}00: ${fmt(r.flights)} arrivals/day, ${fmt(r.metered)} metered`,
        }));
        grid.appendChild(p.p);

        p = panel('HOLD MINUTES BY HOUR (' + tz + ')', 'Total peak hold per day, metered flights only.');
        p.b.appendChild(bars(d.hours, {
            label: r => String(r.hour).padStart(2, '0'), value: r => r.holdMin, cls: 'hold',
            tip: r => `${String(r.hour).padStart(2, '0')}00: ${fmt(r.holdMin)} min/day held, mean ${fmt(r.meanMin)} min per metered flight`,
        }));
        grid.appendChild(p.p);

        p = panel('HOLD HOURS BY DAY');
        p.b.appendChild(bars(d.byDay, {
            label: r => r.day.slice(5), value: r => r.holdHours, cls: 'hold',
            tip: r => `${r.day}: ${r.flights} flights, ${r.metered} metered, ${fmt(r.holdHours)} h held, worst ${fmt(r.maxMin)} min`,
        }));
        grid.appendChild(p.p);

        p = panel('HOLD DISTRIBUTION', 'Flights by peak hold, minutes. 0-1 is sequencing, not holding.');
        p.b.appendChild(bars(d.hist, {
            label: r => r.hi == null ? r.lo + '+' : r.lo + '-' + r.hi, value: r => r.flights,
            tip: r => `${r.hi == null ? r.lo + '+' : r.lo + '-' + r.hi} min: ${r.flights} flights`,
        }));
        grid.appendChild(p.p);

        p = panel('WHERE THE HOLD SAT', 'Center and point carrying the flight\'s largest delay at its peak.');
        p.b.appendChild(table([
            { h: 'CENTER', k: 'key', cls: () => 'cs' },
            { h: 'FLIGHTS', k: 'metered', num: true },
            { h: 'HOLD H', f: r => fmt(r.holdHours), num: true },
            { h: 'MEAN', f: r => fmt(r.meanMin), num: true, cls: r => delayCls(r.meanMin) },
        ], d.byCtr, 'holdHours', 'hold'));
        p.b.appendChild(el('div', 'hint', ' '));
        p.b.appendChild(table([
            { h: 'CENTER/POINT', k: 'key' },
            { h: 'FLIGHTS', k: 'metered', num: true },
            { h: 'HOLD H', f: r => fmt(r.holdHours), num: true },
            { h: 'MEAN', f: r => fmt(r.meanMin), num: true, cls: r => delayCls(r.meanMin) },
        ], d.byPoint, 'holdHours', 'hold'));
        grid.appendChild(p.p);

        p = panel('CENTERS ASKED TO HOLD', 'Flights whose point in that center carried 1 min or more. '
            + 'Overlapping by design: TBFM moves a hold upstream, so one flight can appear under several centers.');
        p.b.appendChild(table([
            { h: 'CENTER', k: 'ctr', cls: () => 'cs' },
            { h: 'FLIGHTS', k: 'flights', num: true },
            { h: 'MEAN', f: r => fmt(r.meanMin), num: true, cls: r => delayCls(r.meanMin) },
        ], d.asked, 'flights'));
        grid.appendChild(p.p);

        // Structure tables share one panel with a switch, since each is a short list.
        const groups = [
            ['GATE', d.byGate], ['RUNWAY', d.byRwy], ['CONFIG', d.byCfg], ['ORIGIN', d.byDep], ['TYPE', d.byType],
        ];
        p = panel('BY STRUCTURE', 'All recorded arrivals, with how many were metered and their mean hold.');
        const tog = el('div', 'toggle');
        const holder = el('div');
        function show(i) {
            [...tog.children].forEach((a, j) => a.className = i === j ? 'on' : '');
            holder.replaceChildren(table([
                { h: groups[i][0], k: 'key', cls: () => 'cs' },
                { h: 'FLIGHTS', k: 'flights', num: true },
                { h: 'METERED', k: 'metered', num: true },
                { h: 'MEAN', f: r => fmt(r.meanMin), num: true, cls: r => delayCls(r.meanMin) },
            ], groups[i][1] || [], 'flights'));
        }
        groups.forEach((g, i) => { const a = el('a', '', g[0]); a.addEventListener('click', () => show(i)); tog.appendChild(a); });
        p.p.insertBefore(tog, p.b);
        p.b.appendChild(holder);
        show(0);
        grid.appendChild(p.p);

        const acc = d.accuracy || {};
        p = panel('HOW GOOD WAS THE SCHEDULE', `Actual landing (TFMS) minus TBFM's runway time. `
            + `+ means landed later than predicted. Scored ${int(acc.withLanding)} of ${int(d.flights)} flights `
            + `(the rest had no TFMS landing time by the time TBFM let go).`);
        const accRows = [
            ['runway STA, first seen', acc.staFirst], ['runway STA, when frozen', acc.staFrozen],
            ['runway STA, last', acc.staLast], ['runway ETA, first seen', acc.etaFirst],
        ].map(([k, a]) => Object.assign({ k }, a || {}));
        p.b.appendChild(table([
            { h: 'PREDICTION', k: 'k' },
            { h: 'N', k: 'n', num: true },
            { h: 'LEAD', f: r => r.leadMin == null ? '–' : fmt(r.leadMin, 0) + 'm', num: true },
            { h: 'MEDIAN', f: r => fmt(r.medianMin), num: true },
            { h: 'MEAN |ERR|', f: r => fmt(r.meanAbsMin), num: true },
            { h: 'P90 |ERR|', f: r => fmt(r.p90AbsMin), num: true },
            { h: '≤2 MIN', f: r => r.within2Pct == null ? '–' : fmt(r.within2Pct, 0) + '%', num: true },
        ], accRows));
        grid.appendChild(p.p);

        const g = d.ground || {};
        p = panel('GROUND DELAY (EDCT)', 'Flights that had an EDCT, and whether they took off inside its -5/+5 minute window.');
        p.b.appendChild(table([
            { h: 'WITH EDCT', k: 'withEdct', num: true },
            { h: 'SCORED', k: 'scored', num: true },
            { h: 'IN WINDOW', f: r => r.compliantPct == null ? '–' : fmt(r.compliantPct, 0) + '%', num: true },
            { h: 'EARLY', f: r => r.earlyPct == null ? '–' : fmt(r.earlyPct, 0) + '%', num: true },
            { h: 'LATE', f: r => r.latePct == null ? '–' : fmt(r.latePct, 0) + '%', num: true },
            { h: 'MEDIAN', f: r => fmt(r.medianMin), num: true },
            { h: 'ALSO HELD', k: 'alsoHeld', num: true },
        ], [g]));
        grid.appendChild(p.p);

        const wp = panel('LONGEST HOLDS');
        wp.b.appendChild(table([
            { h: 'CALLSIGN', k: 'aid', cls: () => 'cs', href: r => '/track/' + encodeURIComponent(r.aid) },
            { h: 'FROM', k: 'dep' },
            { h: 'TYPE', k: 'type' },
            { h: 'PEAK', f: r => fmt(r.peakMin), num: true, cls: r => delayCls(r.peakMin) },
            { h: 'FIRST', f: r => fmt(r.firstMin), num: true },
            { h: 'WHERE', f: r => (r.ctr || '?') + '/' + (r.point || '?') },
            { h: 'RWY', k: 'rwy' },
            { h: 'CTRS', k: 'centers', num: true },
            { h: 'FLAGS', f: r => (r.frozen ? 'FRZ ' : '') + (r.edct ? 'EDCT' : ''), cls: () => 'flags' },
            { h: 'LANDED', f: r => hhmm(r.at) },
        ], d.worst || []));
        wp.p.style.gridColumn = '1 / -1';
        grid.appendChild(wp.p);
    }

    async function load() {
        const days = daysSel.value;
        $('status').textContent = 'loading…';
        try {
            const url = APT ? `/api/tbfm/report/${encodeURIComponent(APT)}?days=${days}` : `/api/tbfm/report?days=${days}`;
            const r = await fetch(url);
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const d = await r.json();
            if (d.enabled === false) {
                content.replaceChildren(el('div', 'empty', 'TBFM is not configured on this server, so nothing is recorded.'));
                $('status').textContent = '';
                return;
            }
            const ds = d.days || [];
            $('range').textContent = ds.length ? `${ds[ds.length - 1]} to ${ds[0]} UTC, ${ds.length} day file${ds.length === 1 ? '' : 's'}` : 'no recorded days yet';
            (APT ? renderAirport : renderDirectory)(d);
            $('status').textContent = 'updated ' + new Date().toISOString().slice(11, 16) + 'Z';
        } catch (e) {
            $('status').textContent = 'error: ' + e.message;
        }
    }

    if (APT) {
        $('title').textContent = 'METERING REPORT';
        $('aptname').textContent = APT;
        document.title = APT + ' Metering Report';
        if (window.AptNav) AptNav.render(APT, 'report');
    }
    daysSel.addEventListener('change', () => {
        const u = new URL(location.href);
        u.searchParams.set('days', daysSel.value);
        history.replaceState(null, '', u.pathname + u.search);
        load();
    });
    load();
    // Day files only change as flights close; a 5-minute refresh is plenty.
    setInterval(load, 5 * 60 * 1000);
})();
