// ─────────────────────────────────────────────────────────────────────────────
// FSM Time Line display, as the FAA's Spring Training 2020 brief "Using FSM to find
// Arrival Fix Balancing Candidates" (p. 3) and the FSM 9.00/R5 Miscellaneous
// Enhancements "Time Line Refresher" slides show it: one column per hour headed
// "DD/HH00" over "rate/count", one row per minute labeled every five minutes, each
// flight an aircraft icon in the minute of its ETA (ETD for departures) in its Status
// color. Click the minute at the start of a time frame and Shift+click the minute at
// the end: the rows between are boxed and a Flight List opens with those flights.
//
// The icon shape and the window's menu are ours (no source names them); the columns,
// labels, colors and click/Shift+click selection follow the screenshots.
// ─────────────────────────────────────────────────────────────────────────────
(function () {
    'use strict';
    const p2 = n => String(n).padStart(2, '0');
    let box, H, cur = null, sel = null; // sel = { a, b } minute epochs
    const ROW = 16;

    function build() {
        box.innerHTML = `<div class="fsm-wt">Time Line</div>
            <div class="tl-body"><div class="tl-cols"></div></div>
            <div class="fsm-status tl-foot">&nbsp;</div>`;
        box.querySelector('.tl-cols').addEventListener('click', e => {
            const r = e.target.closest('.tl-row');
            if (!r || !cur) return;
            const t = +r.dataset.t;
            if (e.shiftKey && sel) sel = { a: sel.a, b: t };
            else sel = { a: t, b: null };
            draw();
            if (sel.b != null) openList();
        });
    }

    function minuteOf(f) { return Math.floor(Date.parse(f.t) / 60000) * 60000; }

    function openList() {
        const lo = Math.min(sel.a, sel.b), hi = Math.max(sel.a, sel.b);
        const flights = cur.flights.filter(f => { const m = minuteOf(f); return m >= lo && m <= hi; });
        H.onSelect({ start: lo, end: hi, flights });
    }

    function icon(col) {
        // An aircraft pointing left, nose first, as the arrival icons in the brief's screenshot.
        return `<svg class="tl-ac" width="11" height="9" viewBox="0 0 11 9" aria-hidden="true"><path d="M0 4.5L5 0.5V3H10.5V6H5V8.5Z" fill="${col}" stroke="#000" stroke-width=".8"/></svg>`;
    }

    function draw() {
        if (!cur) return;
        const t0 = Math.floor(Date.parse(cur.from) / 3600000) * 3600000;
        const t1 = Date.parse(cur.to);
        const byMin = new Map();
        for (const f of cur.flights) {
            const m = minuteOf(f);
            if (!byMin.has(m)) byMin.set(m, []);
            byMin.get(m).push(f);
        }
        const lo = sel ? Math.min(sel.a, sel.b ?? sel.a) : NaN, hi = sel ? Math.max(sel.a, sel.b ?? sel.a) : NaN;
        let html = '';
        for (let h = t0; h < t1; h += 3600000) {
            const d = new Date(h);
            let n = 0;
            for (let m = h; m < h + 3600000; m += 60000) n += (byMin.get(m) || []).length;
            const rate = H.rate ? H.rate(h) : null;
            html += `<div class="tl-col"><div class="tl-hd">${p2(d.getUTCDate())}/${p2(d.getUTCHours())}00<br>${rate == null ? '--' : rate}/${n}</div>`;
            for (let i = 0; i < 60; i++) {
                const m = h + i * 60000;
                const fl = byMin.get(m) || [];
                const lab = i % 5 === 0 ? p2(i) : '-';
                const icons = fl.slice(0, 7).map(f => icon(H.color(f))).join('') + (fl.length > 7 ? `<span class="tl-more">+${fl.length - 7}</span>` : '');
                const tip = fl.map(f => String(f.cs || '').replace(/[^A-Za-z0-9 -]/g, '')).join(' ');
                html += `<div class="tl-row${m >= lo && m <= hi ? ' sel' : ''}${sel && m === sel.a && sel.b == null ? ' anchor' : ''}" data-t="${m}" style="height:${ROW}px"${tip ? ` title="${tip}"` : ''}><span class="tl-m">${lab}</span>${icons}</div>`;
            }
            html += '</div>';
        }
        box.querySelector('.tl-cols').innerHTML = html;
        box.querySelector('.fsm-wt').textContent = `Time Line: ${cur.apt} ${cur.stamp} ${cur.arr ? 'ETA' : 'ETD'}`;
        box.querySelector('.tl-foot').textContent = sel
            ? (sel.b == null ? 'Shift+click the minute at the end of the time frame.' : `Selected ${hhmm(lo)}-${hhmm(hi)}Z`)
            : 'Click the minute at the start of a time frame, then Shift+click the minute at the end.';
    }
    const hhmm = t => { const d = new Date(t); return p2(d.getUTCHours()) + p2(d.getUTCMinutes()); };

    window.FsmTimeLine = {
        /** helpers: { color(f), rate(hourStart) -> per-hour rate or null, onSelect({start, end, flights}) } */
        init(el, helpers) { box = el; H = helpers; build(); },
        /** tl: { apt, stamp, arr, from, to, flights } (flights carry t and cs) */
        show(tl) {
            if (cur && (cur.apt !== tl.apt || cur.arr !== tl.arr)) sel = null;
            cur = tl; box.hidden = false; draw();
        },
        update(tl) { if (!box.hidden) this.show(tl); },
        clear() { sel = null; draw(); },
        hide() { box.hidden = true; },
        get open() { return !box.hidden; },
    };
})();
