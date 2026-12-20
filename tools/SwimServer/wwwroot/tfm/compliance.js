// EDCT compliance (/tfm/compliance), RT-FSA style. Reads /api/tfm/compliance; every filter lives
// in the URL so a view can be shared. All text from the feed goes in through textContent.
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const FIELDS = ['days', 'apt', 'dep', 'dctr', 'carrier', 'early', 'late'];
    const DEFAULTS = { days: '1', early: '5', late: '5' };
    let data = null;
    let sortKey = 'ctd', sortDir = 1;
    let timer = null;

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }
    const hhmm = iso => iso ? iso.slice(11, 16).replace(':', '') : '';
    const day = iso => iso ? iso.slice(5, 10) : '';
    const pct = v => v == null ? '--' : v.toFixed(1) + '%';
    const signed = v => v == null ? '' : (v > 0 ? '+' : '') + Math.round(v);

    function readUrl() {
        const p = new URLSearchParams(location.search);
        for (const f of FIELDS) $(f).value = p.get(f) || DEFAULTS[f] || '';
    }
    function query() {
        const p = new URLSearchParams();
        for (const f of FIELDS) {
            const v = $(f).value.trim().toUpperCase();
            if (v && v !== (DEFAULTS[f] || '')) p.set(f, v);
        }
        return p;
    }
    function apply(push) {
        const p = query();
        const qs = p.toString();
        if (push) history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
        AptNav.render($('apt').value.trim(), 'compliance');
        load();
    }

    async function load() {
        clearTimeout(timer);
        $('status').textContent = 'loading…';
        const p = query();
        for (const f of ['days', 'early', 'late']) p.set(f, $(f).value);
        try {
            const r = await fetch('/api/tfm/compliance?' + p.toString());
            data = await r.json();
            render();
            $('status').textContent = 'updated ' + new Date().toISOString().slice(11, 16) + 'Z';
        } catch (e) {
            $('status').textContent = 'load failed';
        }
        timer = setTimeout(load, 120000);
    }

    function setFilter(field, value) {
        $(field).value = value;
        apply(true);
    }

    function render() {
        const strip = $('strip'), content = $('content');
        strip.replaceChildren();
        content.replaceChildren();
        if (!data || data.enabled === false) {
            content.appendChild(el('div', 'dm-note', 'The compliance recorder is not running on this server.'));
            return;
        }
        const r = data.report;
        const cell = (k, v, sub, cls) => {
            const c = el('div', 'cell');
            c.appendChild(el('span', 'k', k));
            const vv = el('span', 'v' + (cls ? ' ' + cls : ''), v);
            if (sub) vv.appendChild(el('small', null, ' ' + sub));
            c.appendChild(vv);
            strip.appendChild(c);
        };
        cell('CONTROLLED', String(r.controlled), r.afp ? r.afp + ' AFP' : '');
        cell('MEASURED', String(r.measured), 'of ' + r.departed + ' departed');
        cell('COMPLIANT', pct(r.compliantPct), r.compliant + ' flights', r.compliantPct != null && r.compliantPct < 80 ? 'warn' : '');
        cell('EARLY', pct(r.earlyPct), r.earlyCount + ' < \u2212' + r.early, r.earlyCount ? 'warn' : '');
        cell('LATE', pct(r.latePct), r.lateCount + ' > +' + r.late);
        cell('MEDIAN', r.medianMin == null ? '--' : signed(r.medianMin) + ' min', 'dep \u2212 CTD');
        cell('OVERDUE NOW', String(r.overdue.length), 'on the ground', r.overdue.length ? 'warn' : '');
        const excl = [];
        if (r.intl) excl.push(r.intl + ' intl');
        if (r.noDeparture) excl.push(r.noDeparture + ' no departure');
        if (r.ctdAfterDep) excl.push(r.ctdAfterDep + ' CTD seen only after takeoff');
        cell('LEFT OUT', excl.length ? '' : 'none', excl.join(', '), 'sm');

        const range = data.days && data.days.length
            ? data.days[data.days.length - 1] + (data.days.length > 1 ? ' to ' + data.days[0] : '') : 'no recorded days yet';
        const apt = $('apt').value.trim().toUpperCase();
        $('aptname').textContent = (apt ? apt + ' \u00b7 ' : '') + range;

        if (!r.controlled && !r.overdue.length) {
            content.appendChild(el('div', 'dm-note', 'No controlled flights in this window. EDCTs exist only while a ground delay program, airspace flow program or ground stop is running.'));
            return;
        }

        content.appendChild(hist(r));

        const grid = el('div', 'cp-grid');
        grid.appendChild(table('BY DEPARTURE CENTER', r.byDctr, 'dctr'));
        grid.appendChild(table('BY ORIGIN', r.byDep, 'dep'));
        grid.appendChild(table('BY CARRIER', r.byCarrier, 'carrier'));
        grid.appendChild(table('BY ELEMENT', r.byElement, 'apt'));
        grid.appendChild(table('BY CTD HOUR (UTC)', r.byHour.filter(x => x.measured), null));
        content.appendChild(grid);

        if (r.overdue.length) content.appendChild(flightTable('OVERDUE: STILL ON THE GROUND PAST THE WINDOW', r.overdue, true));
        content.appendChild(flightTable('NON-COMPLIANT FLIGHTS' + (r.flightsCapped ? ' (latest ' + r.flights.length + ')' : ''), r.flights, false));
    }

    function hist(r) {
        const box = el('div', 'dm-chart');
        box.appendChild(el('div', 'dm-h', 'DEPARTURE MINUS CTD (MINUTES)'));
        const max = Math.max(1, ...r.hist.map(b => b.count));
        const W = 30, H = 90, pad = 18;
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('width', r.hist.length * W + 10);
        svg.setAttribute('height', H + pad * 2);
        r.hist.forEach((b, i) => {
            const lo = i === 0 ? -1e9 : i === r.hist.length - 1 ? 60 : -30 + (i - 1) * 5;
            const hi = i === 0 ? -30 : i === r.hist.length - 1 ? 1e9 : lo + 5;
            const inside = lo >= -r.early && hi <= r.late + 0.0001;
            const h = Math.round(H * b.count / max);
            const rect = document.createElementNS(ns, 'rect');
            rect.setAttribute('x', 5 + i * W); rect.setAttribute('y', pad + H - h);
            rect.setAttribute('width', W - 3); rect.setAttribute('height', h);
            rect.setAttribute('class', inside ? 'ok' : (hi <= -r.early ? 'early' : 'late'));
            svg.appendChild(rect);
            if (b.count) {
                const t = document.createElementNS(ns, 'text');
                t.setAttribute('x', 5 + i * W + (W - 3) / 2); t.setAttribute('y', pad + H - h - 3);
                t.setAttribute('class', 'cnt'); t.setAttribute('text-anchor', 'middle');
                t.textContent = b.count;
                svg.appendChild(t);
            }
            const l = document.createElementNS(ns, 'text');
            l.setAttribute('x', 5 + i * W + (W - 3) / 2); l.setAttribute('y', pad + H + 12);
            l.setAttribute('class', 'ax'); l.setAttribute('text-anchor', 'middle');
            l.textContent = b.label;
            svg.appendChild(l);
        });
        const wrap = el('div', 'dm-svg cp-hist');
        wrap.appendChild(svg);
        box.appendChild(wrap);
        return box;
    }

    function table(title, rows, field) {
        const box = el('div', 'dm-list cp-box');
        box.appendChild(el('div', 'dm-lh', title));
        const t = el('table');
        const hr = el('tr');
        for (const h of ['', 'MEAS', 'COMPL', 'EARLY', 'LATE', '%']) hr.appendChild(el('th', null, h));
        t.appendChild(hr);
        for (const row of rows) {
            const tr = el('tr');
            const k = el('td', 'key', row.key);
            if (field && row.key !== '?') {
                k.classList.add('pick');
                k.title = 'Filter to ' + row.key;
                k.addEventListener('click', () => setFilter(field, row.key));
            }
            tr.appendChild(k);
            tr.appendChild(el('td', 'n', String(row.measured)));
            tr.appendChild(el('td', 'n', String(row.compliant)));
            tr.appendChild(el('td', 'n' + (row.early ? ' early' : ''), String(row.early)));
            tr.appendChild(el('td', 'n' + (row.late ? ' late' : ''), String(row.late)));
            tr.appendChild(el('td', 'n' + (row.pct != null && row.pct < 80 ? ' bad' : ''), pct(row.pct)));
            t.appendChild(tr);
        }
        if (!rows.length) {
            const tr = el('tr'); const td = el('td', 'dim', 'none'); td.colSpan = 6; tr.appendChild(td); t.appendChild(tr);
        }
        box.appendChild(t);
        return box;
    }

    const COLS = [
        ['aid', 'ACID'], ['type', 'TYPE'], ['dep', 'ORIG'], ['apt', 'DEST'], ['dctr', 'DCTR'],
        ['element', 'ELEMENT'], ['ctl', 'CTL'], ['ctd', 'CTD'], ['atd', 'DEP'], ['diffMin', '+/\u2212'],
        ['edcts', 'EDCTS'], ['kind', ''],
    ];

    function flightTable(title, rows, overdue) {
        const box = el('div', 'dm-list cp-flights');
        box.appendChild(el('div', 'dm-lh', title + ' \u00b7 ' + rows.length));
        const t = el('table');
        const hr = el('tr');
        for (const [k, label] of COLS) {
            if (overdue && k === 'atd') continue;
            const th = el('th', 'sort', label + (sortKey === k ? (sortDir > 0 ? ' \u25b4' : ' \u25be') : ''));
            th.addEventListener('click', () => { sortDir = sortKey === k ? -sortDir : 1; sortKey = k; render(); });
            hr.appendChild(th);
        }
        t.appendChild(hr);
        const sorted = rows.slice().sort((a, b) => {
            const x = a[sortKey], y = b[sortKey];
            if (x == null && y == null) return 0;
            if (x == null) return 1;
            if (y == null) return -1;
            return (x < y ? -1 : x > y ? 1 : 0) * sortDir;
        });
        const multiDay = data.days && data.days.length > 1;
        for (const f of sorted) {
            const tr = el('tr', f.kind);
            for (const [k] of COLS) {
                if (overdue && k === 'atd') continue;
                let v = f[k];
                if (k === 'ctd' || k === 'atd') v = v ? (multiDay ? day(v) + ' ' : '') + hhmm(v) : '';
                else if (k === 'diffMin') v = overdue ? signed(v) + ' so far' : signed(v);
                else if (k === 'kind') v = f.kind === 'early' ? 'EARLY' : f.kind === 'late' ? 'LATE' : 'OVERDUE';
                const td = el('td', k === 'diffMin' || k === 'edcts' ? 'n' : null, v == null ? '' : String(v));
                if (k === 'ctd' && !f.ctdPre && !overdue) { td.title = 'CTD first seen after takeoff'; td.classList.add('dim'); }
                if (k === 'aid' && f.tmi) td.title = 'TMI IDs: ' + f.tmi;
                if (k === 'edcts' && f.edcts > 1) td.title = 'EDCT revised ' + (f.edcts - 1) + ' time(s) before departure';
                tr.appendChild(td);
            }
            t.appendChild(tr);
        }
        if (!rows.length) {
            const tr = el('tr'); const td = el('td', 'dim', 'none'); td.colSpan = COLS.length; tr.appendChild(td); t.appendChild(tr);
        }
        const scroll = el('div', 'cp-scroll');
        scroll.appendChild(t);
        box.appendChild(scroll);
        return box;
    }

    $('form').addEventListener('submit', e => { e.preventDefault(); apply(true); });
    $('days').addEventListener('change', () => apply(true));
    $('clear').addEventListener('click', () => {
        for (const f of FIELDS) $(f).value = DEFAULTS[f] || '';
        apply(true);
    });
    readUrl();
    apply(false);
})();
