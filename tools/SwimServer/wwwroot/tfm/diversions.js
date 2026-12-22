// Diversion Recovery Flights (/tfm/diversions), from /api/tfm/diversions. Priority and Comments
// are kept in localStorage, keyed by ACID|from|to. Every server value goes in with textContent.
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const KEY = 'drt.v1';
    let local = {};
    try { local = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { local = {}; }
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(local)); } catch (e) { /* private mode */ } };

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }
    const hm = iso => iso ? new Date(iso).toISOString().slice(11, 16) : '';
    const ete = m => m == null ? '' : String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    const lid = a => a && a.length === 4 && a[0] === 'K' ? a.slice(1) : (a || '');

    function input(k, field, cls) {
        const td = el('td', cls);
        const i = el('input');
        i.value = (local[k] && local[k][field]) || '';
        i.addEventListener('change', () => {
            local[k] = Object.assign(local[k] || {}, { [field]: i.value.trim() });
            save();
        });
        td.appendChild(i);
        return td;
    }

    function table(heads, rows) {
        const t = el('table');
        const tr = el('tr');
        heads.forEach(h => tr.appendChild(el('th', null, h)));
        t.appendChild(tr);
        rows.forEach(r => t.appendChild(r));
        return t;
    }

    async function load() {
        let d;
        try {
            const r = await fetch('/api/tfm/diversions');
            if (!r.ok) throw new Error('HTTP ' + r.status);
            d = await r.json();
        } catch (e) {
            $('status').textContent = 'STATUS: unavailable (' + e.message + ')';
            return;
        }
        const now = new Date(d.ts);
        $('date').textContent = 'CURRENT DATE: ' + now.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' }) + ', '
            + now.toISOString().slice(5, 7) + '-' + now.toISOString().slice(8, 10) + '-' + now.toISOString().slice(0, 4);
        $('time').textContent = 'CURRENT TIME: ' + hm(d.ts) + 'Z';
        $('status').textContent = 'STATUS: ' + (d.recovery.length ? 'Active' : 'Inactive');

        const rec = $('rec');
        rec.replaceChildren();
        if (!d.recovery.length) rec.appendChild(el('div', 'empty', 'No flights are filed with DVRSN right now.'));
        else {
            const rows = d.recovery.map(f => {
                const k = f.acid + '|' + lid(f.divertedTo) + '|' + lid(f.dest);
                const cls = f.state === 'AIRBORNE' ? 'air' : null;
                const tr = el('tr');
                [f.acid, lid(f.divertedTo), f.type || '', lid(f.orig), hm(f.etd), hm(f.ctd), lid(f.dest), ete(f.ete),
                    f.dcenter || '', f.acenter || ''].forEach(v => tr.appendChild(el('td', cls, v)));
                tr.appendChild(input(k, 'p', 'pri'));
                tr.appendChild(input(k, 'c'));
                return tr;
            });
            rec.appendChild(table(['ACID', 'Diverted To', 'Type', 'ORIG', 'ETD (HH:MM) UTC', 'CTD (HH:MM) UTC', 'DEST', 'ETE',
                'DCENTER', 'ACENTER', 'Priority', 'Comments'], rows));
        }

        const dv = $('div');
        dv.replaceChildren();
        if (!d.diverting.length) {
            const seen = Object.entries(d.indicatorValues || {}).map(([k, n]) => k + ' ' + n).join(', ');
            dv.appendChild(el('div', 'empty', 'None. Indicator values held now: ' + (seen || 'none')));
        } else {
            dv.appendChild(table(['ACID', 'DEP', 'ARR', 'DVREC', 'ETD', 'ETA'], d.diverting.map(f => {
                const tr = el('tr');
                [f.acid, lid(f.dep), lid(f.arr), f.dvrec || f.indicator, hm(f.etd), hm(f.eta)].forEach(v => tr.appendChild(el('td', null, v)));
                return tr;
            })));
        }
    }
    load();
    SwimLive.every(load, 30000);
})();
