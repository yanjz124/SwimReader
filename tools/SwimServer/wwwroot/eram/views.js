// ERAM R-position list views, after FAA TI 6110.100 (Jan 2017):
//   CFR (ch. 8), Conflict Alert (11.2), Hold (ch. 12), Departure List (13.3), Inbound List (13.4)
//   and Meter Reference Point (13.5).
// Each view is a movable window with the manual's chrome: a gray header with the M (View Menu)
// pick area on the left and the "-" (suppress) pick area on the right, black body, sublists headed
// by a gold tear-off bar and a centered name. Data that ERAM keeps internally and SWIM does not
// publish (EFC, hold fix, adapted inbound fixes, GIM-S speeds, ERAM's own conflict alert) is
// stood in for or left blank; each case says which below and in CLAUDE.md.
//
// Loaded after eram.js and reads its script-scope globals (flights, myFacility, mySectors, getCid,
// findFlight, holdInfo, tbfmByCallsign, ...): a classic script's top-level let/const is shared
// with later classic scripts by name, though not as window properties.
(function () {
    'use strict';

    const LS_KEY = 'eram-views';
    const saved = (() => { try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch { return {}; } })();
    function persist() {
        const out = {};
        for (const [id, v] of Object.entries(VIEWS)) out[id] = { open: !!v.open, ...v.prefs };
        try { localStorage.setItem(LS_KEY, JSON.stringify(out)); } catch { /* private mode */ }
    }

    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const lid = a => { const s = String(a || '').toUpperCase(); return s.length === 4 && s[0] === 'K' ? s.slice(1) : s; };
    const hhmm = iso => { const d = new Date(iso); return isNaN(d) ? '' : String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0'); };
    const fl3 = ft => String(Math.round(ft / 100)).padStart(3, '0');
    const firstSector = () => (typeof mySectors !== 'undefined' && mySectors.size) ? [...mySectors][0] : '';

    // Altitude as the views print it: interim, block, VFR/OTP or assigned, in hundreds of feet.
    function altOf(f) {
        if (f.blockFloor != null && f.blockCeiling != null) return `${fl3(f.blockFloor)}B${fl3(f.blockCeiling)}`;
        if (f.assignedVfr) return f.assignedAltitude != null ? `VFR/${fl3(f.assignedAltitude)}` : 'VFR';
        const a = f.interimAltitude ?? f.assignedAltitude;
        return a != null ? fl3(a) : '';
    }
    function altCell(text, nonRvsm, dup) {
        const dot = dup ? '<span class="ev-dup" title="Two or more flights in this sublist at the same altitude"></span>' : '';
        return `${dot}<span class="${nonRvsm ? 'ev-nonrvsm' : ''}">${esc(text)}</span>`;
    }
    // Aircraft control designator (12.1): appended in parentheses when this sector is not in control.
    function ctlDesignator(fac, sec) {
        if (!fac || typeof myFacility === 'undefined' || !myFacility) return '';
        if (fac === myFacility && mySectors.has(sec || '')) return '';
        if (fac === myFacility) return sec ? `(${sec})` : '';
        const code = typeof getHandoffCode === 'function' ? getHandoffCode(fac) : '';
        return `(${code ? code + (sec || '') : fac})`;
    }

    // ── Window chrome ──────────────────────────────────────────────────────
    function makeWindow(v) {
        const el = document.createElement('div');
        el.id = 'ev-' + v.id;
        el.className = 'ev-view';
        el.style.display = 'none';
        el.innerHTML = `<div class="ev-head"><span class="ev-m" title="View Menu">M</span>` +
            `<span class="ev-title"></span><span class="ev-extra"></span><span class="ev-min" title="Suppress">-</span></div>` +
            `<div class="ev-body"></div><div class="ev-menu" style="display:none"></div>`;
        const host = document.getElementById('map-container') || document.body;
        host.appendChild(el);
        el.style.left = v.defaultPos[0] + 'px';
        el.style.top = v.defaultPos[1] + 'px';
        const head = el.querySelector('.ev-head');
        el.querySelector('.ev-title').textContent = v.title;
        if (typeof setupBoxDrag === 'function') setupBoxDrag(el, head.querySelector('.ev-title'));
        head.querySelector('.ev-m').addEventListener('mousedown', e => {
            e.stopPropagation();
            if (e.button !== 0 && e.button !== 1) return;
            const m = el.querySelector('.ev-menu');
            if (m.style.display === 'none') { m.innerHTML = ''; v.menu(m); m.style.display = 'block'; } else m.style.display = 'none';
        });
        head.querySelector('.ev-min').addEventListener('mousedown', e => {
            e.stopPropagation();
            if (e.button !== 0 && e.button !== 1) return;
            if (v.canSuppress && !v.canSuppress()) { flashRefuse(el); return; }
            setOpen(v.id, false);
        });
        // Everything inside a view is a pick area: never let a click fall through to the scope.
        for (const t of ['mousedown', 'click', 'contextmenu', 'wheel', 'dblclick']) el.addEventListener(t, e => e.stopPropagation());
        el.addEventListener('contextmenu', e => e.preventDefault());
        v.el = el;
    }
    function flashRefuse(el) { el.classList.add('ev-refuse'); setTimeout(() => el.classList.remove('ev-refuse'), 400); }

    // A menu item: label, optional "on" state, handler. Returns the element.
    function menuItem(m, label, on, fn, cls) {
        const d = document.createElement('div');
        d.className = 'ev-mi' + (on ? ' ev-mi-on' : '') + (cls ? ' ' + cls : '');
        d.textContent = label;
        if (fn) d.addEventListener('mousedown', e => { e.stopPropagation(); fn(e); });
        else d.classList.add('ev-mi-off');
        m.appendChild(d);
        return d;
    }
    function reopenMenu(v) { const m = v.el.querySelector('.ev-menu'); if (m.style.display !== 'none') { m.innerHTML = ''; v.menu(m); } }

    // Sublists: gold tear-off bar + centered name; a left/middle click on the heading suppresses it
    // (13.3/13.4). Suppressed names are listed in the View Menu to redisplay.
    function sublistHtml(v, name, rowsHtml, titleCls) {
        return `<div class="ev-sub"><div class="ev-subhead" data-sub="${esc(name)}"><span class="ev-bar"></span>` +
            `<span class="ev-subname ${titleCls || ''}">${esc(name)}</span></div>${rowsHtml}</div>`;
    }
    function wireSublists(v) {
        for (const h of v.el.querySelectorAll('.ev-subhead[data-sub]')) {
            h.addEventListener('mousedown', e => {
                if (e.button !== 0 && e.button !== 1) return;
                e.stopPropagation();
                v.prefs.hidden = [...new Set([...(v.prefs.hidden || []), h.dataset.sub])];
                persist(); render(v);
            });
        }
    }
    function hiddenMenu(v, m) {
        const hidden = v.prefs.hidden || [];
        if (!hidden.length) return;
        for (const n of [...hidden].sort()) menuItem(m, n, false, () => {
            v.prefs.hidden = hidden.filter(x => x !== n); persist(); render(v); reopenMenu(v);
        }, 'ev-mi-sup');
    }
    function sortMenu(v, m, extra) {
        menuItem(m, 'FIX NAME', v.prefs.sort !== 'time', () => { v.prefs.sort = 'name'; persist(); render(v); reopenMenu(v); });
        if (extra) extra();
    }

    // ── Views ──────────────────────────────────────────────────────────────
    const VIEWS = {};
    function define(v) {
        v.prefs = Object.assign({}, v.defaults || {}, saved[v.id] || {});
        delete v.prefs.open;
        v.open = false;
        v.data = null;
        VIEWS[v.id] = v;
    }

    // HOLD LIST (ch. 12). Entries are the flights the server's radar hold detection (ArrivalWatch)
    // sees holding now. A radar-derived hold has no hold fix, so each sublist names the destination
    // the flight holds for instead of a fix or P/P. EFC is controller entered and not on SWIM: blank.
    define({
        id: 'hold', title: 'HOLD', label: 'HOLD\nLIST', defaultPos: [60, 120], defaults: { lbl: true },
        render() {
            const groups = new Map();
            for (const h of holdingNow.values()) {
                const f = typeof findFlight === 'function' ? findFlight(h.cs) : null;
                if (myFacility && f && f.controllingFacility && f.controllingFacility !== myFacility) continue;
                const apt = lid(h.apt);
                if (!groups.has(apt)) groups.set(apt, []);
                groups.get(apt).push({ h, f });
            }
            const hidden = new Set(this.prefs.hidden || []);
            const names = [...groups.keys()].filter(n => !hidden.has(n)).sort();
            let out = this.prefs.lbl ? '<div class="ev-row ev-lbl"><span class="ev-aid">AID</span><span class="ev-alt">ALT</span><span class="ev-efc">EFC</span></div>' : '';
            for (const n of names) {
                const rows = groups.get(n).map(x => ({ ...x, alt: x.f ? altOf(x.f) : (x.h.alt != null ? fl3(x.h.alt) : '') }))
                    .sort((a, b) => (a.alt || '').localeCompare(b.alt || ''));
                const count = new Map(); for (const r of rows) if (r.alt) count.set(r.alt, (count.get(r.alt) || 0) + 1);
                const html = rows.map(r => {
                    const des = r.f ? ctlDesignator(r.f.controllingFacility, r.f.controllingSector) : '';
                    const tip = `${r.h.cs} holding ${r.h.min} min, ${r.h.nm ?? '?'} nm ${r.h.dir || ''} of ${n}`;
                    return `<div class="ev-row" title="${esc(tip)}"><span class="ev-aid">${esc(r.h.cs)}${esc(des)}</span>` +
                        `<span class="ev-alt">${altCell(r.alt, r.f && typeof nonRvsmEligible === 'function' && nonRvsmEligible(r.f), count.get(r.alt) > 1)}</span>` +
                        `<span class="ev-efc"></span></div>`;
                }).join('');
                out += sublistHtml(this, n, html);
            }
            if (!names.length) out += '<div class="ev-empty">NO HOLDS</div>';
            return out;
        },
        menu(m) {
            menuItem(m, 'LBL', this.prefs.lbl, () => { this.prefs.lbl = !this.prefs.lbl; persist(); render(this); reopenMenu(this); });
            menuItem(m, 'RVR', false, null);
            menuItem(m, 'ALA', false, null);
            hiddenMenu(this, m);
        },
        poll: null,   // holdingNow is kept current by eram.js
    });

    // DEPT LIST (13.3): proposed departures from this center's airports, sublists by airport,
    // AID and filed altitude with the non-RVSM box. Same source and rule as the EDST Departure List.
    define({
        id: 'dept', title: 'DEPT', label: 'DEPT\nLIST', defaultPos: [60, 300], defaults: {},
        async poll() {
            if (!myFacility) { this.data = { error: 'NO FACILITY' }; return; }
            const r = await fetch(`/api/edst/dep?fac=${encodeURIComponent(myFacility)}`);
            this.data = r.ok ? await r.json() : { error: 'NO DATA' };
        },
        render() {
            if (!this.data) return '<div class="ev-empty">...</div>';
            if (this.data.error) return `<div class="ev-empty">${esc(this.data.error)}</div>`;
            const groups = new Map();
            for (const f of this.data.flights || []) {
                const a = lid(f.orig); if (!groups.has(a)) groups.set(a, []); groups.get(a).push(f);
            }
            const hidden = new Set(this.prefs.hidden || []);
            const names = [...groups.keys()].filter(n => !hidden.has(n)).sort();
            let out = '';
            for (const n of names) {
                out += sublistHtml(this, n, groups.get(n).map(f =>
                    `<div class="ev-row" title="${esc(`${f.acid} ${f.orig}-${f.dest} P${hhmm(f.pTime)}`)}"><span class="ev-aid">${esc(f.acid)}</span>` +
                    `<span class="ev-alt">${altCell(f.alt, f.nonRvsm)}</span></div>`).join(''));
            }
            return out || '<div class="ev-empty">NO DEPARTURES</div>';
        },
        menu(m) { menuItem(m, 'SORT', false, null, 'ev-mi-head'); sortMenu(this, m); hiddenMenu(this, m); },
    });

    // INBND LIST (13.4): flights TFMS predicts will enter this position's sectors, with the boundary
    // crossing time. ERAM's sublists are adapted inbound fixes, which SWIM does not carry; these are
    // grouped by the facility now controlling the flight (where it is coming from).
    define({
        id: 'inbnd', title: 'INBND', label: 'INBND\nLIST', defaultPos: [260, 300], defaults: { sort: 'name' },
        async poll() {
            const sec = firstSector();
            if (!myFacility || !sec) { this.data = { error: 'NO SECTOR' }; return; }
            const r = await fetch(`/api/edst/acl?fac=${encodeURIComponent(myFacility)}&sec=${encodeURIComponent(sec)}&ahead=60`);
            this.data = r.ok ? await r.json() : { error: 'NO DATA' };
        },
        render() {
            if (!this.data) return '<div class="ev-empty">...</div>';
            if (this.data.error) return `<div class="ev-empty">${esc(this.data.error)}</div>`;
            const rows = (this.data.flights || []).filter(f => f.reason === 'predicted' && f.boundary)
                .sort((a, b) => new Date(a.boundary) - new Date(b.boundary));
            const row = f => `<div class="ev-row"><span class="ev-aid">${esc(f.acid)}</span>` +
                `<span class="ev-alt">${altCell(f.alt, f.nonRvsm)}</span><span class="ev-time">${hhmm(f.boundary)}</span></div>`;
            if (this.prefs.sort === 'time') return rows.map(row).join('') || '<div class="ev-empty">NO INBOUNDS</div>';
            const groups = new Map();
            for (const f of rows) { const k = (f.ctl || '----').split('/')[0]; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
            const hidden = new Set(this.prefs.hidden || []);
            const names = [...groups.keys()].filter(n => !hidden.has(n)).sort();
            return names.map(n => sublistHtml(this, n, groups.get(n).map(row).join(''))).join('') || '<div class="ev-empty">NO INBOUNDS</div>';
        },
        menu(m) {
            menuItem(m, 'SORT', false, null, 'ev-mi-head');
            menuItem(m, 'BOUNDARY TIME', this.prefs.sort === 'time', () => { this.prefs.sort = 'time'; persist(); render(this); reopenMenu(this); });
            sortMenu(this, m);
            hiddenMenu(this, m);
        },
    });

    // MRP LIST (13.5): this center's TBFM schedules, a sublist per airport and scheduled meter point,
    // AID, STA and DCT (STA - ETA) in tens of seconds (SEC) or whole minutes (MIN). GIM-S speed
    // advisories are not in TBFM MIS, so the SPEED column is unavailable. "OLD -" prefixes the title
    // when TBFM data has not been refreshed for a minute, as ERAM does when IFPA is down.
    let lastTbfmOk = 0, lastTbfmSize = -1;
    define({
        id: 'mrp', title: 'MRP', label: 'MRP\nLIST', defaultPos: [460, 120], defaults: { fmt: {} },
        title2() { return (Date.now() - lastTbfmOk > 60000 ? 'OLD - ' : '') + 'MRP'; },
        render() {
            if (!myFacility) return '<div class="ev-empty">NO FACILITY</div>';
            const groups = new Map();
            const sup = new Set(this.prefs.sup || []);
            for (const list of tbfmByCallsign.values()) {
                let best = null;
                for (const t of list) if (t.ctr === myFacility && (!best || (t.ageSec ?? 1e9) < (best.ageSec ?? 1e9))) best = t;
                if (!best || !best.staPoint || sup.has(best.aid)) continue;
                const key = `${lid(best.apt)} ${best.point || best.mfx || ''}`.trim();
                if (!groups.has(key)) groups.set(key, { apt: lid(best.apt), point: best.point || best.mfx || '', rows: [] });
                groups.get(key).rows.push(best);
            }
            const hidden = new Set(this.prefs.hidden || []);
            const keys = [...groups.keys()].filter(k => !hidden.has(k)).sort();
            let out = '';
            for (const k of keys) {
                const g = groups.get(k);
                const min = this.prefs.fmt[k] === 'MIN';
                const rows = g.rows.sort((a, b) => new Date(a.staPoint) - new Date(b.staPoint)).map(t => {
                    let dct = '';
                    if (t.etaPoint) {
                        const s = (new Date(t.staPoint) - new Date(t.etaPoint)) / 1000;
                        if (min) dct = String(Math.round(s / 60));
                        else { const r = Math.round(Math.abs(s) / 10) * 10; dct = (s < 0 ? '-' : '') + Math.floor(r / 60) + ':' + String(r % 60).padStart(2, '0'); }
                    }
                    return `<div class="ev-row" data-aid="${esc(t.aid)}"><span class="ev-aid">${esc(t.aid)}</span>` +
                        `<span class="ev-time">${hhmm(t.staPoint)}</span><span class="ev-dct">${esc(dct)}</span></div>`;
                }).join('');
                out += `<div class="ev-sub"><div class="ev-subhead ev-subhead-plain" data-sub="${esc(k)}"><span class="ev-subname">${esc(g.apt)}</span></div>` +
                    `<div class="ev-subhead" data-sub="${esc(k)}"><span class="ev-bar"></span><span class="ev-subname ev-mrp-fix">${esc(g.point)}</span></div>${rows}</div>`;
            }
            return out || '<div class="ev-empty">NO METERED FLIGHTS</div>';
        },
        after() {
            // Middle-click an AID to suppress the entry (13.5); suppressed entries are listed in the menu.
            for (const r of this.el.querySelectorAll('.ev-row[data-aid]')) r.addEventListener('mousedown', e => {
                if (e.button !== 1) return;
                e.preventDefault(); e.stopPropagation();
                this.prefs.sup = [...new Set([...(this.prefs.sup || []), r.dataset.aid])]; persist(); render(this);
            });
        },
        menu(m) {
            menuItem(m, 'RESEQ', false, null);
            menuItem(m, 'SPEED', false, null);
            for (const k of [...new Set([...this.el.querySelectorAll('.ev-subhead[data-sub]')].map(h => h.dataset.sub))]) {
                const cur = this.prefs.fmt[k] === 'MIN' ? 'MIN' : 'SEC';
                menuItem(m, `${k} ${cur}`, false, () => { this.prefs.fmt[k] = cur === 'SEC' ? 'MIN' : 'SEC'; persist(); render(this); reopenMenu(this); });
            }
            for (const a of this.prefs.sup || []) menuItem(m, a, false, () => {
                this.prefs.sup = (this.prefs.sup || []).filter(x => x !== a); persist(); render(this); reopenMenu(this);
            }, 'ev-mi-sup');
            hiddenMenu(this, m);
        },
        poll() {
            if (tbfmByCallsign.size !== lastTbfmSize || tbfmByCallsign.size) lastTbfmOk = Date.now();
            lastTbfmSize = tbfmByCallsign.size;
        },
    });

    // CONFLCT ALERT (11.2): conflicting pairs with the other aircraft's control designator, from the
    // scope's own conflict alert pass (stcaPairs in eram.js, rules in eram/stca.js). Listed when
    // either aircraft is controlled by one of the selected sectors, or by the facility when no
    // sector is selected. Middle-click an entry to suppress it (X): it stays listed and its data
    // blocks stop blinking. The view opens by itself when an unsuppressed pair appears and can be
    // suppressed only when it is empty.
    function mine(f) {
        if (!f || (f.controllingFacility || '') !== myFacility) return false;
        return !mySectors.size || mySectors.has(f.controllingSector || '');
    }
    define({
        id: 'ca', title: 'CONFLICT ALERT', label: 'CONFLCT\nALERT', defaultPos: [460, 300], defaults: {},
        known: new Set(),
        poll() {
            if (!myFacility) { this.pairs = []; return; }
            this.pairs = [...stcaPairs.values()]
                .filter(p => mine(flights.get(p.ga)) || mine(flights.get(p.gb)))
                .sort((p, q) => p.startSec - q.startSec);
            let fresh = false;
            for (const p of this.pairs) if (!this.known.has(p.key) && !stcaSuppressed.has(p.key)) fresh = true;
            this.known = new Set(this.pairs.map(p => p.key));
            if (fresh && !this.open) setOpen('ca', true);
        },
        canSuppress() { return !(this.pairs || []).some(p => !stcaSuppressed.has(p.key)); },
        render() {
            const des = g => { const f = flights.get(g); return f ? ctlDesignator(f.controllingFacility, f.controllingSector) : ''; };
            return (this.pairs || []).map(p => `<div class="ev-row ev-ca" data-key="${esc(p.key)}"><span class="ev-x">${stcaSuppressed.has(p.key) ? 'X' : ''}</span>` +
                `<span class="ev-aid">${esc(p.a)}${esc(des(p.ga))}</span><span class="ev-aid">${esc(p.b)}${esc(des(p.gb))}</span></div>`).join('');
        },
        after() {
            for (const r of this.el.querySelectorAll('.ev-ca')) r.addEventListener('mousedown', e => {
                if (e.button !== 1) return;
                e.preventDefault(); e.stopPropagation();
                const k = r.dataset.key;
                if (stcaSuppressed.has(k)) stcaSuppressed.delete(k); else stcaSuppressed.add(k);
                stcaPass();
                render(this);
            });
        },
        menu(m) { menuItem(m, 'BORDER', false, null); },
    });

    // CFR (ch. 8): up to ten continuously updated flight plan readouts. QF sends readouts here while
    // the view is open (QF R <flid> still goes to the RA View). FIX and TIM are ERAM's coordination
    // fix and time, which SWIM does not publish: FIX shows the departure airport while the flight is
    // proposed, TIM stays blank. ACID and CID show green for 10 s after a readout is requested.
    const CFR_FIELDS = ['TYP', 'BCN', 'SPD', 'FIX', 'TIM', 'ALT', 'RTE', 'CID', 'LBL'];
    define({
        id: 'cfr', title: 'CFR', label: 'CFR', defaultPos: [60, 520],
        defaults: { entries: 10, rte: 60, show: Object.fromEntries(CFR_FIELDS.map(k => [k, true])), list: [] },
        render() {
            const s = this.prefs.show;
            const on = k => s[k] !== false;
            let out = on('LBL') ? '<div class="ev-row ev-lbl ev-cfr"><span class="c-flid">FLID</span>' +
                (on('TYP') ? '<span class="c-typ">TYP</span>' : '') + (on('BCN') ? '<span class="c-bcn">BCN</span>' : '') +
                (on('SPD') ? '<span class="c-spd">SPD</span>' : '') + (on('FIX') ? '<span class="c-fix">FIX</span>' : '') +
                (on('TIM') ? '<span class="c-tim">TIM</span>' : '') + (on('ALT') ? '<span class="c-alt">ALT</span>' : '') +
                (on('RTE') ? '<span class="c-rte">RTE/RMK</span>' : '') + '</div>' : '';
            const now = Date.now();
            for (const e of this.prefs.list) {
                const f = flights.get(e.gufi) || (typeof findFlight === 'function' ? findFlight(e.cs) : null);
                if (!f) { out += `<div class="ev-row ev-cfr"><span class="c-flid">${esc(e.cs)}</span><span class="c-rte">NO FLIGHT PLAN</span></div>`; continue; }
                const green = now - e.at < 10000 ? ' ev-green' : '';
                const cid = on('CID') && typeof getCid === 'function' && getCid(f) ? String(getCid(f)).padStart(3, '0') + ' ' : '';
                const nonAdsb = typeof nonAdsbShow !== 'undefined' && nonAdsbShow && f.adsb === false ? '<span class="ev-nonadsb">A</span>' : '';
                // SFDPS's nasRouteText already carries origin and destination ("KORD./.ORD..FQM3.KEWR/0600"),
                // which is how the center photo's CFR prints it; only a fix-list fallback gets them added.
                const r = f.route || '';
                let rte = r && (!f.origin || r.startsWith(f.origin)) ? r : [f.origin, r, f.destination].filter(Boolean).join(' ');
                const long = !e.xr && rte.length > this.prefs.rte;
                if (long) rte = rte.slice(0, this.prefs.rte);
                const departed = !!(f.actualDepartureTime || f.latitude != null);
                out += `<div class="ev-row ev-cfr" data-gufi="${esc(f.gufi)}"><span class="c-flid">${nonAdsb}<span class="ev-cfr-id${green}">${esc(cid)}${esc(f.callsign || e.cs)}</span></span>` +
                    (on('TYP') ? `<span class="c-typ">${esc((f.aircraftType || '') + (f.equipmentQualifier ? '/' + f.equipmentQualifier : ''))}</span>` : '') +
                    (on('BCN') ? `<span class="c-bcn">${esc(f.assignedSquawk || f.squawk || '')}</span>` : '') +
                    (on('SPD') ? `<span class="c-spd">${f.groundSpeed != null ? Math.round(f.groundSpeed) : ''}</span>` : '') +
                    (on('FIX') ? `<span class="c-fix">${departed ? '' : esc(lid(f.origin))}</span>` : '') +
                    (on('TIM') ? '<span class="c-tim"></span>' : '') +
                    (on('ALT') ? `<span class="c-alt">${esc(altOf(f))}</span>` : '') +
                    (on('RTE') ? `<span class="c-rte">${esc(rte)}${long ? ' <span class="ev-box ev-cfr-more">*</span>' : ''}${f.remarks ? ' <span class="ev-box ev-cfr-rmk">R</span>' : ''}</span>` : '') +
                    '</div>';
                // Boxed * and boxed R expand the route and show the remarks (8.1, p. 8-3).
                if (on('RTE') && e.rm && f.remarks) out += `<div class="ev-row ev-cfr ev-cfr-rmkline"><span class="c-flid"></span><span class="c-rte">${esc(f.remarks)}</span></div>`;
            }
            return out;
        },
        after() {
            this.el.querySelector('.ev-cfr-del')?.remove();
            const entry = g => this.prefs.list.find(x => x.gufi === g);
            const lb = e => e.button === 0 || e.button === 1;
            for (const r of this.el.querySelectorAll('.ev-cfr[data-gufi]')) {
                // Middle-click the CID or ACID: a DELETE pop-up over it; clicking that deletes (Figure 8-4).
                r.querySelector('.ev-cfr-id')?.addEventListener('mousedown', e => {
                    if (e.button !== 1) return;
                    e.preventDefault(); e.stopPropagation();
                    this.el.querySelector('.ev-cfr-del')?.remove();
                    const d = document.createElement('div');
                    d.className = 'ev-cfr-del';
                    d.textContent = 'DELETE ' + (entry(r.dataset.gufi)?.cs || '');
                    d.style.left = (e.clientX - this.el.getBoundingClientRect().left) + 'px';
                    d.style.top = (r.getBoundingClientRect().top - this.el.getBoundingClientRect().top) + 'px';
                    d.addEventListener('mousedown', ev => {
                        ev.stopPropagation();
                        if (!lb(ev)) return;
                        this.prefs.list = this.prefs.list.filter(x => x.gufi !== r.dataset.gufi); persist(); render(this);
                    });
                    this.el.appendChild(d);
                    setTimeout(() => document.addEventListener('mousedown', () => d.remove(), { once: true }), 0);
                });
                r.querySelector('.ev-cfr-more')?.addEventListener('mousedown', e => {
                    if (!lb(e)) return; e.stopPropagation();
                    const x = entry(r.dataset.gufi); if (x) { x.xr = true; persist(); render(this); }
                });
                r.querySelector('.ev-cfr-rmk')?.addEventListener('mousedown', e => {
                    if (!lb(e)) return; e.stopPropagation();
                    const x = entry(r.dataset.gufi); if (x) { x.rm = !x.rm; persist(); render(this); }
                });
            }
            // Title bar: DEL ALL, and SHOW FIELDS, grayed when nothing is suppressed or the view is empty (p. 8-3).
            const x = this.el.querySelector('.ev-extra');
            if (!x.dataset.wired) {
                x.dataset.wired = '1';
                x.innerHTML = '<span class="ev-hbtn">DEL ALL</span><span class="ev-hbtn ev-cfr-show">SHOW FIELDS</span>';
                x.firstChild.addEventListener('mousedown', e => { e.stopPropagation(); if (lb(e)) { this.prefs.list = []; persist(); render(this); } });
                x.lastChild.addEventListener('mousedown', e => {
                    e.stopPropagation();
                    if (!lb(e) || x.lastChild.classList.contains('ev-hbtn-off')) return;
                    for (const k of CFR_FIELDS) this.prefs.show[k] = true;
                    persist(); render(this); reopenMenu(this);
                });
            }
            const allShown = CFR_FIELDS.every(k => this.prefs.show[k] !== false);
            x.lastChild.classList.toggle('ev-hbtn-off', allShown || !this.prefs.list.length);
        },
        menu(m) {
            const p = this.prefs;
            menuItem(m, `ENTRIES ${p.entries}`, false, e => {
                p.entries = Math.max(1, Math.min(10, p.entries + (e.button === 1 ? 1 : -1)));
                p.list = p.list.slice(0, p.entries); persist(); render(this); reopenMenu(this);
            }, 'ev-mi-green');
            menuItem(m, `RTE ${p.rte}`, false, e => {
                p.rte = Math.max(30, Math.min(100, p.rte + (e.button === 1 ? 5 : -5))); persist(); render(this); reopenMenu(this);
            }, 'ev-mi-green');
            menuItem(m, 'FILTERS', false, null, 'ev-mi-head');
            for (const k of ['ALT', 'BCN', 'CID', 'FIX', 'LBL', 'RTE', 'SPD', 'TIM', 'TYP'])
                menuItem(m, k, p.show[k] !== false, () => { p.show[k] = p.show[k] === false; persist(); render(this); reopenMenu(this); });
        },
        add(f) {
            const p = this.prefs;
            p.list = [{ gufi: f.gufi, cs: f.callsign, at: Date.now() }, ...p.list.filter(x => x.gufi !== f.gufi)].slice(0, p.entries);
            persist(); render(this);
        },
    });

    // ── Open / close / refresh ─────────────────────────────────────────────
    function render(v) {
        if (!v.el || !v.open) return;
        v.el.querySelector('.ev-title').textContent = v.title2 ? v.title2() : v.title;
        const body = v.el.querySelector('.ev-body');
        body.innerHTML = v.render();
        wireSublists(v);
        if (v.after) v.after();
    }
    async function refresh(v) {
        try { if (v.poll) await v.poll(); } catch { /* keep the last answer */ }
        render(v);
    }
    function syncButtons() {
        for (const btn of document.querySelectorAll('.tb-btn')) {
            const label = btn.querySelector('.tb-label');
            if (!label) continue;
            const t = label.textContent.replace(/\s+/g, ' ').trim();
            for (const v of Object.values(VIEWS)) if (t === v.label.replace(/\n/g, ' ')) btn.classList.toggle('tb-toggle-on', v.open);
        }
    }
    function setOpen(id, open) {
        const v = VIEWS[id];
        if (!v) return;
        if (!v.el) makeWindow(v);
        v.open = open;
        v.el.style.display = open ? 'block' : 'none';
        v.el.querySelector('.ev-menu').style.display = 'none';
        if (open) { v.el.classList.add('ev-top'); for (const o of Object.values(VIEWS)) if (o !== v && o.el) o.el.classList.remove('ev-top'); refresh(v); }
        persist();
        syncButtons();
    }

    // Data polls: server-backed views every 20 s while open. Hold and MRP read eram.js's own polls.
    setInterval(() => {
        for (const v of Object.values(VIEWS)) if (v.open && v.id !== 'ca') refresh(v);
    }, 20000);
    // Local-state views redraw more often so CFR stays continuous and hold/MRP follow their polls.
    // The conflict view follows the 5 s conflict alert pass, even closed while a facility is
    // selected, since it has to be able to open itself.
    setInterval(() => {
        for (const id of ['hold', 'mrp', 'cfr']) if (VIEWS[id].open) refresh(VIEWS[id]);
        if (VIEWS.ca.open || (typeof myFacility !== 'undefined' && myFacility)) refresh(VIEWS.ca);
    }, 5000);

    window.EramViews = {
        isOpen: id => !!(VIEWS[id] && VIEWS[id].open),
        toggle: id => setOpen(id, !(VIEWS[id] && VIEWS[id].open)),
        open: id => setOpen(id, true),
        wantsTbfm: () => !!VIEWS.mrp.open,
        cfrAdd: f => { if (!VIEWS.cfr.open) setOpen('cfr', true); VIEWS.cfr.add(f); },
        _views: VIEWS,
    };

    // Restore the views that were open last session.
    setTimeout(() => { for (const [id, s] of Object.entries(saved)) if (s && s.open && VIEWS[id]) setOpen(id, true); }, 1500);
})();
