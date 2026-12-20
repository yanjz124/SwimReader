'use strict';
(function () {
    const $ = id => document.getElementById(id);
    const FIELDS = ['days', 'dep', 'arr', 'carrier', 'type', 'aid', 'by'];
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = v => v == null ? '' : (v > 0 ? '+' : '') + v.toFixed(1);
    const cls = v => v == null ? '' : v > 5 ? 'late' : v < -5 ? 'early' : '';
    const hm = t => t ? String(t).slice(11, 16).replace(':', '') : '';
    const dy = t => t ? String(t).slice(8, 10) : '';
    let data = null, sumSort = { k: 'flights', d: -1 }, flSort = { k: 'on', d: -1 };

    // Settings from the URL, so a query can be shared.
    const qp = new URLSearchParams(location.search);
    for (const f of FIELDS) if (qp.get(f)) $(f).value = qp.get(f);

    function params() {
        const p = new URLSearchParams();
        for (const f of FIELDS) { const v = $(f).value.trim(); if (v) p.set(f, v); }
        return p;
    }

    async function run() {
        const p = params();
        history.replaceState(null, '', location.pathname + '?' + p);
        $('stat').textContent = 'Loading…';
        try {
            const r = await fetch('/api/tfm/postops?' + p);
            data = await r.json();
        } catch (e) { $('stat').textContent = 'Request failed.'; return; }
        render();
    }

    function sortRows(rows, s) {
        return rows.slice().sort((a, b) => {
            const x = a[s.k], y = b[s.k];
            if (x == null && y == null) return 0;
            if (x == null) return 1;
            if (y == null) return -1;
            return (x < y ? -1 : x > y ? 1 : 0) * s.d;
        });
    }

    function table(cols, rows, s, onSort, onRow) {
        if (!rows.length) return '<div class="empty">No legs match.</div>';
        let h = '<table><thead><tr>' + cols.map(c => `<th data-k="${c.k}">${esc(c.t)}${s.k === c.k ? (s.d > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('') + '</tr></thead><tbody>';
        for (const r of rows) h += `<tr data-key="${esc(r.key ?? '')}">` + cols.map(c => c.f(r)).join('') + '</tr>';
        return h + '</tbody></table>';
    }

    function wire(el, s, rerender, onRow) {
        el.querySelectorAll('th').forEach(th => th.addEventListener('click', () => {
            const k = th.dataset.k;
            if (s.k === k) s.d = -s.d; else { s.k = k; s.d = -1; }
            rerender();
        }));
        if (onRow) el.querySelectorAll('tbody tr').forEach(tr => tr.addEventListener('click', () => onRow(tr.dataset.key)));
    }

    const n = (v, c) => `<td class="n ${c || ''}">${esc(v)}</td>`;
    const t = v => `<td>${esc(v)}</td>`;

    function renderSum() {
        const cols = [
            { k: 'key', t: data.by.toUpperCase(), f: r => t(r.key) },
            { k: 'flights', t: 'Flights', f: r => n(r.flights) },
            { k: 'avgOff', t: 'Avg OFF', f: r => n(num(r.avgOff), cls(r.avgOff)) },
            { k: 'avgOn', t: 'Avg ON', f: r => n(num(r.avgOn), cls(r.avgOn)) },
            { k: 'avgAir', t: 'Avg AIR', f: r => n(num(r.avgAir), cls(r.avgAir)) },
            { k: 'hold', t: 'Hold', f: r => n(r.hold || '') },
            { k: 'fixChanged', t: 'Fix chg', f: r => n(r.fixChanged || '') },
            { k: 'nrp', t: 'NRP', f: r => n(r.nrp || '') },
            { k: 'edct', t: 'EDCT', f: r => n(r.edct || '') },
            { k: 'edctPct', t: 'EDCT % in', f: r => n(r.edct ? Math.round(100 * r.edctOk / r.edct) + '%' : '') },
        ];
        const rows = data.groups.map(g => ({ ...g, edctPct: g.edct ? g.edctOk / g.edct : null }));
        $('sum').innerHTML = table(cols, sortRows(rows, sumSort));
        wire($('sum'), sumSort, renderSum, key => {
            // Drill into one group: set that filter and re-run.
            const by = data.by;
            if (by === 'pair') { const [d, a] = key.split('-'); $('dep').value = d; $('arr').value = a; }
            else if (by === 'arr' || by === 'dep' || by === 'carrier' || by === 'type') $(by).value = key === '(none)' ? '' : key;
            else return;
            run();
        });
    }

    function renderFl() {
        const cols = [
            { k: 'aid', t: 'ACID', f: r => t(r.aid) },
            { k: 'type', t: 'Type', f: r => t(r.type) },
            { k: 'dep', t: 'Dep', f: r => t(r.dep) },
            { k: 'arr', t: 'Arr', f: r => t(r.arr) },
            { k: 'off', t: 'OFF', f: r => t(r.off ? dy(r.off) + '/' + hm(r.off) : '') },
            { k: 'offMin', t: '±OFF', f: r => n(num(r.offMin), cls(r.offMin)) },
            { k: 'on', t: 'ON', f: r => t(r.on ? dy(r.on) + '/' + hm(r.on) : '') },
            { k: 'onMin', t: '±ON', f: r => n(num(r.onMin), cls(r.onMin)) },
            { k: 'airMin', t: '±AIR', f: r => n(num(r.airMin), cls(r.airMin)) },
            { k: 'fixChanged', t: 'Arr fix', f: r => t(r.fixChanged ? `${r.fixFirst} > ${r.fixLast}` : (r.fixLast || '')) },
            { k: 'hold', t: 'Hold', f: r => t(r.hold ? 'Y' : '') },
            { k: 'nrp', t: 'NRP', f: r => t(r.nrp ? 'Y' : '') },
            { k: 'edct', t: 'EDCT', f: r => t(r.edct ? hm(r.edct) + (r.edctOk === false ? ' NC' : '') : '') },
        ];
        $('fl').innerHTML = table(cols, sortRows(data.flights, flSort));
        wire($('fl'), flSort, renderFl);
    }

    function render() {
        if (!data || data.enabled === false) { $('stat').textContent = 'Post-ops recorder is off.'; return; }
        const days = data.days.length ? `${data.days[data.days.length - 1]} to ${data.days[0]}` : 'no recorded days yet';
        $('stat').textContent = `${data.total} legs, ${days} (UTC day of arrival). ${data.open} legs still open. Generated ${String(data.ts).slice(11, 16).replace(':', '')}Z.`;
        $('fnote').textContent = data.total > data.flights.length ? `(newest ${data.flights.length} of ${data.total})` : '';
        renderSum();
        renderFl();
    }

    $('run').addEventListener('click', run);
    document.querySelectorAll('.poet input').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') run(); }));
    run();
})();
