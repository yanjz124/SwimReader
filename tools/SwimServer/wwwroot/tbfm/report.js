// Metering report: recorded TBFM outcomes, /api/tbfm/report[/{apt}]. With no airport in the path
// it lists every airport; with one it shows that field's hold by hour, by day, by center and
// point, the delay distribution, STA accuracy against TFMS landing times, and EDCT compliance.
// Drawn with report-ui.js.
(function () {
    'use strict';
    const m = location.pathname.match(/^\/tbfm\/([A-Za-z0-9]+)\/report/);
    const APT = m ? m[1].toUpperCase() : null;
    const $ = id => document.getElementById(id);
    const content = $('content');
    const daysSel = $('days');
    const qs = new URLSearchParams(location.search);
    if (qs.get('days')) daysSel.value = qs.get('days');

    const { el, fmt, int, hhmm, cell, panel, bars, table } = window.TbfmReportUi;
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
        const more = el('a', '', 'Full prediction accuracy report');
        more.href = '/tbfm/' + APT.toLowerCase() + '/accuracy?days=' + Math.min(30, daysSel.value);
        p.b.appendChild(more);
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
