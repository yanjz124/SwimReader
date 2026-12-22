// Building blocks of the recorded-outcome pages (/tbfm/report, /tbfm/accuracy): strip cells, panels,
// tables with an inline bar, and the single-series bar chart. Every server value goes in with
// textContent (or a number), never innerHTML. Published as TbfmReportUi.
(function () {
    'use strict';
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

    window.TbfmReportUi = { el, s, fmt, int, hhmm, cell, panel, bars, niceStep, table };
})();
