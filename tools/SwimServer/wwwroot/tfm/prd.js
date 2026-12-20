// Preferred route check (/tfm/prd). Reads /api/tfm/prd/{apt}; filters live in the URL.
// Rules ported from vatflow (shared/prd-check.js, Matt, github.com/djbrombizzle/vatflow), used
// with his permission; the check itself runs server-side in PrdCheck.cs. All feed text goes in
// through textContent.
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const LABEL = { ok: 'OK', check: 'CHECK', flag: 'OFF', na: 'N/A', none: '--' };
    const ORDER = { flag: 0, check: 1, ok: 2, na: 3, none: 4 };
    let data = null, timer = null;
    const open = new Set();

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }
    const hhmm = iso => iso ? iso.slice(11, 16).replace(':', '') + 'Z' : '--';

    function readUrl() {
        const p = new URLSearchParams(location.search);
        $('apt').value = (p.get('apt') || '').toUpperCase();
        if (p.get('ahead')) $('ahead').value = p.get('ahead');
        if (p.get('show')) $('show').value = p.get('show');
    }
    function apply() {
        const p = new URLSearchParams();
        const apt = $('apt').value.trim().toUpperCase();
        if (apt) p.set('apt', apt);
        if ($('ahead').value !== '120') p.set('ahead', $('ahead').value);
        if ($('show').value !== 'issues') p.set('show', $('show').value);
        const qs = p.toString();
        history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
        AptNav.render(apt, 'prd');
        load();
    }

    async function load() {
        clearTimeout(timer);
        const apt = $('apt').value.trim().toUpperCase();
        if (!apt) return;
        $('status').textContent = 'loading…';
        try {
            const r = await fetch('/api/tfm/prd/' + encodeURIComponent(apt) + '?ahead=' + $('ahead').value);
            if (!r.ok) throw new Error(r.status);
            data = await r.json();
            render();
            $('status').textContent = 'updated ' + new Date().toISOString().slice(11, 16) + 'Z';
        } catch (e) {
            $('status').textContent = 'load failed';
        }
        timer = setTimeout(load, 60000);
    }

    function cell(k, v, cls) {
        const c = el('div', 'cell');
        c.appendChild(el('span', 'k', k));
        c.appendChild(el('span', 'v' + (cls ? ' ' + cls : ''), v));
        return c;
    }

    // The filed route, each token marked if it is not on the preferred route.
    function routeCell(f) {
        const td = el('td', 'rt');
        const filed = f.filed || [];
        if (!filed.length) { td.textContent = f.route || ''; return td; }
        const off = new Set(f.off || []);
        filed.forEach((t, i) => {
            if (i) td.appendChild(document.createTextNode(' '));
            td.appendChild(el('span', off.has(i) ? 'off' : '', t));
        });
        return td;
    }

    function prefLine(p, label) {
        const d = el('div', 'prd-alt');
        d.appendChild(el('b', null, label + ' '));
        d.appendChild(document.createTextNode(p.route));
        const meta = [p.type, p.altitude, p.aircraft, p.hours, p.direction].filter(Boolean).join(' · ');
        if (meta) d.appendChild(el('span', null, '  (' + meta + ')'));
        if (p.missing && p.missing.length && label !== 'N/A') d.appendChild(el('span', 'miss', '  missing: ' + p.missing.join(' ')));
        if (p.problems && p.problems.length) d.appendChild(el('span', 'miss', '  does not apply: ' + p.problems.join(', ')));
        return d;
    }

    function render() {
        const s = $('strip');
        s.replaceChildren();
        const c = data.counts || {};
        s.appendChild(cell('DEPARTURES', String(data.flights.length)));
        s.appendChild(cell('OFF ROUTE', String(c.flag || 0), c.flag ? 'warn' : ''));
        s.appendChild(cell('CHECK', String(c.check || 0)));
        s.appendChild(cell('ON ROUTE', String(c.ok || 0)));
        s.appendChild(cell('NONE APPLIES', String(c.na || 0), 'sm'));
        s.appendChild(cell('NO PREF ROUTE', String(c.none || 0), 'sm'));
        s.appendChild(cell('PREF ROUTES FROM ' + data.apt, String(data.prefRows), 'sm'));

        const show = $('show').value;
        const rows = data.flights.filter(f => show === 'all' || (show === 'pref' ? f.prefs > 0 : (f.status === 'flag' || f.status === 'check')))
            .sort((a, b) => (ORDER[a.status] - ORDER[b.status]) || String(a.pTime || '').localeCompare(String(b.pTime || '')));
        const box = $('content');
        box.replaceChildren();
        if (!data.prefRows) {
            box.appendChild(el('div', 'dm-note', 'No National Preferred Routes start at ' + data.apt + ' (or the route file has not loaded yet).'));
        }
        if (!rows.length) {
            box.appendChild(el('div', 'dm-note', 'No departures to show in this window.'));
            return;
        }
        const wrap = el('div', 'dm-list prd-list');
        const t = el('table');
        const h = el('tr');
        for (const k of ['ACID', 'TYPE', 'DEST', 'P-TIME', 'ALT', 'PRD', 'FILED ROUTE', 'PREFERRED']) h.appendChild(el('th', null, k));
        t.appendChild(h);
        for (const f of rows) {
            const key = f.acid + '>' + f.dest;
            const tr = el('tr', 'pick');
            tr.appendChild(el('td', null, f.acid));
            tr.appendChild(el('td', null, f.type || ''));
            tr.appendChild(el('td', null, f.dest || ''));
            tr.appendChild(el('td', null, hhmm(f.pTime)));
            tr.appendChild(el('td', null, f.alt ? String(f.alt).padStart(3, '0') : ''));
            tr.appendChild(el('td', 'st ' + f.status, LABEL[f.status]));
            tr.appendChild(routeCell(f));
            const best = f.best || f.nearest;
            tr.appendChild(el('td', 'why', best ? best.route : ''));
            tr.addEventListener('click', () => { open.has(key) ? open.delete(key) : open.add(key); render(); });
            t.appendChild(tr);
            if (open.has(key)) {
                const d = el('tr', 'detail');
                const td = el('td');
                td.colSpan = 8;
                td.appendChild(el('div', null, 'Filed: ' + (f.route || '') + '   ·   class ' + (f.cls || '?') +
                    ', equipment ' + (f.equip || '?') + ', TAS ' + (f.tas || '?') + ', ' + f.prefs + ' preferred route(s), ' + f.eligible + ' apply'));
                if (f.best) td.appendChild(prefLine(f.best, 'BEST'));
                if (f.nearest) td.appendChild(prefLine(f.nearest, 'N/A'));
                d.appendChild(td);
                t.appendChild(d);
            }
        }
        wrap.appendChild(t);
        box.appendChild(wrap);
    }

    $('form').addEventListener('submit', e => { e.preventDefault(); apply(); });
    $('show').addEventListener('change', () => { if (data) { apply(); } });
    readUrl();
    AptNav.render($('apt').value, 'prd');
    load();
})();
