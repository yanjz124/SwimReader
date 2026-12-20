// Departure release board: /api/tbfm/airport/{apt}/departures, laid out after the IDST's Flights
// to Work pane. Every server value goes in with textContent, never innerHTML.
(function () {
    'use strict';
    const m = location.pathname.match(/^\/tbfm\/([A-Za-z0-9]+)\/idst/);
    const APT = m ? m[1].toUpperCase() : '';
    const $ = id => document.getElementById(id);
    const qs = new URLSearchParams(location.search);
    for (const k of ['ahead', 'early', 'late']) if (qs.get(k)) $(k).value = qs.get(k);
    $('aptname').textContent = APT;
    document.title = APT + ' Departure Release';
    if (window.AptNav) AptNav.render(APT, 'idst');

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }
    const hhmm = iso => iso ? new Date(iso).toISOString().slice(11, 16).replace(':', '') : '–';
    function cell(k, v, cls) {
        const c = el('div', 'cell');
        c.appendChild(el('span', 'k', k));
        c.appendChild(el('span', 'v' + (cls ? ' ' + cls : ''), v));
        return c;
    }
    function table(heads, rows) {
        const wrap = el('div', 'tablewrap');
        const t = el('table', 'rows');
        const tr = el('tr');
        for (const h of heads) tr.appendChild(el('th', h.num ? 'num' : '', h.t));
        t.appendChild(el('thead')).appendChild(tr);
        const tb = el('tbody');
        for (const r of rows) {
            const row = el('tr');
            r.forEach((v, i) => row.appendChild(el('td', (heads[i].num ? 'num ' : '') + (v && v.cls || ''), v && v.t != null ? v.t : v)));
            tb.appendChild(row);
        }
        t.appendChild(tb);
        wrap.appendChild(t);
        return wrap;
    }
    function section(title, sub, node) {
        const h = el('h2', null, title);
        if (sub) h.appendChild(el('small', null, sub));
        return [h, node];
    }

    async function load() {
        const p = new URLSearchParams({ ahead: $('ahead').value, early: $('early').value, late: $('late').value });
        history.replaceState(null, '', location.pathname + '?' + p);
        let d;
        try {
            const r = await fetch('/api/tbfm/airport/' + encodeURIComponent(APT) + '/departures?' + p);
            if (!r.ok) throw new Error('HTTP ' + r.status);
            d = await r.json();
        } catch (e) {
            $('status').textContent = 'error: ' + e.message;
            return;
        }
        $('status').textContent = 'updated ' + hhmm(d.ts) + 'Z';
        const s = $('strip');
        s.replaceChildren(
            cell('SCHEDULED', String(d.scheduled.length)),
            cell('UNSCHEDULED', String(d.unscheduled.length)),
            cell('DEPARTED ' + d.back + ' MIN', String(d.departed.length)),
            cell('IN WINDOW', String(d.conformance.in), 'good'),
            cell('EARLY', String(d.conformance.early), d.conformance.early ? 'warn' : ''),
            cell('LATE', String(d.conformance.late), d.conformance.late ? 'bad' : ''));
        const c = $('content');
        c.replaceChildren();
        const add = arr => arr.forEach(n => c.appendChild(n));
        const empty = t => el('div', 'empty', t);
        add(section('SCHEDULED FLIGHTS', 'by scheduled departure time',
            d.scheduled.length ? table(
                [{ t: 'ST' }, { t: 'ACID' }, { t: 'DEST' }, { t: 'TYPE' }, { t: 'SDT', num: 1 }, { t: 'ETD', num: 1 }, { t: 'CSP' }, { t: 'STA', num: 1 }, { t: 'CTR' }],
                d.scheduled.map(x => [{ t: x.status, cls: 'st' }, { t: x.flight.acid, cls: 'cs' }, x.flight.dest || '–', x.flight.type || '–',
                    hhmm(x.flight.sdt), hhmm(x.flight.etd), x.flight.csp || '–', hhmm(x.flight.cspSta), x.flight.center || '–']))
                : empty('No flights from ' + APT + ' carry a TBFM release time right now.')));
        add(section('UNSCHEDULED FLIGHTS', 'by ETD, within ' + d.ahead + ' min',
            d.unscheduled.length ? table(
                [{ t: 'ACID' }, { t: 'ETD', num: 1 }, { t: 'CSP' }, { t: 'DEST' }, { t: 'TYPE' }, { t: 'CTR' }],
                d.unscheduled.map(f => [{ t: f.acid, cls: 'cs' }, hhmm(f.etd), f.csp || '–', f.dest || '–', f.type || '–', f.center || '–']))
                : empty('None.')));
        add(section('DEPARTED', 'release time against actual departure, window -' + d.early + ' / +' + d.late + ' min',
            d.departed.length ? table(
                [{ t: 'ACID' }, { t: 'DEST' }, { t: 'SDT', num: 1 }, { t: 'ATD', num: 1 }, { t: 'OFF', num: 1 }, { t: '' }],
                d.departed.map(x => [{ t: x.flight.acid, cls: 'cs' }, x.flight.dest || '–', hhmm(x.flight.sdt), hhmm(x.flight.atd),
                    x.offMin == null ? '–' : (x.offMin > 0 ? '+' : '') + x.offMin,
                    { t: x.conformance === 'none' ? 'no release time' : x.conformance.toUpperCase(), cls: 'cf-' + x.conformance }]))
                : empty('None in the last ' + d.back + ' min.')));
    }
    for (const k of ['ahead', 'early', 'late']) $(k).addEventListener('change', load);
    load();
    setInterval(load, 15000);
})();
