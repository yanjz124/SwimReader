// EDCT compliance (/tfm/compliance), RT-FSA style. Reads /api/tfm/compliance; every filter lives
// in the URL so a view can be shared. All text from the feed goes in through textContent.
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const FIELDS = ['days', 'apt', 'dep', 'dctr', 'carrier', 'early', 'late'];
    const DEFAULTS = { days: '1', early: '5', late: '5' };
    let data = null;
    let sortKey = null, sortDir = 1;   // null = RT-FSA's default: grouped by departure hour
    let timer = null;
    const VIEWS = ['report', 'summary', 'main', 'admin', 'help', 'lookup'];
    let view = VIEWS.includes(new URLSearchParams(location.search).get('view')) ? new URLSearchParams(location.search).get('view') : 'report';

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }
    const hhmm = iso => iso ? iso.slice(11, 16).replace(':', '') : '';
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
        if (view !== 'report') p.set('view', view);
        return p;
    }
    function apply(push) {
        const p = query();
        const qs = p.toString();
        if (push) history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
        load();
    }

    async function load() {
        clearTimeout(timer);
        const p = query();
        p.delete('view');
        for (const f of ['days', 'early', 'late']) p.set(f, $(f).value);
        try {
            const r = await fetch('/api/tfm/compliance?' + p.toString());
            data = await r.json();
            render();
            $('status').textContent = 'Updated ' + new Date().toISOString().slice(11, 16) + 'z';
        } catch (e) {
            $('status').textContent = 'Update failed';
        }
        timer = setTimeout(tick, 150000);   // RT-FSA reloads its reports every 2½ minutes
    }

    // Don't reload under someone typing a reason or reading the text version.
    function tick() {
        if (reasonFor || $('cp-text')) { timer = setTimeout(tick, 150000); return; }
        load();
    }

    function setFilter(field, value) {
        $(field).value = value;
        view = 'report';
        apply(true);
    }

    function setView(v) {
        view = v;
        const qs = query().toString();
        history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
        render();
        scrollTo(0, 0);
    }

    function render() {
        const strip = $('strip'), content = $('content');
        strip.replaceChildren();
        content.replaceChildren();
        $('form').hidden = view !== 'admin';
        $('help').hidden = view !== 'help';
        strip.hidden = view !== 'summary';
        $('sumHead').replaceChildren();
        for (const a of document.querySelectorAll('#menu a[data-view]')) a.classList.toggle('on', a.dataset.view === view);
        if (view === 'admin' || view === 'help') return;
        if (view === 'lookup') { content.appendChild(lookupForm()); return; }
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
        cell('CONTROLLED', String(r.controlled), [r.gdp ? r.gdp + ' GDP' : '', r.afp ? r.afp + ' AFP' : '', r.gs ? r.gs + ' GS' : ''].filter(Boolean).join(' \u00b7 '));
        cell('MEASURED', String(r.measured), 'of ' + r.departed + ' departed');
        cell('COMPLIANT', pct(r.compliantPct), r.compliant + ' flights', r.compliantPct != null && r.compliantPct < 80 ? 'warn' : '');
        cell('EARLY', pct(r.earlyPct), r.earlyCount + ' < \u2212' + r.early, r.earlyCount ? 'warn' : '');
        cell('LATE', pct(r.latePct), r.lateCount + ' > +' + r.late);
        cell('MEDIAN', r.medianMin == null ? '--' : signed(r.medianMin) + ' min', 'dep \u2212 CTD');
        cell('OVERDUE NOW', String(r.overdue.length), 'on the ground', r.overdue.length ? 'warn' : '');
        const excl = [];
        if (r.intl) excl.push(r.intl + ' intl');
        if (r.noDeparture) excl.push(r.noDeparture + ' no departure');
        if (r.anomaly) excl.push(r.anomaly + ' data anomaly');
        if (r.ctdAfterDep) excl.push(r.ctdAfterDep + ' CTD seen only after takeoff');
        cell('LEFT OUT', excl.length ? '' : 'none', excl.join(', '), 'sm');

        if (view === 'main') { content.appendChild(mainMenu(r)); return; }

        if (!r.controlled && !r.overdue.length) {
            content.appendChild(el('div', 'dm-note', 'No controlled flights in this window. EDCTs exist only while a ground delay program, airspace flow program or ground stop is running.'));
            return;
        }

        if (view === 'report') {
            if (r.overdue.length) content.appendChild(flightTable('OVERDUE: STILL ON THE GROUND PAST THE WINDOW', r.overdue, true));
            content.appendChild(flightTable('NON-COMPLIANT FLIGHTS' + (r.flightsCapped ? ' (latest ' + r.flights.length + ')' : ''), r.flights, false));
            content.appendChild(reasonPanel());
            return;
        }
        const range = data.days && data.days.length
            ? data.days[data.days.length - 1] + (data.days.length > 1 ? ' to ' + data.days[0] : '') : 'no recorded days yet';
        $('sumHead').appendChild(el('h2', 'rt-h', ($('apt').value.trim().toUpperCase() || 'ALL') + ' Compliance Summary'));
        $('sumHead').appendChild(el('p', 'rt-p', 'Recorded days: ' + range + '. Click a center, origin, carrier or element to report on it.'));
        content.appendChild(hist(r));

        const grid = el('div', 'cp-grid');
        grid.appendChild(table('BY DEPARTURE CENTER', r.byDctr, 'dctr'));
        grid.appendChild(table('BY ORIGIN', r.byDep, 'dep'));
        grid.appendChild(table('BY CARRIER', r.byCarrier, 'carrier'));
        grid.appendChild(table('BY ELEMENT', r.byElement, 'apt'));
        grid.appendChild(table('BY CONTROL TYPE', r.byCtl, null));
        grid.appendChild(table('BY DEPARTURE HOUR (UTC)', r.byHour.filter(x => x.measured), null));
        content.appendChild(grid);
    }

    // RT-FSA's home page (Figure 1): one link per element with controlled flights.
    function mainMenu(r) {
        const box = el('div', 'rt-home');
        const now = new Date(data.ts);
        box.appendChild(el('div', 'rt-adltime', 'Current Time : ' + now.toISOString().slice(0, 19).replace('T', ' ')));
        box.appendChild(el('div', 'rt-sec', 'Elements With Controlled Flights'));
        const ul = el('ul', 'rt-elems');
        const add = (key, text) => {
            const li = el('li');
            const a = el('a', 'cp-link', key);
            a.href = '#';
            a.addEventListener('click', e => { e.preventDefault(); $('apt').value = key === 'ALL' ? '' : key; view = 'report'; apply(true); });
            li.appendChild(a);
            if (text) li.appendChild(el('div', 'rt-sub', text));
            ul.appendChild(li);
        };
        add('ALL', r.controlled + ' controlled, ' + r.measured + ' measured');
        for (const row of (r.byElement || [])) if (row.key && row.key !== '?')
            add(row.key, row.measured + ' measured, ' + pct(row.pct) + ' compliant');
        box.appendChild(ul);
        return box;
    }

    function lookupForm() {
        const f = el('form', 'rt-lookup');
        f.appendChild(el('h2', 'rt-h', 'Lookup Flight'));
        const i = el('input'); i.placeholder = 'ACID'; i.spellcheck = false; i.autocomplete = 'off';
        const b = el('button', null, 'Lookup'); b.type = 'submit';
        f.append(i, ' ', b);
        f.addEventListener('submit', e => {
            e.preventDefault();
            const cs = i.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            if (cs) location.href = '/track/' + encodeURIComponent(cs);
        });
        setTimeout(() => i.focus(), 0);
        return f;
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

    // RT-FSA's Compliance Report columns (User's Guide 9.0, Figure 7 and its text version).
    const COLS = [
        ['hour', 'Departure Hour'], ['aid', 'ACID'], ['atd', 'ETD'], ['ctd', 'Depart CTD'], ['diffMin', 'ETD-CTD'],
        ['dep', 'Origin'], ['apt', 'Dest'], ['dctr', 'DCenter'], ['reason', 'Non-Compliance Reason'],
        ['comments', 'Comments'], ['ctl', 'Control Action'],
    ];
    const ddhhmm = iso => iso ? iso.slice(8, 10) + '/' + hhmm(iso) : '';
    const hourOf = f => f.atd ? f.atd.slice(11, 13) + '00' : '';
    function cellText(f, k, overdue) {
        switch (k) {
            case 'hour': return overdue ? '' : hourOf(f);
            case 'atd': return overdue ? 'not departed' : f.atd ? 'A' + ddhhmm(f.atd) : '';
            case 'ctd': return ddhhmm(f.ctd);
            case 'diffMin': return f.diffMin == null ? '' : String(Math.round(f.diffMin));
            case 'reason': return f.reason || 'Reason';
            case 'comments': return f.comments || '';
            default: return f[k] == null ? '' : String(f[k]);
        }
    }
    // Default order: departure hours newest first, then ETD newest first within an hour.
    function ordered(rows) {
        if (!sortKey) return rows.slice().sort((a, b) => (b.atd || '').localeCompare(a.atd || ''));
        const key = sortKey === 'hour' ? 'atd' : sortKey;
        return rows.slice().sort((a, b) => {
            const x = a[key], y = b[key];
            if (x == null && y == null) return 0;
            if (x == null) return 1;
            if (y == null) return -1;
            return (x < y ? -1 : x > y ? 1 : 0) * sortDir;
        });
    }

    function heading() {
        const apt = $('apt').value.trim().toUpperCase();
        const now = new Date(data.ts);
        const p2 = n => String(n).padStart(2, '0');
        return {
            title: (apt || 'ALL') + ' Compliance',
            win: 'The current compliance window is (-' + data.report.early + ',' + data.report.late + ')',
            gen: 'Flight List Generated at ' + p2(now.getUTCHours()) + p2(now.getUTCMinutes()) + 'z on '
                + p2(now.getUTCMonth() + 1) + '/' + p2(now.getUTCDate()) + '/' + now.getUTCFullYear(),
        };
    }

    function flightTable(title, rows, overdue) {
        // The report itself is drawn as RT-FSA's web page: white page, serif title, gray link
        // headers and yellow rows (RT-FSA 9.0 User's Guide, Compliance Report figure).
        const box = el('div', overdue ? 'dm-list cp-flights' : 'dm-list cp-flights cp-rt');
        if (overdue) box.appendChild(el('div', 'dm-lh', title + ' \u00b7 ' + rows.length));
        if (!overdue) {
            const h = heading();
            const head = el('div', 'cp-head');
            const top = el('div', 'cp-top');
            top.append(el('div', 'cp-title', h.title), el('div', 'cp-gen', h.gen));
            head.appendChild(top);
            head.appendChild(el('div', 'cp-win', h.win + ' \u00b7 ' + rows.length + ' flights'));
            box.appendChild(head);
        }
        const t = el('table');
        const hr = el('tr');
        for (const [k, label] of COLS) {
            if (overdue && k === 'hour') continue;
            const arrow = sortKey === k ? (sortDir > 0 ? ' \u25b4' : ' \u25be') : '';
            const th = el('th', 'sort');
            th.appendChild(el('span', 'cp-hl', label));
            if (arrow) th.appendChild(document.createTextNode(arrow));
            th.addEventListener('click', () => {
                if (k === 'hour' && sortKey === null) { sortKey = 'hour'; sortDir = 1; }
                else if (k === 'hour' && sortKey === 'hour') { sortKey = null; }
                else { sortDir = sortKey === k ? -sortDir : 1; sortKey = k; }
                render();
            });
            hr.appendChild(th);
        }
        t.appendChild(hr);
        let lastHour = null;
        for (const f of ordered(rows)) {
            const tr = el('tr', f.kind);
            const hour = hourOf(f);
            const firstOfHour = hour !== lastHour;
            if (firstOfHour && !sortKey && lastHour !== null) tr.classList.add('cp-grp');
            lastHour = hour;
            for (const [k] of COLS) {
                if (overdue && k === 'hour') continue;
                let v = cellText(f, k, overdue);
                if (k === 'hour' && !sortKey && !firstOfHour) v = '';
                const td = el('td', k === 'diffMin' ? 'n' : k === 'aid' ? 'aid' : null);
                if (k === 'reason' && f.key && !overdue) {
                    const a = el('a', 'cp-link', v);
                    a.href = '#';
                    a.addEventListener('click', e => { e.preventDefault(); openReason(f); });
                    td.appendChild(a);
                } else td.textContent = k === 'reason' && overdue ? '' : v;
                if (k === 'aid') td.title = [f.type, f.tmi ? 'TMI IDs: ' + f.tmi : ''].filter(Boolean).join(' \u00b7 ');
                if (k === 'ctd') {
                    const tip = [];
                    if (f.octd) tip.push('OCTD ' + ddhhmm(f.octd));
                    if (f.ctdHeld && f.ctdHeld !== f.ctd) tip.push('held ' + ddhhmm(f.ctdHeld) + ' at departure');
                    if (f.edcts > 1) tip.push('EDCT revised ' + (f.edcts - 1) + ' time(s)');
                    if (!f.ctdPre && !overdue) { tip.push('CTD first seen after takeoff'); td.classList.add('dim'); }
                    td.title = tip.join(' \u00b7 ');
                }
                if (k === 'ctl' && f.gsUpdate) td.title = 'GS flight measured on its update time, with the window';
                if (k === 'ctl' && f.gsRule) td.title = 'Ground stop: compliant when it departs at or after this CTD';
                if (k === 'diffMin') td.classList.add(f.kind);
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

    // RT-FSA's text version: the same columns, pipe separated.
    function textVersion(rows) {
        const h = heading();
        const lines = [h.title, h.win, h.gen, ''];
        lines.push(COLS.map(([, l]) => l).join('|') + '|');
        for (const f of ordered(rows))
            lines.push(COLS.map(([k]) => cellText(f, k, false)).join('|') + '|');
        const panel = $('cp-text') || el('div', 'dm-list cp-textbox');
        panel.id = 'cp-text';
        panel.replaceChildren();
        const close = el('button', null, 'CLOSE');
        close.type = 'button';
        close.addEventListener('click', () => panel.remove());
        panel.append(el('div', 'dm-lh', 'TEXT VERSION'), close, el('pre', null, lines.join('\n')));
        $('content').appendChild(panel);
        panel.scrollIntoView({ block: 'nearest' });
    }

    // The airline compliance workbook's summary sheet: ACID, DCENTER, ORIG, DEST, CTD and ETD at
    // departure (DD/HHMM), DIFF, OCTD, control type at departure, reasons flag. Flights whose
    // control type at departure was GS are left out, as in the workbook.
    function workbook(rows) {
        const q = v => /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
        const out = ['ACID,DCENTER,ORIG,DEST,CTD,ETD,DIFF,OCTD,CTL_TYPE AT DEPARTURE,REASONS/COMMENTS'];
        for (const f of ordered(rows)) {
            if (f.ctl === 'GS') continue;
            out.push([f.aid, f.dctr || '', f.dep, f.apt, ddhhmm(f.ctdHeld || f.ctd), ddhhmm(f.atd),
                String(Math.round(f.diffMin)), ddhhmm(f.octd), f.ctl, f.reasons ? 'Y' : ''].map(x => q(String(x))).join(','));
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([out.join('\r\n') + '\r\n'], { type: 'text/csv' }));
        a.download = 'compliance-' + data.ts.slice(0, 10) + '.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    // Compliance Remarks: one of RT-FSA's five reasons, comments, facility id and initials, all
    // required. Entries are never edited; the last one entered is what the report shows.
    let reasonFor = null;
    function reasonPanel() {
        const box = el('div', 'dm-list cp-reason');
        box.id = 'cp-reason';
        box.hidden = true;
        return box;
    }
    async function openReason(f) {
        reasonFor = f;
        const box = $('cp-reason');
        box.hidden = false;
        const p2 = n => String(n).padStart(2, '0');
        const hh = t => t ? p2(new Date(t).getUTCHours()) + p2(new Date(t).getUTCMinutes()) : '----';
        box.replaceChildren(el('div', 'cp-rtitle', 'Compliance Remarks for ' + f.aid + '  ' + f.dep + '-' + f.apt
            + ',  ARTD=' + hh(f.atd) + ' CTD=' + hh(f.ctdHeld || f.ctd)));
        const hist = el('div', 'cp-hist-list', 'Loading\u2026');
        box.appendChild(hist);
        const form = el('form', 'cp-form');
        const sel = el('select');
        sel.appendChild(el('option', null, '-- reason --')).value = '';
        for (const r of (data.reasons || [])) sel.appendChild(el('option', null, r)).value = r;
        const com = el('textarea');
        com.maxLength = 500; com.rows = 8;
        const fac = el('input'); fac.maxLength = 8;
        const ini = el('input'); ini.maxLength = 4;
        fac.value = localStorage.getItem('cp.fac') || '';
        ini.value = localStorage.getItem('cp.ini') || '';
        const msg = el('span', 'cp-msg');
        const sub = el('button', null, 'Submit'); sub.type = 'submit';
        const cancel = el('button', null, 'Cancel'); cancel.type = 'button';
        cancel.addEventListener('click', () => { box.hidden = true; reasonFor = null; });
        const lab = (t, c) => { const l = el('label', null, t + ' '); l.appendChild(c); return l; };
        // Laid out as RT-FSA's Compliance Remarks page: reason, comments with Submit/Cancel
        // beside the box, then facility id and operator initials.
        const row1 = el('div', 'cp-frow'); row1.appendChild(lab('Non-Compliance Reason:', sel));
        const cl = el('div', 'cp-flabel', 'Comments');
        const row2 = el('div', 'cp-frow cp-fcom'); row2.append(com, sub, cancel);
        const row3 = el('div', 'cp-frow'); row3.append(lab('Facility ID', fac), lab('Operator Initials:', ini), msg);
        form.append(row1, cl, row2, row3);
        form.addEventListener('submit', async e => {
            e.preventDefault();
            msg.textContent = 'saving\u2026';
            try {
                const r = await fetch('/api/tfm/compliance/reason', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ key: f.key, reason: sel.value, comments: com.value, facility: fac.value, initials: ini.value }),
                });
                const j = await r.json().catch(() => ({}));
                if (!r.ok) { msg.textContent = j.error || (r.status === 403 ? 'sign in to enter reasons' : 'save failed'); return; }
                localStorage.setItem('cp.fac', fac.value.trim().toUpperCase());
                localStorage.setItem('cp.ini', ini.value.trim().toUpperCase());
                reasonFor = null;
                load();
            } catch { msg.textContent = 'save failed'; }
        });
        box.appendChild(form);
        box.scrollIntoView({ block: 'nearest' });
        try {
            const r = await fetch('/api/tfm/compliance/reason?key=' + encodeURIComponent(f.key));
            const j = await r.json();
            if (reasonFor !== f) return;
            hist.replaceChildren();
            if (!j.entries || !j.entries.length) hist.textContent = 'No reasons entered for this flight.';
            for (const e of (j.entries || [])) {
                hist.appendChild(el('div', null, e.at.slice(0, 16).replace('T', ' ') + 'Z  ' + e.facility + '/' + e.initials
                    + '  ' + e.reason + ': ' + e.comments));
            }
        } catch { hist.textContent = 'Could not load earlier reasons.'; }
    }

    $('form').addEventListener('submit', e => { e.preventDefault(); view = 'report'; apply(true); });
    $('menu').addEventListener('click', e => {
        const a = e.target.closest('a');
        if (!a) return;
        e.preventDefault();
        if (a.dataset.view) return setView(a.dataset.view);
        if (!data || !data.report) return;
        if (a.dataset.act === 'text') { if (view !== 'report') setView('report'); textVersion(data.report.flights); }
        else if (a.dataset.act === 'workbook') workbook(data.report.flights);
        else if (a.dataset.act === 'lookup') setView('lookup');
    });
    $('clear').addEventListener('click', () => {
        for (const f of FIELDS) $(f).value = DEFAULTS[f] || '';
        apply(true);
    });
    readUrl();
    apply(false);
})();
