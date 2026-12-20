// IDST window (TI 6480.10G ch. 4, Figure 4-1) over /api/tbfm/airport/{apt}/departures.
// Read only. Every server value goes in with textContent or canvas fillText, never innerHTML.
(function () {
    'use strict';
    const m = location.pathname.match(/^\/tbfm\/([A-Za-z0-9]+)\/idst/);
    const APT = m ? m[1].toUpperCase() : '';
    const $ = id => document.getElementById(id);
    const qs = new URLSearchParams(location.search);

    // ── settings (IDST Configuration) ─────────────────────────────────────────
    const CFG_KEY = 'idst.cfg.v1';
    const cfg = Object.assign({ ahead: 90, early: 2, late: 1, len: 30, off: 0, font: 12, sort: 'dest' },
        (() => { try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch { return {}; } })());
    for (const k of ['ahead', 'early', 'late']) if (qs.get(k) != null && !isNaN(+qs.get(k))) cfg[k] = +qs.get(k);
    const saveCfg = () => { try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch { /* private mode */ } };

    const ACK_KEY = 'idst.ack.' + APT;
    let acked = new Set((() => { try { return JSON.parse(localStorage.getItem(ACK_KEY)) || []; } catch { return []; } })());
    const saveAck = () => { try { localStorage.setItem(ACK_KEY, JSON.stringify([...acked])); } catch { /* */ } };

    const state = { dep: null, skew: 0, sel: null, detail: null, alerts: [], tags: [], cfgName: null };
    document.title = APT + ' -- TOWER Integrated Departure Scheduler (IDST)';
    $('ix-title').textContent = APT + ' Arrival Configuration: --';
    $('ix-left').style.setProperty('--fs', cfg.font + 'px');
    $('ix-sort').value = cfg.sort;

    const el = (tag, cls, text) => {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    };
    const ms = iso => iso ? Date.parse(iso) : NaN;
    const hhmm = iso => { const t = ms(iso); return isNaN(t) ? '' : new Date(t).toISOString().slice(11, 16).replace(':', ''); };
    const now = () => Date.now() + state.skew;

    // ── data ─────────────────────────────────────────────────────────────────
    async function load() {
        const p = new URLSearchParams({ ahead: cfg.ahead, early: cfg.early, late: cfg.late });
        try {
            const r = await fetch('/api/tbfm/airport/' + encodeURIComponent(APT) + '/departures?' + p);
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const d = await r.json();
            if (d.ts) state.skew = Date.parse(d.ts) - Date.now();
            state.dep = d;
            state.err = null;
        } catch (e) {
            state.err = e.message;
        }
        buildAlerts();
        renderLists();
        renderAlerts();
        draw();
    }
    async function loadConfig() {
        try {
            const r = await fetch('/api/tbfm/airport/' + encodeURIComponent(APT));
            if (!r.ok) return;
            const b = await r.json();
            const c = b.activeConfigs && b.activeConfigs[0] && b.activeConfigs[0].cfg;
            state.cfgName = c || null;
            $('ix-title').textContent = APT + ' Arrival Configuration: ' + (c || '--');
        } catch { /* keep the last one */ }
    }

    function allFlights() {
        const d = state.dep;
        if (!d) return [];
        return d.scheduled.map(x => x.flight).concat(d.unscheduled);
    }
    function findFlight(acid) { return allFlights().find(f => f.acid === acid) || null; }

    // ── Notification Center: departures outside the conformance window ───────
    function buildAlerts() {
        const d = state.dep;
        if (!d) return;
        const list = [];
        for (const x of d.departed) {
            if (x.conformance === 'in') continue;
            const f = x.flight, key = f.acid + '|' + (f.atd || '');
            let msg;
            if (x.conformance === 'none') msg = f.acid + ' departed without a release time';
            else msg = f.acid + ' departed ' + Math.abs(x.offMin) + ' min ' + x.conformance + ' (SDT ' + hhmm(f.sdt) + ')';
            list.push({ key, at: ms(f.atd), time: hhmm(f.atd), msg });
        }
        list.sort((a, b) => b.at - a.at);
        const keys = new Set(list.map(a => a.key));
        acked = new Set([...acked].filter(k => keys.has(k)));
        saveAck();
        state.alerts = list.filter(a => !acked.has(a.key));
    }
    function renderAlerts() {
        const a = state.alerts, box = $('ix-alert'), cnt = $('ix-count');
        if (state.err) {
            box.classList.remove('none');
            $('ix-alert-text').textContent = 'Data unavailable: ' + state.err;
        } else if (a.length) {
            box.classList.remove('none');
            $('ix-alert-text').textContent = a[0].time + ' ' + a[0].msg;
        } else {
            box.classList.add('none');
            $('ix-alert-text').textContent = 'No alerts';
        }
        cnt.textContent = a.length ? String(a.length) : '';
        cnt.classList.toggle('none', !a.length);
        if (!$('ix-drop').hidden) openDrop();
    }
    function openDrop() {
        const d = $('ix-drop'), r = $('ix-alert').getBoundingClientRect();
        d.replaceChildren();
        if (!state.alerts.length) d.appendChild(el('div', 'ix-empty', 'No unacknowledged alerts'));
        for (const a of state.alerts) {
            const it = el('div', 'ix-mi', a.time + '  ' + a.msg);
            it.addEventListener('click', () => { acked.add(a.key); saveAck(); buildAlerts(); renderAlerts(); });
            d.appendChild(it);
        }
        d.style.left = Math.max(4, r.left) + 'px';
        d.style.top = (r.bottom + 2) + 'px';
        d.hidden = false;
    }
    $('ix-alert').addEventListener('click', e => { e.stopPropagation(); closeMenu(); $('ix-drop').hidden ? openDrop() : ($('ix-drop').hidden = true); });
    $('ix-count').addEventListener('click', () => {
        for (const a of state.alerts) acked.add(a.key);
        saveAck(); buildAlerts(); renderAlerts();
    });

    // ── Flights to Work pane ─────────────────────────────────────────────────
    const SORTS = {
        dest: f => f.dest || '~', acid: f => f.acid, etd: f => f.etd || '~', csp: f => f.csp || '~', type: f => f.type || '~',
    };
    function matches(f) {
        const q = $('ix-search').value.trim().toUpperCase();
        return !q || f.acid.includes(q);
    }
    function renderLists() {
        const d = state.dep;
        const u = $('ix-unsch'), s = $('ix-sch');
        u.replaceChildren();
        s.replaceChildren();
        if (!d) return;
        const key = SORTS[cfg.sort] || SORTS.dest;
        const un = d.unscheduled.filter(matches).slice()
            .sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.acid < b.acid ? -1 : 1);
        for (const f of un) {
            const c = el('div', 'ix-u' + (f.acid === state.sel ? ' sel' : ''), f.acid + '/' + (f.dest || '----'));
            c.title = 'ETD ' + (hhmm(f.etd) || '----') + (f.csp ? '  CSP ' + f.csp : '') + (f.type ? '  ' + f.type : '');
            c.addEventListener('click', () => select(f.acid));
            u.appendChild(c);
        }
        const sc = d.scheduled.filter(x => matches(x.flight));
        for (const x of sc) {
            const f = x.flight;
            const tr = el('tr', f.acid === state.sel ? 'sel' : '');
            for (const v of [x.status, f.acid, f.dest || '', f.csp || '', f.type || '', hhmm(f.sdt), hhmm(f.cspSta)])
                tr.appendChild(el('td', null, v));
            tr.addEventListener('click', () => select(f.acid));
            s.appendChild(tr);
        }
    }
    $('ix-search').addEventListener('input', renderLists);
    $('ix-sort').addEventListener('change', () => { cfg.sort = $('ix-sort').value; saveCfg(); renderLists(); });

    async function select(acid) {
        state.sel = state.sel === acid ? null : acid;
        state.detail = null;
        renderLists();
        renderFp();
        draw();
        if (!state.sel) return;
        try {
            const r = await fetch('/api/tbfm/flight/' + encodeURIComponent(acid));
            if (r.ok && state.sel === acid) { state.detail = await r.json(); renderFp(); }
        } catch { /* leave the pane as it is */ }
    }
    function fmtTbfmTime(v) {
        if (!v) return '';
        const t = Date.parse(v);
        return isNaN(t) ? v : new Date(t).toISOString().slice(11, 16).replace(':', '');
    }
    function renderFp() {
        const acid = state.sel;
        $('ix-fplab').textContent = acid ? 'Flight Plan Data for ' + acid : 'Flight Plan Data';
        const recs = Array.isArray(state.detail) ? state.detail : [];
        const pick = k => { for (const r of recs) if (r.flt && r.flt[k]) return r.flt[k]; return ''; };
        const f = acid ? findFlight(acid) : null;
        if (!acid) { $('ix-fpbox').textContent = ''; $('ix-ssc').textContent = ''; setRwy(''); return; }
        const cid = (recs.find(r => r.cid) || {}).cid || '';
        const alt = pick('ara');
        const line1 = [cid, pick('typ') || (f && f.type) || '', pick('bcn'), pick('spd'),
            APT.length === 3 ? 'K' + APT : APT,
            fmtTbfmTime(pick('etd')) || (f ? hhmm(f.etd) : ''), alt].filter(Boolean).join(' ');
        const route = pick('a10');
        $('ix-fpbox').textContent = recs.length || f ? line1 + (route ? '\n' + route : '') : '';
        let scn = '';
        for (const r of recs) if (r.mrp && r.mrp.scn) { scn = r.mrp.scn; if (f && r.point === f.csp) break; }
        $('ix-ssc').textContent = scn;
        setRwy(pick('drw'));
    }
    function setRwy(v) {
        const s = $('ix-rwy');
        s.replaceChildren(el('option', null, v || ''));
    }

    // ── timelines ────────────────────────────────────────────────────────────
    const cv = $('ix-canvas'), g = cv.getContext('2d');
    const GREEN = '#33e033', YELLOW = '#f0f000', WHITE = '#e0e0e0', RAIL = '#c8c8c8';
    function draw() {
        const dpr = window.devicePixelRatio || 1;
        const W = cv.clientWidth, H = cv.clientHeight;
        if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
            cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
        }
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = '#000';
        g.fillRect(0, 0, W, H);
        state.tags = [];
        const all = allFlights();
        const sel = state.sel ? findFlight(state.sel) : null;
        const csp = sel && sel.csp;
        const tls = [
            { label: csp || '', flights: csp ? all.filter(f => f.csp === csp) : [] },
            { label: APT, flights: all },
        ];
        const colW = W / tls.length;
        tls.forEach((tl, i) => drawTimeline(tl, colW * i + colW / 2, H, colW));
    }
    function drawTimeline(tl, cx, H, colW) {
        const top = 14, bottom = H - 62, gap = 18;
        const lx = cx - gap / 2, rx = cx + gap / 2;
        const t0 = now() + cfg.off * 60000, span = cfg.len * 60000;
        const y = t => bottom - (t - t0) / span * (bottom - top);
        g.strokeStyle = RAIL; g.lineWidth = 1;
        g.beginPath();
        g.moveTo(lx + 0.5, top); g.lineTo(lx + 0.5, bottom);
        g.moveTo(rx + 0.5, top); g.lineTo(rx + 0.5, bottom);
        g.stroke();
        // minute ticks outside the rails, five-minute numbers between them
        g.font = '11px "DejaVu Sans Mono", Consolas, monospace';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        const first = Math.ceil(t0 / 60000) * 60000;
        for (let t = first; t <= t0 + span; t += 60000) {
            const yy = Math.round(y(t)) + 0.5, d = new Date(t), mm = d.getUTCMinutes();
            const len = mm % 5 === 0 ? 7 : 4;
            g.beginPath();
            g.moveTo(lx - len, yy); g.lineTo(lx, yy);
            g.moveTo(rx, yy); g.lineTo(rx + len, yy);
            g.stroke();
            if (mm % 5 === 0 && yy > top + 6 && yy < bottom - 6) {
                g.fillStyle = '#000'; g.fillRect(lx + 1, yy - 7, gap - 1, mm === 0 ? 24 : 14);
                g.fillStyle = WHITE;
                if (mm === 0) {
                    g.fillText(String(d.getUTCHours()).padStart(2, '0'), cx + 0.5, yy - 1);
                    g.fillText('00', cx + 0.5, yy + 10);
                } else g.fillText(String(mm).padStart(2, '0'), cx + 0.5, yy);
            }
        }
        // bottom reference box: time, side labels, selected flight
        const nowStr = new Date(now()).toISOString().slice(11, 16).replace(':', '');
        const bw = Math.min(colW - 20, 150);
        g.strokeStyle = RAIL;
        g.beginPath();
        g.moveTo(cx - bw, bottom + 8.5); g.lineTo(cx + bw, bottom + 8.5);
        g.moveTo(cx - bw, bottom + 36.5); g.lineTo(cx + bw, bottom + 36.5);
        g.stroke();
        g.fillStyle = WHITE;
        g.font = '17px "DejaVu Sans", Verdana, sans-serif';
        g.fillText(nowStr, cx, bottom + 23);
        g.font = '10px "DejaVu Sans", Verdana, sans-serif';
        if (tl.label) {
            g.textAlign = 'left'; g.fillText(tl.label, cx - bw + 2, bottom + 23);
            g.textAlign = 'right'; g.fillText(tl.label, cx + bw - 2, bottom + 23);
        }
        g.textAlign = 'center';
        g.font = '13px "DejaVu Sans", Verdana, sans-serif';
        if (state.sel) g.fillText(state.sel, cx, bottom + 49);

        // tags: ETD on the left (green), scheduled departure time on the right (yellow)
        const inRange = t => !isNaN(t) && t >= t0 && t <= t0 + span;
        const left = tl.flights.map(f => ({ f, t: ms(f.etd) })).filter(o => inRange(o.t));
        const right = tl.flights.map(f => ({ f, t: ms(f.sdt) })).filter(o => inRange(o.t));
        placeTags(left, -1, lx - 8, GREEN, y, top, bottom);
        placeTags(right, 1, rx + 8, YELLOW, y, top, bottom);
    }
    function placeTags(items, side, x0, color, y, top, bottom) {
        items.sort((a, b) => a.t - b.t);
        g.font = '11px "DejaVu Sans Mono", Consolas, monospace';
        g.textBaseline = 'middle';
        let last = Infinity;
        const rowH = 13;
        for (const o of items) {
            const ty = y(o.t);
            let py = Math.min(ty, last - rowH);   // push up when crowded; the leader shows the true time
            if (py < top) py = top;
            last = py;
            const label = o.f.acid;
            const w = g.measureText(label).width;
            const tx = x0 + side * 14;
            const bx = side < 0 ? tx - w : tx;
            const selected = o.f.acid === state.sel;
            g.strokeStyle = color;
            g.beginPath();
            g.moveTo(x0 - side * 7, ty);      // at the rail tick
            g.lineTo(x0 + side * 2, ty);
            g.lineTo(x0 + side * 10, py);
            g.stroke();
            // caret pointing at the rail: "ACID>" on the left, "<ACID" on the right
            g.fillStyle = color;
            g.beginPath();
            const cxp = x0 + side * 10;
            g.moveTo(cxp - side * 4, py); g.lineTo(cxp + side * 1, py - 3); g.lineTo(cxp + side * 1, py + 3);
            g.closePath(); g.fill();
            if (selected) {
                g.fillStyle = color; g.fillRect(bx - 2, py - 6, w + 4, 12);
                g.fillStyle = '#000';
            }
            g.textAlign = 'left';
            g.fillText(label, bx, py + 0.5);
            state.tags.push({ acid: o.f.acid, x: bx - 2, y: py - 6, w: w + 4, h: 12 });
        }
    }
    cv.addEventListener('click', e => {
        const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
        const hit = state.tags.find(t => x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h);
        if (hit) select(hit.acid);
    });
    window.addEventListener('resize', draw);

    // ── menus and dialogs ────────────────────────────────────────────────────
    const MENUS = {
        idst: [['IDST Configuration...', () => openCfg()], ['Update a Flight...', null]],
        view: [['Constraint Information Tables', null], ['Airport Default Departure Configuration', null]],
        help: [['Help Document', () => openDlg('dlg-help')], ['Info Panel', () => openInfo()]],
    };
    let openMb = null;
    function closeMenu() {
        $('ix-menu').hidden = true;
        if (openMb) openMb.classList.remove('open');
        openMb = null;
    }
    document.querySelectorAll('.ix-mb').forEach(mb => mb.addEventListener('click', e => {
        e.stopPropagation();
        $('ix-drop').hidden = true;
        if (openMb === mb) return closeMenu();
        closeMenu();
        const box = $('ix-menu');
        box.replaceChildren();
        for (const [label, fn] of MENUS[mb.dataset.menu]) {
            const it = el('div', 'ix-mi' + (fn ? '' : ' off'), label);
            if (fn) it.addEventListener('click', () => { closeMenu(); fn(); });
            else it.title = 'Not available: this IDST is read only';
            box.appendChild(it);
        }
        const r = mb.getBoundingClientRect();
        box.style.left = r.left + 'px'; box.style.top = r.bottom + 'px';
        box.hidden = false;
        openMb = mb; mb.classList.add('open');
    }));
    document.addEventListener('click', e => {
        if (!e.target.closest('.ix-menu')) closeMenu();
        if (!e.target.closest('.ix-drop') && !e.target.closest('#ix-alert')) $('ix-drop').hidden = true;
    });

    function openDlg(id) {
        const d = $(id);
        d.hidden = false;
        d.style.zIndex = String(41 + Date.now() % 1000);
    }
    document.querySelectorAll('.ix-dlg').forEach(d => {
        d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => { d.hidden = true; }));
        const bar = d.querySelector('.ix-dlgtitle');
        bar.addEventListener('pointerdown', e => {
            if (e.target.closest('[data-close]')) return;
            const r = d.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
            d.style.transform = 'none'; d.style.left = r.left + 'px'; d.style.top = r.top + 'px';
            const mv = ev => { d.style.left = (ev.clientX - ox) + 'px'; d.style.top = Math.max(0, ev.clientY - oy) + 'px'; };
            const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
            addEventListener('pointermove', mv); addEventListener('pointerup', up);
        });
    });
    document.querySelectorAll('.ix-tab').forEach(t => t.addEventListener('click', () => {
        const dlg = t.closest('.ix-dlg');
        dlg.querySelectorAll('.ix-tab').forEach(x => x.classList.toggle('on', x === t));
        dlg.querySelectorAll('.ix-pane').forEach(p => { p.hidden = p.dataset.pane !== t.dataset.tab; });
    }));

    function openCfg() {
        $('cfg-font').value = String(cfg.font);
        $('cfg-ahead').value = String(cfg.ahead);
        $('cfg-early').value = String(cfg.early);
        $('cfg-late').value = String(cfg.late);
        $('cfg-len').value = String(cfg.len);
        $('cfg-off').value = String(cfg.off);
        openDlg('dlg-cfg');
    }
    $('cfg-apply').addEventListener('click', () => {
        const n = (id, lo, hi, dflt) => { const v = +$(id).value; return isNaN(v) ? dflt : Math.min(hi, Math.max(lo, v)); };
        cfg.font = n('cfg-font', 10, 16, 12);
        cfg.ahead = n('cfg-ahead', 10, 360, 90);
        cfg.early = n('cfg-early', 0, 60, 2);
        cfg.late = n('cfg-late', 0, 60, 1);
        cfg.len = n('cfg-len', 10, 120, 30);
        cfg.off = n('cfg-off', -30, 0, 0);
        saveCfg();
        $('ix-left').style.setProperty('--fs', cfg.font + 'px');
        $('dlg-cfg').hidden = true;
        load();
    });

    function openInfo() {
        const d = state.dep, box = $('ix-info');
        box.replaceChildren();
        const t = el('table');
        const row = (k, v) => { const tr = el('tr'); tr.appendChild(el('td', null, k)); tr.appendChild(el('td', null, v)); t.appendChild(tr); };
        row('Facility', APT + ' TOWER');
        row('Arrival configuration', state.cfgName || '--');
        row('Data', 'TBFM MIS (schedules), TFMS (actual departures)');
        row('Last update', d && d.ts ? new Date(d.ts).toISOString().slice(11, 19) + 'Z' : '--');
        if (d) {
            row('Scheduled / unscheduled', d.scheduled.length + ' / ' + d.unscheduled.length);
            row('Flights to Work window', d.ahead + ' min');
            row('Conformance window', '-' + d.early + ' / +' + d.late + ' min');
            const c = d.conformance;
            row('Departed, last ' + d.back + ' min', d.departed.length + ' (in ' + c.in + ', early ' + c.early + ', late ' + c.late + ')');
        }
        box.appendChild(t);
        if (d && d.departed.length) {
            box.appendChild(el('p', null, 'Departures'));
            const dt = el('table');
            const h = el('tr');
            for (const k of ['ACID', 'Dest', 'SDT', 'ATD', 'Off', '']) h.appendChild(el('td', null, k));
            dt.appendChild(h);
            for (const x of d.departed) {
                const tr = el('tr');
                const f = x.flight;
                for (const v of [f.acid, f.dest || '', hhmm(f.sdt), hhmm(f.atd),
                    x.offMin == null ? '' : (x.offMin > 0 ? '+' : '') + x.offMin,
                    x.conformance === 'none' ? 'no release time' : x.conformance.toUpperCase()])
                    tr.appendChild(el('td', null, v));
                dt.appendChild(tr);
            }
            box.appendChild(dt);
        }
        openDlg('dlg-info');
    }

    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            closeMenu(); $('ix-drop').hidden = true;
            const open = [...document.querySelectorAll('.ix-dlg')].filter(d => !d.hidden)
                .sort((a, b) => (+b.style.zIndex || 0) - (+a.style.zIndex || 0));
            if (open[0]) open[0].hidden = true;
        } else if (e.key === 'F1') {
            e.preventDefault(); openDlg('dlg-help');
        } else if (e.key === '/' && document.activeElement.tagName !== 'INPUT') {
            e.preventDefault(); $('ix-search').focus();
        }
    });

    setInterval(() => {
        $('ix-clock').textContent = new Date(now()).toISOString().slice(11, 19);
    }, 250);
    setInterval(draw, 2000);
    load();
    loadConfig();
    setInterval(load, 15000);
    setInterval(loadConfig, 60000);
})();
