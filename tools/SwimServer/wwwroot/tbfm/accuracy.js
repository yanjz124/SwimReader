// Prediction accuracy: how close TBFM's runway times and TFMS's ETA came to the actual landing,
// from /api/tbfm/accuracy[/{apt}] (PredictionReport on the server decides what counts).
// Drawn with report-ui.js; server values go in with textContent, never innerHTML.
(function () {
    'use strict';
    const { el, s, fmt, int, hhmm, cell, panel, bars, niceStep, table } = window.TbfmReportUi;
    const m = location.pathname.match(/^\/tbfm\/([A-Za-z0-9]+)\/accuracy/);
    const APT = m ? m[1].toUpperCase() : null;
    const $ = id => document.getElementById(id);
    const content = $('content');
    const daysSel = $('days');
    const wanted = new URLSearchParams(location.search).get('days');
    if (wanted && [...daysSel.options].some(o => o.value === wanted)) daysSel.value = wanted;

    const SERIES = [
        { k: 'sta', name: 'TBFM STA', color: 'var(--ac-sta)' },
        { k: 'eta', name: 'TBFM ETA', color: 'var(--ac-eta)' },
        { k: 'tfms', name: 'TFMS ETA', color: 'var(--ac-tfms)' },
    ];
    const signed = v => v == null ? '–' : (v > 0 ? '+' : '') + fmt(v);
    const pct = v => v == null ? '–' : fmt(v, 0) + '%';
    const scoreCols = [
        { h: 'FLIGHTS', f: r => int(r.n), num: true },
        { h: 'MADE', f: r => r.leadMin == null ? '–' : fmt(r.leadMin, 0) + ' min out', num: true },
        { h: 'TYPICAL MISS', f: r => fmt(r.medAbsMin), num: true },
        { h: 'AVERAGE MISS', f: r => fmt(r.meanAbsMin), num: true },
        { h: '9 IN 10 WITHIN', f: r => fmt(r.p90AbsMin), num: true },
        { h: 'LEANS', f: r => signed(r.biasMin), num: true },
        { h: 'WITHIN 2 MIN', f: r => pct(r.within2Pct), num: true },
        { h: 'WITHIN 5 MIN', f: r => pct(r.within5Pct), num: true },
    ];

    // Lines of average miss against time to go, landing at the right edge. One shared y axis; the
    // crosshair reads all series at the nearest point, and arrow keys step it.
    function lineChart(points, series, label) {
        // A phone gets a narrower drawing, not a shrunken one, so the labels stay readable.
        const W = innerWidth < 600 ? 380 : 760, H = 240, L = 34, R = 78, T = 18, B = 34;
        const wrap = el('div', 'linewrap');
        const legend = el('div', 'legend');
        for (const x of series) {
            const e = el('span', '', x.name), i = el('i');
            i.style.background = x.color;
            e.prepend(i);
            legend.appendChild(e);
        }
        wrap.appendChild(legend);
        const plot = el('div'); plot.style.position = 'relative';
        const svg = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': label });
        const max = Math.max(1, ...points.flatMap(p => series.map(x => p[x.k].meanAbsMin || 0)));
        const step = niceStep(max), top = Math.ceil(max / step) * step;
        const far = points[0].x, near = points[points.length - 1].x;
        const X = v => L + (W - L - R) * (far - v) / Math.max(1, far - near);
        const Y = v => T + (H - T - B) * (1 - v / top);
        const g = s('g', { class: 'grid' }), ax = s('g', { class: 'axis' });
        for (let v = 0; v <= top + 1e-9; v += step) {
            g.appendChild(s('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v) }));
            const t = s('text', { x: L - 5, y: Y(v) + 3, 'text-anchor': 'end' }); t.textContent = v; ax.appendChild(t);
        }
        for (const p of points) {
            const t = s('text', { x: X(p.x), y: H - B + 14, 'text-anchor': 'middle' }); t.textContent = p.x; ax.appendChild(t);
        }
        const yt = s('text', { class: 'unit', x: 2, y: 10 }); yt.textContent = 'average miss, minutes';
        const xt = s('text', { class: 'unit', x: (L + W - R) / 2, y: H - 4, 'text-anchor': 'middle' }); xt.textContent = 'minutes to go before landing';
        svg.append(g, ax, yt, xt);
        const cross = s('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' });
        svg.appendChild(cross);
        const ends = [];
        for (const x of series) {
            const pts = points.filter(p => p[x.k].meanAbsMin != null);
            if (!pts.length) continue;
            const ln = s('path', { class: 'ln', d: pts.map((p, i) => (i ? 'L' : 'M') + X(p.x).toFixed(1) + ' ' + Y(p[x.k].meanAbsMin).toFixed(1)).join('') });
            ln.style.stroke = x.color;
            svg.appendChild(ln);
            for (const p of pts) {
                const c = s('circle', { class: 'dot', cx: X(p.x), cy: Y(p[x.k].meanAbsMin), r: 4 });
                c.style.fill = x.color; svg.appendChild(c);
            }
            const last = pts[pts.length - 1];
            ends.push({ x, at: X(last.x) + 9, y: Y(last[x.k].meanAbsMin) + 3 });
        }
        // Name each line at its end, nudged apart where they finish together.
        ends.sort((a, b) => a.y - b.y);
        ends.forEach((e, i) => { if (i) e.y = Math.max(e.y, ends[i - 1].y + 12); });
        for (const e of ends) { const t = s('text', { class: 'unit', x: e.at, y: e.y }); t.textContent = e.x.name; svg.appendChild(t); }
        plot.appendChild(svg);
        const tip = el('div', 'tip'); tip.hidden = true; plot.appendChild(tip);
        let at = -1;
        const show = i => {
            at = i;
            const p = points[i];
            cross.setAttribute('x1', X(p.x)); cross.setAttribute('x2', X(p.x)); cross.setAttribute('visibility', 'visible');
            tip.replaceChildren(el('b', '', p.x + ' min to go'));
            for (const x of series) tip.appendChild(el('div', '', `${x.name}: ${fmt(p[x.k].meanAbsMin)} min off, leans ${signed(p[x.k].biasMin)}`));
            tip.appendChild(el('div', '', int(p.n) + ' flights'));
            tip.hidden = false;
            const px = X(p.x) / W * plot.clientWidth;
            tip.style.left = Math.max(0, px + 12 + tip.offsetWidth > plot.clientWidth ? px - 12 - tip.offsetWidth : px + 12) + 'px';
        };
        const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); };
        svg.addEventListener('pointermove', e => {
            const r = svg.getBoundingClientRect(), vx = (e.clientX - r.left) / r.width * W;
            let best = 0;
            points.forEach((p, i) => { if (Math.abs(X(p.x) - vx) < Math.abs(X(points[best].x) - vx)) best = i; });
            show(best);
        });
        svg.addEventListener('pointerleave', hide);
        svg.addEventListener('blur', hide);
        svg.addEventListener('focus', () => show(at < 0 ? 0 : at));
        svg.addEventListener('keydown', e => {
            const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (d) { e.preventDefault(); show(Math.min(points.length - 1, Math.max(0, at + d))); }
        });
        wrap.appendChild(plot);
        return wrap;
    }

    function toggled(title, hint, choices, draw) {
        const p = panel(title, hint);
        const tog = el('div', 'toggle'), holder = el('div', 'scrollx');
        const pick = i => {
            [...tog.children].forEach((b, j) => { b.className = i === j ? 'on' : ''; b.setAttribute('aria-pressed', i === j); });
            holder.replaceChildren(draw(choices[i][1]));
        };
        choices.forEach((c, i) => { const b = el('button', '', c[0]); b.type = 'button'; b.addEventListener('click', () => pick(i)); tog.appendChild(b); });
        p.p.insertBefore(tog, p.b);
        p.b.appendChild(holder);
        pick(0);
        return p.p;
    }

    const pairCols = (h, href) => [
        { h, k: 'key', cls: () => 'cs', href },
        { h: 'FIRST: N', f: r => int(r.first.n), num: true },
        { h: 'MISS', f: r => fmt(r.first.meanAbsMin), num: true },
        { h: 'LEANS', f: r => signed(r.first.biasMin), num: true },
        { h: 'FROZEN: N', f: r => int(r.frozen.n), num: true },
        { h: 'MISS', f: r => fmt(r.frozen.meanAbsMin), num: true },
        { h: 'LEANS', f: r => signed(r.frozen.biasMin), num: true },
    ];

    function render(d) {
        content.replaceChildren();
        const strip = el('div', 'strip');
        strip.appendChild(cell('METERED FLIGHTS', int(d.flights)));
        strip.appendChild(cell('LANDINGS SCORED', int(d.landed)));
        if (d.first.n) {
            strip.appendChild(cell('FIRST SCHEDULE OFF BY', fmt(d.first.meanAbsMin) + 'm'));
            strip.appendChild(cell('MADE', fmt(d.first.leadMin, 0) + 'm out', 'sm'));
        }
        if (d.frozen.n) {
            strip.appendChild(cell('FROZEN SCHEDULE OFF BY', fmt(d.frozen.meanAbsMin) + 'm'));
            strip.appendChild(cell('MADE', fmt(d.frozen.leadMin, 0) + 'm out', 'sm'));
            strip.appendChild(cell('FROZEN WITHIN 2 MIN', pct(d.frozen.within2Pct)));
        }
        content.appendChild(strip);
        if (!d.landed) {
            content.appendChild(el('div', 'empty', 'No recorded landings' + (APT ? ' at ' + APT : '') + ' in this window.'));
            return;
        }
        const grid = el('div', 'panels');
        content.appendChild(grid);
        const tz = d.tz ? d.tz.replace(/^America\//, '').replace('_', ' ') + ' local' : 'UTC';

        // Head to head
        let p = panel('TBFM AGAINST TFMS, BY MINUTES TO GO', 'The same flights at the same moment: a flight counts at a '
            + 'point only when all three times were there. Minutes to go are by TBFM\'s own clock at that moment.');
        p.p.classList.add('wide');
        const lead = d.leads.filter(r => r.n > 0);
        if (lead.length >= 2) {
            p.b.appendChild(lineChart(lead.map(r => Object.assign({ x: r.lead }, r)), SERIES, 'Average miss by minutes to go for TBFM STA, TBFM ETA and TFMS ETA'));
            if (d.leadsFrom) p.b.appendChild(el('div', 'cap', 'These snapshots have been recorded since ' + hhmm(d.leadsFrom) + ', so earlier flights in the window are not in this chart.'));
            const w = el('div', 'scrollx');
            w.appendChild(table([
                { h: 'MIN TO GO', k: 'lead', num: true }, { h: 'FLIGHTS', f: r => int(r.n), num: true },
                ...SERIES.flatMap(x => [
                    { h: x.name + ' MISS', f: r => fmt(r[x.k].meanAbsMin), num: true },
                    { h: 'LEANS', f: r => signed(r[x.k].biasMin), num: true },
                ]),
            ], lead));
            p.b.appendChild(w);
        } else {
            p.b.appendChild(el('div', 'cap', 'Not enough flights yet. TFMS estimates were not recorded before this page was '
                + 'built, so this fills in as flights land from now on.'));
        }
        grid.appendChild(p.p);

        // Headline table
        p = panel('EACH PREDICTION', 'Minutes. A typical miss is the middle flight; "leans" is the middle error, + meaning flights landed later than predicted.');
        p.p.classList.add('wide');
        p.b.appendChild(table([{ h: 'PREDICTION', k: 'k' }, ...scoreCols], [
            Object.assign({ k: 'TBFM STA, first seen' }, d.first),
            Object.assign({ k: 'TBFM ETA, first seen' }, d.firstEta),
            Object.assign({ k: 'TBFM STA, when frozen' }, d.frozen),
            Object.assign({ k: 'TFMS original plan' }, d.plan),
            Object.assign({ k: 'First STA, already airborne' }, d.airborne),
            Object.assign({ k: 'First STA, still on the ground' }, d.onGround),
        ]));
        const dropped = [['first STA', d.first], ['frozen STA', d.frozen], ['TFMS plan', d.plan]].filter(x => x[1].dropped);
        if (dropped.length) p.b.appendChild(el('div', 'cap', `Left out as more than ${d.maxErrMin} minutes off: ` + dropped.map(x => `${int(x[1].dropped)} ${x[0]}`).join(', ') + '.'));
        grid.appendChild(p.p);

        // How far out the first schedule was
        const name = r => r.hi == null ? r.lo + '+' : r.lo + '-' + r.hi;
        p = panel('FIRST SCHEDULE, BY HOW FAR OUT IT WAS MADE', 'Average miss in minutes of TBFM\'s first runway STA, by minutes before landing. Different flights in each bar.');
        const spans = d.spans.filter(r => r.sta.n > 0);
        p.b.appendChild(bars(spans, {
            label: name, value: r => r.sta.meanAbsMin,
            tip: r => `${name(r)} min before landing: off by ${fmt(r.sta.meanAbsMin)} min on average, leans ${signed(r.sta.biasMin)}, ${int(r.sta.n)} flights (ETA off by ${fmt(r.eta.meanAbsMin)})`,
        }));
        grid.appendChild(p.p);

        // Error distribution
        const range = r => r.lo == null ? 'more than 15 min early' : r.hi == null ? '15 min or more late' : `${signed(r.lo).replace('.0', '')} to ${signed(r.hi).replace('.0', '')} min`;
        const dist = [['FROZEN STA', d.histFrozen], ['FIRST STA', d.histFirst]].filter(x => x[1].some(b => b.n));
        if (dist.length) grid.appendChild(toggled('HOW THE MISSES SPREAD', 'Flights by error, minutes. Left of zero landed early, right of zero landed late; the green bar is within a minute.', dist, h => {
            const svg = bars(h, {
                label: r => r.lo == null ? '<-15' : r.hi == null ? '15+' : r.lo === -1 ? '0' : signed(r.lo + 1).replace('.0', ''),
                value: r => r.n, tip: r => `${range(r)}: ${int(r.n)} flights`,
            });
            const mid = h.findIndex(r => r.lo === -1);
            const bar = svg.querySelectorAll('rect.bar')[mid];
            if (bar) bar.classList.add('mid');
            return svg;
        }));

        // By time
        const useFrozen = d.frozen.n >= d.first.n / 2;
        const which = useFrozen ? 'frozen' : 'first';
        const timed = [['BY HOUR (' + tz + ')', d.byHour], ['BY DAY', d.byDay]];
        grid.appendChild(toggled('MISS OVER TIME', `Average miss in minutes of the ${which} STA, by landing time.`, timed, rows => bars(rows, {
            label: r => r.key.length > 2 ? r.key.slice(5) : r.key, value: r => r[which].meanAbsMin,
            tip: r => `${r.key.length > 2 ? r.key : r.key + '00'}: off by ${fmt(r[which].meanAbsMin)} min on average, leans ${signed(r[which].biasMin)}, ${int(r[which].n)} flights`,
        })));

        // By structure
        const groups = [['HOLD', d.byHold], ['RUNWAY', d.byRwy], ['GATE', d.byGate], ['ORIGIN', d.byDep], ['TYPE', d.byType]].filter(x => x[1] && x[1].length);
        grid.appendChild(toggled('WHO GETS MISSED', 'Average miss of the first and the frozen STA, groups of 5 flights or more. Hold is TBFM\'s largest assigned delay for the flight.',
            groups.map(x => [x[0], x]), x => table(pairCols(x[0]), x[1])));

        if (d.airports) {
            p = panel('AIRPORTS', `Airports with ${d.minAirport} or more scored landings. The 30-minute columns compare TBFM and TFMS on the same flights.`);
            p.p.classList.add('wide');
            const rows = d.airports.map(a => Object.assign({ key: a.apt }, a));
            p.b.appendChild(table([
                ...pairCols('AIRPORT', r => '/tbfm/' + r.apt.toLowerCase() + '/accuracy?days=' + daysSel.value),
                { h: '30 MIN: N', f: r => int(r.lead30.n), num: true },
                { h: 'TBFM', f: r => fmt(r.lead30.meanAbsMin), num: true },
                { h: 'TFMS', f: r => fmt(r.lead30Tfms.meanAbsMin), num: true },
            ], rows));
            grid.appendChild(p.p);
        }
        if (d.worst) {
            p = panel('LARGEST MISSES', 'The frozen STA where the flight had one, otherwise the first.');
            p.p.classList.add('wide');
            p.b.appendChild(table([
                { h: 'CALLSIGN', k: 'aid', cls: () => 'cs', href: r => '/track/' + encodeURIComponent(r.aid) },
                { h: 'FROM', k: 'dep' }, { h: 'TYPE', k: 'type' }, { h: 'RWY', k: 'rwy' },
                { h: 'ERROR', f: r => signed(r.errMin), num: true },
                { h: 'MADE', f: r => fmt(r.leadMin, 0) + ' min out', num: true },
                { h: 'SCHEDULE', f: r => r.frozen ? 'frozen' : 'first' },
                { h: 'PEAK HOLD', f: r => fmt(r.peakMin), num: true },
                { h: 'LANDED', f: r => hhmm(r.on) },
            ], d.worst));
            grid.appendChild(p.p);
        }
    }

    let seq = 0;
    async function load() {
        const mine = ++seq;
        $('status').textContent = 'loading…';
        try {
            const r = await fetch('/api/tbfm/accuracy' + (APT ? '/' + encodeURIComponent(APT) : '') + '?days=' + daysSel.value);
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const d = await r.json();
            if (mine !== seq) return;   // a newer window was picked while this one loaded
            if (d.building) {
                content.replaceChildren(el('div', 'empty', 'Reading the recorded days. The first look at a window can take a minute or two.'));
                $('status').textContent = 'building…';
                setTimeout(() => { if (mine === seq) load(); }, 5000);
                return;
            }
            if (d.enabled === false) {
                content.replaceChildren(el('div', 'empty', 'TBFM is not configured on this server, so nothing is recorded.'));
                $('status').textContent = '';
                return;
            }
            const ds = d.days || [];
            $('range').textContent = ds.length ? `${ds[ds.length - 1]} to ${ds[0]} UTC, ${ds.length} day file${ds.length === 1 ? '' : 's'}` : 'no recorded days yet';
            render(d);
            $('status').textContent = 'updated ' + new Date().toISOString().slice(11, 16) + 'Z';
        } catch (e) {
            if (mine === seq) $('status').textContent = 'error: ' + e.message;
        }
    }

    if (APT) {
        $('aptname').textContent = APT;
        document.title = APT + ' Prediction Accuracy';
        if (window.AptNav) window.AptNav.render(APT, 'accuracy');
    }
    daysSel.addEventListener('change', () => {
        const u = new URL(location.href);
        u.searchParams.set('days', daysSel.value);
        history.replaceState(null, '', u.pathname + u.search);
        load();
    });
    load();   // no polling: a day of history barely moves, and each build re-reads the day files
})();
