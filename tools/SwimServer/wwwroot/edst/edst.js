/* ERAM D-side (EDST) Aircraft List and Departure List.
 *
 * Follows FAA TI 6110.101, ERAM ATM: RA-Position User Manual (January 2017):
 *   ch. 2  the RA-position toolbar and view handling (cyan title bar = the view the cursor is in)
 *   ch. 3  the Aircraft List: bookkeeping box, R/Y/A alert boxes, Flight ID, point outs, hot box,
 *          Type, Alt, Code, Hdg/Spd, remarks indicator, Route; normal, special and manual posting
 *          areas; sort orders; Clean Up
 *   ch. 4  the Departure List: bookkeeping, P Time, Flight ID, EDCT, Type, Alt., Code, Route
 *
 * Data: /api/edst/acl and /api/edst/dep. Everything the controller sets here (bookkeeping, free
 * text, scratchpad heading/speed, posting areas, highlight, point out acknowledgement) is local
 * to this browser, per sector, in localStorage. Conflict probe, coordination, holds and UTMs are
 * not on SWIM, so their columns are drawn empty or left out rather than invented.
 */
(function () {
    'use strict';

    const Q = new URLSearchParams(location.search);
    const FAC = (Q.get('fac') || '').trim().toUpperCase();
    const SEC = (Q.get('sec') || '').trim().toUpperCase().replace(/^0+(?=\d)/, '');
    const APTS = (Q.get('apts') || '').toUpperCase().split(/[\s,]+/).filter(Boolean);
    const ARTCCS = ['ZAB', 'ZAN', 'ZAU', 'ZBW', 'ZDC', 'ZDV', 'ZFW', 'ZHN', 'ZHU', 'ZID', 'ZJX', 'ZKC',
        'ZLA', 'ZLC', 'ZMA', 'ZME', 'ZMP', 'ZNY', 'ZOA', 'ZOB', 'ZSE', 'ZTL'];

    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

    // ── Sign on ────────────────────────────────────────────────────────────
    if (!/^Z[A-Z]{2}$/.test(FAC) || !/^[0-9A-Z]{1,3}$/.test(SEC)) {
        const sel = $('soFac');
        let last = {};
        try { last = JSON.parse(localStorage.getItem('edst.last') || '{}'); } catch (e) { /* private window */ }
        for (const a of ARTCCS) {
            const o = document.createElement('option');
            o.value = a; o.textContent = a;
            if (a === (FAC || last.fac || 'ZDC')) o.selected = true;
            sel.appendChild(o);
        }
        $('soSec').value = SEC || last.sec || '';
        $('soApts').value = APTS.join(' ') || last.apts || '';
        $('signon').hidden = false;
        $('soSec').focus();
        $('signonForm').addEventListener('submit', (e) => {
            e.preventDefault();
            const fac = sel.value, sec = $('soSec').value.trim().toUpperCase();
            if (!sec) { $('soSec').focus(); return; }
            const apts = $('soApts').value.trim().toUpperCase();
            try { localStorage.setItem('edst.last', JSON.stringify({ fac, sec, apts })); } catch (err) { /* ignore */ }
            const q = new URLSearchParams({ fac, sec });
            if (apts) q.set('apts', apts.split(/[\s,]+/).filter(Boolean).join(','));
            location.search = q.toString();
        });
        return;
    }
    document.title = `${FAC}/${SEC.padStart(2, '0')} D-Side`;

    // ── Persistent state (per sector) ──────────────────────────────────────
    const KEY = `edst.v1.${FAC}.${SEC}`;
    const DEF = {
        acl: { sort: 'boundary', sectorFirst: false, manual: false, adds: [], po: 'A', hs: true, type: true, code: true },
        dep: { sort: 'ptime', manual: false, adds: [], type: true, code: true },
        ent: {}, dent: {},
        views: {
            acl: { x: 8, y: 8, w: 1180, h: 470, hidden: false },
            dep: { x: 8, y: 490, w: 1000, h: 300, hidden: false },
            plans: { x: 1020, y: 490, w: 560, h: 300, hidden: true },
        },
        keepAll: false, nonAdsb: true, tbBottom: false,
    };
    let S;
    try { S = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { S = null; }
    S = Object.assign(structuredClone(DEF), S || {});
    for (const k of ['acl', 'dep']) S[k] = Object.assign(structuredClone(DEF[k]), S[k] || {});
    S.views = Object.assign(structuredClone(DEF.views), S.views || {});
    let saveT = 0;
    function save() {
        clearTimeout(saveT);
        saveT = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* full or blocked */ } }, 250);
    }

    // Last server row per gufi; gone rows stay here until Clean Up, so they can still be drawn gray.
    const aclRows = new Map();
    const depRows = new Map();
    let aclLoaded = false, depLoaded = false;
    let aclMeta = null, depMeta = null;
    let selected = null;            // { list: 'acl'|'dep', gufi }
    let letters = {};
    const readouts = [];            // FP readouts in the Plans Display, newest first

    // ── Toolbar ────────────────────────────────────────────────────────────
    const tb = $('toolbar');
    function renderToolbar() {
        const aclN = [...aclRows.keys()].filter((g) => !(S.ent[g] || {}).gone).length;
        const depN = [...depRows.keys()].filter((g) => !(S.dent[g] || {}).gone).length;
        const btn = (id, label, cls, title) =>
            `<div class="tb ${cls || ''}" data-tb="${id}"${title ? ` title="${esc(title)}"` : ''}>${label}</div>`;
        tb.innerHTML =
            btn('arrow', S.tbBottom ? '&#9650;' : '&#9660;', 'arrow', 'Move the toolbar') +
            btn('acl', `ACL<span class="n">${aclN}</span>`, S.views.acl.hidden ? '' : 'shown') +
            btn('dep', `DEP<span class="n">${depN}</span>`, S.views.dep.hidden ? '' : 'shown') +
            btn('plans', 'PLANS', S.views.plans.hidden ? '' : 'shown') +
            btn('nonadsb', 'NON-ADSB', S.nonAdsb ? 'on' : '', 'Show the coral A for flights whose plan has no ADS-B out') +
            btn('keepall', 'KEEP ALL', S.keepAll ? 'on' : '') +
            btn('sector', `${esc(FAC)} ${esc(SEC.padStart(2, '0'))}`, 'static', aclMeta && aclMeta.sectors
                ? `Sectors on this list: ${aclMeta.sectors.join(' ')}` + (aclMeta.aixm ? ` (AIXM ${aclMeta.aixm.slice(11, 16)}Z)` : '')
                : '') +
            btn('signoff', 'SIGN OFF', '') +
            `<div class="tb static msg">MSG WAIT</div>` +
            `<div class="tb static clock" id="clock"></div>`;
        tick();
    }
    function tick() {
        const c = $('clock');
        if (!c) return;
        const d = new Date();
        const p = (n) => String(n).padStart(2, '0');
        c.textContent = `${p(d.getUTCHours())}${p(d.getUTCMinutes())} ${p(d.getUTCSeconds())}`;
    }
    setInterval(tick, 1000);
    tb.addEventListener('click', (e) => {
        const b = e.target.closest('[data-tb]');
        if (!b) return;
        const id = b.dataset.tb;
        if (id === 'arrow') { S.tbBottom = !S.tbBottom; applyTbPos(); }
        else if (id === 'acl' || id === 'dep' || id === 'plans') raiseOrToggle(id);
        else if (id === 'nonadsb') { S.nonAdsb = !S.nonAdsb; renderAcl(); renderDep(); }
        else if (id === 'keepall') { S.keepAll = !S.keepAll; renderAcl(); renderDep(); }
        else if (id === 'signoff') { location.search = ''; return; }
        save(); renderToolbar();
    });
    function applyTbPos() {
        tb.classList.toggle('bottom', S.tbBottom);
        document.body.classList.toggle('tb-bottom', S.tbBottom);
    }

    // ── Views ──────────────────────────────────────────────────────────────
    const desk = $('desk');
    let zTop = 10;
    const views = {};
    function makeView(id, title, cls) {
        const v = document.createElement('section');
        v.className = 'view ' + (cls || '');
        v.dataset.view = id;
        v.innerHTML = `<div class="vtitle"><span class="min" title="Minimize">&minus;</span>` +
            `<span class="tt"></span><span class="wm" title="Lower"></span><span class="max" title="Maximize"></span></div>` +
            `<div class="vmenu"></div><div class="vaf"></div><div class="vhead"></div><div class="vbody"></div>`;
        const g = S.views[id];
        Object.assign(v.style, { left: g.x + 'px', top: g.y + 'px', width: g.w + 'px', height: g.h + 'px' });
        v.hidden = !!g.hidden;
        v.style.zIndex = ++zTop;
        desk.appendChild(v);
        views[id] = v;
        v.querySelector('.tt').textContent = title;

        // Focus follows the cursor (TI 6110.101 2.3).
        v.addEventListener('mouseenter', () => { for (const o of Object.values(views)) o.classList.toggle('focus', o === v); });
        v.addEventListener('mouseleave', () => v.classList.remove('focus'));
        v.addEventListener('mousedown', () => { v.style.zIndex = ++zTop; }, true);
        v.querySelector('.min').addEventListener('click', () => { g.hidden = true; v.hidden = true; save(); renderToolbar(); });
        v.querySelector('.wm').addEventListener('click', () => lower(id));
        v.querySelector('.max').addEventListener('click', () => {
            if (g.max) { Object.assign(v.style, g.max); g.max = null; }
            else {
                g.max = { left: v.style.left, top: v.style.top, width: v.style.width, height: v.style.height };
                Object.assign(v.style, { left: '0px', top: '0px', width: desk.clientWidth + 'px', height: desk.clientHeight + 'px' });
            }
            remember(id);
        });
        // Move by the title bar.
        const bar = v.querySelector('.vtitle');
        bar.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || e.target.closest('.min,.max,.wm')) return;
            const ox = e.clientX - v.offsetLeft, oy = e.clientY - v.offsetTop;
            bar.setPointerCapture(e.pointerId);
            const mv = (m) => {
                v.style.left = Math.max(0, Math.min(desk.clientWidth - 60, m.clientX - ox)) + 'px';
                v.style.top = Math.max(0, Math.min(desk.clientHeight - 22, m.clientY - oy)) + 'px';
            };
            const up = () => { bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); remember(id); };
            bar.addEventListener('pointermove', mv);
            bar.addEventListener('pointerup', up);
        });
        new ResizeObserver(() => remember(id)).observe(v);
        return v;
    }
    let remT = {};
    function remember(id) {
        clearTimeout(remT[id]);
        remT[id] = setTimeout(() => {
            const v = views[id], g = S.views[id];
            if (!v || v.hidden) return;
            g.x = v.offsetLeft; g.y = v.offsetTop; g.w = v.offsetWidth; g.h = v.offsetHeight;
            save();
        }, 200);
    }
    function raiseOrToggle(id) {
        const v = views[id], g = S.views[id];
        if (v.hidden) { v.hidden = false; g.hidden = false; v.style.zIndex = ++zTop; }
        else if (+v.style.zIndex === zTop) lower(id);
        else v.style.zIndex = ++zTop;
    }
    function lower(id) {
        for (const o of Object.values(views)) o.style.zIndex = (+o.style.zIndex || 1) + 1;
        views[id].style.zIndex = 1;
        zTop = Math.max(...Object.values(views).map((o) => +o.style.zIndex));
    }

    // ── Menus ──────────────────────────────────────────────────────────────
    const menu = $('menu');
    function openMenu(anchor, title, items) {
        menu.innerHTML = `<div class="mt">${esc(title)}</div>` + items.map((it, i) =>
            it === '-' ? '<div class="msep"></div>'
                : `<div class="mi ${it.on ? 'on' : ''} ${it.off ? 'off' : ''}" data-i="${i}">${esc(it.label)}</div>`).join('');
        const r = anchor.getBoundingClientRect();
        menu.style.left = Math.min(r.left, innerWidth - 200) + 'px';
        menu.style.top = (r.bottom + 2) + 'px';
        menu.hidden = false;
        menu.onclick = (e) => {
            const el = e.target.closest('.mi');
            if (!el || el.classList.contains('off')) return;
            const it = items[+el.dataset.i];
            menu.hidden = true;
            it.act && it.act();
        };
    }
    document.addEventListener('mousedown', (e) => { if (!menu.hidden && !menu.contains(e.target)) menu.hidden = true; });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.hidden = true; });

    // ── Formatting helpers ─────────────────────────────────────────────────
    const SORT_NAMES = { acid: 'ACID', boundary: 'Boundary Time', dest: 'Destination', sector: 'Sector-by-Sector',
        origin: 'Origin', ptime: 'P-Time', cstat: 'Conflict Status', ctime: 'Conflict Time' };
    const hhmm = (iso) => {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d)) return '';
        return String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0');
    };
    const pad3 = (s) => (s == null || s === '') ? '   ' : String(s).padStart(3, '0');
    const ownCtl = (r) => !!r.ctl && aclMeta && aclMeta.sectors &&
        r.ctl.startsWith(FAC + '/') && aclMeta.sectors.includes(r.ctl.slice(4).replace(/^0+(?=\d)/, ''));
    const REASON_TIP = {
        owned: 'Posted: this sector controls the flight (SFDPS controlling unit)',
        handoff: 'Posted: handoff initiated to this sector',
        pointout: 'Posted: point out involving this sector',
        predicted: 'Posted: TFMS predicts entry into this sector',
        manual: 'Posted by hand from Add/Find',
        proposed: 'Proposed flight plan',
    };

    function fmtSpd(s) {
        if (!s) return '';
        const t = String(s).trim().toUpperCase();
        if (/^\d{3}$/.test(t)) return t;
        return t;
    }
    function fmtHdg(h) {
        if (!h) return '';
        const t = String(h).trim().toUpperCase();
        return /^\d{1,3}$/.test(t) ? t.padStart(3, '0') : t;
    }

    function poCount() { return S.acl.po === 'A' ? 5 : +S.acl.po; }

    // ── Sorting and posting areas ──────────────────────────────────────────
    function cmpAcl(a, b) {
        const sort = S.acl.sort;
        if (S.acl.sectorFirst) {
            const oa = ownCtl(a) ? 0 : 1, ob = ownCtl(b) ? 0 : 1;
            if (oa !== ob) return oa - ob;
        }
        const key = (r) => {
            switch (sort) {
                case 'acid': return r.acid || '';
                case 'dest': return (r.dest || '') + ' ' + (r.acid || '');
                case 'sector': {
                    const own = ownCtl(r) ? '0' : '1';
                    return own + (r.ctl || '~') + ' ' + (r.acid || '');
                }
                default: {
                    // Boundary time: flights already in the sector have crossed, so they lead.
                    const t = r.reason === 'owned' ? 0 : r.boundary ? Date.parse(r.boundary) : 9e15;
                    return String(t).padStart(16, '0') + (r.acid || '');
                }
            }
        };
        const ka = key(a), kb = key(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
    }
    function cmpDep(a, b) {
        const key = (r) => {
            switch (S.dep.sort) {
                case 'acid': return r.acid || '';
                case 'dest': return (r.dest || '') + ' ' + (r.acid || '');
                case 'origin': return (r.orig || '') + ' ' + (r.acid || '');
                default: return (r.pTime || '') + ' ' + (r.acid || '');
            }
        };
        const ka = key(a), kb = key(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
    }
    // Special area on top (in the user's order), normal area sorted with VFR below IFR, manual
    // area at the bottom in posting order (TI 6110.101 3.3.8).
    function areas(rows, ents, cmp) {
        const sp = [], nm = [], vfr = [], mn = [];
        for (const r of rows) {
            const e = ents[r.gufi] || {};
            if (e.area === 'special') sp.push(r);
            else if (e.area === 'manual') mn.push(r);
            else if (r.vfr) vfr.push(r);
            else nm.push(r);
        }
        const byOrder = (a, b) => ((ents[a.gufi] || {}).order || 0) - ((ents[b.gufi] || {}).order || 0);
        sp.sort(byOrder); mn.sort(byOrder); nm.sort(cmp); vfr.sort(cmp);
        return { sp, nm, vfr, mn };
    }

    // ── Aircraft List ──────────────────────────────────────────────────────
    const acl = makeView('acl', '');
    function aclTitle() {
        const sort = (S.acl.sectorFirst ? 'Sector/' : '') + SORT_NAMES[S.acl.sort];
        acl.querySelector('.tt').textContent =
            `Aircraft List        ${sort}        ${S.acl.manual ? 'Manual' : 'Automatic'}`;
    }
    function aclMenu() {
        const m = acl.querySelector('.vmenu');
        const sel = selected && selected.list === 'acl';
        m.innerHTML =
            `<span class="mb off" title="Amendments are not sent anywhere from here">Plan Options...</span>` +
            `<span class="mb off">Hold...</span>` +
            `<span class="mb ${sel ? '' : 'off'}" data-a="show" title="Flight plan readout">Show</span>` +
            `<span class="mb off" title="No conflict probe on SWIM">Show All</span>` +
            `<span class="mb" data-a="sort">Sort...</span>` +
            `<span class="mb off">Tools...</span>` +
            `<span class="mb" data-a="post">Posting Mode</span>` +
            `<span class="mb off">Template...</span>` +
            `<span class="mb gap" data-a="clean">Clean Up</span>`;
    }
    acl.querySelector('.vmenu').addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (!b || b.classList.contains('off')) return;
        const a = b.dataset.a;
        if (a === 'sort') {
            const set = (k) => () => { S.acl.sort = k; save(); renderAcl(); };
            openMenu(b, 'Sort Menu', [
                { label: 'Sector/Non-Sector', on: S.acl.sectorFirst, act: () => { S.acl.sectorFirst = !S.acl.sectorFirst; save(); renderAcl(); } },
                '-',
                { label: 'ACID', on: S.acl.sort === 'acid', act: set('acid') },
                { label: 'Boundary Time', on: S.acl.sort === 'boundary', act: set('boundary') },
                { label: 'Conflict Status', off: true },
                { label: 'Conflict Time', off: true },
                { label: 'Destination', on: S.acl.sort === 'dest', act: set('dest') },
                { label: 'Sector-by-Sector', on: S.acl.sort === 'sector', act: set('sector') },
            ]);
        } else if (a === 'post') {
            S.acl.manual = !S.acl.manual;
            // Back to automatic: the manual area joins the normal area, keeping its N coding.
            if (!S.acl.manual) for (const e of Object.values(S.ent)) if (e.area === 'manual') e.area = 'normal';
            save(); renderAcl();
        } else if (a === 'clean') {
            cleanUp(aclRows, S.ent); renderAcl(); renderToolbar();
        } else if (a === 'show' && selected) {
            readout(aclRows.get(selected.gufi));
        }
    });
    function aclAddFind() {
        const af = acl.querySelector('.vaf');
        af.innerHTML = `<span>Add/Find</span><input id="aclAdd" maxlength="10" spellcheck="false">` +
            `<span class="fac" id="aclFac"></span><span class="note" id="aclNote"></span>`;
        af.querySelector('input').addEventListener('keydown', (e) => {
            if (e.key !== 'Enter') return;
            addFind('acl', e.target.value);
            e.target.value = '';
        });
    }

    function aclHeader() {
        const n = poCount();
        const hsLbl = S.acl.hs ? 'Hdg/Spd' : 'H/S';
        acl.querySelector('.vhead').innerHTML =
            `<span class="c c-bk" title="Bookkeeping"><span style="color:var(--green)">&#9635;</span></span>` +
            `<span class="c c-al"><span style="color:var(--red)">R</span> <span style="color:var(--yellow)">Y</span> <span style="color:var(--orange)">A</span></span>` +
            (S.nonAdsb ? `<span class="c c-ad"></span>` : '') +
            `<span class="c c-id">Flight ID</span>` +
            `<span class="c c-po ${n ? 'w' + n : ''}" data-h="po" title="Left: fewer point outs, middle: more">P${S.acl.po}</span>` +
            `<span class="c c-mv"></span><span class="c c-hb"></span>` +
            `<span class="c c-ty ${S.acl.type ? '' : 'closed'}" data-h="type">${S.acl.type ? 'Type' : 'T'}</span>` +
            `<span class="c c-alt">Alt</span>` +
            `<span class="c c-cd ${S.acl.code ? '' : 'closed'}" data-h="code">${S.acl.code ? 'Code' : 'C'}</span>` +
            `<span class="c c-hs ${S.acl.hs ? '' : 'closed'}" data-h="hs">${hsLbl}</span>` +
            `<span class="c c-rm"></span><span class="c c-rt">Route</span>`;
    }
    acl.querySelector('.vhead').addEventListener('mousedown', (e) => {
        const h = e.target.closest('[data-h]');
        if (!h) return;
        if (e.button === 1) e.preventDefault();
        const k = h.dataset.h;
        if (k === 'po') {
            const order = ['0', '1', '2', '3', '4', '5', 'A'];
            let i = order.indexOf(S.acl.po);
            if (e.button === 0) i = Math.max(0, i - 1);
            else if (e.button === 1) i = Math.min(order.length - 1, i + 1);
            S.acl.po = order[i];
        } else if (e.button === 0) {
            S.acl[k] = !S.acl[k];
        }
        save(); renderAcl();
    });

    function poCell(r, e) {
        const n = poCount();
        const list = (r.po || []).filter((p) => !(e.poGone || {})[p]);
        if (!n || !list.length) return '';
        const shown = list.slice(-n);
        const more = list.length > shown.length;
        return `<span>${more ? '*' : 'P'} </span>` + shown.map((p) =>
            `<span class="po ${(e.poAck || {})[p] ? '' : 'new'}" data-po="${esc(p)}">${esc(p)}</span>`).join('');
    }

    function hsCell(r, e) {
        if (!S.acl.hs) {
            const hh = (r.hdg || e.sh) ? '*H' : 'H', ss = (r.spd || e.ss) ? 'S*' : 'S';
            return `<span class="hs" data-hs="1">${esc(hh + '/' + ss)}</span>`;
        }
        const part = (sys, scr, fmt, before) => {
            if (scr) {
                const star = sys ? '*' : '';
                return before ? `${star}<span class="sp">${esc(fmt(scr))}</span>` : `<span class="sp">${esc(fmt(scr))}</span>${star}`;
            }
            return esc(fmt(sys || ''));
        };
        if (!r.hdg && !e.sh && !r.spd && !e.ss) return `<span class="hs" data-hs="1">&nbsp;</span>`;
        return `<span class="hs" data-hs="1">${part(r.hdg, e.sh, fmtHdg, true)}/${part(r.spd, e.ss, fmtSpd, false)}</span>`;
    }

    function routeCell(r, e) {
        if (e.rmk && r.remarks) return `<span class="rt">&#9675;${esc(r.remarks)}</span>`;
        let route = r.route || '';
        // Leading origin and trailing destination stay: the ACL shows the whole field-10 route.
        if (!route && r.dest) route = r.dest;
        return `<span class="rt">${esc(route)}</span>`;
    }

    function aclRowHtml(r) {
        const e = S.ent[r.gufi] || {};
        const gone = !!e.gone && !e.kept && !S.keepAll;
        const kept = !!e.kept || S.keepAll;
        const bkTxt = e.freq ? '&#9635;' : e.bk === 'N' ? 'N' : e.bk === 'C' ? '&#10003;' : '';
        const sel = selected && selected.list === 'acl' && selected.gufi === r.gufi;
        const ft = (e.ft || '').trim();
        const cls = ['row', gone ? 'gray' : '', e.hl ? 'hl' : ''].join(' ');
        let html = `<div class="${cls}" data-g="${esc(r.gufi)}" title="${esc(REASON_TIP[r.reason] || '')}${r.ctl ? ' · ' + esc(r.ctl) : ''}${r.boundary ? ' · entry ' + hhmm(r.boundary) + 'Z' : ''}">` +
            `<span class="c c-bk"><span class="bk ${kept ? 'kept' : ''} ${e.freq ? 'freq' : ''}" data-k="bk">${kept && !e.freq ? 'K' : bkTxt}</span></span>` +
            `<span class="c c-al"><span class="ab"></span><span class="ab"></span><span class="ab"></span></span>` +
            (S.nonAdsb ? `<span class="c c-ad">${r.nonAdsb ? 'A' : ''}</span>` : '') +
            `<span class="c c-id"><span class="id ${sel ? 'sel' : ''}" data-k="id">${esc(pad3(r.cid))} ${esc(r.acid || '')}</span></span>` +
            `<span class="c c-po ${poCount() ? 'w' + poCount() : ''}">${poCell(r, e)}</span>` +
            `<span class="c c-mv">${e.area === 'special' ? '<span class="mv" data-k="mv" title="Left: up, middle: down">^</span>' : ''}</span>` +
            `<span class="c c-hb"><span class="hb" data-k="hb">${ft ? '*' : ''}</span></span>` +
            `<span class="c c-ty ${S.acl.type ? '' : 'closed'}" data-k="ty">${S.acl.type ? esc(r.type || '') : ''}</span>` +
            `<span class="c c-alt"><span class="alt ${r.nonRvsm ? 'nonrvsm' : ''}" title="${r.nonRvsm ? 'Not RVSM approved (no W in item 10a)' : ''}">${esc(r.alt || '')}</span></span>` +
            `<span class="c c-cd ${S.acl.code ? '' : 'closed'}">${S.acl.code ? esc(r.code || '') : ''}</span>` +
            `<span class="c c-hs ${S.acl.hs ? '' : 'closed'}">${hsCell(r, e)}</span>` +
            `<span class="c c-rm">${r.remarks ? `<span class="rmk ${e.rmkRead ? '' : 'unread'}" data-k="rmk">*</span>` : ''}</span>` +
            `<span class="c c-rt" data-k="rt">${routeCell(r, e)}</span></div>`;
        if (e.ftOpen || ft || e.hsEdit) {
            const lead = `<span class="c c-bk"></span><span class="c c-al"></span>` + (S.nonAdsb ? '<span class="c c-ad"></span>' : '') +
                `<span class="c c-id"></span><span class="c c-po ${poCount() ? 'w' + poCount() : ''}"></span><span class="c c-mv"></span><span class="c c-hb"></span>`;
            let body;
            if (e.hsEdit) body = `<span class="yellow">HDG/SPD&nbsp;</span><input data-hsin="${esc(r.gufi)}" maxlength="12" size="12" value="${esc((e.sh || '') + '/' + (e.ss || ''))}" spellcheck="false">`;
            else if (e.ftOpen) body = `<input data-ft="${esc(r.gufi)}" maxlength="70" size="72" value="${esc(ft)}" spellcheck="false">`;
            else body = `<span class="ft">${esc(ft)}</span>`;
            html += `<div class="line2">${lead}${body}</div>`;
        }
        return html;
    }

    function renderAcl() {
        aclTitle(); aclMenu(); aclHeader();
        const body = acl.querySelector('.vbody');
        if (body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
        const rows = [...aclRows.values()];
        if (!rows.length) {
            body.innerHTML = `<div class="empty">${aclLoaded ? 'No flights for this sector.' : 'Loading...'}</div>`;
        } else {
            const { sp, nm, vfr, mn } = areas(rows, S.ent, cmpAcl);
            let html = sp.map(aclRowHtml).join('');
            if (sp.length) html += '<div class="sep-special"></div>';
            html += nm.map(aclRowHtml).join('');
            if (vfr.length && nm.length) html += '<div class="sep-vfr"></div>';
            html += vfr.map(aclRowHtml).join('');
            if (S.acl.manual) html += '<div class="sep-manual"></div>' + mn.map(aclRowHtml).join('');
            else html += mn.map(aclRowHtml).join('');
            const st = body.scrollTop;
            body.innerHTML = html;
            body.scrollTop = st;
        }
        // Facilities: the other centers this list hands to or receives from.
        const facs = new Set();
        for (const r of rows) for (const u of [r.ctl, r.ho]) {
            const f = (u || '').split('/')[0];
            if (f && f !== FAC && /^Z[A-Z]{2}$/.test(f)) facs.add(letters[f] || f);
        }
        const fe = $('aclFac');
        if (fe) fe.innerHTML = facs.size ? 'Facilities: ' + [...facs].sort().map((x) => `<b>${esc(x)}</b>`).join('') : '';
        const note = $('aclNote');
        if (note && aclMeta) note.textContent = `posting ${aclMeta.ahead} min ahead · no conflict probe on SWIM`;
    }

    // ── Departure List ─────────────────────────────────────────────────────
    const dep = makeView('dep', '');
    function depTitle() {
        dep.querySelector('.tt').textContent =
            `Departure List        ${SORT_NAMES[S.dep.sort]}        ${S.dep.manual ? 'Manual' : 'Automatic'}`;
    }
    function depMenu() {
        dep.querySelector('.vmenu').innerHTML =
            `<span class="mb off">Plan Options...</span>` +
            `<span class="mb" data-a="sort">Sort...</span>` +
            `<span class="mb" data-a="post">Posting Mode</span>` +
            `<span class="mb off">Template...</span>` +
            `<span class="mb gap" data-a="clean">Clean Up</span>`;
    }
    dep.querySelector('.vmenu').addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (!b || b.classList.contains('off')) return;
        const a = b.dataset.a;
        if (a === 'sort') {
            const set = (k) => () => { S.dep.sort = k; save(); renderDep(); };
            openMenu(b, 'Sort Menu', [
                { label: 'ACID', on: S.dep.sort === 'acid', act: set('acid') },
                { label: 'Destination', on: S.dep.sort === 'dest', act: set('dest') },
                { label: 'Origin', on: S.dep.sort === 'origin', act: set('origin') },
                { label: 'P-Time', on: S.dep.sort === 'ptime', act: set('ptime') },
            ]);
        } else if (a === 'post') {
            S.dep.manual = !S.dep.manual;
            if (!S.dep.manual) for (const e of Object.values(S.dent)) if (e.area === 'manual') e.area = 'normal';
            save(); renderDep();
        } else if (a === 'clean') {
            cleanUp(depRows, S.dent); renderDep(); renderToolbar();
        }
    });
    function depAddFind() {
        const af = dep.querySelector('.vaf');
        af.innerHTML = `<span>Add/Find</span><input maxlength="10" spellcheck="false"><span class="note" id="depNote"></span>`;
        af.querySelector('input').addEventListener('keydown', (e) => {
            if (e.key !== 'Enter') return;
            addFind('dep', e.target.value);
            e.target.value = '';
        });
    }
    function depShowEdct() { return [...depRows.values()].some((r) => r.edct); }
    function depHeader() {
        dep.querySelector('.vhead').innerHTML =
            `<span class="c c-bk">&#10003;</span>` +
            (S.nonAdsb ? `<span class="c c-ad"></span>` : '') +
            `<span class="c c-pt">P Time</span>` +
            `<span class="c c-id">Flight ID</span>` +
            `<span class="c c-ed ${depShowEdct() ? '' : 'none'}">EDCT</span>` +
            `<span class="c c-hb"></span>` +
            `<span class="c c-ty ${S.dep.type ? '' : 'closed'}" data-h="type">${S.dep.type ? 'Type' : 'T'}</span>` +
            `<span class="c c-alt">Alt.</span>` +
            `<span class="c c-cd ${S.dep.code ? '' : 'closed'}" data-h="code">${S.dep.code ? 'Code' : 'C'}</span>` +
            `<span class="c c-rm"></span><span class="c c-rt">Route</span>`;
    }
    dep.querySelector('.vhead').addEventListener('mousedown', (e) => {
        const h = e.target.closest('[data-h]');
        if (!h || e.button !== 0) return;
        S.dep[h.dataset.h] = !S.dep[h.dataset.h];
        save(); renderDep();
    });
    function depRowHtml(r) {
        const e = S.dent[r.gufi] || {};
        const gone = !!e.gone && !e.kept && !S.keepAll;
        const kept = !!e.kept || S.keepAll;
        const sel = selected && selected.list === 'dep' && selected.gufi === r.gufi;
        const ft = (e.ft || '').trim();
        const bkTxt = e.bk === 'N' ? 'N' : e.bk === 'C' ? '&#10003;' : '';
        let html = `<div class="row ${gone ? 'gray' : ''} ${e.hl ? 'hl' : ''}" data-g="${esc(r.gufi)}" title="${esc(r.orig || '')} → ${esc(r.dest || '')}">` +
            `<span class="c c-bk"><span class="bk ${kept ? 'kept' : ''}" data-k="bk">${kept ? 'K' : bkTxt}</span></span>` +
            (S.nonAdsb ? `<span class="c c-ad">${r.nonAdsb ? 'A' : ''}</span>` : '') +
            `<span class="c c-pt">${esc(hhmm(r.pTime))}</span>` +
            `<span class="c c-id"><span class="id ${sel ? 'sel' : ''}" data-k="id">${esc(pad3(r.cid))} ${esc(r.acid || '')}</span></span>` +
            `<span class="c c-ed ${depShowEdct() ? '' : 'none'}">${esc(r.edct || '')}</span>` +
            `<span class="c c-hb"><span class="hb" data-k="hb">${ft ? '*' : ''}</span></span>` +
            `<span class="c c-ty ${S.dep.type ? '' : 'closed'}">${S.dep.type ? esc(r.type || '') : ''}</span>` +
            `<span class="c c-alt"><span class="alt ${r.nonRvsm ? 'nonrvsm' : ''}">${esc(r.alt || '')}</span></span>` +
            `<span class="c c-cd ${S.dep.code ? '' : 'closed'}">${S.dep.code ? esc(r.code || '') : ''}</span>` +
            `<span class="c c-rm">${r.remarks ? `<span class="rmk ${e.rmkRead ? '' : 'unread'}" data-k="rmk">*</span>` : ''}</span>` +
            `<span class="c c-rt" data-k="rt">${routeCell(r, e)}</span></div>`;
        if (e.ftOpen || ft) {
            const lead = `<span class="c c-bk"></span>` + (S.nonAdsb ? '<span class="c c-ad"></span>' : '') +
                `<span class="c c-pt"></span><span class="c c-id"></span><span class="c c-ed ${depShowEdct() ? '' : 'none'}"></span><span class="c c-hb"></span>`;
            const body = e.ftOpen ? `<input data-ft="${esc(r.gufi)}" maxlength="70" size="72" value="${esc(ft)}" spellcheck="false">`
                : `<span class="ft">${esc(ft)}</span>`;
            html += `<div class="line2">${lead}${body}</div>`;
        }
        return html;
    }
    function renderDep() {
        depTitle(); depMenu(); depHeader();
        const body = dep.querySelector('.vbody');
        if (body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
        const rows = [...depRows.values()];
        if (!rows.length) {
            body.innerHTML = `<div class="empty">${depLoaded ? 'No proposed departures in the next 30 minutes.' : 'Loading...'}</div>`;
        } else {
            const { sp, nm, vfr, mn } = areas(rows, S.dent, cmpDep);
            let html = sp.map(depRowHtml).join('');
            if (sp.length) html += '<div class="sep-special"></div>';
            html += nm.concat(vfr).map(depRowHtml).join('');
            if (S.dep.manual) html += '<div class="sep-manual"></div>';
            html += mn.map(depRowHtml).join('');
            const st = body.scrollTop;
            body.innerHTML = html;
            body.scrollTop = st;
        }
        const note = $('depNote');
        if (note) note.textContent = (APTS.length ? APTS.join(' ') + ' · ' : `${FAC} airports · `) +
            'posted 30 min before TFMS proposed time';
    }

    // ── Mouse actions on entries (both lists) ──────────────────────────────
    // Left = select, middle = enter, right = implied (TI 6110.101 1.x trackball conventions).
    function wire(view, list) {
        const ents = () => (list === 'acl' ? S.ent : S.dent);
        const rowsOf = () => (list === 'acl' ? aclRows : depRows);
        const rerender = () => (list === 'acl' ? renderAcl() : renderDep());
        const body = view.querySelector('.vbody');
        body.addEventListener('mousedown', (ev) => { if (ev.button === 1) ev.preventDefault(); });
        body.addEventListener('contextmenu', (ev) => ev.preventDefault());
        body.addEventListener('mouseup', (ev) => {
            const rowEl = ev.target.closest('.row');
            if (!rowEl) return;
            const g = rowEl.dataset.g;
            const e = ents()[g] || (ents()[g] = {});
            const r = rowsOf().get(g);
            const kEl = ev.target.closest('[data-k]');
            const k = kEl ? kEl.dataset.k : null;
            const btn = ev.button;
            const poEl = ev.target.closest('[data-po]');
            if (poEl) {
                const p = poEl.dataset.po;
                if (btn === 2) {
                    e.poAck = e.poAck || {};
                    if (!e.poAck[p]) e.poAck[p] = 1;
                    else { e.poGone = e.poGone || {}; e.poGone[p] = 1; }
                }
            } else if (k === 'bk') {
                if (btn === 0) {
                    if (e.area === 'manual') { e.area = 'normal'; e.bk = ''; }
                    else e.bk = e.bk === 'N' ? '' : e.bk === 'C' ? '' : 'C';
                } else if (btn === 1 && list === 'acl') { e.freq = !e.freq; if (e.bk === 'N') e.bk = ''; }
                else if (btn === 2) e.kept = !e.kept;
            } else if (k === 'id') {
                if (btn === 0) {
                    selected = selected && selected.gufi === g ? null : { list, gufi: g };
                    if (e.bk === 'N') e.bk = '';
                } else if (btn === 2 && e.gone && !e.kept) {
                    // Implied delete of an entry coded gray for removal (3.3.14).
                    delete ents()[g]; rowsOf().delete(g);
                    if (selected && selected.gufi === g) selected = null;
                } else if (btn === 1 && r) readout(r);
            } else if (k === 'hb') {
                if (btn === 0) e.ftOpen = !e.ftOpen;
                else if (btn === 1) {
                    e.area = e.area === 'special' ? 'normal' : 'special';
                    e.order = Date.now();
                    if (e.bk === 'N') e.bk = '';
                } else if (btn === 2) e.hl = !e.hl;
            } else if (k === 'mv') {
                moveSpecial(ents(), rowsOf(), g, btn === 1 ? 1 : -1);
            } else if (k === 'rmk') {
                if (btn === 0) { e.rmk = !e.rmk; e.rmkRead = true; }
            } else if (ev.target.closest('[data-hs]')) {
                if (btn === 0) e.hsEdit = !e.hsEdit;
                else if (btn === 2) { delete e.sh; delete e.ss; }
                else if (btn === 1) S.acl.hs = !S.acl.hs;
            } else if (k === 'rt') {
                if (btn === 1 && r) readout(r);
                else if (btn === 0) selected = { list, gufi: g };
            } else if (k === 'ty') {
                if (btn === 0) selected = { list, gufi: g };
            } else return;
            save(); rerender();
            if (e.ftOpen || e.hsEdit) {
                const inp = body.querySelector(`input[data-ft="${CSS.escape(g)}"], input[data-hsin="${CSS.escape(g)}"]`);
                if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
            }
        });
        body.addEventListener('keydown', (ev) => {
            const t = ev.target;
            if (t.tagName !== 'INPUT') return;
            if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
            const g = t.dataset.ft || t.dataset.hsin;
            const e = ents()[g] || (ents()[g] = {});
            if (ev.key === 'Enter') {
                if (t.dataset.ft) { e.ft = t.value.toUpperCase().slice(0, 70); e.ftOpen = false; }
                else {
                    const [h, s] = t.value.toUpperCase().split('/');
                    e.sh = (h || '').trim() || undefined; e.ss = (s || '').trim() || undefined;
                    e.hsEdit = false;
                }
            } else { e.ftOpen = false; e.hsEdit = false; }
            t.blur();
            save(); rerender();
        });
    }
    wire(acl, 'acl');
    wire(dep, 'dep');

    function moveSpecial(ents, rows, g, dir) {
        const sp = [...rows.keys()].filter((x) => (ents[x] || {}).area === 'special')
            .sort((a, b) => (ents[a].order || 0) - (ents[b].order || 0));
        const i = sp.indexOf(g), j = i + dir;
        if (i < 0 || j < 0 || j >= sp.length) return;
        const t = ents[sp[i]].order; ents[sp[i]].order = ents[sp[j]].order; ents[sp[j]].order = t;
        if (ents[sp[i]].order === ents[sp[j]].order) ents[sp[i]].order += dir;
    }

    function cleanUp(rows, ents) {
        for (const g of [...rows.keys()]) {
            const e = ents[g] || {};
            if (e.gone && !e.kept && !S.keepAll) { rows.delete(g); delete ents[g]; }
        }
        save();
    }

    function addFind(list, raw) {
        const v = String(raw || '').trim().toUpperCase();
        if (!v) return;
        const rows = list === 'acl' ? aclRows : depRows;
        const hit = [...rows.values()].find((r) => r.acid === v || (r.cid && r.cid.replace(/^0+/, '') === v.replace(/^0+/, '')) || r.code === v);
        if (hit) {
            selected = { list, gufi: hit.gufi };
            (list === 'acl' ? renderAcl : renderDep)();
            const el = views[list].querySelector(`.row[data-g="${CSS.escape(hit.gufi)}"]`);
            if (el) el.scrollIntoView({ block: 'nearest' });
            return;
        }
        const cfg = list === 'acl' ? S.acl : S.dep;
        if (!cfg.adds.includes(v)) cfg.adds.push(v);
        if (cfg.adds.length > 30) cfg.adds.shift();
        save();
        (list === 'acl' ? pollAcl : pollDep)();
    }

    // ── Plans Display: flight plan readouts ────────────────────────────────
    const plans = makeView('plans', 'Plans Display', 'plans');
    plans.querySelector('.vmenu').innerHTML = `<span class="mb" data-a="clear">Delete All</span>`;
    plans.querySelector('.vaf').remove();
    plans.querySelector('.vhead').remove();
    plans.querySelector('.vmenu').addEventListener('click', (e) => {
        if (e.target.closest('[data-a="clear"]')) { readouts.length = 0; renderPlans(); }
    });
    // Same shape as the scope's QF readout in the Response Area (eram.js showFlightInRA).
    function readout(r) {
        if (!r) return;
        const now = new Date();
        const z = String(now.getUTCHours()).padStart(2, '0') + String(now.getUTCMinutes()).padStart(2, '0');
        const sec = r.ctl ? (r.ctl.startsWith(FAC + '/') ? r.ctl.slice(4) : (letters[r.ctl.split('/')[0]] || r.ctl.split('/')[0]) + (r.ctl.split('/')[1] || '')) : '??';
        const spd = r.reqSpd != null ? String(r.reqSpd) : r.gs != null ? String(r.gs) : '';
        let route = r.route || '';
        if (r.dest && !route.toUpperCase().includes(String(r.dest).toUpperCase())) route += (route ? '.' : '') + r.dest;
        const lines = [
            `${pad3(r.cid)} ${r.acid || ''}(${sec}) ${r.type || ''}`,
            `${r.code || '????'} ${spd.padStart(4, ' ')} ${r.alt || '???'} ${r.orig || '????'}..`,
            route,
        ];
        if (r.remarks) lines.push(r.remarks);
        readouts.unshift({ t: z, acid: r.acid, text: lines.join('\n') });
        if (readouts.length > 20) readouts.pop();
        S.views.plans.hidden = false;
        plans.hidden = false;
        plans.style.zIndex = ++zTop;
        renderPlans(); renderToolbar(); save();
    }
    function renderPlans() {
        const b = plans.querySelector('.vbody');
        b.innerHTML = readouts.length ? readouts.map((ro, i) =>
            `<div class="ro"><div class="rh"><span>FP READOUT ${esc(ro.t)}</span><button data-del="${i}">Delete</button></div>${esc(ro.text)}</div>`).join('')
            : '<div class="empty">Middle-click a Flight ID or Route, or select an entry and press Show.</div>';
    }
    plans.querySelector('.vbody').addEventListener('click', (e) => {
        const d = e.target.closest('[data-del]');
        if (d) { readouts.splice(+d.dataset.del, 1); renderPlans(); }
    });

    // ── Polling ────────────────────────────────────────────────────────────
    function merge(rows, map, ents, loaded, manualMode) {
        const now = Date.now();
        const live = new Set();
        for (const r of rows) {
            live.add(r.gufi);
            map.set(r.gufi, r);
            let e = ents[r.gufi];
            if (!e) {
                e = ents[r.gufi] = { bk: loaded ? 'N' : '', area: loaded && manualMode ? 'manual' : 'normal', order: now };
            }
            e.gone = false;
            e.seen = now;
        }
        for (const g of [...map.keys()]) {
            if (live.has(g)) continue;
            const e = ents[g] || (ents[g] = {});
            e.gone = true;
        }
        // Forget state for flights that left the list in another session and were never seen here.
        for (const g of Object.keys(ents)) {
            if (!map.has(g) && (!ents[g].seen || now - ents[g].seen > 6 * 3600e3)) delete ents[g];
        }
    }

    let aclBusy = false, depBusy = false;
    async function pollAcl() {
        if (aclBusy) return;
        aclBusy = true;
        try {
            const q = new URLSearchParams({ fac: FAC, sec: SEC });
            if (S.acl.adds.length) q.set('add', S.acl.adds.join(','));
            const res = await fetch('/api/edst/acl?' + q, { cache: 'no-store' });
            const j = await res.json();
            if (!res.ok) throw new Error(j.error || res.status);
            aclMeta = j;
            merge(j.flights || [], aclRows, S.ent, aclLoaded, S.acl.manual);
            aclLoaded = true;
            save();
            renderAcl(); renderToolbar();
        } catch (err) {
            const n = $('aclNote');
            if (n) n.textContent = 'OLD · ' + err.message;
            acl.querySelector('.vtitle').style.background = 'var(--yellow)';
        } finally {
            aclBusy = false;
        }
        if (aclMeta) acl.querySelector('.vtitle').style.background = '';
    }
    async function pollDep() {
        if (depBusy) return;
        depBusy = true;
        try {
            const q = new URLSearchParams({ fac: FAC });
            if (APTS.length) q.set('apts', APTS.join(','));
            if (S.dep.adds.length) q.set('add', S.dep.adds.join(','));
            const res = await fetch('/api/edst/dep?' + q, { cache: 'no-store' });
            const j = await res.json();
            if (!res.ok) throw new Error(j.error || res.status);
            depMeta = j;
            merge(j.flights || [], depRows, S.dent, depLoaded, S.dep.manual);
            depLoaded = true;
            save();
            renderDep(); renderToolbar();
        } catch (err) {
            const n = $('depNote');
            if (n) n.textContent = 'OLD · ' + err.message;
        } finally {
            depBusy = false;
        }
    }

    fetch('/api/handoff-codes').then((r) => r.json()).then((j) => {
        letters = Object.assign({}, j.default || {}, j[FAC] || {});
        renderAcl();
    }).catch(() => { /* letters stay empty; facility ids are shown instead */ });

    applyTbPos();
    aclAddFind(); depAddFind();
    renderToolbar(); renderAcl(); renderDep(); renderPlans();
    pollAcl(); pollDep();
    setInterval(pollAcl, 5000);
    setInterval(pollDep, 15000);
})();
