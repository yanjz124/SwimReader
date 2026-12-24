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
 * to this browser, per sector, in localStorage; heading/speed and point out acknowledgement are
 * also shared with an ERAM scope window (station link). Coordination, holds and UTMs are not on SWIM, so
 * their columns are drawn empty or left out rather than invented.
 *
 * The red and yellow alert boxes come from our own conflict probe (ConflictProbe.cs): straight-line
 * projection along each track's velocity to its cleared altitude, 20 minutes ahead, 5 NM red and
 * 12 NM yellow. ERAM's real probe follows the cleared route and an aircraft performance model, so
 * ours is an approximation and the page says so. The APR notification (blue departure fix) and the
 * Route Menu's "Apply ATC Preferred Route" use the National Preferred Routes (PrdCheck.cs, ported
 * from vatflow by Matt, github.com/djbrombizzle/vatflow) in place of facility-adapted APRs.
 * ch. 5  the Graphic Plan Display: data blocks, Show / Show All, the 20 minute Future Time Bar.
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
    // Old (TI 6110.101 figures) or New (vEDST, edst-new.css) look, one choice for the station.
    // New by default: the owner calls vEDST the current EDST (2026-12-22).
    const LOOK_KEY = 'edst.look';
    const getLook = () => { try { return localStorage.getItem(LOOK_KEY) === 'old' ? 'old' : 'new'; } catch (e) { return 'new'; } };
    const NEW = getLook() === 'new';
    const setLook = (v) => { try { localStorage.setItem(LOOK_KEY, v); } catch (e) { /* private window */ } };
    document.documentElement.classList.toggle('vedst', getLook() === 'new');
    // Canvas text (GPD, Wind Grid) in the ERAM face, as vEDST draws its GPD.
    const cvFont = () => getComputedStyle(document.documentElement).getPropertyValue('--tbfont').trim() || 'monospace';
    const esc = SwimUtil.esc;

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
        $('soLook').value = getLook();
        $('soLook').addEventListener('change', () => { setLook($('soLook').value); document.documentElement.classList.toggle('vedst', $('soLook').value === 'new'); });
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
        // Station link: an R-side open in another window answers with its position, and this
        // window signs on to it (ours; shared/eram-link.js).
        if (window.EramLink) {
            EramLink.on('position', (m) => {
                // After SIGN OFF the open scope only fills in the form; following it would sign
                // this window straight back on.
                if (Q.has('signoff')) { sel.value = m.fac; $('soSec').value = m.sec; return; }
                const q = new URLSearchParams({ fac: m.fac, sec: m.sec });
                if ($('soApts').value.trim()) q.set('apts', $('soApts').value.trim().toUpperCase().split(/[\s,]+/).filter(Boolean).join(','));
                location.search = q.toString();
            });
            EramLink.hello();
        }
        return;
    }
    document.title = `${FAC}/${SEC.padStart(2, '0')} D-Side`;

    // ── Persistent state (per sector) ──────────────────────────────────────
    const KEY = `edst.v1.${FAC}.${SEC}`;
    const DEF = {
        acl: { sort: 'boundary', sectorFirst: false, manual: false, adds: [], po: 'A', hOpen: true, sOpen: true, type: true, code: true, iafdof: false, nrvsm: true },
        dep: { sort: 'ptime', manual: false, adds: [], type: true, code: true },
        ent: {}, dent: {},
        views: {
            acl: { x: 8, y: 8, w: 1180, h: 470, hidden: false },
            dep: { x: 8, y: 490, w: 1000, h: 300, hidden: false },
            plans: { x: 1020, y: 490, w: 560, h: 300, hidden: true },
            gpd: { x: 260, y: 40, w: 820, h: 620, hidden: true },
            route: { x: 320, y: 120, w: 680, h: 460, hidden: true },
            tfmqv: { x: 340, y: 140, w: 0, h: 0, hidden: true },
            tfmrr: { x: 360, y: 120, w: 0, h: 0, hidden: true },
            pm: { x: 380, y: 90, w: 520, h: 440, hidden: true },
            wx: { x: 1200, y: 8, w: 0, h: 0, hidden: true },
            as: { x: 1200, y: 260, w: 0, h: 0, hidden: true },
            sig: { x: 120, y: 60, w: 0, h: 0, hidden: true },
            not: { x: 140, y: 80, w: 0, h: 0, hidden: true },
            gi: { x: 160, y: 100, w: 0, h: 0, hidden: true },
            saa: { x: 220, y: 80, w: 0, h: 0, hidden: true },
            wind: { x: 300, y: 60, w: 760, h: 600, hidden: true },
            mca: { x: 8, y: 800, w: 0, h: 0, hidden: false },
            tmpl: { x: 300, y: 110, w: 0, h: 0, hidden: true },
            eqp: { x: 340, y: 150, w: 0, h: 0, hidden: true },
            gfx: { x: 260, y: 120, w: 0, h: 0, hidden: true },
            ra: { x: 1020, y: 800, w: 0, h: 0, hidden: false },
        },
        gpd: { range: 100, lat: null, lon: null, suppress: false, saved: null,
            // Map Options (5.2.5): Map Features layers and AC Display settings.
            feat: { sector: true, centers: true, saa: false, saaLbl: false, awy: false, apt: false, aptLbl: false,
                nav: false, navLbl: false, wpt: false, wptLbl: false, scale: true },
            ac: { altLo: null, altHi: null, offset: false, preview: 0 } },
        keepAll: false, nonAdsb: true, tbBottom: false, tbMore: false,
        wx: { ids: [], lines: 10, font: 2, bright: 80 },
        as: { slots: [], lines: 5, col: 2, font: 1, bright: 76 },
        sig: { lines: 21, font: 2, bright: 80, viewSupp: true, ack: {}, supp: {}, open: {} },
        // NOTAMS View (ch. 8, Fig 8-3 nominal LINES 21, FONT 2, BRIGHT 80).
        not: { lines: 21, font: 2, bright: 80, viewSupp: true, filter: 'all', sort: 'id', ack: {}, supp: {}, open: {} },
        // GI Messages View (ch. 9): LINES 3-21, FONT 1-3, BRIGHT 0-100 (Fig 9-3 nominal 10/2/80).
        gi: { lines: 10, font: 2, bright: 80, ack: {}, del: {} },
        saa: { adj: false, comp: false },
        wind: { alt: 290, range: 400, lat: null, lon: null, temp: false, altMenu: false },
        // MCA and RA View Menus (TI 6110.101 Figs 1-16, 1-18).
        mcaV: { paLines: 2, width: 50, font: 2, bright: 80 },
        raV: { width: 50, font: 2, bright: 76 },
        // Optional links to the ERAM scope window (ours; Options Menu).
        link: { trial: true, fixPick: true, pick: true },
    };
    // The window layout and display settings are one set for the station, not per sector: a new
    // sector, or a sector the ERAM window moves this one to, opens the way the last one was left.
    // The lists' entries (bookkeeping, posting, sort) stay per sector. Ours (101 has no rule).
    const LAYOUT_KEY = 'edst.layout.v1';
    const LAYOUT = ['views', 'tbBottom', 'tbMore', 'nonAdsb', 'wx', 'as', 'sig', 'not', 'gi', 'saa', 'wind', 'mcaV', 'raV', 'link'];
    let S;
    try { S = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { S = null; }
    try {
        const lay = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null');
        if (lay) { S = S || {}; for (const k of LAYOUT) if (lay[k] !== undefined) S[k] = lay[k]; }
    } catch (e) { /* private window */ }
    S = Object.assign(structuredClone(DEF), S || {});
    for (const k of ['acl', 'dep', 'gpd', 'wx', 'as', 'sig', 'not', 'gi', 'saa', 'wind', 'mcaV', 'raV', 'link']) S[k] = Object.assign(structuredClone(DEF[k]), S[k] || {});
    // Older saves kept one hs flag for both halves of the Heading/Speed column.
    if (typeof S.acl.hs === 'boolean') { S.acl.hOpen = S.acl.sOpen = S.acl.hs; delete S.acl.hs; }
    S.views = Object.assign(structuredClone(DEF.views), S.views || {});
    for (const k of ['feat', 'ac']) S.gpd[k] = Object.assign(structuredClone(DEF.gpd[k]), S.gpd[k] || {});
    // SIG and WIND data (TI 6110.101 ch. 10 and 7), declared here because the toolbar reads it.
    const WXS = { not: [], notOk: null, notOn: null, sig: [], sigOk: null, sigStale: false, wind: null, windOk: null, windAt: 0, gi: [], giOk: null };
    let saveT = 0;
    let remT = {};
    function saveNow() {
        clearTimeout(saveT);
        try {
            localStorage.setItem(KEY, JSON.stringify(S));
            const lay = {};
            for (const k of LAYOUT) lay[k] = S[k];
            localStorage.setItem(LAYOUT_KEY, JSON.stringify(lay));
        } catch (e) { /* full or blocked */ }
    }
    function save() {
        clearTimeout(saveT);
        saveT = setTimeout(saveNow, 250);
    }
    // Closing the window inside the save delay (or a move still settling) must not lose it.
    window.addEventListener('pagehide', () => {
        for (const id of Object.keys(remT)) { clearTimeout(remT[id]); rememberNow(id); }
        saveNow();
    });

    // Last server row per gufi; gone rows stay here until Clean Up, so they can still be drawn gray.
    const aclRows = new Map();
    const depRows = new Map();
    let aclLoaded = false, depLoaded = false;
    let aclMeta = null, aclOld = false;
    let selected = null;            // { list: 'acl'|'dep', gufi }
    const letter = (f) => EramCodes.handoff(FAC, f);
    const readouts = [];            // FP readouts in the Plans Display, newest first
    const trials = [];              // trial plans, newest first; ACID.T<n> per flight (3.2.1, 6.1)
    const trialN = {};
    const zNow = () => { const d = new Date(); return String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0'); };

    // ── Toolbar (TI 6110.101 2.1, Figures 2-1/2-2) ────────────────────────
    // Row 1 and the MORE row follow the manual's button order. Buttons whose view needs data SWIM
    // does not carry (SIGMETs, NOTAMs, GI messages, channel status, outages, winds aloft grid, the
    // UA, flight events) are drawn but grayed. The sector id and SIGN OFF are ours, not
    // ERAM's (a real position signs on at the console), and sit at the end of the MORE row.
    // The manual's palette (edst.css :root) for what is drawn on a canvas.
    const PAL = (() => {
        const cs = getComputedStyle(document.documentElement), v = (k) => cs.getPropertyValue('--' + k).trim();
        return { red: v('red'), yellow: v('yellow'), brown: v('brown'), coral: v('coral'), cyanText: v('cyanText'), orange: v('orange') };
    })();
    const tb = $('toolbar');
    const NA = {
        ua: 'The Update Area lists ERAM update messages, which are not on our SWIM feeds',
        status: 'Channel status is ERAM-internal', outage: 'Service outages are ERAM-internal',
        fel: 'Flight events are not on our SWIM feeds',
    };
    // New (vEDST EdstHeader): list counts are two digits (ACL 07, SIG 02).
    // Title pieces: vEDST's WindowTitleBar sets them 24 px apart (12 px margins); the manual's
    // figures spread them wider.
    const TGAP = NEW ? '   ' : '        ';
    const cnt = (n) => NEW ? String(n).padStart(2, '0') : n;
    function renderToolbar() {
        const aclN = [...aclRows.keys()].filter((g) => !(S.ent[g] || {}).gone && !(S.ent[g] || {}).del).length;
        const depN = [...depRows.keys()].filter((g) => !(S.dent[g] || {}).gone && !(S.dent[g] || {}).del).length;
        const btn = (id, label, cls, title) =>
            `<div class="tb ${cls || ''}" data-tb="${id}"${title ? ` title="${esc(title)}"` : ''}>${label}</div>`;
        const na = (id, label, cls) => btn(id, label, 'na ' + (cls || ''), NA[id]);
        const shown = (id) => S.views[id] && !S.views[id].hidden ? 'shown' : '';
        const row1 =
            btn('arrow', S.tbBottom ? '&#8593;' : '&#8595;', 'arrow', 'Move the toolbar') +
            btn('more', 'MORE', 'more ' + (S.tbMore ? 'shown' : ''), 'Show or hide the second toolbar row') +
            btn('acl', `ACL<span class="n">${cnt(aclN)}</span>`, shown('acl')) +
            btn('dep', `DEP<span class="n">${cnt(depN)}</span>`, shown('dep')) +
            btn('gpd', 'GPD', shown('gpd'), 'Graphic Plan Display') +
            btn('plans', 'PLANS', shown('plans') + (readouts.length || trials.length ? '' : ' empty'), 'Plans Display') +
            btn('wx', 'WX<br>REPORT', 'two ' + shown('wx'), 'Weather Station Report (METARs)') +
            sigButton() + notButton() + giButton() + na('ua', 'UA', 'c') +
            // New (vEDST EdstHeader): the CPDLC buttons, grayed (no data link on our feeds).
            (NEW ? ['CPDLC<br>ADV', 'CPDLC<br>HIST', 'CPDLC<br>MSGOUT'].map((l) => `<div class="tb na two" title="No CPDLC on our feeds">${l}</div>`).join('') : '') +
            btn('keepall', 'KEEP<br>ALL', 'two ' + (S.keepAll ? 'on' : '')) +
            `<div class="tbgap"></div>` +
            (NEW ? na('status', 'STATUS<br>ACTIVE', 'two') + na('outage', `OUTAGE<br>${esc(SEC.padStart(2, '0'))}`, 'two')
                : na('status', 'STATUS', 'c') + na('outage', 'OUTAGE', 'c')) +
            `<div class="tb static clock" id="clock"></div>` +
            btn('nonadsb', 'NON-<br>ADSB', 'two ' + (S.nonAdsb ? 'on' : ''), 'Show the coral A for flights whose plan has no ADS-B out') +
            (NEW ? '<div class="tb na two" title="No satellite communications on our feeds">SAT<br>COMM</div>' : '') +
            `<div class="tb static two msg">MSG<br>WAIT</div>` +
            // Ours, on the first row so it is always there (owner 2026-12-22): the ERAM scope.
            btn('rside', 'R-SIDE', 'ours c', 'Not an ERAM toolbar button: open or bring forward the ERAM scope for this sector');
        const row2 = !S.tbMore ? '' :
            btn('wind', 'WIND', shown('wind') + (windOld() ? ' old' : ''), 'Wind Grid Display (winds aloft)') +
            btn('as', 'ALTIM<br>SET', 'two ' + shown('as'), 'Altimeter Settings') +
            btn('mca', 'MCA', 'c ' + shown('mca'), 'Message Composition Area') + btn('ra', 'RA', 'c ' + shown('ra'), 'Response Area') + na('fel', 'FEL', 'c') +
            `<div class="tbgap"></div>` +
            btn('sector', `${esc(FAC)} ${esc(SEC.padStart(2, '0'))}`, 'static ours', aclMeta && aclMeta.sectors
                ? `Sectors on this list: ${aclMeta.sectors.join(' ')}` + (aclMeta.aixm ? ` (AIXM ${aclMeta.aixm.slice(11, 16)}Z)` : '')
                : 'Signed-on position') +
            btn('fullscr', 'FULL<br>SCREEN', 'two ours', 'Not an ERAM toolbar button: browser full screen') +
            btn('signoff', 'SIGN OFF', 'ours', 'Not an ERAM toolbar button: pick another position');
        tb.innerHTML = `<div class="tbrow">${row1}</div>` + (row2 ? `<div class="tbrow r2">${row2}</div>` : '');
        tick();
        document.documentElement.style.setProperty('--tbh', tb.offsetHeight + 'px');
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
        if (!b || b.classList.contains('na') || b.classList.contains('static')) return;
        const id = b.dataset.tb;
        if (id === 'arrow') { S.tbBottom = !S.tbBottom; applyTbPos(); }
        else if (id === 'more') { S.tbMore = !S.tbMore; applyTbPos(); }
        else if (id === 'acl' || id === 'dep' || id === 'plans' || id === 'gpd' || id === 'wind') {
            raiseOrToggle(id);
            if (id === 'gpd') drawGpd();
            if (id === 'wind') openWind();
        }
        else if (id === 'sig') { showOrSuppress('sig'); pollSig(); }
        else if (id === 'not') { showOrSuppress('not'); pollNot(); }
        else if (id === 'gi') { showOrSuppress('gi'); pollGi(); }
        else if (id === 'wx' || id === 'as') { showOrSuppress(id); }
        else if (id === 'mca' || id === 'ra') { mcaRaToggle(id); }
        else if (id === 'nonadsb') { S.nonAdsb = !S.nonAdsb; renderAcl(); renderDep(); }
        else if (id === 'keepall') { S.keepAll = !S.keepAll; renderAcl(); renderDep(); }
        else if (id === 'signoff') { location.search = 'signoff=1'; return; }
        else if (id === 'rside') { if (window.EramLink) EramLink.openPartner(FAC, SEC); return; }
        else if (id === 'fullscr') { if (window.EramLink) EramLink.toggleFullscreen(); return; }
        save(); renderToolbar();
    });
    function applyTbPos() {
        tb.classList.toggle('bottom', S.tbBottom);
        document.body.classList.toggle('tb-bottom', S.tbBottom);
        document.body.classList.toggle('tb-more', !!S.tbMore);
        document.documentElement.style.setProperty('--tbh', tb.offsetHeight + 'px');
    }

    // ── Views ──────────────────────────────────────────────────────────────
    const desk = $('desk');
    let zTop = 10;
    const views = {};
    function makeView(id, title, cls) {
        const v = document.createElement('section');
        v.className = 'view ' + (cls || '');
        v.dataset.view = id;
        v.innerHTML = `<div class="vtitle"><span class="min" title="Minimize: close the view (its toolbar button brings it back)" data-nodrag>&minus;</span>` +
            `<span class="tt"></span><span class="icn" title="Minimize" data-nodrag></span><span class="max" title="Maximize / Restore" data-nodrag></span></div>` +
            `<div class="vmenu"></div><div class="vaf"></div><div class="vhead"></div><div class="vbody"></div>`;
        const g = S.views[id];
        const small = /\bsmall\b/.test(cls || '');
        Object.assign(v.style, small ? { left: g.x + 'px', top: g.y + 'px' }
            : { left: g.x + 'px', top: g.y + 'px', width: g.w + 'px', height: g.h + 'px' });
        v.hidden = !!g.hidden;
        v.style.zIndex = ++zTop;
        desk.appendChild(v);
        views[id] = v;
        v.querySelector('.tt').textContent = title;

        // Focus follows the cursor (TI 6110.101 2.3).
        v.addEventListener('mouseenter', () => { for (const o of Object.values(views)) o.classList.toggle('focus', o === v); });
        v.addEventListener('mouseleave', () => v.classList.remove('focus'));
        // Raising (2.3): a press on the title bar, the side edges or the bottom edge brings the view
        // to the front. A pick inside the view acts on what it hits and leaves the stack alone; the
        // actions the manual says raise a view (Show, a readout, a toolbar button) raise it themselves.
        v.addEventListener('mousedown', (e) => {
            const r = v.getBoundingClientRect(), E = 6;
            if (e.target.closest('.vtitle') || e.target === v || e.clientX - r.left < E || r.right - e.clientX < E || r.bottom - e.clientY < E) v.style.zIndex = ++zTop;
        }, true);
        // Where a view opens: see placeOnOpen().
        new MutationObserver(() => { if (!v.hidden) requestAnimationFrame(() => placeOnOpen(id)); }).observe(v, { attributes: true, attributeFilter: ['hidden'] });
        // Title bar (TI 6110.101 2.2-2.3, 4.1.1, 5.1.1): the view minimize (-) at the left closes
        // the view; at the right the minimize and maximize/restore buttons. A minimized view comes
        // back from its toolbar button, which also closes it again (see raiseOrToggle).
        const hide = () => { g.hidden = true; v.hidden = true; save(); renderToolbar(); };
        v.querySelector('.min').addEventListener('click', hide);
        v.querySelector('.icn').addEventListener('click', hide);
        v.querySelector('.max').addEventListener('click', () => {
            if (g.max) { Object.assign(v.style, g.max); g.max = null; }
            else {
                g.max = { left: v.style.left, top: v.style.top, width: v.style.width, height: v.style.height };
                Object.assign(v.style, { left: '0px', top: '0px', width: desk.clientWidth + 'px', height: desk.clientHeight + 'px' });
            }
            g.moved = true;
            remember(id);
        });
        // Move by the title bar (shared WinMgr). Stacking stays ours: raise on press, Lower pick.
        // Positions are kept per sector in S.views by remember(), not in WinMgr's store.
        WinMgr.makeMovable(v, { handle: '.vtitle', raise: false, onMove: () => { g.moved = true; remember(id); } });
        new ResizeObserver(() => {
            // A big view whose size changed without us setting it was resized by its edges: from now
            // on it keeps the user's place and size rather than its default slot.
            if (!small && !v.hidden && !placing && g.w && (Math.abs(v.offsetWidth - g.w) > 2 || Math.abs(v.offsetHeight - g.h) > 2) && SLOT[id]) g.moved = true;
            remember(id);
        }).observe(v);
        if (small) {
            // TI 6110.101 ch. 11-12: these views have M, the title and the minimize pick only.
            const t = v.querySelector('.vtitle');
            t.querySelector('.icn').remove(); t.querySelector('.max').remove();
            t.insertAdjacentHTML('afterbegin', '<span class="mm" title="View menu" data-nodrag>M</span>');
            t.appendChild(t.querySelector('.min'));
            skinScroll(v.querySelector('.vbody'), { side: id === 'wx' || id === 'as' ? 'right' : 'left', auto: true });
        }
        else if (id === 'acl' || id === 'dep' || id === 'plans') attachBars(v);
        if (/\bmenuv\b/.test(cls || '')) v.querySelectorAll('.vtitle .min, .vtitle .icn, .vtitle .max').forEach((n) => n.remove());
        return v;
    }
    // Scroll bars (Figs 3-1, 3-3, 4-1): the vertical one on the left of the list, the horizontal one
    // along the bottom; each a gray frame with outline arrows at the ends and an outlined thumb.
    // Drawn here, over a list whose own bars are hidden, because a browser puts its bar on the right.
    const TRI = { up: '8,2 14,13 2,13', down: '2,3 14,3 8,14', left: '2,8 13,2 13,14', right: '3,2 3,14 14,8' };
    const triSvg = (k) => `<svg viewBox="0 0 16 16"><polygon points="${TRI[k]}" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
    function attachBars(v) { skinScroll(v.querySelector('.vbody'), { horiz: true }); }
    // The same bars on any scrolling box. side: which edge the vertical bar sits on (the lists,
    // SIG and GI have it on the left, WX and ALTIM SET on the right: Figs 9-1 to 12-1); horiz: a
    // bottom bar too; auto: shown only while the content overflows (9.1, 10.1: "a scroll bar is
    // displayed when the number of lines exceeds" the LINES setting). The bars go in the box's
    // offset parent, beside the box; a box re-rendered with innerHTML gets them again.
    function skinScroll(body, o) {
        o = Object.assign({ side: 'left', horiz: false, auto: false }, o || {});
        if (body._sk) return;
        body._sk = true;
        body.classList.add('cs');
        if (!o.horiz) body.classList.add('nh');
        const host = body.offsetParent || body.parentElement;
        const mk = (dir) => {
            const el = document.createElement('div');
            el.className = 'sb sb' + dir;
            el.dataset.nodrag = '';
            const [a, z] = dir === 'v' ? ['up', 'down'] : ['left', 'right'];
            el.innerHTML = `<span class="sba" data-d="-1">${triSvg(a)}</span><span class="sbt"><span class="sbth"></span></span><span class="sba" data-d="1">${triSvg(z)}</span>`;
            host.appendChild(el);
            return el;
        };
        const sv = mk('v'), sh = o.horiz ? mk('h') : null;
        const lineV = () => 22, lineH = () => 8 * 4;
        const place = () => {
            const over = body.scrollHeight > body.clientHeight + 1;
            const show = !o.auto || over;
            sv.hidden = !show;
            body.classList.toggle('sb-' + o.side, o.auto && show);
            const top = body.offsetTop, h = body.clientHeight;
            const x = o.side === 'left' ? body.offsetLeft + 3 : body.offsetLeft + body.offsetWidth - 23;
            Object.assign(sv.style, { top: top + 'px', height: h + 'px', left: x + 'px' });
            if (sh) Object.assign(sh.style, { top: (top + h + 2) + 'px', left: (body.offsetLeft + 26) + 'px', width: Math.max(0, body.offsetWidth - 30) + 'px', right: 'auto' });
            for (const [el, pos, size, full] of [[sv, body.scrollTop, body.clientHeight, body.scrollHeight], [sh, body.scrollLeft, body.clientWidth, body.scrollWidth]]) {
                if (!el) continue;
                const t = el.querySelector('.sbt'), th = el.querySelector('.sbth');
                const span = el === sv ? t.clientHeight : t.clientWidth;
                const len = Math.max(16, Math.min(1, size / Math.max(1, full)) * span);
                const off = full > size ? (pos / (full - size)) * (span - len) : 0;
                if (el === sv) Object.assign(th.style, { top: off + 'px', height: len + 'px' });
                else Object.assign(th.style, { left: off + 'px', width: len + 'px' });
            }
        };
        body.addEventListener('scroll', place);
        new ResizeObserver(place).observe(body);
        new MutationObserver(place).observe(body, { childList: true, subtree: true, characterData: true });
        const wire = (el, vert) => {
            el.addEventListener('mousedown', (e) => {
                e.stopPropagation(); e.preventDefault();
                const arrow = e.target.closest('.sba');
                if (arrow) {
                    // Left: one line; middle: one page (Fig 3-1 has single arrows only).
                    const d = +arrow.dataset.d, page = e.button === 1;
                    if (vert) body.scrollTop += d * (page ? body.clientHeight : lineV());
                    else body.scrollLeft += d * (page ? body.clientWidth : lineH());
                    return;
                }
                const th = el.querySelector('.sbth');
                if (e.target === th) {
                    const start = vert ? e.clientY : e.clientX, s0 = vert ? body.scrollTop : body.scrollLeft;
                    const t = el.querySelector('.sbt'), span = vert ? t.clientHeight : t.clientWidth;
                    const full = vert ? body.scrollHeight - body.clientHeight : body.scrollWidth - body.clientWidth;
                    const len = vert ? th.offsetHeight : th.offsetWidth;
                    const move = (ev) => {
                        const k = ((vert ? ev.clientY : ev.clientX) - start) / Math.max(1, span - len);
                        if (vert) body.scrollTop = s0 + k * full; else body.scrollLeft = s0 + k * full;
                    };
                    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
                    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
                    return;
                }
                // The track pages toward the click.
                const r = th.getBoundingClientRect();
                const before = vert ? e.clientY < r.top : e.clientX < r.left;
                if (vert) body.scrollTop += (before ? -1 : 1) * body.clientHeight;
                else body.scrollLeft += (before ? -1 : 1) * body.clientWidth;
            });
        };
        wire(sv, true); if (sh) wire(sh, false);
        requestAnimationFrame(place);
    }
    function rememberNow(id) {
        const v = views[id], g = S.views[id];
        if (!v || v.hidden || !g) return;
        g.x = v.offsetLeft; g.y = v.offsetTop; g.w = v.offsetWidth; g.h = v.offsetHeight;
    }
    function remember(id) {
        clearTimeout(remT[id]);
        remT[id] = setTimeout(() => { rememberNow(id); save(); }, 200);
    }
    // TI 6110.101 2.2 has the ACL, DEP, GPD, PLANS and WIND buttons display a closed view and
    // otherwise raise or lower it. The owner asked (2026-12-22) for these buttons to switch the view
    // on and off like the others, so: a closed view opens, a view another view covers comes to the
    // front, and an uncovered view closes.
    function covered(id) {
        const v = views[id], r = v.getBoundingClientRect(), z = +v.style.zIndex || 0;
        return Object.entries(views).some(([k, o]) => k !== id && !o.hidden && (+o.style.zIndex || 0) > z && (() => {
            const q = o.getBoundingClientRect();
            return q.width && q.height && q.left < r.right && q.right > r.left && q.top < r.bottom && q.bottom > r.top;
        })());
    }
    function raiseOrToggle(id) {
        const v = views[id], g = S.views[id];
        if (v.hidden) { v.hidden = false; g.hidden = false; v.style.zIndex = ++zTop; }
        else if (covered(id)) v.style.zIndex = ++zTop;
        else { v.hidden = true; g.hidden = true; }
    }

    // ── Where views open (TI 6110.101 2.3, 16.12) ─────────────────────────
    // The manual gives ERAM windows "a logical default position that allows easy access to all
    // windows" and no coordinates, so the slots are ours, in fractions of the screen so that they
    // tile whatever the monitor: the Aircraft List over the Departure List on the left, the GPD (or
    // the Wind Grid) over the Plans Display on the right, and a band along the bottom kept for the
    // MCA and RA. A view the user has moved or resized keeps the user's place (g.moved) until UU R.
    const SLOT = {
        acl: [0, 0, 0.62, 0.6], dep: [0, 0.6, 0.62, 0.4],
        gpd: [0.62, 0, 0.38, 0.6], wind: [0.62, 0, 0.38, 0.6], plans: [0.62, 0.6, 0.38, 0.4],
    };
    // The small text views (WX, ALTIM SET, SIG, NOT, GI, Airspace Status) open in the first free
    // place, top right first, so that a new one never lands on another; the menu windows (Plan
    // Options menus, Route Menu, templates) open beside the pick that called them.
    const MENUV = new Set(['route', 'pm', 'tmpl', 'eqp', 'gfx', 'tfmqv', 'tfmrr']);
    let placing = false;
    let lastPick = null;
    document.addEventListener('mousedown', (e) => { lastPick = { x: e.clientX, y: e.clientY }; }, true);
    // Measured once (at start, on a window resize and on UU R), so that an RA that grows with its
    // messages does not shift the slots of the views opened after it.
    let bandCache = 0;
    function bandH(fresh) {
        if (bandCache && !fresh) return bandCache;
        const m = views.mca, r = views.ra;
        const h = (m && !m.hidden ? m.offsetHeight + 8 : 0) + (r && !r.hidden ? r.offsetHeight + 8 : 0) + 8;
        bandCache = Math.max(desk.clientHeight * 0.15, Math.min(desk.clientHeight * 0.4, h));
        return bandCache;
    }
    function slotRect(id) {
        const W = desk.clientWidth, H = desk.clientHeight - bandH(), [fx, fy, fw, fh] = SLOT[id], gap = 4;
        return { x: Math.round(fx * W) + (fx ? gap : 0), y: Math.round(fy * H) + (fy ? gap : 0),
            w: Math.round(fw * W) - gap, h: Math.round(fh * H) - gap };
    }
    function setRect(id, r) {
        const v = views[id], g = S.views[id];
        placing = true;
        v.style.left = r.x + 'px'; v.style.top = r.y + 'px';
        if (r.w) { v.style.width = r.w + 'px'; v.style.height = r.h + 'px'; g.w = r.w; g.h = r.h; }
        g.x = r.x; g.y = r.y;
        requestAnimationFrame(() => { placing = false; });
    }
    const boxOf = (v) => ({ x: v.offsetLeft, y: v.offsetTop, w: v.offsetWidth, h: v.offsetHeight });
    const hits = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    function freeSpot(id, w, h, avoid) {
        const W = desk.clientWidth, H = desk.clientHeight, step = 12;
        const others = Object.entries(views).filter(([k, o]) => k !== id && !o.hidden && avoid(k)).map(([, o]) => boxOf(o));
        // Top right first, down the column, then one column further left.
        for (let x = W - w; x >= 0; x -= step) {
            for (let y = 0; y + h <= H; y += step) {
                const b = { x, y, w, h };
                // Position only: a text view keeps sizing itself to what it lists.
                if (!others.some((o) => hits(o, b))) return { x, y };
            }
        }
        return null;
    }
    function placeOnOpen(id) {
        const v = views[id], g = S.views[id];
        if (!v || v.hidden || g.moved || g.max || id === 'mca' || id === 'ra') return;
        const W = desk.clientWidth, H = desk.clientHeight;
        if (!W || !H) return;
        if (SLOT[id]) { setRect(id, slotRect(id)); return; }
        const w = v.offsetWidth, h = v.offsetHeight;
        if (MENUV.has(id)) {
            const d = desk.getBoundingClientRect(), p = lastPick || { x: d.left + W / 3, y: d.top + H / 4 };
            setRect(id, { x: Math.max(0, Math.min(W - w, p.x - d.left + 12)), y: Math.max(0, Math.min(H - h, p.y - d.top + 12)) });
            return;
        }
        // A text view: clear of every open view if there is room, else clear of the other text views
        // and the MCA/RA, else stepped down from the top right corner.
        const spot = freeSpot(id, w, h, () => true) ||
            freeSpot(id, w, h, (k) => !SLOT[k]) ||
            { x: Math.max(0, W - w - 24 * Object.values(views).filter((o) => !o.hidden).length), y: 0 };
        setRect(id, spot);
    }
    // A view the user never moved follows the screen when the window, or the toolbar (MORE, the
    // up/down arrow), changes the room it has.
    let relayT = 0;
    new ResizeObserver(() => {
        clearTimeout(relayT);
        relayT = setTimeout(() => { mcaRaPlace(); bandH(true); for (const id of Object.keys(SLOT)) if (views[id] && !views[id].hidden && !S.views[id].moved && !S.views[id].max) setRect(id, slotRect(id)); save(); }, 150);
    }).observe(desk);

    // ── Menus ──────────────────────────────────────────────────────────────
    const menu = $('menu');
    // A pop-up menu (Figs 3-23, 3-34, 3-35, 3-43): an aqua title, an optional line under it (the
    // entry's CID and ACID), then the options. Items marked radio (a diamond) or check (a box) are
    // choices that take effect on OK (Figs 3-34, 3-43); exit adds the Exit button (Figs 3-23, 5-10).
    function openMenu(anchor, title, items, exit, sub) {
        const choice = items.some((it) => it && (it.radio || it.check));
        const mark = (it) => it.radio ? `<span class="mk">${it.on ? '&#9670;' : '&#9671;'}</span>` : it.check ? `<span class="mk ck">${it.on ? '&#10003;' : ''}</span>` : '';
        const draw = () => {
            menu.innerHTML = `<div class="mt">${esc(title)}</div>` + (sub ? `<div class="msub">${esc(sub)}</div>` : '') + items.map((it, i) =>
                it === '-' ? '<div class="msep"></div>'
                    : it.input ? `<div class="mi inp ${it.off ? 'off' : ''}" data-i="${i}">${esc(it.label)}` +
                        `<input data-i="${i}" value="${esc(it.input.value)}" size="${it.input.size || 7}" maxlength="${it.input.max || 7}" spellcheck="false"${it.off ? ' disabled' : ''}></div>`
                    : `<div class="mi ${it.on && !it.radio && !it.check ? 'on' : ''} ${it.off ? 'off' : ''} ${it.radio || it.check ? 'rc' : ''}" data-i="${i}">${mark(it)}${esc(it.label)}</div>`).join('') +
                (choice ? '<div class="mx two"><span class="mok">OK</span><span class="mexit">Exit</span></div>'
                    : exit ? '<div class="mx"><span class="mexit">Exit</span></div>' : '');
            // A typed field (Enter applies it; the item keeps the menu open by re-opening it).
            for (const inp of menu.querySelectorAll('input')) {
                inp.addEventListener('keydown', (e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    const it = items[+inp.dataset.i];
                    if (it.input.set(inp.value.trim().toUpperCase()) === false) { inp.classList.add('bad'); return; }
                    menu.hidden = true;
                    it.act && it.act();
                });
            }
        };
        draw();
        const r = anchor.getBoundingClientRect();
        menu.style.left = Math.min(r.left, innerWidth - 200) + 'px';
        menu.style.top = (r.bottom + 2) + 'px';
        menu.hidden = false;
        menu.onclick = (e) => {
            if (e.target.closest('.mexit')) { menu.hidden = true; return; }
            if (e.target.closest('.mok')) {
                menu.hidden = true;
                for (const it of items) if (it && it.check && it.set) it.set(!!it.on);
                const pick = items.find((it) => it && it.radio && it.on);
                if (pick && pick.act) pick.act();
                return;
            }
            const el = e.target.closest('.mi');
            if (!el || el.classList.contains('off') || el.classList.contains('inp')) return;
            const it = items[+el.dataset.i];
            if (it.radio) { for (const o of items) if (o && o.radio === it.radio) o.on = o === it; draw(); return; }
            if (it.check) { it.on = !it.on; draw(); return; }
            menu.hidden = true;
            it.act && it.act();
        };
    }
    document.addEventListener('mousedown', (e) => { if (!menu.hidden && !menu.contains(e.target)) menu.hidden = true; });

    // Tools Menu (ACL 3.5, GPD 5.2.6). Airspace status, stream filters and restrictions need
    // adapted data SWIM does not carry. The GPD's copy adds Save GPD Map / Saved Map.
    function toolsMenu(anchor, extra) {
        openMenu(anchor, 'Tools Menu', [
            { label: 'Airspace Status...', act: () => openSaa() },
            { label: 'Airport Stream Filter Status...', off: true },
            { label: 'Options...', act: () => optionsMenu(anchor) },
            { label: 'Restrictions...', off: true },
            ...(extra || []),
        ], !!extra);
    }
    function optionsMenu(anchor) {
        openMenu(anchor, 'Options Menu', [
            // Ours: the Old (manual) or New (vEDST) look; the page reloads to redraw in it.
            { label: 'Display: New', check: true, on: getLook() === 'new', set: (v) => { setLook(v ? 'new' : 'old'); location.reload(); } },
            '-',
            { label: 'Display Coordination Menu', check: true, off: true },
            { label: 'Track Delete', check: true, off: true },
            { label: 'IAFDOF Manual', check: true, on: S.acl.iafdof, set: (v) => { S.acl.iafdof = v; save(); renderAcl(); } },
            { label: 'Non-RVSM Indicator', check: true, on: S.acl.nrvsm, set: (v) => { S.acl.nrvsm = v; save(); renderAcl(); } },
            '-',
            // Not ERAM options: links to the ERAM scope window (station link, ours).
            { label: 'R-Side: Show Trial Plans', check: true, on: S.link.trial, set: (v) => { S.link.trial = v; save(); sendTrial(true); } },
            { label: 'R-Side: Fix Pick = Direct-To', check: true, on: S.link.fixPick, set: (v) => { S.link.fixPick = v; save(); } },
            { label: 'R-Side: Follow Flight Picks', check: true, on: S.link.pick, set: (v) => { S.link.pick = v; save(); } },
        ]);
    }

    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.hidden = true; });

    // ── Formatting helpers ─────────────────────────────────────────────────
    const SORT_NAMES = { acid: 'ACID', boundary: 'Boundary Time', dest: 'Destination', sector: 'Sector-by-Sector',
        origin: 'Origin', ptime: 'P-Time', cstat: 'Conflict Status', ctime: 'Conflict Time' };
    const hhmm = SwimUtil.hhmm;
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
                case 'cstat': {
                    const p = r.probe || {};
                    return String(99 - Math.min(99, p.r || 0)).padStart(2, '0') +
                        String(99 - Math.min(99, p.y || 0)).padStart(2, '0') + (r.acid || '');
                }
                case 'ctime': {
                    const t = ((r.probe || {}).list || []).reduce((m, c) => Math.min(m, c.startSec), 99999);
                    return String(t).padStart(5, '0') + (r.acid || '');
                }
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
            [`${aclOld ? 'OLD ' : ''}Aircraft List`, sort, S.acl.manual ? 'Manual' : 'Automatic'].join(TGAP);
    }
    function aclMenu() {
        const m = acl.querySelector('.vmenu');
        const sel = selected && selected.list === 'acl';
        m.innerHTML =
            `<span class="mb ${sel ? '' : 'off'}" data-a="plan">Plan Options...</span>` +
            `<span class="mb ${sel ? '' : 'off'}" data-a="hold" title="Hold Data Menu (kept in this browser)">Hold...</span>` +
            `<span class="mb ${sel ? '' : 'off'}" data-a="show" title="Flight plan readout, and its route on the GPD">Show</span>` +
            `<span class="mb ${sel ? '' : 'off'}" data-a="showall" title="Route and every alert on the GPD">Show ${NEW ? 'ALL' : 'All'}</span>` +
            `<span class="mb" data-a="sort">Sort...</span>` +
            `<span class="mb" data-a="tools">Tools...</span>` +
            `<span class="mb" data-a="post">Posting Mode</span>` +
            `<span class="mb" data-a="tmpl">Template...</span>` +
            `<span class="mb gap" data-a="clean">Clean Up</span>`;
    }
    acl.querySelector('.vmenu').addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (!b || b.classList.contains('off')) return;
        const a = b.dataset.a;
        if (a === 'sort') {
            const set = (k) => () => { S.acl.sort = k; save(); renderAcl(); };
            const rad = (k, label) => ({ label, radio: 's', on: S.acl.sort === k, act: set(k) });
            openMenu(b, 'Sort Menu', [
                { label: 'Sector/Non-Sector', check: true, on: S.acl.sectorFirst, set: (v) => { S.acl.sectorFirst = v; save(); renderAcl(); } },
                '-',
                rad('acid', 'ACID'), rad('boundary', 'Boundary Time'), rad('cstat', 'Conflict Status'),
                rad('ctime', 'Conflict Time'), rad('dest', 'Destination'), rad('sector', 'Sector-by-Sector'),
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
            if (!views.gpd.hidden) { gpdShow(selected.gufi, 'show'); }
        } else if (a === 'showall' && selected) {
            openGpd(); gpdShow(selected.gufi, 'all');
        } else if (a === 'plan' && selected) {
            planOptions(b, aclRows.get(selected.gufi), 'acl');
        } else if (a === 'hold' && selected) {
            openPm('hold', aclRows.get(selected.gufi), 'acl');
        } else if (a === 'tools') {
            toolsMenu(b);
        } else if (a === 'tmpl') {
            openTemplate(selected && selected.list === 'acl' ? aclRows.get(selected.gufi) : null);
        }
    });
    function aclAddFind() {
        const af = acl.querySelector('.vaf');
        af.innerHTML = `<span>Add/Find</span><input id="aclAdd" maxlength="10" spellcheck="false">` +
            `<span class="fac" id="aclFac"></span>`;
        af.querySelector('input').addEventListener('keydown', (e) => {
            if (e.key !== 'Enter') return;
            addFind('acl', e.target.value);
            e.target.value = '';
        });
    }

    function aclHeader() {
        const n = poCount();
        // 3.1.3.7: heading and speed open and close on their own; a closed side reads H or S,
        // starred when it holds data (the nine headings Hdg/Spd, Hdg/S, H/Spd, H/S, *H/S*, ...).
        const live = liveRows(aclRows, S.ent);
        const anyH = live.some((r) => r.hdg || (S.ent[r.gufi] || {}).sh);
        const anyS = live.some((r) => r.spd || (S.ent[r.gufi] || {}).ss);
        const hLbl = S.acl.hOpen ? 'Hdg' : (anyH ? '*H' : 'H');
        const sLbl = S.acl.sOpen ? 'Spd' : (anyS ? 'S*' : 'S');
        const hsLbl = `<span data-h="hOpen" title="Open or close Heading">${hLbl}</span>${NEW ? ' / ' : '/'}<span data-h="sOpen" title="Open or close Speed">${sLbl}</span>`;
        acl.querySelector('.vhead').innerHTML =
            `<span class="c c-bk" title="Bookkeeping"><span style="color:var(--green)">&#9635;</span></span>` +
            `<span class="c c-al"><span class="alh" style="color:var(--red)">R</span><span class="alh" style="color:var(--yellow)">Y</span><span class="alh" style="color:var(--orange)">A</span></span>` +
            (S.nonAdsb ? `<span class="c c-ad"></span>` : '') +
            `<span class="c c-id">Flight ID</span>` +
            `<span class="c c-po ${n ? 'w' + n : ''}" data-h="po" title="Left: fewer point outs, middle: more">${NEW ? 'PA' : 'P' + S.acl.po}</span>` +
            `<span class="c c-mv"></span><span class="c c-hb"></span>` +
            `<span class="c c-ty ${S.acl.type ? '' : 'closed'}" data-h="type">${S.acl.type ? 'Type' : 'T'}</span>` +
            `<span class="c c-alt">Alt${NEW ? '.' : ''}</span>` +
            `<span class="c c-cd ${S.acl.code ? '' : 'closed'}" data-h="code">${S.acl.code ? 'Code' : 'C'}</span>` +
            `<span class="c c-hs ${hsCls()}">${hsLbl}</span>` +
            (aclHoldCol() ? `<span class="c c-hd">H</span>` : '') +
            (aclTfmCol() ? `<span class="c c-t">T</span>` : '') +
            `<span class="c c-rm"></span><span class="c c-rt">Route</span>`;
    }
    // The Hold Data and TFM columns open only while some entry has data for them (3.1.3).
    const liveRows = (rows, ents) => [...rows.values()].filter((r) => !(ents[r.gufi] || {}).del);
    function aclHoldCol() { return liveRows(aclRows, S.ent).some((r) => (S.ent[r.gufi] || {}).hold); }
    function aclTfmCol() { return liveRows(aclRows, S.ent).some((r) => tfmState(r)); }
    // The feed ends field 10 with the destination's time en route (KMSY/1821); the manual's list
    // figures (Figs 3-1, 4-1) and readouts end at the destination, so it is dropped.
    // Route amendments, for simulation (owner's choice 2026-12-22): SWIM is read only, so an
    // amended route lives in this page alone. A reload clears it, and a route from SWIM that differs
    // from the one that was amended replaces it.
    const amended = new Map();      // gufi -> { route, base: the SWIM route it was made over }
    const localAlt = new Map();     // gufi -> { v, base: the SWIM altitude it was made over }
    const fieldRoute = (r) => {
        const a = amended.get(r.gufi);
        if (a) {
            if (a.base === (r.route || '')) return a.route;
            amended.delete(r.gufi);
        }
        return (r.route || '').replace(/\/\d{4}$/, '');
    };
    // The Alt field: an altitude amended in this page (no scope open) until SWIM's changes, then
    // the shared flight data from the scope, then SWIM's.
    const rawAlt = (r) => r.alt || (r.reqAlt != null ? String(r.reqAlt).padStart(3, '0') : '');
    function shownAlt(r, e) {
        const a = localAlt.get(r.gufi);
        if (a) {
            if (a.base === rawAlt(r)) return a.v;
            localAlt.delete(r.gufi);
        }
        return (e && e.amAlt) || rawAlt(r);
    }
    // Previous Route (3.2.9): before a route amended in this page, SWIM's route; otherwise the first
    // route SFDPS published, when ATC has changed it since.
    const prevRouteOf = (r) => amended.has(r.gufi) && fieldRoute(r) !== (r.route || '').replace(/\/\d{4}$/, '') ? (r.route || '').replace(/\/\d{4}$/, '') : r.prevRoute;
    function amendRoute(r, route) {
        route = String(route || '').trim().toUpperCase().replace(/\s+/g, '.');
        if (!route) return;
        amended.set(r.gufi, { route, base: r.route || '' });
        if (typeof fixCache !== 'undefined') fixCache.delete(r.gufi);
        note(r, `AM ${pad3(r.cid)} RTE ${route}`, 'amok');
        if (window.EramLink) EramLink.send('route', { gufi: r.gufi, callsign: r.acid, route });
        renderAcl(); renderDep();
    }
    // A direct-to amendment: present position, the fix, then the route from that fix on. A fix
    // that is not written in the route (inside an airway) goes direct to the destination after it.
    function directRoute(r, fix) {
        const route = fieldRoute(r);
        const m = new RegExp('(^|\\.)' + fix.replace(/[^A-Z0-9]/g, '') + '(?=\\.|$|/)').exec(route);
        if (m) return './.' + route.slice(m.index + m[1].length);
        return `./.${fix}..${r.dest || ''}`;
    }
    // TFM indicator (101 3.1.3.9). First choice is the amendment TFMS itself sent ERAM for the
    // flight (t.pend), which carries the route. Otherwise SFDPS names the ATCSCC reroute a flight is assigned (TMI_IDS),
    // and the advisory gives the route for its city pair. A route that already flies the
    // protected (required) part shows a white T, not pickable; otherwise the reroute is pending and
    // the T is cyan and opens the TFM Quick View. Rejecting or applying a reroute is ours and lives
    // in this page only, like route amendments.
    const RR = window.EdstReroute;
    const tfmDone = new Map();      // gufi -> 'rejected' | 'applied'
    function tfmState(r) {
        const t = r && r.tfm;
        if (!t || tfmDone.get(r.gufi) === 'rejected') return null;
        if (t.req && RR.conforms(fieldRoute(r), t.req)) return 'white';
        if (t.pend && RR.conforms(fieldRoute(r), t.route)) return 'white';
        if (tfmDone.get(r.gufi) === 'applied') return t.req ? 'white' : null;
        return t.route ? 'cyan' : 'white';
    }
    // The Departure List's T is white and not pickable (4.1.3.5); its reroute is reached through
    // the Route Menu's TFM Reroute Menu button.
    function tfmCell(r, dl) {
        const st = tfmState(r), t = r.tfm;
        if (!st) return '';
        const what = (t.tmi || '') + (t.name ? ' ' + t.name : '') + (t.pend ? ' (amendment sent to ERAM by TFMS)' : '');
        if (dl && st === 'cyan') return `<span class="tfm" title="${esc('Pending reroute ' + what + ': Plan Options, Route..., TFM Reroute Menu')}">T</span>`;
        return st === 'cyan'
            ? `<span class="tfm cyan" data-k="tfm" title="${esc('Pending reroute ' + what + ': left or middle click for the TFM Quick View')}">T</span>`
            : `<span class="tfm" title="${esc(t.route ? 'The route flies the protected segment of ' + what : 'Reroute ' + what + (t.name ? ' has no route for this city pair' : ' is not in the advisories we have'))}">T</span>`;
    }
    // A proposed plan has no assigned altitude yet: the Departure List shows the filed one (4.1.3.4).
    const depAlt = (r) => shownAlt(r);
    function depTfmCol() { return liveRows(depRows, S.dent).some((r) => tfmState(r)); }
    function holdCell(e) {
        if (!e.hold) return '';
        const h = e.hold;
        let near = false;
        if (/^\d{4}$/.test(h.efc || '')) {
            const d = new Date(), now = d.getUTCHours() * 60 + d.getUTCMinutes();
            const efc = +h.efc.slice(0, 2) * 60 + +h.efc.slice(2);
            const left = (efc - now + 1440) % 1440;
            near = left <= 5;
        }
        return `<span class="hd ${near ? 'yellow' : 'brown'}" data-k="hd" title="${esc(holdText(h))}">H</span>`;
    }
    function holdText(h) {
        return [h.fix === 'PP' ? 'PP' : h.fix, h.dir, h.dir ? h.turns : null, h.leg ? (/^\d+$/.test(h.leg) ? h.leg + 'NM' : h.leg) : null,
            h.efc ? 'EFC ' + h.efc : null].filter(Boolean).join(' ');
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

    // Column width by which halves are open: both, heading only, speed only, neither.
    function hsCls() {
        return S.acl.hOpen ? (S.acl.sOpen ? '' : 'h-only') : (S.acl.sOpen ? 's-only' : 'closed');
    }
    function hsCell(r, e) {
        // Both closed: blank cell, the header carries the stars. Otherwise the slash shows on every
        // entry (3.1.3.7) and a closed half stays blank.
        if (!S.acl.hOpen && !S.acl.sOpen) return `<span class="hs" data-hs="1">&nbsp;</span>`;
        const part = (sys, scr, fmt, before) => {
            if (scr) {
                const star = sys ? '*' : '';
                return before ? `${star}<span class="sp">${esc(fmt(scr))}</span>` : `<span class="sp">${esc(fmt(scr))}</span>${star}`;
            }
            return esc(fmt(sys || ''));
        };
        const h = S.acl.hOpen ? part(r.hdg, e.sh, fmtHdg, true) : '';
        const sp = S.acl.sOpen ? part(r.spd, e.ss, fmtSpd, false) : '';
        return `<span class="hs" data-hs="1"><span data-hpart="h">${h}</span>/<span data-hpart="s">${sp}</span></span>`;
    }

    function routeCell(r, e) {
        if (e.rtHold && e.hold) return `<span class="rt brown">${esc(holdText(e.hold))}</span>`;
        // Remarks (3.1.3): the clear-sky symbol, then the TMI id, then the interfacility remarks.
        if (e.rmk && r.remarks) return `<span class="rt">&#9675;${r.tmi ? esc(r.tmi) + ' ' : ''}${esc(r.remarks)}</span>`;
        let route = fieldRoute(r);
        // Leading origin and trailing destination stay: the ACL shows the whole field-10 route.
        if (!route && r.dest) route = r.dest;
        // TFM (3.1.3.10, 3.3.12.5): white chevrons around the protected segment the route flies;
        // a cyan box around the field while a reroute is pending for a flight this sector controls.
        const ts = tfmState(r);
        if (ts === 'white' && r.tfm.req && RR.conforms(route, r.tfm.req)) {
            const el = RR.elems(route), sp = RR.protectedSpan(el, r.tfm.req);
            if (sp) return `<span class="rt">` + RR.pieces(el).map((p, i) => p.sep + (i === sp[0] ? '&gt;' : '') + esc(p.e) + (i === sp[1] ? '&lt;' : '')).join('') + `</span>`;
        }
        if (ts === 'cyan' && r.reason === 'owned') return `<span class="rt rtbox">${esc(route)}</span>`;
        if (!(r.apr && r.apr.notify)) return `<span class="rt">${esc(route)}</span>`;
        // APR notification: the departure fix in blue (TI 6110.101 3.1.3).
        const parts = route.split(/([.\s]+)/);
        const orig = String(r.orig || '').toUpperCase(), o3 = orig.replace(/^K(?=[A-Z0-9]{3}$)/, '');
        const i = parts.findIndex((t, k) => k % 2 === 0 && t && t.toUpperCase() !== orig && t.toUpperCase() !== o3);
        const tip = `Eligible for an ATC Preferred Route (${r.apr.eligible} of ${r.apr.all} National Preferred Routes apply). Left-click for the Route Menu.`;
        return `<span class="rt">` + parts.map((t, k) => k === i
            ? `<span class="aprfix" data-k="apr" title="${esc(tip)}">${esc(t)}</span>` : esc(t)).join('') + `</span>`;
    }

    // Alert boxes: red, yellow, airspace (TI 6110.101 3.1.3.2). A brown X in all three when the
    // flight is not probed. A number turns white once every conflict of its type is acknowledged.
    function alertCells(r, e) {
        const p = r.probe;
        if (!p) return '<span class="ab"></span><span class="ab"></span><span class="ab"></span>';
        if (e.stop) return `<span class="ab brown" data-k="al" title="Probe stopped at ${esc(e.stop.toLowerCase())}">S</span><span class="ab"></span><span class="ab"></span>`;
        if (e.hold && (e.hold.fix === 'PP' || r.holding)) return `<span class="ab brown" data-k="al" title="Not probed: flight is in hold">H</span>`.repeat(3);
        if (p.x) return `<span class="ab brown" data-k="al" title="Not probed: ${esc(p.x)}">X</span>`.repeat(3);
        const ack = e.ack || {};
        const list = p.list || [];
        const cell = (kind, cls, n) => {
            if (!n) return `<span class="ab" data-k="al" data-al="${kind}"></span>`;
            const mine = list.filter((c) => c.kind === kind);
            const all = mine.every((c) => ack[c.acid + kind]);
            const tip = mine.map((c) => `${c.acid}  ${hhmm(c.start)}Z (in ${Math.round(c.startSec / 60)} min)  ` +
                `min ${c.minNm} NM / ${c.vertFt} ft at ${hhmm(c.minAt)}Z${ack[c.acid + kind] ? '  ack' : ''}`).join('\n');
            return `<span class="ab ${cls} ${all ? 'acked' : ''}" data-k="al" data-al="${kind}" title="${esc(tip)}">${n > 9 ? '+' : n}</span>`;
        };
        return cell('R', 'red', p.r) + cell('Y', 'yel', p.y) + '<span class="ab" data-k="al" data-al="A" title="Airspace (SAA) alerts are not on SWIM"></span>';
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
            `<span class="c c-al">${alertCells(r, e)}</span>` +
            (S.nonAdsb ? `<span class="c c-ad">${r.nonAdsb ? 'A' : ''}</span>` : '') +
            `<span class="c c-id"><span class="id ${sel ? 'sel' : ''} ${r.probe && r.probe.x ? 'noprobe' : ''}" data-k="id">${esc(pad3(r.cid))} ${esc(r.acid || '')}</span></span>` +
            `<span class="c c-po ${poCount() ? 'w' + poCount() : ''}">${poCell(r, e)}</span>` +
            `<span class="c c-mv">${e.area === 'special' ? '<span class="mv" data-k="mv" title="Left: up, middle: down">^</span>' : ''}</span>` +
            `<span class="c c-hb"><span class="hb" data-k="hb">${ft ? '*' : ''}</span></span>` +
            `<span class="c c-ty ${S.acl.type ? '' : 'closed'}" data-k="ty">${S.acl.type ? esc(r.type || '') : ''}</span>` +
            `<span class="c c-alt"><span class="alt ${r.nonRvsm && S.acl.nrvsm ? 'nonrvsm' : ''} ${S.acl.iafdof && e.iaf ? 'iaf' + e.iaf : ''}" data-k="alt" title="${r.nonRvsm ? 'Not RVSM approved (no W in item 10a)' : ''}">${esc(shownAlt(r, e))}</span></span>` +
            `<span class="c c-cd ${S.acl.code ? '' : 'closed'}">${S.acl.code ? esc(r.code || '') : ''}</span>` +
            `<span class="c c-hs ${hsCls()}">${hsCell(r, e)}</span>` +
            (aclHoldCol() ? `<span class="c c-hd">${holdCell(e)}</span>` : '') +
            (aclTfmCol() ? `<span class="c c-t">${tfmCell(r)}</span>` : '') +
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

    // A gray rule under every third entry of an area, from the Flight ID rightward (Figs 3-1, 3-3).
    function groups3(list, rowHtml) {
        return list.map((r, i) => rowHtml(r) + ((i + 1) % 3 === 0 && i + 1 < list.length ? '<div class="rule3"></div>' : '')).join('');
    }
    function renderAcl() {
        aclTitle(); aclMenu(); aclHeader();
        const body = acl.querySelector('.vbody');
        body.style.setProperty('--adw', S.nonAdsb ? '2ch' : '0ch');
        if (body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
        const rows = liveRows(aclRows, S.ent);
        if (!rows.length) {
            body.innerHTML = `<div class="empty">${aclLoaded ? 'No flights for this sector.' : 'Loading...'}</div>`;
        } else {
            const { sp, nm, vfr, mn } = areas(rows, S.ent, cmpAcl);
            const area = (list) => groups3(list, aclRowHtml);
            let html = area(sp);
            if (sp.length) html += '<div class="sep-special"></div>';
            html += area(nm);
            if (vfr.length && nm.length) html += '<div class="sep-vfr"></div>';
            html += area(vfr);
            if (S.acl.manual) html += '<div class="sep-manual"></div>' + area(mn);
            else html += area(mn);
            const st = body.scrollTop;
            body.innerHTML = html;
            body.scrollTop = st;
        }
        // Facilities (3.1.3): the neighboring centers ERAM talks to, listed by center id under their
        // handoff letters; all are up here, so none is gray. Neighbors are the centers whose
        // boundary touches this one, plus any this list hands to or receives from.
        const facs = new Set(neighborCenters());
        for (const r of rows) for (const u of [r.ctl, r.ho]) {
            const f = (u || '').split('/')[0];
            if (f && f !== FAC && /^Z[A-Z]{2}$/.test(f)) facs.add(f);
        }
        const fe = $('aclFac');
        if (fe) fe.innerHTML = 'Facilities: ' + [...facs].sort().map((f) => `<b title="${esc(f)}">${esc(letter(f) || f)}</b>`).join('');
        const af = acl.querySelector('.vaf');
        if (af && aclMeta) {
            const pr = aclMeta.probe;
            af.title = `Ours, not ERAM's: posting ${aclMeta.ahead} min ahead` + (pr ? `. Conflict probe approximation: each track projected along its SFDPS velocity for ${pr.horizonMin} min (red ${pr.redNm} NM, yellow ${pr.yellowNm} NM), climbing or descending to its cleared altitude at ${pr.vertFpm} fpm, against ${pr.tracks} positioned IFR tracks. Conflicts below ${pr.floorFt} ft are not counted. ERAM's own probe follows the cleared route with a performance model and is not published on SWIM.` : '');
        }
    }
    // Centers whose boundary shares a point with this one (ARTCC_BOUND vertices, to 0.05 degree).
    let neighborCache = null;
    function neighborCenters() {
        if (neighborCache) return neighborCache;
        if (!gpd || !gpd.bnd) return [];
        const key = (p) => Math.round(p[0] * 20) + ',' + Math.round(p[1] * 20);
        const mine = new Set();
        for (const f of myBnd()) for (const r of SwimGeo.rings(f.geometry)) for (const p of r) mine.add(key(p));
        const out = new Set();
        for (const f of gpd.bnd.features || []) {
            const id = bndId(f);
            if (!id || id === FAC || out.has(id) || !/^Z[A-Z]{2}$/.test(id) || !f.geometry) continue;
            if (SwimGeo.rings(f.geometry).some((r) => r.some((p) => mine.has(key(p))))) out.add(id);
        }
        neighborCache = [...out];
        return neighborCache;
    }

    // ── Departure List ─────────────────────────────────────────────────────
    const dep = makeView('dep', '');
    function depTitle() {
        dep.querySelector('.tt').textContent =
            ['Departure List', SORT_NAMES[S.dep.sort], S.dep.manual ? 'Manual' : 'Automatic'].join(TGAP);
    }
    function depMenu() {
        dep.querySelector('.vmenu').innerHTML =
            `<span class="mb ${selected && selected.list === 'dep' ? '' : 'off'}" data-a="plan">Plan Options...</span>` +
            `<span class="mb" data-a="sort">Sort...</span>` +
            `<span class="mb" data-a="post">Posting Mode</span>` +
            `<span class="mb" data-a="tmpl">Template...</span>`;     // 4.1.2: four buttons, no Clean Up
    }
    dep.querySelector('.vmenu').addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (!b || b.classList.contains('off')) return;
        const a = b.dataset.a;
        if (a === 'sort') {
            const set = (k) => () => { S.dep.sort = k; save(); renderDep(); };
            const rad = (k, label) => ({ label, radio: 's', on: S.dep.sort === k, act: set(k) });
            openMenu(b, 'Sort Menu', [rad('acid', 'ACID'), rad('dest', 'Destination'), rad('origin', 'Origin'), rad('ptime', 'P-Time')]);
        } else if (a === 'post') {
            S.dep.manual = !S.dep.manual;
            if (!S.dep.manual) for (const e of Object.values(S.dent)) if (e.area === 'manual') e.area = 'normal';
            save(); renderDep();
        } else if (a === 'tmpl') {
            openTemplate(selected && selected.list === 'dep' ? depRows.get(selected.gufi) : null);
        } else if (a === 'plan' && selected && selected.list === 'dep') {
            planOptions(b, depRows.get(selected.gufi), 'dep');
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
            `<span class="c c-pt">${NEW ? 'P-Time' : 'P Time'}</span>` +
            `<span class="c c-id">Flight ID</span>` +
            `<span class="c c-ed ${depShowEdct() ? '' : 'none'}">EDCT</span>` +
            `<span class="c c-hb"></span>` +
            `<span class="c c-ty ${S.dep.type ? '' : 'closed'}" data-h="type">${S.dep.type ? 'Type' : 'T'}</span>` +
            `<span class="c c-alt">Alt.</span>` +
            `<span class="c c-cd ${S.dep.code ? '' : 'closed'}" data-h="code">${S.dep.code ? 'Code' : 'C'}</span>` +
            (depTfmCol() ? `<span class="c c-t"></span>` : '') +     // 4.1.3.5: no header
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
            `<span class="c c-alt"><span class="alt ${r.nonRvsm ? 'nonrvsm' : ''}" data-k="alt">${esc(depAlt(r))}</span></span>` +
            `<span class="c c-cd ${S.dep.code ? '' : 'closed'}">${S.dep.code ? esc(r.code || '') : ''}</span>` +
            (depTfmCol() ? `<span class="c c-t">${tfmCell(r, true)}</span>` : '') +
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
        const rows = liveRows(depRows, S.dent);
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
                    if (!e.poAck[p]) { e.poAck[p] = 1; sendFdata(g, e); }
                    else { e.poGone = e.poGone || {}; e.poGone[p] = 1; }
                }
            } else if (k === 'bk') {
                if (btn === 0) {
                    if (e.area === 'manual') { e.area = 'normal'; e.bk = ''; }
                    else e.bk = e.bk === 'N' ? '' : e.bk === 'C' ? '' : 'C';
                } else if (btn === 1 && list === 'acl') {
                    e.freq = !e.freq; if (e.bk === 'N') e.bk = '';
                    if (window.EramLink) EramLink.send('vci', { gufi: g, callsign: r ? r.acid : null, on: e.freq });
                }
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
            } else if (k === 'al') {
                const kind = kEl.dataset.al;
                if (btn === 0) { selected = { list, gufi: g }; if (!views.gpd.hidden) gpdShow(g, 'show', kind); }
                else if (btn === 1) { selected = { list, gufi: g }; openGpd(); gpdShow(g, 'all'); }
                else if (btn === 2 && r && r.probe && r.probe.list && (kind === 'R' || kind === 'Y')) {
                    ackMenu(kEl, r, e, kind);
                    return;
                }
            } else if (k === 'apr') {
                if (btn === 0 && r) { selected = { list, gufi: g }; openRouteMenu(r); }
                else if (btn === 1 && r) readout(r);
            } else if (k === 'tfm') {
                if ((btn === 0 || btn === 1) && r) { selected = { list, gufi: g }; openQuickView(r, kEl); }
            } else if (k === 'hd') {
                if (btn === 0) e.rtHold = !e.rtHold;
                else if (btn === 1 && r) { openPm('hold', r, list); return; }
                else if (btn === 2) {
                    openMenu(kEl, 'Cancel Hold Confirmation', [
                        { label: 'Cancel Hold', act: () => { delete e.hold; delete e.rtHold; save(); rerender(); } },
                        { label: 'Exit' },
                    ]);
                    return;
                }
            } else if (k === 'alt') {
                // IAFDOF manual coding (3.5.3): right-click cycles white, yellow, mustard.
                if (btn === 2 && list === 'acl' && S.acl.iafdof) e.iaf = ((e.iaf || 0) + 1) % 3;
                // Selecting the Altitude field opens the Altitude Menu (3.2.1.1).
                else if (btn === 0 && r) { selected = { list, gufi: g }; openPm('alt', r, list); }
                else if (btn === 0) selected = { list, gufi: g };
                else return;
            } else if (k === 'rmk') {
                if (btn === 0) { e.rmk = !e.rmk; e.rmkRead = true; }
            } else if (ev.target.closest('[data-hs]')) {
                // New (vEDST AclRow): the heading half opens the Heading menu, the speed half the
                // Speed menu. Old: the manual's in-place H/S edit.
                const part = ev.target.closest('[data-hpart]');
                if (btn === 0 && NEW && r) { selected = { list, gufi: g }; openPm(part && part.dataset.hpart === 'h' ? 'hdg' : 'spd', r, list); return; }
                if (btn === 0) e.hsEdit = !e.hsEdit;
                else if (btn === 2) { delete e.sh; delete e.ss; }
                else if (btn === 1) { const open = !(S.acl.hOpen || S.acl.sOpen); S.acl.hOpen = S.acl.sOpen = open; }
            } else if (k === 'rt') {
                // ACL: a left click in the Route field (or the remarks shown there) opens the Route
                // Menu (101 3.1.3.10, 3.3.x step 1); the DL reaches it through Plan Options (7.x).
                if (btn === 1 && r) readout(r);
                else if (btn === 0 && list === 'acl' && r) { selected = { list, gufi: g }; openRouteMenu(r); }
                else if (btn === 0) selected = { list, gufi: g };
            } else if (k === 'ty') {
                if (btn === 0) selected = { list, gufi: g };
            } else return;
            save(); rerender();
            if (!views.gpd.hidden) gpdMenu();     // the GPD's Plan Options/Hold/Graphic follow the pick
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
                    sendFdata(g, e);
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
        // 3.3.3a: an aircraft on the other list is found there, and that list is raised.
        const other = list === 'acl' ? depRows : aclRows, olist = list === 'acl' ? 'dep' : 'acl';
        const oh = [...other.values()].find((r) => r.acid === v || (r.cid && r.cid.replace(/^0+/, '') === v.replace(/^0+/, '')) || r.code === v);
        if (oh) {
            selected = { list: olist, gufi: oh.gufi };
            showRaise(olist); save(); renderToolbar();
            (olist === 'acl' ? renderAcl : renderDep)();
            const el = views[olist].querySelector(`.row[data-g="${CSS.escape(oh.gufi)}"]`);
            if (el) el.scrollIntoView({ block: 'nearest' });
            return;
        }
        const cfg = list === 'acl' ? S.acl : S.dep;
        if (!cfg.adds.includes(v)) cfg.adds.push(v);
        if (cfg.adds.length > 30) cfg.adds.shift();
        save();
        (list === 'acl' ? pollAcl : pollDep)();
    }

    // ── Plans Display (TI 6110.101 ch. 6) ──────────────────────────────────
    // Current plans (FP readouts and messages) first, then trial plans. Menu per Figure 6-1;
    // Send AM and Send INT send a probed altitude or speed trial to the host (the linked scope);
    // Tools would read ERAM's restrictions and is grayed.
    const plans = makeView('plans', 'Plans Display', 'plans');
    plans.querySelector('.vaf').remove();
    plans.querySelector('.vhead').remove();
    let plansSel = null;            // the readout or trial picked in the Plans Display
    function plansMenu() {
        const on = plansSel ? '' : 'off';
        plans.querySelector('.vmenu').innerHTML =
            `<span class="mb ${on}" data-a="plan">Plan Options...</span>` +
            `<span class="mb ${on}" data-a="show">Show</span>` +
            `<span class="mb ${on}" data-a="showall">Show ${NEW ? 'ALL' : 'All'}</span>` +
            // New (vEDST PlansDisplayHeader): a downlink symbol and AM+Uplink (no data link
            // here, grayed), then Amend and Interim for Send AM and Send INT.
            (NEW ? '<span class="mb off dl" title="No CPDLC on our feeds">&#10849;</span><span class="mb off" title="No CPDLC on our feeds">AM+Uplink</span>' : '') +
            `<span class="mb ${trialSendable(plansSel, 'am') ? '' : 'off'}" data-a="sendam" title="Send the selected trial as an amendment${HOST() ? '' : '. ' + esc(NOHOST)}">${NEW ? 'Amend' : 'Send AM'}</span>` +
            `<span class="mb ${trialSendable(plansSel, 'int') ? '' : 'off'}" data-a="sendint" title="${HOST() ? 'Send the selected altitude trial as an interim altitude' : esc(NOHOST)}">${NEW ? 'Interim' : 'Send INT'}</span>` +
            `<span class="mb off">Tools...</span>` +
            `<span class="mb" data-a="tmpl">Template...</span>` +
            `<span class="mb ${plansSel && plansSel.r ? '' : 'off'}" data-a="icao" title="Append the ICAO flight plan items">ICAO</span>` +
            `<span class="mb gap" data-a="clean">Clean Up</span>`;
    }
    plans.querySelector('.vmenu').addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (!b || b.classList.contains('off')) return;
        const a = b.dataset.a;
        const r = plansSel && (aclRows.get(plansSel.gufi) || depRows.get(plansSel.gufi) || plansSel.r);
        if (a === 'clean') { readouts.length = 0; trials.length = 0; plansSel = null; gpd.trial = null; sendTrial(); drawGpd(); renderPlans(); }
        else if (a === 'icao' && plansSel) { plansSel.icao = true; renderPlans(); }
        else if (a === 'sendam' || a === 'sendint') sendTrialAm(plansSel, a === 'sendint' ? 'int' : 'am');
        else if (a === 'tmpl') openTemplate(r || null);
        else if (a === 'plan' && r) planOptions(b, r, depRows.has(r.gufi) && !aclRows.has(r.gufi) ? 'dep' : 'acl');
        else if (a === 'show' && r) { openGpd(); gpdShow(r.gufi, 'show'); }
        else if (a === 'showall' && r) { openGpd(); gpdShow(r.gufi, 'all'); }
    });
    // Readout lines after Figure 6-1: CID ACID(sector) TYPE CODE SPD FIX TIME ALT, then the route.
    function readout(r) {
        if (!r) return;
        readouts.unshift({ t: zNow(), gufi: r.gufi, acid: r.acid, r: Object.assign({}, r), icao: false });
        if (readouts.length > 30) readouts.pop();
        showPlans(); renderPlans(); renderToolbar();
    }
    function readoutText(ro) {
        const r = ro.r;
        const sec = r.ctl ? (r.ctl.startsWith(FAC + '/') ? r.ctl.slice(4) : (letter(r.ctl.split('/')[0]) || r.ctl.split('/')[0]) + (r.ctl.split('/')[1] || '')) : '';
        const spd = r.reqSpd != null ? String(r.reqSpd) : r.gs != null ? String(r.gs) : '';
        const fix = r.coordFix || r.orig || '';
        const tim = r.pTime ? 'P' + hhmm(r.pTime) : r.coordTime ? 'E' + r.coordTime : '';
        let route = fieldRoute(r);
        if (r.dest && !route.toUpperCase().includes(String(r.dest).toUpperCase())) route += (route ? '.' : '') + r.dest;
        const lines = [
            [`${pad3(r.cid)} ${r.acid || ''}${sec ? '(' + sec + ')' : ''}`, r.type || '', r.code || '', spd, fix, tim, r.alt || ''].filter(Boolean).join(' '),
            route,
        ];
        if (r.remarks) lines.push(r.tmi ? `${r.tmi} ${r.remarks}` : r.remarks);
        if (ro.icao && r.icao) lines.push(...icaoLines(r));
        return lines.join('\n');
    }
    // ICAO 2012 items 7, 9, 10 and 18 from what SFDPS publishes.
    function icaoLines(r) {
        const i = r.icao || {};
        const m = /\b([A-Z][A-Z0-9]{1,3})\b/.exec(String(r.type || '').replace(/^[A-Z]\//, ''));
        const it18 = [
            i.pbn && 'PBN/' + i.pbn, i.nav && 'NAV/' + i.nav, i.dat && 'DAT/' + i.dat, i.sel && 'SEL/' + i.sel,
            i.code && 'CODE/' + i.code, i.reg && 'REG/' + i.reg, i.per && 'PER/' + i.per, i.alt && 'ALTN/' + i.alt,
        ].filter(Boolean).join(' ');
        return [`-${r.acid || ''}-${r.rules === 'VFR' ? 'V' : 'I'}${i.typ ? String(i.typ)[0] : ''}`,
            `-${m ? m[1] : ''}/${i.wake || ''}-${i.com || ''}/${i.sur || ''}`,
            it18 ? '-' + it18 : ''].filter(Boolean);
    }
    function trialText(tr) {
        const lines = [tr.desc + (tr.sent ? '  (' + tr.sent + ')' : '')];
        const res = tr.res;
        if (tr.note) lines.push(tr.note);
        else if (!res) lines.push('probing...');
        else if (!res.ok) lines.push(`Aircraft not probed: ${res.reason}`);
        else {
            const list = res.list || [];
            if (!list.length) lines.push('No conflicts');
            for (const c of list) lines.push(`${c.kind === 'R' ? 'R' : 'Y'} ${(c.acid || '').padEnd(8)} ${hhmm(c.start)}Z (${Math.round(c.startSec / 60)}) ${c.minNm} NM ${c.vertFt} ft`);
            lines.push(`Current plan: ${res.current.r} red, ${res.current.y} yellow`);
        }
        return lines.join('\n');
    }
    function renderPlans() {
        plansMenu();
        const b = plans.querySelector('.vbody');
        const cur = readouts.map((ro, i) => ro.msg
            ? `<div class="ro ${plansSel === ro ? 'sel' : ''}" data-ro="${i}"><div class="rh"><span>${esc(ro.hd || `${ro.acid || ''}  ${ro.t}`)}</span></div><span class="${esc(ro.cls || '')}">${esc(ro.msg)}</span></div>`
            : `<div class="ro ${plansSel === ro ? 'sel' : ''}" data-ro="${i}"><div class="rh"><span>FP READOUT ${esc(ro.t)}</span></div>${esc(readoutText(ro))}</div>`).join('');
        const tri = trials.map((tr, i) => {
            const res = tr.res;
            const cls = res && res.ok ? (res.r ? 'red' : res.y ? 'yel' : '') : res ? 'brown' : '';
            if (NEW) {
                // vEDST PlansDisplayTable: CID ACID in green, the plan text, and a two-minute
                // countdown box that turns red at 0:00.
                const left = Math.max(0, Math.round(((tr.at || 0) + 120000 - Date.now()) / 1000));
                return `<div class="ro trial nrow ${cls} ${plansSel === tr ? 'sel' : ''}" data-tr="${i}"><div class="rh"><span>${esc(pad3(tr.cid))} ${esc(tr.id)}</span></div>` +
                    `<span class="ntx">${esc(trialText(tr)).toUpperCase()}</span><span class="nexp ${left ? '' : 'gone'}">${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</span></div>`;
            }
            return `<div class="ro trial ${cls} ${plansSel === tr ? 'sel' : ''}" data-tr="${i}"><div class="rh"><span>${esc(pad3(tr.cid))} ${esc(tr.id)}  ${esc(tr.t)}</span></div>${esc(trialText(tr))}</div>`;
        }).join('');
        b.innerHTML = (cur || tri) ? cur + (tri ? (NEW ? '' : '<div class="pdh">Trial Plans</div>') + tri : '')
            : '<div class="empty">Middle-click a Flight ID or Route, or select an entry and press Show. Trial plans from Plan Options post here.</div>';
        renderToolbar();
    }
    // New look: the trial countdowns tick once a second without redrawing the plans.
    if (NEW) setInterval(() => {
        if (plans.hidden) return;
        plans.querySelectorAll('.nrow[data-tr]').forEach((el) => {
            const tr = trials[+el.dataset.tr], x = el.querySelector('.nexp');
            if (!tr || !x) return;
            const left = Math.max(0, Math.round(((tr.at || 0) + 120000 - Date.now()) / 1000));
            x.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
            x.classList.toggle('gone', !left);
        });
    }, 1000);
    plans.querySelector('.vbody').addEventListener('click', (e) => {
        const ro = e.target.closest('[data-ro]'), tr = e.target.closest('[data-tr]');
        const it = ro ? readouts[+ro.dataset.ro] : tr ? trials[+tr.dataset.tr] : null;
        if (!it) return;
        plansSel = plansSel === it ? null : it;
        if (plansSel && !plansSel.r) plansSel.r = aclRows.get(it.gufi) || depRows.get(it.gufi) || null;
        renderPlans();
    });
    // 6.1.3: a right-click on a plan's ID line removes that plan.
    plans.querySelector('.vbody').addEventListener('contextmenu', (e) => {
        const h = e.target.closest('.rh');
        e.preventDefault();
        if (!h) return;
        const ro = h.closest('[data-ro]'), tr = h.closest('[data-tr]');
        const it = ro ? readouts[+ro.dataset.ro] : tr ? trials[+tr.dataset.tr] : null;
        if (!it) return;
        const list = ro ? readouts : trials;
        list.splice(list.indexOf(it), 1);
        if (plansSel === it) plansSel = null;
        if (tr && gpd.trial && gpd.trial.id === it.id && gpd.trial.gufi === it.gufi) { gpd.trial = null; sendTrial(); drawGpd(); }
        renderPlans();
    });

    // ── Conflict acknowledge and Plan Options menus ────────────────────────
    function ackMenu(anchor, r, e, kind) {
        const mine = (r.probe.list || []).filter((c) => c.kind === kind);
        e.ack = e.ack || {};
        const set = (c, v) => { if (v) e.ack[c.acid + kind] = 1; else delete e.ack[c.acid + kind]; save(); renderAcl(); drawGpd(); };
        openMenu(anchor, `Conflict Acknowledge  ${r.acid || ''}`, [
            ...mine.map((c) => ({
                label: `${e.ack[c.acid + kind] ? 'Unack' : 'Ack  '}  ${(c.acid || '').padEnd(8)} ${hhmm(c.start)}Z  ${c.minNm} NM`,
                act: () => set(c, !e.ack[c.acid + kind]),
            })),
            '-',
            { label: 'Acknowledge All', act: () => { for (const c of mine) e.ack[c.acid + kind] = 1; save(); renderAcl(); drawGpd(); } },
        ]);
    }

    // Plan Options (TI 6110.101 3.2.1; DEP 3.4.1). Delete works only with no red or yellow alert.
    function planOptions(anchor, r, list) {
        if (!r) return;
        list = list || 'acl';
        const e = entOf(list === 'dep' ? 'dep' : 'acl', r.gufi);
        const p = r.probe || {};
        const rerender = () => { save(); (list === 'dep' ? renderDep : renderAcl)(); renderToolbar(); if (list === 'gpd') drawGpd(); };
        const del = () => { e.del = true; if (selected && selected.gufi === r.gufi) selected = null; rerender(); };
        const keep = { label: 'Keep', on: !!e.kept, act: () => { e.kept = !e.kept; rerender(); } };
        const items = list === 'gpd' ? [
            // Fig 5-6: the GPD's own list (Trial Departure and Resubmit, no Keep).
            { label: 'Altitude...', act: () => openPm('alt', r, 'acl') },
            { label: 'Speed...', act: () => openPm('spd', r, 'acl') },
            { label: 'Route...', act: () => openRouteMenu(r) },
            { label: 'Previous Route...', off: !prevRouteOf(r), act: () => openPm('prev', r, 'acl') },
            e.stop ? { label: 'Resume Probe...', act: () => { delete e.stop; note(r, 'Probe resumed'); rerender(); } }
                : { label: 'Stop Probe...', off: !!p.x, act: () => openPm('stop', r, 'acl') },
            { label: 'Trial Restrictions...', off: true },
            { label: 'Trial Departure...', off: true },
            { label: 'Resubmit', off: true },
            { label: 'Plans', act: () => readout(r) },
            { label: 'Delete', off: !!(p.r || p.y) && !e.stop, act: del },
            { label: 'Exit' },
        ] : list === 'dep' ? [
            { label: 'Altitude...', act: () => openPm('alt', r, list) },
            { label: 'Route...', act: () => openRouteMenu(r) },
            { label: 'Previous Route...', off: !prevRouteOf(r), act: () => openPm('prev', r, list) },
            { label: 'Trial Departure...', off: true },
            keep,
            { label: 'Delete', act: del },
            { label: 'Exit' },
        ] : [
            { label: 'Altitude...', act: () => openPm('alt', r, list) },
            { label: 'Speed...', act: () => openPm('spd', r, list) },
            { label: 'Route...', act: () => openRouteMenu(r) },
            { label: 'Previous Route...', off: !prevRouteOf(r), act: () => openPm('prev', r, list) },
            e.stop ? { label: 'Resume Probe...', act: () => { delete e.stop; note(r, 'Probe resumed'); rerender(); } }
                : { label: 'Stop Probe...', off: !!p.x, act: () => openPm('stop', r, list) },
            { label: 'Trial Restrictions...', off: true },
            { label: 'Plans', act: () => readout(r) },
            keep,
            { label: 'Delete', off: !!(p.r || p.y) && !e.stop, act: del },
            { label: 'Exit' },
        ];
        openMenu(anchor, 'Plan Options Menu', items.filter((it) => it.label !== 'Exit'), true, `${pad3(r.cid)} ${r.acid || ''}`);
    }

    // ── Route Menu: Apply ATC Preferred Route (TI 6110.101 3.2.1.2) ─────────
    const routeV = makeView('route', 'Route Menu', 'routemenu menuv');
    routeV.querySelector('.vaf').remove();
    routeV.querySelector('.vhead').remove();
    routeV.hidden = true; S.views.route.hidden = true;
    let routeFor = null, routeTab = 'elig', routeData = null, routeFix = null, routeMode = 'trial';
    // The bottom row of buttons (Figs 3-25, 3-28): Flight Data, Previous Route, TFM Reroute Menu, Exit.
    function routeMenuBar() {
        const r = routeFor;
        if (NEW) {
            // vEDST RouteMenu: blue FLIGHT DATA and PREVIOUS ROUTE, a black TFM REROUTE MENU, no
            // Exit (the title bar's X closes it).
            routeV.querySelector('.vmenu').innerHTML =
                `<span class="nb blue" data-a="fd">FLIGHT DATA</span>` +
                `<span class="nb blue ${r && prevRouteOf(r) ? '' : 'off'}" data-a="prev">PREVIOUS ROUTE</span>` +
                `<span class="nb black ${r && tfmState(r) === 'cyan' ? '' : 'off'}" data-a="tfm">TFM REROUTE MENU</span>`;
            return;
        }
        routeV.querySelector('.vmenu').innerHTML =
            `<span class="pb" data-a="fd">Flight Data</span>` +
            `<span class="pb ${r && prevRouteOf(r) ? '' : 'off'}" data-a="prev">Previous Route</span>` +
            `<span class="pb ${r && tfmState(r) === 'cyan' ? '' : 'off'}" data-a="tfm" title="${r && tfmState(r) === 'cyan' ? '' : 'No pending TFM reroute'}">TFM Reroute Menu</span>` +
            `<span class="pb" data-a="exit">Exit</span>`;
    }
    function closeRouteMenu() { routeV.hidden = true; S.views.route.hidden = true; save(); }
    routeV.appendChild(routeV.querySelector('.vmenu'));
    routeMenuBar();
    routeV.querySelector('.vmenu').addEventListener('click', (ev) => {
        const b = ev.target.closest('[data-a]');
        if (!b || b.classList.contains('off')) return;
        if (b.dataset.a === 'exit') closeRouteMenu();
        else if (b.dataset.a === 'fd' && routeFor) readout(routeFor);
        else if (b.dataset.a === 'tfm' && routeFor) { const r = routeFor; closeRouteMenu(); openRerouteMenu(r); }
        else if (b.dataset.a === 'prev' && routeFor) openPm('prev', routeFor, depRows.has(routeFor.gufi) && !aclRows.has(routeFor.gufi) ? 'dep' : 'acl');
    });
    function equipSuffix(type) {
        const m = /\/([A-Z])$/.exec(String(type || '').toUpperCase());
        return m ? m[1] : '';
    }
    async function openRouteMenu(r) {
        routeFor = r; routeData = null; routeTab = 'elig'; routeFix = null;
        routeMode = depRows.has(r.gufi) && !aclRows.has(r.gufi) ? 'amend' : 'trial';
        routeV.hidden = false; S.views.route.hidden = false; routeV.style.zIndex = ++zTop; save();
        routeMenuBar(); renderRouteMenu();
        routeFixes(r).then((f) => { if (routeFor === r) { routeFix = f; renderRouteMenu(); } });
        if (!r.orig || !r.dest) return;
        const q = new URLSearchParams({ dep: r.orig, arr: r.dest, route: r.route || '' });
        if (r.assigned) q.set('alt', String(Math.round(r.assigned / 100)));
        if (r.reqSpd) q.set('tas', String(r.reqSpd));
        const eq = equipSuffix(r.type);
        if (eq) q.set('equip', eq);
        try {
            const res = await fetch('/api/tfm/prd?' + q, { cache: 'no-store' });
            const j = await res.json();
            if (routeFor === r) { routeData = res.ok ? j : { error: j.error || res.status }; renderRouteMenu(); }
        } catch (err) {
            if (routeFor === r) { routeData = { error: err.message }; renderRouteMenu(); }
        }
    }
    function renderRouteMenu() {
        const r = routeFor;
        const b = routeV.querySelector('.vbody');
        if (!r) { b.innerHTML = ''; return; }
        let list = '';
        if (!routeData) list = '<div class="empty">Loading preferred routes...</div>';
        else if (routeData.error) list = `<div class="empty">${esc(routeData.error)}</div>`;
        else {
            const prefs = (routeData.prefs || []).filter((p) => routeTab === 'all' || p.eligible);
            list = prefs.length ? prefs.map((p, i) =>
                `<div class="apr ${p.eligible ? '' : 'inel'}" data-apr="${i}" title="${esc([p.type, p.altitude, p.aircraft, p.hours].filter(Boolean).join(' · '))}">` +
                `<span class="arw">${p.eligible ? '&rarr;' : ' '}</span>${esc(p.route)}` +
                (p.eligible ? (p.level === 'match' ? ' <span class="dim">(on it)</span>' : '') : ` <span class="dim">(${esc((p.problems || []).join(', '))})</span>`) +
                `</div>`).join('')
                : `<div class="empty">${(routeData.prefs || []).length ? 'No eligible preferred route. See All.' : `No National Preferred Route for ${esc(r.orig)}-${esc(r.dest)}.`}</div>`;
        }
        const dep = depRows.has(r.gufi) && !aclRows.has(r.gufi);
        // Direct-to-Fix (3.2.1.2): the route in a box, then its fixes ahead, ten to a column.
        let dct;
        if (dep) dct = '<div class="pmi off" title="Departure List plans have no fixes ahead">&nbsp;</div>';
        else if (routeFix == null) dct = '<div class="pmi off">...</div>';
        else {
            const cols = [];
            for (let i = 0; i < routeFix.length; i += 10) cols.push(routeFix.slice(i, i + 10));
            dct = `<div class="dct">` + cols.map((c) => `<div class="dcol">` + c.map((f) =>
                `<div class="dfx" data-dct="${esc(f.id)}" title="${esc(f.nm + ' NM' + (f.eta ? ', ' + f.eta + 'Z' : ''))}">${esc(f.id)}</div>`).join('') + `</div>`).join('') + `</div>`;
        }
        if (NEW) {
            routeV.querySelector('.tt').textContent = `ROUTE MENU ${r.acid || ''}`;
            const fixes = dep || routeFix == null ? '' : routeFix.map((f) =>
                `<span class="ndct" data-dct="${esc(f.id)}" title="${esc(f.nm + ' NM' + (f.eta ? ', ' + f.eta + 'Z' : ''))}">${esc(f.id)}</span>`).join('');
            b.innerHTML =
                `<div class="nrow2"><span class="nb ${dep ? 'off' : routeMode === 'trial' ? 'selected' : ''}" data-rm="trial">TRIAL PLAN</span>` +
                `<span class="nb ${routeMode === 'amend' ? 'selected' : ''}" data-rm="amend" title="Amend the route in this window only (a reload or a new route from SWIM replaces it)">AMEND</span>` +
                `<span class="nsp"></span><span class="nb off" title="No CPDLC on our feeds">UPLINK</span><span class="nb off">CAR</span><span class="nb off">X RES</span>` +
                `<span class="nb" data-hold="1">HOLD DATA</span></div>` +
                `<div class="nseg">CURRENT RTE EDIT AREA</div>` +
                `<div class="ninp"><input class="rmin" maxlength="200" spellcheck="false" value="${esc(fieldRoute(r))}"></div>` +
                `<div class="nrow2 ntop"><span class="nb blue off" title="${esc(RO)}">INCLUDE PAR</span><span class="nb blue off" title="${esc(RO)}">APPEND *</span><span class="nb blue off" title="${esc(RO)}">APPEND &#8853;</span></div>` +
                `<div class="nseg">DIRECT-TO-FIX</div>` +
                `<div class="nroute">${esc(fieldRoute(r))}</div>` +
                `<div class="ndcts">${fixes}</div>` +
                `<div class="nseg" title="National Preferred Routes stand in for facility APRs">APR</div>` +
                `<div class="nrow2"><span class="nb black ${routeTab === 'elig' ? 'sel2' : ''}" data-tab="elig">ELIGIBLE</span>` +
                `<span class="nb black ${routeTab === 'all' ? 'sel2' : ''}" data-tab="all">ALL</span></div>` +
                `<div class="rml npref">${list}</div>`;
            skinScroll(b.querySelector('.rml'), { side: 'right', auto: true });
            return;
        }
        b.innerHTML =
            `<div class="pmid">${esc(r.acid || '')} ${esc(r.type || '')}</div>` +
            `<div class="pmrow pmsplit rmtop"><span class="pb ${dep ? 'off' : routeMode === 'trial' ? 'on' : ''}" data-rm="trial">Trial Plan</span>` +
            `<span class="pb ${routeMode === 'amend' ? 'on' : ''}" data-rm="amend" title="Amend the route in this window only (a reload or a new route from SWIM replaces it)">Amend</span></div>` +
            `<input class="rmin" maxlength="200" spellcheck="false" value="${esc(fieldRoute(r))}" title="${routeMode === 'amend' ? 'Type the new route and press Enter to amend' : 'Type a fix and press Enter for a direct-to trial'}">` +
            `<div class="hrule"></div>` +
            `<div class="rmck off" title="${esc(RO)}"><span class="ckb"></span>Include PAR</div>` +
            `<div class="rmck off" title="${esc(RO)}"><span class="ckb"></span>Append *<span class="ckb sp"></span>Append &#8853;</div>` +
            `<div class="hrule"></div>` +
            `<div class="rmh">Direct-to-Fix</div>` +
            `<div class="rmbox">${esc(fieldRoute(r))}</div>${dct}` +
            `<div class="hrule"></div>` +
            `<div class="rmh" title="National Preferred Routes stand in for facility APRs. In Trial Plan one is drawn on the GPD as a trial; in Amend it becomes the route (this window only).">Apply ATC Preferred Route</div>` +
            `<div class="rmtabs"><span data-tab="elig" class="${routeTab === 'elig' ? 'on' : ''}">ELIGIBLE</span>` +
            `<span data-tab="all" class="${routeTab === 'all' ? 'on' : ''}">ALL</span></div>` +
            `<div class="rml">${list}</div>`;
        skinScroll(b.querySelector('.rml'), { side: 'right', auto: true });
    }
    routeV.querySelector('.vbody').addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' || !ev.target.classList.contains('rmin') || !routeFor) return;
        const typed = ev.target.value.trim().toUpperCase();
        if (routeMode === 'amend') {
            if (!typed) { ev.target.select(); return; }
            amendRoute(routeFor, typed); closeRouteMenu();
            return;
        }
        const v = typed.split(/[.\s]+/).filter(Boolean).pop() || '';
        if (!/^[A-Z0-9]{2,12}$/.test(v)) { ev.target.select(); return; }
        const r = routeFor;
        runTrial(r, { fix: v }, `Direct ${v}`, { amend: { route: directRoute(r, v) } });
    });
    routeV.querySelector('.vbody').addEventListener('click', async (ev) => {
        const m = ev.target.closest('[data-rm]');
        if (m && !m.classList.contains('off')) { routeMode = m.dataset.rm; renderRouteMenu(); return; }
        if (ev.target.closest('[data-hold]') && routeFor) { const r = routeFor; openPm('hold', r, depRows.has(r.gufi) && !aclRows.has(r.gufi) ? 'dep' : 'acl'); return; }
        const d = ev.target.closest('[data-dct]');
        if (d && routeFor) {
            const r = routeFor, fx = d.dataset.dct;
            if (routeMode === 'amend') { amendRoute(r, directRoute(r, fx)); closeRouteMenu(); }
            else runTrial(r, { fix: fx }, `Direct ${fx}`, { amend: { route: directRoute(r, fx) } });
            return;
        }
        const t = ev.target.closest('[data-tab]');
        if (t) { routeTab = t.dataset.tab; renderRouteMenu(); return; }
        const a = ev.target.closest('[data-apr]');
        if (!a || !routeData || !routeFor) return;
        const prefs = (routeData.prefs || []).filter((p) => routeTab === 'all' || p.eligible);
        const p = prefs[+a.dataset.apr];
        if (!p) return;
        for (const el of routeV.querySelectorAll('.apr.sel')) el.classList.remove('sel');
        a.classList.add('sel');
        const r = routeFor;
        const full = `${r.orig || ''}..${p.route}..${r.dest || ''}`.replace(/^\.\.|\.\.$/g, '');
        if (routeMode === 'amend') { amendRoute(r, full); closeRouteMenu(); return; }
        // A route trial is drawn on the GPD and probed along the route: the trial track joins it
        // at the nearest segment and flies its points at the present ground speed.
        const q = new URLSearchParams({ route: p.route, orig: r.orig || '', dest: r.dest || '' });
        let pts = [];
        try {
            const res = await fetch('/api/tfm/route-resolve?' + q);
            const j = await res.json();
            pts = (j.pts || []).map((x) => [x[0], x[1], x[2]]);
        } catch (err) { pts = []; }
        const tr = await runTrial(r, pts.length ? { path: pathParam(pts) } : null, `Route ${r.orig}..${p.route}..${r.dest}`,
            Object.assign({ amend: { route: full } }, pts.length ? {} : { note: 'Route could not be resolved, so it was not probed' }));
        gpd.trial = { gufi: r.gufi, id: tr.id, route: p.route, pts };
        sendTrial(); renderPlans();
        openGpd(); gpdShow(r.gufi, 'show');
    });

    // ── TFM Quick View and TFM Reroute Menu (TI 6110.101 3.2.10-3.2.11) ─────
    // The pending reroute line runs from the divergent fix to the convergent fix: fixes on the
    // current route in white, fixes off it in cyan, the protected segment between yellow chevrons
    // (Figs 3-55/3-56). Apply Reroute amends the route in this page (route amendments row), Reject
    // takes the T away; neither reaches ERAM, which SWIM cannot write to.
    function rrLine(r, list) {
        const cur = new Set(RR.elems(fieldRoute(r)));
        const span = RR.protectedSpan(list, r.tfm.req);
        return RR.pieces(list).map((p, i) => {
            const on = cur.has(p.e) && !RR.isAwy(p.e);
            const prevOn = i > 0 && cur.has(list[i - 1]) && !RR.isAwy(list[i - 1]);
            const sep = p.sep ? `<span class="${on && prevOn ? '' : 'cy'}">${p.sep}</span>` : '';
            const open = span && span[0] === i ? '<span class="chev">&#x27A4;</span>' : '';
            const close = span && span[1] === i ? '<span class="chev">&#x2B9C;</span>' : '';
            return sep + open + `<span class="${on ? '' : 'cy'}">${esc(p.e)}</span>` + close;
        }).join('');
    }
    function rrTitle(r) { return `${r.acid || ''} ${(r.type || '').replace(/^[A-Z]\//, '')}`.trim(); }
    function rrMerge(r) { return RR.merge(fieldRoute(r), r.tfm.route); }
    function rrUnable(r) {
        if (!rrMerge(r).seg.length) return 'No Fixes Remaining';
        return null;
    }
    function applyReroute(r) {
        const m = rrMerge(r);
        tfmDone.set(r.gufi, 'applied');
        amendRoute(r, m.route);
    }
    const qvV = makeView('tfmqv', 'TFM Quick View', 'tfmqv menuv');
    qvV.querySelectorAll('.vtitle .mm, .vtitle .min').forEach((n) => n.remove());
    qvV.querySelector('.vaf').remove(); qvV.querySelector('.vhead').remove(); qvV.querySelector('.vmenu').remove();
    qvV.hidden = true; S.views.tfmqv.hidden = true;
    let qvFor = null;
    function closeQv() { qvV.hidden = true; S.views.tfmqv.hidden = true; qvFor = null; save(); }
    function openQuickView(r) {
        const why = rrUnable(r);
        if (why) { raShow([why]); return; }
        qvFor = r;
        qvV.querySelector('.tt').textContent = `TFM Quick View: ${rrTitle(r)}`;
        qvV.querySelector('.vbody').innerHTML =
            `<div class="qvl">${rrLine(r, rrMerge(r).seg)}</div>` +
            `<div class="pmrow pmsplit"><span class="pb" data-q="rr">TFM Reroute Menu</span><span class="pb" data-q="apply">Apply Reroute</span><span class="pb qx" data-q="exit">Exit</span></div>`;
        qvV.hidden = false; S.views.tfmqv.hidden = false; qvV.style.zIndex = ++zTop; save();
    }
    qvV.querySelector('.vbody').addEventListener('click', (ev) => {
        const b = ev.target.closest('[data-q]');
        if (!b || !qvFor) return;
        const r = qvFor;
        closeQv();
        if (b.dataset.q === 'rr') openRerouteMenu(r);
        else if (b.dataset.q === 'apply') applyReroute(r);
    });

    const rrV = makeView('tfmrr', 'TFM Reroute', 'tfmrr menuv');
    rrV.querySelectorAll('.vtitle .mm, .vtitle .min').forEach((n) => n.remove());
    rrV.querySelector('.vaf').remove(); rrV.querySelector('.vhead').remove(); rrV.querySelector('.vmenu').remove();
    rrV.hidden = true; S.views.tfmrr.hidden = true;
    let rrFor = null, rrMode = 'trial', rrFixes = null, rrAsk = null;
    function closeRr() { rrV.hidden = true; S.views.tfmrr.hidden = true; rrFor = null; rrAsk = null; save(); }
    function openRerouteMenu(r) {
        const why = rrUnable(r);
        if (why) { raShow([why]); return; }
        rrFor = r; rrMode = 'trial'; rrFixes = null; rrAsk = null;
        rrV.querySelector('.tt').textContent = `TFM Reroute: ${rrTitle(r)}`;
        renderRr();
        rrV.hidden = false; S.views.tfmrr.hidden = false; rrV.style.zIndex = ++zTop; save();
        if (aclRows.has(r.gufi)) routeFixes(r).then((f) => { if (rrFor === r) { rrFixes = f; renderRr(); } });
    }
    function renderRr() {
        const r = rrFor;
        if (!r) return;
        const m = rrMerge(r), t = r.tfm;
        const cur = RR.elems(fieldRoute(r));
        const conf = t.req && RR.conforms(fieldRoute(r), t.req);
        const curLine = conf ? rrLineWhite(cur, t.req) : esc(RR.join(cur));
        const reqSet = new Set(RR.elems(t.req));
        const fixes = (rrFixes || []).map((f) => f.id);
        const ahead = fixes.length ? fixes : RR.elems(m.route).filter((e) => !RR.isAwy(e) && !RR.isProc(e) && e !== '/').slice(1);
        const inp = rrV.querySelector('.rrin');
        const typed = inp ? inp.value : m.route;
        rrV.querySelector('.vbody').innerHTML =
            `<div class="pmrow pmsplit rmtop"><span class="pb ${rrMode === 'trial' ? 'on' : ''}" data-r="trial">Trial Plan</span>` +
            `<span class="pb ${rrMode === 'amend' ? 'on' : ''}" data-r="amend">Amend</span></div>` +
            `<div class="rmh">Current Route</div><div class="rrcur">${curLine}</div>` +
            `<div class="hrule"></div>` +
            `<div class="rmh">Pending TFM Reroute: ${esc(t.tmi || '')}</div>` +
            `<div class="qvl">${rrLine(r, m.seg)}</div>` +
            `<input class="rrin" maxlength="300" spellcheck="false" value="${esc(typed)}">` +
            (rrFixes && rrFixes.length && m.div && !fixes.includes(m.div) ? '<div class="rrwarn">WARNING: Flight Beyond Divergent Fix</div>' : '') +
            `<div class="pmrow"><span class="pb" data-r="apply">Apply Reroute</span></div>` +
            `<div class="hrule"></div>` +
            `<div class="rmh">Direct-to-Fix</div>` +
            `<div class="rrdct">${ahead.map((f) => { const c = reqSet.has(f) ? '<span class="chev">&#x27A4;</span>' : '<span class="chev"> </span>'; return `<div class="dfx" data-d="${esc(f)}">${c}${esc(f)}${reqSet.has(f) ? '<span class="chev">&#x2B9C;</span>' : ''}</div>`; }).join('')}</div>` +
            `<div class="pmrow pmsplit"><span class="rjw"><span class="pb" data-r="reject">Reject</span>${rrAsk ? rrAskHtml() : ''}</span>` +
            `<span class="pb" data-r="route">Route Menu</span><span class="pb qx" data-r="exit">Exit</span></div>`;
    }
    function rrLineWhite(cur, req) {
        const span = RR.protectedSpan(cur, req);
        return RR.pieces(cur).map((p, i) => p.sep + (span && span[0] === i ? '&gt;' : '') + esc(p.e) + (span && span[1] === i ? '&lt;' : '')).join('');
    }
    function rrAskHtml() {
        const own = rrFor && ((rrFor.ctl || '') === `${FAC}/${SEC}` || (rrFor.ctl || '').endsWith('/' + SEC.replace(/^0/, '')));
        return own
            ? `<div class="rrask"><div class="mt">Reject Confirmation</div><div>Reject Pending Reroute?</div><div class="pmrow pmsplit"><span class="pb" data-r="yes">Yes</span><span class="pb" data-r="no">No</span></div></div>`
            : `<div class="rrask"><div class="mt">Reject Eligibility</div><div>INELIGIBLE: NOT YOUR CONTROL</div><div>Continue reject?</div><div class="pmrow pmsplit"><span class="pb" data-r="yes">Yes</span><span class="pb" data-r="no">No</span></div></div>`;
    }
    async function rrSend(r, route) {
        closeRr();
        if (rrMode === 'amend') { tfmDone.set(r.gufi, 'applied'); amendRoute(r, route); return; }
        // Trial Plan: the merged route is probed like an APR trial and posted to the Plans Display.
        const q = new URLSearchParams({ route, orig: r.orig || '', dest: r.dest || '' });
        let pts = [];
        try {
            const res = await fetch('/api/tfm/route-resolve?' + q);
            const j = await res.json();
            pts = (j.pts || []).map((x) => [x[0], x[1], x[2]]);
        } catch (err) { pts = []; }
        await runTrial(r, pts.length ? { path: pathParam(pts) } : null, `Reroute ${r.tfm.tmi || ''}`.trim(),
            Object.assign({ amend: { route }, reroute: true }, pts.length ? {} : { note: 'Route could not be resolved, so it was not probed' }));
        renderPlans();
    }
    rrV.querySelector('.vbody').addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' || !ev.target.classList.contains('rrin') || !rrFor) return;
        const v = ev.target.value.trim().toUpperCase();
        if (v) rrSend(rrFor, v);
    });
    rrV.querySelector('.vbody').addEventListener('click', (ev) => {
        const r = rrFor;
        if (!r) return;
        const d = ev.target.closest('[data-d]');
        if (d) { rrSend(r, directRoute(r, d.dataset.d)); return; }
        const b = ev.target.closest('[data-r]');
        if (!b) { if (rrAsk && !ev.target.closest('.rrask')) { rrAsk = null; renderRr(); } return; }
        const a = b.dataset.r;
        if (a === 'trial' || a === 'amend') { rrMode = a; renderRr(); }
        else if (a === 'apply') rrSend(r, (rrV.querySelector('.rrin').value || '').trim().toUpperCase() || rrMerge(r).route);
        else if (a === 'reject') { rrAsk = true; renderRr(); }
        else if (a === 'yes') { tfmDone.set(r.gufi, 'rejected'); note(r, `Pending reroute ${r.tfm.tmi || ''} rejected`.trim()); closeRr(); renderAcl(); renderDep(); }
        else if (a === 'no') { rrAsk = null; renderRr(); }
        else if (a === 'route') { closeRr(); openRouteMenu(r); }
        else if (a === 'exit') closeRr();
    });

    // ── Plan Options menus (TI 6110.101 3.2.1-3.2.2) ───────────────────────
    // Altitude, Speed, Previous Route, Stop Probe and Hold Data Menus share one movable view.
    // Trial Plan is the only working mode: a trial changes one thing and is probed by
    // /api/edst/trial (our straight-line probe), posted to the Plans Display as ACID.T<n>.
    // Amend, INT and Procedure are grayed: SWIM is read only, nothing can be sent to the host.
    // Stop Probe and hold data are kept in this browser only (a real D-side sends them to ERAM).
    const pmV = makeView('pm', '', 'pmenu menuv');
    pmV.querySelector('.vaf').remove();
    pmV.querySelector('.vhead').remove();
    pmV.querySelector('.vmenu').remove();
    pmV.hidden = true; S.views.pm.hidden = true;
    // New: vEDST's menus close from an X in the header (altMenu headerXCol, movableMenu).
    pmV.querySelector('.vtitle').insertAdjacentHTML('beforeend', '<span class="nx" data-nodrag title="Close">X</span>');
    pmV.querySelector('.nx').addEventListener('click', (ev) => { ev.stopPropagation(); closePm(); });
    const PM_TITLE = { alt: 'Altitude Menu', spd: 'Speed Menu', prev: 'Previous Route Menu', stop: 'Stop Probe Menu', hold: 'Hold Data Menu', hdg: 'Heading Information' };
    let pm = null;                  // { kind, r, list, fixes, hd, mach }
    const fixCache = new Map();     // gufi -> { at, fixes }
    async function routeFixes(r) {
        const c = fixCache.get(r.gufi);
        if (c && Date.now() - c.at < 60e3) return c.fixes;
        try {
            const res = await fetch('/api/edst/fixes?gufi=' + encodeURIComponent(r.gufi), { cache: 'no-store' });
            const j = await res.json();
            const fixes = res.ok ? (j.fixes || []) : [];
            fixCache.set(r.gufi, { at: Date.now(), fixes });
            return fixes;
        } catch (err) { return []; }
    }
    const entOf = (list, g) => { const m = list === 'dep' ? S.dent : S.ent; return m[g] || (m[g] = {}); };
    function closePm() { pmV.hidden = true; S.views.pm.hidden = true; pm = null; save(); }
    async function openPm(kind, r, list) {
        if (!r) return;
        // The Departure List's Altitude Menu opens in Amend: its Trial Plan and INT are grayed (4.2.1.1).
        pm = { kind, r, list: list || 'acl', fixes: null, mode: kind === 'alt' && list === 'dep' ? 'amend' : 'trial' };
        if (kind === 'hold') {
            const h = entOf(pm.list, r.gufi).hold;
            pm.hd = h ? Object.assign({}, h) : { fix: r.holding ? 'PP' : null, eta: null, dir: null, turns: 'RT', leg: null, efc: null };
        }
        if (kind === 'spd') {
            const s = String(r.spd || '').toUpperCase();
            pm.mach = /^M|^\./.test(s) || (!/^\d{3}/.test(s) && (r.rAlt || r.cleared || 0) >= 24000);
        }
        pmV.querySelector('.tt').textContent = PM_TITLE[kind];
        pmV.hidden = false; S.views.pm.hidden = false; pmV.style.zIndex = ++zTop; save();
        renderPm();
        if (kind === 'stop' || kind === 'hold') {
            const f = await routeFixes(r);
            if (pm && pm.r === r) { pm.fixes = f; renderPm(); }
        }
    }
    const curFl = (r) => Math.round(((r.cleared != null ? r.cleared : r.assigned) || r.rAlt || 10000) / 100);
    // 1,000 ft steps below FL410, 2,000 ft above (3.2.1.1); same rule as EdstTrial.AltitudeChoices.
    function altChoices(cur, each) {
        const up = (f) => (f >= 410 ? f + 20 : f + 10), dn = (f) => (f > 410 ? f - 20 : f - 10);
        const start = cur > 410 ? 410 + Math.round((cur - 410) / 20) * 20 : Math.round(cur / 10) * 10;
        const out = new Set([start]);
        let u = start, d = start;
        for (let i = 0; i < each; i++) { u = up(u); if (u <= 600) out.add(u); d = dn(d); if (d >= 10) out.add(d); }
        return [...out].sort((a, b) => b - a);
    }
    const pmBtn = (label, a, cls, tip) =>
        `<span class="pb ${cls || ''}" ${a ? `data-pa="${a}"` : ''}${tip ? ` title="${esc(tip)}"` : ''}>${esc(label)}</span>`;
    const RO = 'SWIM is read only: nothing can be sent to ERAM';
    // Each Plan Options menu as its figure draws it (Figs 3-24, 3-29, 3-30, 3-32, 3-54): the ACID
    // centered under the title, buttons with gray rules (the chosen one light gray), the choices
    // centered, Exit at the bottom right. Our notes are tooltips, not text in the menu.
    const PM_FIG_TITLE = { alt: 'Altitude Menu', spd: 'Speed Trial Plan Menu', prev: 'Previous Route Menu', stop: 'Stop Probe Menu', hold: 'HOLD DATA MENU', hdg: 'Heading Information' };
    function renderPm() {
        const b = pmV.querySelector('.vbody');
        if (!pm) { b.innerHTML = ''; return; }
        const r = pm.r, dep = pm.list === 'dep';
        pmV.querySelector('.tt').textContent = PM_FIG_TITLE[pm.kind];
        pmV.dataset.kind = pm.kind;
        const exit = `<div class="pmrow pmend">${pmBtn('Exit', 'exit')}</div>`;
        let html = '';
        pmV.classList.toggle('nmenu', NEW && (pm.kind === 'alt' || pm.kind === 'spd' || pm.kind === 'hold' || pm.kind === 'hdg'));
        pmV.dataset.kind = pm.kind;
        if (NEW && pm.kind === 'alt') {
            // vEDST AltMenu: ACID, TRIAL PLAN / AMEND, FP<alt>, PROCEDURE (grayed), seven
            // altitudes around the center (the wheel moves them), each with a T for a temporary
            // (interim) altitude while AMEND is picked.
            const cur = dep && r.reqAlt != null && !r.alt ? +String(shownAlt(r)).replace(/\D.*$/, '') || r.reqAlt : curFl(r);
            if (pm.center == null) pm.center = Math.max(40, Math.min(560, Math.round(cur / 10) * 10));
            const md = pm.mode === 'trial' ? 'trial' : 'amend';
            pmV.querySelector('.tt').textContent = r.acid || pad3(r.cid);
            html = `<div class="nar ${md === 'trial' ? 'selected' : ''} ${dep ? 'off' : ''}" data-pa="mode:trial">TRIAL PLAN</div>` +
                `<div class="nar ${md === 'amend' ? 'selected' : ''}" data-pa="mode:amend">AMEND</div>` +
                `<div class="nar off">FP${esc(String(shownAlt(r)).replace(/^0+(?=\d)/, ''))}</div>` +
                `<div class="nar off">${dep ? 'NO ALT' : 'PROCEDURE'}</div>` +
                `<input class="pmin nain" data-pin="alt" maxlength="7" value="" placeholder="" spellcheck="false">` +
                `<div class="nasel" data-wheel="alt">` + [30, 20, 10, 0, -10, -20, -30].map((d) => {
                    const fl = pm.center + d;
                    const bad = r.nonRvsm && fl >= 290 && fl <= 410;
                    return `<div class="narow"><span class="nacol ${fl === cur ? 'cur' : ''} ${bad ? 'off' : ''}" data-alt="${fl}">${String(fl).padStart(3, '0')}</span>` +
                        (dep ? '' : `<span class="natmp ${md === 'amend' ? '' : 'off'}" data-talt="${fl}" title="Temporary (interim) altitude">T</span>`) + `</div>`;
                }).join('') + `</div>`;
        } else if (pm.kind === 'hdg') {
            // vEDST HeadingMenu (New only): Amend / Scratchpad, Heading:, twelve rows of a heading,
            // heading+5 and the same turn left and right, Present Heading, Exit. The wheel moves
            // the headings by 10. Both modes write the H/S heading, as the Speed menu does.
            if (pm.center == null) pm.center = Math.round((+String(r.hdg || '').replace(/\D/g, '') || 280) / 10) * 10 % 360;
            const h3 = (n) => String(((n % 360) + 360) % 360).padStart(3, '0');
            const row = (i) => {
                const c = pm.center + i, t = 35 + i / 2;
                return `<div class="nhrow"><span data-hdg="${h3(c)}">${h3(c)}</span><span data-hdg="${h3(c + 5)}">${h3(c + 5)}</span>` +
                    `<span class="nturn" data-hdg="${t}L">${t}</span><span class="nturn" data-hdg="${t}R">${t}</span></div>`;
            };
            pmV.querySelector('.tt').textContent = 'Heading Information';
            html = `<div class="nfid">${esc(r.acid || '')} ${esc(r.type || '')}</div>` +
                `<div class="pmrow pmsplit">${pmBtn('Amend', 'mode:amend', pm.mode !== 'scratch' ? 'on' : '')}${pmBtn('Scratchpad', 'mode:scratch', pm.mode === 'scratch' ? 'on' : '')}</div>` +
                `<div class="pmrow pmleft">Heading <input class="pmin nsin" data-pin="hdg" maxlength="4" value="${h3(pm.center)}" spellcheck="false"></div>` +
                `<div class="nsign"><span>Heading</span><span>Turn</span></div>` +
                `<div class="nhrow nhh"><span></span><span></span><span class="nturn">L</span><span class="nturn">R</span></div>` +
                `<div data-wheel="hdg">${[50, 40, 30, 20, 10, 0, -10, -20, -30, -40, -50, -60].map(row).join('')}</div>` +
                `<div class="pmrow">${pmBtn('Present Heading', 'hdgph')}</div>` + exit;
        } else if (NEW && pm.kind === 'spd') {
            // vEDST SpeedMenu: Speed Information, ACID type, Amend / Scratchpad, Speed:, KNOTS
            // + - MACH, eleven rows of knots, knots+5 and Mach, Exit.
            const s = String(r.spd || '').toUpperCase();
            const v = /(\d{3})/.exec(s);
            if (pm.center == null) pm.center = Math.round((v ? +v[1] : ((r.rAlt || 0) >= 10000 ? 280 : 250)) / 10) * 10;
            if (pm.machC == null) pm.machC = 79;
            const sg = pm.sign || '';
            pmV.querySelector('.tt').textContent = 'Speed Information';
            const row = (i) => {
                const k = pm.center + i * 10, m = pm.machC + i;
                return `<div class="nsrow"><span data-spd="${k}${sg}">${String(k).padStart(3, '0')}${sg}</span>` +
                    `<span data-spd="${k + 5}${sg}">${String(k + 5).padStart(3, '0')}${sg}</span>` +
                    `<span data-spd="M${String(m).padStart(2, '0')}${sg}">.${String(m).padStart(2, '0')}${sg}</span></div>`;
            };
            html = `<div class="nfid">${esc(r.acid || '')} ${esc(r.type || '')}</div>` +
                `<div class="pmrow pmsplit">${pmBtn('Amend', 'mode:amend', pm.mode !== 'scratch' ? 'on' : '')}${pmBtn('Scratchpad', 'mode:scratch', pm.mode === 'scratch' ? 'on' : '')}</div>` +
                `<div class="pmrow pmleft">Speed: <input class="pmin nsin" data-pin="spd" maxlength="4" value="${pm.center}" spellcheck="false"></div>` +
                `<div class="nsign"><span>KNOTS</span><span>${pmBtn('+', 'sign:+', sg === '+' ? 'on' : '')}${pmBtn('-', 'sign:-', sg === '-' ? 'on' : '')}</span><span>MACH</span></div>` +
                `<div data-wheel="spd">${[5, 4, 3, 2, 1, 0, -1, -2, -3, -4, -5].map(row).join('')}</div>` + exit;
        } else if (pm.kind === 'alt') {
            const cur = dep && r.reqAlt != null && !r.alt ? +String(shownAlt(r)).replace(/\D.*$/, '') || r.reqAlt : curFl(r);
            // Radio buttons (3.2.1.1): Trial Plan probes; Amend, INT and Procedure go to the host
            // (the linked ERAM scope) as QZ, QQ and QQ P.
            const md = pm.mode, rb = (lbl, m, tip) => pmBtn(lbl, 'mode:' + m, (md === m ? 'on' : '') + (dep && m !== 'amend' ? ' off' : ''), dep ? (m === 'amend' ? 'Amend the requested altitude, in this page only' : 'Not on the Departure List (4.2.1.1)') : !HOST() ? tip + ', in this page only (no ERAM scope open on this sector)' : tip);
            const hasInt = !dep && (r.interim || /T/.test(shownAlt(r, entOf(pm.list, r.gufi))));
            html = `<div class="pmid">${esc(r.acid || pad3(r.cid))}</div><div class="pmrow">` +
                pmBtn('Trial Plan', 'mode:trial', dep ? 'off' : (md === 'trial' ? 'on' : ''), dep ? 'Departure List plans are not probed (3.4)' : '') +
                rb('Amend', 'amend', 'Amend the assigned altitude (QZ)') + rb('INT', 'int', 'Interim altitude (QQ)') + `</div>` +
                (dep ? '' : `<div class="pmrow">${rb('Procedure', 'proc', 'Procedure altitude (QQ P)')}</div>`) +
                `<input class="pmin" data-pin="alt" maxlength="7" value="${esc(String(cur).padStart(3, '0'))}" spellcheck="false">` +
                `<div class="pmlist">` + altChoices(cur, 5).map((fl) => {
                    const bad = r.nonRvsm && fl >= 290 && fl <= 410;
                    return `<div class="pmi ${fl === cur ? 'cur' : ''} ${bad ? 'off' : ''}" data-alt="${fl}"` +
                        `${bad ? ' title="Not RVSM approved"' : ''}>${String(fl).padStart(3, '0')}</div>`;
                }).join('') + `</div>` +
                `<div class="pmi pmdel ${(md === 'int' || md === 'proc') && hasInt ? '' : 'off'}" data-pa="delint">${md === 'proc' ? 'Delete Procedure Alt.' : 'Delete Interim Alt.'}</div>` + exit;
        } else if (pm.kind === 'spd') {
            const m = pm.mach;
            const s = String(r.spd || '').toUpperCase();
            let base;
            if (m) { const v = /(\d{2})/.exec(s.replace(/^M?\.?/, '')); base = v ? +v[1] : 78; }
            else { const v = /(\d{3})/.exec(s); base = v ? +v[1] : ((r.rAlt || 0) >= 10000 ? 280 : 250); base = Math.round(base / 10) * 10; }
            const step = m ? 1 : 10;
            const vals = []; for (let i = 6; i >= -6; i--) vals.push(base + i * step);
            const fmt = (v) => (m ? 'M' + String(v).padStart(2, '0') : String(v));
            const shown = (v) => (m ? '0.' + String(v).padStart(2, '0') : String(v));
            html = `<div class="pmid">${esc(r.acid || pad3(r.cid))}</div>` +
                `<div class="pmrow">${pmBtn('Trial Plan', 'mode:trial', pm.mode === 'trial' ? 'on' : '')}` +
                pmBtn('Amend', 'mode:amend', pm.mode === 'amend' ? 'on' : '', 'Enter the speed in the shared heading/speed data') + `</div>` +
                `<div class="pmrow pmleft"><span class="pmlbl" data-pa="${m ? 'ias' : 'mach'}" title="Switch between IAS and MACH">${m ? 'MACH:' : 'IAS:'}</span>` +
                `<input class="pmin" data-pin="spd" maxlength="4" value="${esc(m ? '.' + base : String(base))}" spellcheck="false"></div>` +
                `<div class="pmcols"><div class="pmlist"><div class="pmh">${m ? 'MACH Value' : 'IAS Value'}</div>` +
                vals.map((v) => `<div class="pmi ${v === base ? 'cur' : ''}" data-spd="${fmt(v)}">${shown(v)}</div>`).join('') +
                `</div><div class="pmlist"><div class="pmh">${m ? 'MACH' : 'IAS'} Increment</div>` +
                [5, 4, 3, 2, 1, 0, -1, -2, -3, -4, -5, -6, -7].map((k) => {
                    if (k === 0) return '<div class="pmi off">&nbsp;</div>';
                    const v = base + k * (m ? 1 : 10);
                    const lbl = m ? (k > 0 ? '+.0' : '-.0') + Math.abs(k) : (k > 0 ? '+' : '-') + Math.abs(k * 10);
                    return `<div class="pmi" data-spd="${fmt(v)}" title="${fmt(v)}">${lbl}</div>`;
                }).join('') + `</div></div>` + exit;
        } else if (pm.kind === 'prev') {
            const rte = String(prevRouteOf(r) || '');
            const lines = []; for (let i = 0; i < rte.length || i === 0; i += 50) lines.push(rte.slice(i, i + 50));
            html = `<div class="pmid">${esc(pad3(r.cid))} ${esc(r.acid || '')}</div>` +
                `<div class="pmtxt">FIX ${esc((r.coordFix || '').padEnd(10))}TIME ${esc(r.coordTime || '')}</div>` +
                `<div class="pmtxt" title="${amended.has(r.gufi) ? 'The route before the amendment made in this page' : 'The route SFDPS first published for this flight, before ATC changed it'}">RTE ${lines.map(esc).join('\n    ')}</div>` +
                (amended.has(r.gufi) && tfmDone.get(r.gufi) === 'applied' ? '<div class="pmtxt">Reapply pending reroute</div>' : '') +
                `<div class="pmrow pmsplit">${pmBtn('Apply Previous Route', rte ? 'applyprev' : null, rte ? '' : 'off')}${pmBtn('Exit', 'exit')}</div>`;
        } else if (pm.kind === 'stop') {
            const fx = pm.fixes;
            html = `<div class="pmid b">${esc(pad3(r.cid))} ${esc(r.acid || '')}</div>` +
                `<div class="pmrow"><span class="pb" data-stop="PRESENT POSITION" title="Kept in this browser: probing of this flight stops on this list">Present Position</span></div>` +
                `<div class="pmlist">` + (fx == null ? '<div class="pmi off">...</div>'
                    : fx.filter((f) => f.id !== r.dest).map((f) => `<div class="pmi b" data-stop="${esc(f.id)}">${esc(f.id)}</div>`).join('')) +
                `</div>` + exit;
        } else if (pm.kind === 'hold') {
            const h = pm.hd, fx = pm.fixes || [];
            const partial = (!!h.dir) !== (!!h.leg);
            const ok = !!h.fix && !partial;
            const fixRow = (id, eta, lbl) => `<div class="pmi ${h.fix === id ? 'cur' : ''}" data-hfix="${esc(id)}" data-eta="${esc(eta || '')}">` +
                `<span class="hsel">${h.fix === id ? '*' : ' '}</span>${esc(lbl || (id.padEnd(7) + ' ' + (eta || '')))}</div>`;
            const half = Math.ceil(fx.length / 2);
            const col = (list) => list.map((f) => fixRow(f.id, f.eta)).join('');
            const dirB = (d) => d ? pmBtn(d, 'dir:' + d, h.dir === d ? 'on' : '') : '<span class="pbsp"></span>';
            const legB = (l) => pmBtn(l === 'STD' ? l : l + ' NM', 'leg:' + l, h.leg === l ? 'on' : '');
            html = (NEW ? `<div class="pmrow nright">${pmBtn('ROUTE DATA', 'routedata', 'ngrey')}</div>`
                : `<div class="pmid">${esc(pad3(r.cid))} ${esc(r.acid || '')}${' '.repeat(6)}${esc(r.type || '')}</div>`) +
                `<div class="hsec"><div class="pmh">Location</div><div class="hcols"><div>` +
                fixRow('PP', '', 'Present Position') + (pm.fixes == null ? '<div class="pmi off">...</div>' : col(fx.slice(0, half))) +
                `</div><div class="hcompass" title="${r.holding ? 'Holding on radar' : ''}">${esc(h.dir || '')}</div><div>${col(fx.slice(half))}</div></div></div>` +
                `<div class="hrule"></div><div class="hgrid">` +
                `<div><div class="pmh">Direction</div><div class="dgrid">${['NW', 'N', 'NE', 'W', '', 'E', 'SW', 'S', 'SE'].map(dirB).join('')}</div></div>` +
                `<div><div class="pmh">Turns</div><div class="pmrow">${pmBtn('LT', 'turns:LT', h.turns === 'LT' ? 'on' : '')}${pmBtn('RT', 'turns:RT', h.turns === 'RT' ? 'on' : '')}</div></div>` +
                `<div><div class="pmh">Leg Lengths</div><div class="lgrid">${['STD', '15', '5', '20', '10', '25'].map(legB).join('')}</div>` +
                `<div class="lunit"><span class="lbox"></span><span><span class="${h.leg === 'MIN' ? '' : 'on'}" data-pa="leg:${esc(h.leg && h.leg !== 'MIN' ? h.leg : 'STD')}">${h.leg === 'MIN' ? '&#9671;' : '&#9670;'} NM</span><br>` +
                `<span data-pa="leg:MIN">${h.leg === 'MIN' ? '&#9670;' : '&#9671;'} MIN</span></span></div></div></div>` +
                `<div class="pmrow">${pmBtn(NEW ? 'CLEAR HOLD DATA' : 'Delete Hold Instructions', 'hold:instr', (h.dir || h.leg ? '' : 'off') + ' nblue')}</div>` +
                `<div class="hrule"></div><div class="pmh">EFC</div>` +
                `<div class="pmrow pmleft"><span class="efc">${esc(h.efc || '')}</span>${pmBtn('\u2212', 'efc:-1')}${pmBtn('+', 'efc:1')}</div>` +
                `<div class="pmrow">${pmBtn('Delete EFC', 'hold:efc', (h.efc ? '' : 'off') + ' nblue')}</div>` +
                `<div class="hrule"></div><div class="pmrow pmsplit nhbot"><span>` + pmBtn('Hold/SPA', 'hold:spa', (ok ? '' : 'off') + ' nblue') + pmBtn('Hold', 'hold:hold', (ok ? '' : 'off') + ' nblue') +
                pmBtn('Cancel Hold', 'hold:cancel', (entOf(pm.list, r.gufi).hold ? '' : 'off') + ' nblue') + `</span>${NEW ? '' : pmBtn('Exit', 'exit')}</div>`;
            pmV.title = "Hold data are kept in this browser; ERAM's hold data are not on SWIM.";
            if (NEW) pmV.querySelector('.tt').textContent = `HOLD DATA ${pad3(r.cid)} ${r.acid || ''} ${r.type || ''}`;
        }
        if (pm.kind !== 'hold') pmV.title = '';
        b.innerHTML = html;
        const inp = b.querySelector('.pmin');
        if (inp && !inp.disabled) { inp.focus(); inp.select(); }
    }
    const addMin = (hm, d) => {
        if (!/^\d{4}$/.test(hm || '')) return null;
        const t = (+hm.slice(0, 2) * 60 + +hm.slice(2) + d + 1440) % 1440;
        return String(Math.floor(t / 60)).padStart(2, '0') + String(t % 60).padStart(2, '0');
    };
    pmV.querySelector('.vbody').addEventListener('click', (ev) => {
        if (!pm) return;
        const r = pm.r;
        const t = ev.target.closest('[data-talt]');
        if (t && !t.classList.contains('off')) {
            const val = String(t.dataset.talt).padStart(3, '0');
            amendAlt(r, 'int', val).then((okd) => { if (okd) closePm(); });
            return;
        }
        const el = ev.target.closest('[data-pa],[data-alt],[data-spd],[data-hdg],[data-stop],[data-hfix]');
        if (!el || el.classList.contains('off')) return;
        if (el.dataset.alt) { altPick(r, el.dataset.alt); return; }
        if (el.dataset.hdg) { hdgSet(r, pm.list, el.dataset.hdg); closePm(); return; }
        if (el.dataset.spd && NEW) { spdAmend(r, pm.list, el.dataset.spd); closePm(); return; }
        if (el.dataset.spd && pm.mode === 'amend') { spdAmend(r, pm.list, el.dataset.spd); closePm(); return; }
        if (el.dataset.spd) {
            const q = { spd: el.dataset.spd };
            if (!pm.mach) q.ias = 'true';
            runTrial(r, q, `Speed ${el.dataset.spd}${pm.mach ? '' : ' KIAS'}`);
            return;
        }
        if (el.dataset.stop) {
            entOf(pm.list, r.gufi).stop = el.dataset.stop;
            note(r, `Stop Probe at ${el.dataset.stop.toLowerCase()}`, 'brown');
            closePm(); renderAcl(); return;
        }
        if (el.dataset.hfix) {
            pm.hd.fix = el.dataset.hfix;
            pm.hd.eta = el.dataset.eta || null;
            pm.hd.efc = addMin(el.dataset.eta || (el.dataset.hfix === 'PP' ? zNow() : ''), 30);
            renderPm(); return;
        }
        const [a, v] = el.dataset.pa.split(':');
        if (a === 'exit') { closePm(); return; }
        if (a === 'hdgph') { hdgSet(r, pm.list, 'PH'); closePm(); return; }
        if (a === 'routedata') { const rr = pm.r; closePm(); openRouteMenu(rr); return; }
        if (a === 'mode') { pm.mode = v; renderPm(); return; }
        if (a === 'sign') { pm.sign = pm.sign === v ? '' : v; renderPm(); return; }
        if (a === 'applyprev') {
            // 3.3.15: the route goes back to the previous one, noted on the Plans Display. Undoing
            // this page's own amendment restores SWIM's route; otherwise it is a page-only amendment.
            if (amended.has(r.gufi)) { amended.delete(r.gufi); fixCache.delete(r.gufi); if (tfmDone.get(r.gufi) === 'applied') tfmDone.delete(r.gufi); note(r, `AM ${pad3(r.cid)} RTE ${fieldRoute(r)}`, 'amok'); if (window.EramLink) EramLink.send('route', { gufi: r.gufi, callsign: r.acid, route: null }); renderAcl(); renderDep(); }
            else amendRoute(r, String(r.prevRoute || '').replace(/\/\d{4}$/, ''));
            // Fig 6-1: the entry is CID ACID.PR with "Previous Route" beside it.
            if (readouts[0] && readouts[0].gufi === r.gufi && readouts[0].msg) { readouts[0].hd = `${pad3(r.cid)} ${r.acid}.PR  Previous Route`; renderPlans(); }
            closePm(); return;
        }
        if (a === 'delint') {
            if (!HOST()) {
                const l = localAlt.get(r.gufi);
                if (l) localAlt.set(r.gufi, { v: l.v.replace(/^\d+[TP]/, ''), base: l.base });
                note(r, `QQ ${flidOf(r)}`, 'amok'); closePm(); renderAcl(); renderDep();
                return;
            }
            hostAmend(`QQ ${flidOf(r)}`).then((okd) => { if (okd) closePm(); });
            return;
        }
        if (a === 'ias' || a === 'mach') { pm.mach = a === 'mach'; renderPm(); return; }
        if (a === 'dir') pm.hd.dir = pm.hd.dir === v ? null : v;
        else if (a === 'turns') pm.hd.turns = v;
        else if (a === 'leg') pm.hd.leg = pm.hd.leg === v ? null : v;
        else if (a === 'efc') pm.hd.efc = addMin(pm.hd.efc || zNow(), +v);
        else if (a === 'hold') {
            const e = entOf(pm.list, r.gufi);
            if (v === 'efc') { pm.hd.efc = null; renderPm(); return; }
            if (v === 'instr') { pm.hd.dir = null; pm.hd.leg = null; renderPm(); return; }
            if (v === 'cancel') { delete e.hold; delete e.rtHold; }
            else {
                e.hold = Object.assign({}, pm.hd);
                if (v === 'spa') { e.area = 'special'; e.order = Date.now(); }
            }
            save(); closePm(); renderAcl(); return;
        }
        renderPm();
    });
    // New look: the wheel scrolls the altitude and speed lists (vEDST AltMenu, SpeedMenu).
    pmV.querySelector('.vbody').addEventListener('wheel', (ev) => {
        const w = ev.target.closest('[data-wheel]');
        if (!w || !pm) return;
        ev.preventDefault();
        const d = ev.deltaY > 0 ? -1 : 1;
        if (w.dataset.wheel === 'hdg') pm.center = (pm.center + d * 10 + 360) % 360;
        else if (w.dataset.wheel === 'alt') pm.center = Math.max(40, Math.min(560, pm.center + d * 10));
        else { pm.center = Math.max(100, Math.min(600, pm.center + d * 10)); pm.machC = Math.max(40, Math.min(99, pm.machC + d)); }
        renderPm();
    }, { passive: false });
    pmV.querySelector('.vbody').addEventListener('keydown', (ev) => {
        const t = ev.target;
        if (!pm || !t.dataset.pin || ev.key !== 'Enter') return;
        const v = t.value.trim().toUpperCase();
        if (!v) return;
        if (t.dataset.pin === 'alt') {
            // Trial and Procedure take three digits; Amend three to seven (a block, 250B270);
            // INT three digits or a letter and three digits (R330).
            const okv = pm.mode === 'amend' ? /^\d{1,3}(B\d{1,3})?$/.test(v) : pm.mode === 'int' ? /^[A-Z]?\d{1,3}$/.test(v) : /^\d{1,3}$/.test(v);
            if (!okv) { t.select(); return; }
            altPick(pm.r, v);
        } else if (t.dataset.pin === 'hdg') {
            if (!/^(\d{1,3}|\d{1,2}[LR]|PH)$/.test(v)) { t.select(); return; }
            hdgSet(pm.r, pm.list, /^\d+$/.test(v) ? v.padStart(3, '0') : v); closePm();
        } else if (pm.mode === 'amend' || NEW) {
            spdAmend(pm.r, pm.list, v); closePm();
        } else {
            const q = { spd: v };
            if (!pm.mach && /^\d{3}$/.test(v)) q.ias = 'true';
            runTrial(pm.r, q, `Speed ${v}`);
        }
    });

    // The host for amendments is the linked ERAM scope (hostCommand). Its feedback shows in this
    // position's MCA, as an entry typed there would.
    const HOST = () => !!(window.EramLink && EramLink.available && EramLink.peerSeen());
    const NOHOST = 'No ERAM scope open on this sector: the amendment stays in this page only';
    const flidOf = (r) => r.acid || pad3(r.cid);
    async function hostAmend(cmd) {
        const res = await hostCommand(cmd, cmd.split(' ')[0]);
        mca.feedback = (res.feedback || []).concat(res.feedback && res.feedback[0] && res.feedback[0].type === 'err' ? [{ type: 'info', text: cmd }] : []);
        mcaRender();
        if (S.views.mca.hidden) showRaise('mca');
        return !!(res.feedback && res.feedback[0] && res.feedback[0].type === 'ok');
    }
    function altPick(r, v) {
        const md = pm ? pm.mode : 'trial';
        if (md === 'trial') { runTrial(r, { alt: String(+v) }, `Altitude ${String(+v).padStart(3, '0')}`); return; }
        const val = /^\d+$/.test(v) ? v.padStart(3, '0') : v;
        amendAlt(r, md, val).then((okd) => { if (okd) closePm(); });
    }
    // An altitude amendment (QZ), interim (QQ) or procedure altitude (QQ P): to the linked scope
    // when one is open on this sector; otherwise it stays in this page, like a route amendment,
    // until a reload or a new altitude from SWIM.
    async function amendAlt(r, md, val) {
        const cmd = md === 'amend' ? `QZ ${val} ${flidOf(r)}` : md === 'proc' ? `QQ P${val} ${flidOf(r)}` : `QQ ${val} ${flidOf(r)}`;
        const onDep = depRows.has(r.gufi) && !aclRows.has(r.gufi);
        if (HOST() && !onDep) {
            const res = await hostCommand(cmd, cmd.split(' ')[0]);
            const gone = res.feedback && res.feedback[1] && res.feedback[1].text === 'NO R-POSITION OPEN';
            if (!gone) {
                mca.feedback = (res.feedback || []).concat(res.feedback && res.feedback[0] && res.feedback[0].type === 'err' ? [{ type: 'info', text: cmd }] : []);
                mcaRender();
                if (S.views.mca.hidden) showRaise('mca');
                return !!(res.feedback && res.feedback[0] && res.feedback[0].type === 'ok');
            }
        }
        const base = rawAlt(r);
        const fl = ((localAlt.get(r.gufi) || {}).v || base).replace(/^\d+[TP]/, '');
        localAlt.set(r.gufi, { v: md === 'amend' ? val : `${val}${md === 'proc' ? 'P' : 'T'}${fl}`, base });
        note(r, cmd, 'amok');
        renderAcl(); renderDep();
        if (!views.gpd.hidden) drawGpd();
        return true;
    }
    // Speed is part of the heading/speed data both positions share (3.1.3.7), so an amended
    // speed goes into this flight's H/S entry and on to the scope.
    function hdgSet(r, list, v) {
        const e = entOf(list, r.gufi);
        e.sh = String(v).toUpperCase();
        save(); sendFdata(r.gufi, e); renderAcl(); renderDep();
    }
    function spdAmend(r, list, v) {
        const e = entOf(list, r.gufi);
        e.ss = String(v).toUpperCase().replace(/^S(?=\d)/, '');
        save(); sendFdata(r.gufi, e); renderAcl(); renderDep();
    }
    // Send AM / Send INT (6.3.17, 6.3.19): a probed trial becomes an amendment; the trial is
    // replaced by one named ACID.AM.
    // The GPD's trial plan for Send AM/INT: the newest sendable trial of the selected flight.
    const gpdTrial = () => (selected ? trials.find((t) => t.gufi === selected.gufi && t.amend) : null) || null;
    // A route trial's Send AM amends the route in this window (amendRoute); altitude and speed go
    // to the linked scope as before.
    const trialSendable = (tr, kind) => !!(tr && tr.amend && (tr.amend.route ? kind === 'am' : kind === 'am' ? true : tr.amend.alt != null));
    async function sendTrialAm(tr, kind) {
        if (!trialSendable(tr, kind)) return;
        const r = aclRows.get(tr.gufi) || depRows.get(tr.gufi);
        if (!r) return;
        let okd = true;
        if (tr.amend.route) { if (tr.reroute) tfmDone.set(r.gufi, 'applied'); amendRoute(r, tr.amend.route); }
        else if (tr.amend.alt != null) okd = await amendAlt(r, kind === 'int' ? 'int' : 'amend', String(tr.amend.alt).padStart(3, '0'));
        else if (tr.amend.spd) spdAmend(r, aclRows.has(r.gufi) ? 'acl' : 'dep', tr.amend.spd);
        if (!okd) return;
        tr.id = `${r.acid}.AM`; tr.amend = null; tr.sent = kind === 'int' ? 'INT sent' : 'AM sent';
        // 6.1.3: the flight's other trial plans go once an amendment is sent.
        for (let i = trials.length - 1; i >= 0; i--) if (trials[i] !== tr && trials[i].gufi === r.gufi && !trials[i].sent) trials.splice(i, 1);
        if (plansSel && plansSel !== tr && !trials.includes(plansSel) && !readouts.includes(plansSel)) plansSel = null;
        renderPlans(); if (!gpdV.hidden) gpdMenu();
    }
    function showPlans() {
        S.views.plans.hidden = false; plans.hidden = false; plans.style.zIndex = ++zTop; save();
    }
    function note(r, text, cls) {
        readouts.unshift({ t: zNow(), gufi: r.gufi, acid: r.acid, msg: text, cls });
        if (readouts.length > 30) readouts.pop();
        showPlans(); renderPlans();
    }
    // A route for /api/edst/trial's path parameter: "lat,lon;lat,lon;...".
    function pathParam(pts) {
        return pts.filter((x) => x[0] != null && x[1] != null).slice(0, 200)
            .map((x) => `${(+x[0]).toFixed(4)},${(+x[1]).toFixed(4)}`).join(';');
    }
    async function runTrial(r, params, desc, extra) {
        const n = (trialN[r.acid] = (trialN[r.acid] || 0) + 1);
        // A pending reroute's trial is ACID.R<n>, any other ACID.T<n> (6.1).
        const tr = Object.assign({ id: `${r.acid}.${extra && extra.reroute ? 'R' : 'T'}${n}`, cid: r.cid, gufi: r.gufi, desc, t: zNow(), at: Date.now(), res: null }, extra || {});
        if (params && params.alt) tr.amend = { alt: +params.alt };
        else if (params && params.spd) tr.amend = { spd: params.spd };
        trials.unshift(tr);
        if (trials.length > 20) trials.pop();
        showPlans(); renderPlans();
        if (!params) return tr;
        try {
            const res = await fetch('/api/edst/trial?' + new URLSearchParams(Object.assign({ gufi: r.gufi }, params)), { cache: 'no-store' });
            const j = await res.json();
            tr.res = res.ok ? j : { ok: false, reason: j.error || String(res.status) };
        } catch (err) { tr.res = { ok: false, reason: err.message }; }
        if (tr.res.ok && tr.res.trial && tr.res.trial.fixAt && r.lat != null) {
            gpd.trial = { gufi: r.gufi, id: tr.id, route: desc, pts: [[r.lat, r.lon, ''], [tr.res.trial.fixAt[0], tr.res.trial.fixAt[1], tr.res.trial.fix]] };
            drawGpd(); sendTrial();
        }
        renderPlans();
        return tr;
    }

    // ── Flight Plan, Amendment and Equipment Templates (3.2.6-3.2.8) ───────
    // The Amendment Template's Send amends in this page (trainer); the Flight Plan Template's Send is
    // grayed, as no new flight can be made from SWIM data.
    // The Amendment Template opens filled from the selected entry (Table 3-4); with nothing
    // selected, the blank Flight Plan Template (Table 3-3). Not resizable (3.2.6).
    const T = window.EdstTemplates;
    function fixedView(id, title, cls) {
        const v = makeView(id, title, 'small fixed ' + cls);
        const t = v.querySelector('.vtitle');
        t.querySelectorAll('.mm, .min').forEach((n) => n.remove());
        return v;
    }
    const tmplV = fixedView('tmpl', 'Amendment Template', 'tmpl');
    tmplV.hidden = true; S.views.tmpl.hidden = true;
    let tmpl = null;    // { r, eqpDone }
    function openTemplate(r) {
        // The flight as this page shows it, with its own route and altitude amendments.
        const f = r ? T.amendFields(Object.assign({}, r, { route: fieldRoute(r), alt: shownAlt(r) })) : {};
        tmpl = { r: r || null, eqpDone: false, init: f };
        tmplV.querySelector('.tt').textContent = r ? 'Amendment Template' : 'Flight Plan Template';
        const fld = (k, label, max) => k === 'eqp'
            ? `<div class="tf"><span class="tb2" data-t="eqp">EQP...</span><input data-f="eqp" maxlength="${max}" value="${esc(f.eqp || '')}"></div>`
            : `<div class="tf"><span>${label}</span><input data-f="${k}" maxlength="${max}" value="${esc(f[k] || '')}"></div>`;
        tmplV.querySelector('.vbody').innerHTML =
            `<div class="trow right"><span class="tb2 off" title="Flight Plan (More) Template: not built">More...</span></div>` +
            `<div class="trow fields">${T.FIELDS.map(([k, l, m]) => fld(k, l, m)).join('')}</div>` +
            `<div class="tl">RTE</div>` +
            `<textarea data-f="rte" rows="3" maxlength="${T.RTE_MAX}" spellcheck="false">${esc(f.rte || '')}</textarea>` +
            (r ? `<div class="trow right"><span class="tb2" data-t="createfp">Create FP...</span></div>` : '') +
            `<div class="tl">RMK</div>` +
            `<textarea data-f="rmk" rows="2" maxlength="${T.RMK_MAX}" spellcheck="false">${esc(f.rmk || '')}</textarea>` +
            `<div class="trow ends"><span class="tb2 ${r ? '' : 'off'}" ${r ? 'data-t="send" title="Amend the route and altitude in this page only (other fields are noted, not applied)"' : 'title="A new flight plan cannot be created from SWIM data"'}>Send</span><span class="tb2" data-t="exit">Exit</span></div>`;
        for (const el of tmplV.querySelectorAll('input, textarea')) el.addEventListener('input', () => { el.value = el.value.toUpperCase(); });
        tmplV.hidden = false; S.views.tmpl.hidden = false; tmplV.style.zIndex = ++zTop; save();
        const first = tmplV.querySelector('input[data-f="aid"]');
        if (first) first.focus();
    }
    tmplV.querySelector('.vbody').addEventListener('click', (e) => {
        const b = e.target.closest('[data-t]');
        if (!b || b.classList.contains('off')) return;
        const t = b.dataset.t;
        if (t === 'exit') closeTemplate();
        else if (t === 'send') sendTemplate();
        else if (t === 'eqp') openEquipment();
        else if (t === 'createfp') {
            // Create FP: the Flight Plan Template filled from this one; equipment data dropped.
            const vals = {};
            for (const el of tmplV.querySelectorAll('[data-f]')) vals[el.dataset.f] = el.value;
            openTemplate(null);
            for (const el of tmplV.querySelectorAll('[data-f]')) if (el.dataset.f !== 'eqp') el.value = vals[el.dataset.f] || '';
        }
    });
    // Send (3.3.10.1, trainer): each changed field is an amendment noted on the Plans Display; the
    // route and the altitude also change what the lists, readouts and the linked scope show.
    tmplV.querySelector('.vbody').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT' && tmpl && tmpl.r) { e.preventDefault(); sendTemplate(); }
    });
    function sendTemplate() {
        if (!tmpl || !tmpl.r) return;
        const r = tmpl.r, init = tmpl.init || {};
        const vals = {};
        for (const el of tmplV.querySelectorAll('[data-f]')) vals[el.dataset.f] = el.value.trim().toUpperCase().replace(/\s+/g, el.dataset.f === 'rmk' ? ' ' : '.');
        const norm = (x) => String(x || '').trim().toUpperCase().replace(/\s+/g, '.');
        const changed = Object.keys(vals).filter((k) => norm(vals[k]) !== norm(init[k]));
        if (!changed.length) { closeTemplate(); return; }
        for (const k of changed) {
            if (k === 'rte') amendRoute(r, vals.rte);
            else if (k === 'alt' && /^\d{1,3}(B\d{1,3})?$/.test(vals.alt)) amendAlt(r, 'amend', /^\d+$/.test(vals.alt) ? vals.alt.padStart(3, '0') : vals.alt);
            else note(r, `AM ${pad3(r.cid)} ${k.toUpperCase()} ${vals[k] || '(blank)'}`, 'amok');
        }
        closeTemplate();
    }
    function closeTemplate() { tmplV.hidden = true; S.views.tmpl.hidden = true; eqpV.hidden = true; S.views.eqp.hidden = true; tmpl = null; save(); }

    const eqpV = fixedView('eqp', 'Equipment Template', 'eqpt');
    eqpV.hidden = true; S.views.eqp.hidden = true;
    let eqp = null;     // { tab, init, cur }
    function openEquipment() {
        const r = tmpl && tmpl.r;
        const init = T.equipState(r && r.icao);
        eqp = { tab: 'surv', init, cur: structuredClone(init) };
        renderEquipment();
        eqpV.hidden = false; S.views.eqp.hidden = false; eqpV.style.zIndex = ++zTop; save();
    }
    function renderEquipment() {
        const r = tmpl && tmpl.r;
        const c = eqp.cur;
        const cb = (grp, k, label) => `<label class="ck"><input type="checkbox" data-g="${grp}" data-k="${k}"${c[grp][k] ? ' checked' : ''}> ${esc(label)}</label>`;
        const rb = (name, val, cur, label) => `<label class="ck"><input type="radio" name="${name}" value="${val}"${cur === val ? ' checked' : ''}> ${esc(label)}</label>`;
        let body = '';
        if (eqp.tab === 'surv') {
            body = `<div class="ecols"><div><u>TRANSPONDER CATEGORY</u>${T.SURV_XPDR.map(([k, l]) => rb('xp', k, c.xpdr, l)).join('')}</div>` +
                `<div><u>ADS-B CATEGORY</u>${T.SURV_ADSB.map((opts, i) => '<div class="egap">' + opts.map(([k, l]) => rb('ad' + i, k, c.adsb[i], l)).join('') + '</div>').join('')}</div>` +
                `<div><u>ADS-B CERTIFICATION</u><label class="ck"><input type="checkbox" disabled> 260B (1090)</label><label class="ck"><input type="checkbox" disabled> 282B (UAT)</label></div></div>` +
                `<div class="etxt">SUR/<input data-x="surText" value="${esc(c.surText)}"></div>`;
        } else if (eqp.tab === 'nav') {
            body = `<div class="ecols"><div><u>NAVAIDS</u>${T.NAV_AIDS.map(([k, l]) => cb('nav', k, l)).join('')}</div>` +
                `<div><u>RNAV</u>${T.NAV_RNAV.map(([k, l]) => cb('nav', k, l)).join('')}</div>` +
                `<div>${rb('rnp', 'rnav', c.rnp ? 'rnp' : 'rnav', 'RNAV')} ${rb('rnp', 'rnp', c.rnp ? 'rnp' : 'rnav', 'RNP')}` +
                T.NAV_PHASE.map(([k, l]) => `<label class="ck"><input class="ph" data-p="${k}" maxlength="4" value="${esc(c.phase[k] || '')}"> ${esc(l)}</label>`).join('') + `</div>` +
                `<div><u>RVSM</u><label class="ck"><input type="checkbox" data-r="rvsm"${c.rvsm ? ' checked' : ''}> W (RVSM)</label></div></div>` +
                `<div class="etxt">NAV/<input data-x="navText" value="${esc(c.navText)}"></div>`;
        } else if (eqp.tab === 'comm') {
            body = `<div class="ecols">${T.COMM.map(([h, list]) => `<div><u>${h}</u>${list.map(([k, l]) => cb('comm', k, l)).join('')}</div>`).join('')}</div>` +
                `<div class="etxt">DAT/<input data-x="datText" value="${esc(c.datText)}"></div>` +
                `<div class="etxt">COM/<input data-x="comText" value="${esc(c.comText)}"></div>`;
        } else {
            body = `<div class="ecols"><div>${T.APP.map(([k, l]) => cb('app', k, l)).join('')}</div>` +
                `<div><label class="ck"><input type="checkbox" data-r="std"${c.std ? ' checked' : ''}> S (STANDARD)</label></div></div>`;
        }
        const tab = (k, l) => `<span class="tb2 ${eqp.tab === k ? 'on' : ''}" data-e="tab" data-k="${k}">${l}</span>`;
        eqpV.querySelector('.vbody').innerHTML =
            `<div class="ehead">${esc(r ? `${pad3(r.cid)} ${r.acid || ''}` : '')}</div>` +
            `<div class="trow">${tab('surv', 'SURV')}${tab('nav', 'NAV')}${tab('comm', 'COMM')}${tab('app', 'APP/SERV')}<span class="tb2 push" data-e="reset">RESET</span></div>` +
            `<div class="ebody">${body}</div>` +
            `<div class="trow ends"><span class="tb2" data-e="ok">OK</span><span class="tb2" data-e="cancel">Cancel</span></div>`;
    }
    eqpV.querySelector('.vbody').addEventListener('change', (e) => {
        const el = e.target, c = eqp.cur;
        if (el.dataset.g) c[el.dataset.g][el.dataset.k] = el.checked;
        else if (el.dataset.r) c[el.dataset.r] = el.checked;
        else if (el.dataset.x) c[el.dataset.x] = el.value.toUpperCase();
        else if (el.dataset.p) c.phase[el.dataset.p] = el.value;
        else if (el.name === 'xp') c.xpdr = el.value;
        else if (/^ad\d$/.test(el.name)) c.adsb[+el.name[2]] = el.value;
        else if (el.name === 'rnp') c.rnp = el.value === 'rnp';
    });
    eqpV.querySelector('.vbody').addEventListener('click', (e) => {
        const b = e.target.closest('[data-e]');
        if (!b) return;
        const a = b.dataset.e;
        if (a === 'tab') { eqp.tab = b.dataset.k; renderEquipment(); }
        else if (a === 'reset') { eqp.cur = structuredClone(eqp.init); renderEquipment(); }
        else {
            // OK keeps the choices and grays the template's EQP box (Table 3-11); Cancel drops them.
            if (a === 'ok' && tmpl) { tmpl.eqpDone = true; const i = tmplV.querySelector('input[data-f="eqp"]'); if (i) i.disabled = true; }
            eqpV.hidden = true; S.views.eqp.hidden = true; save();
        }
    });

    // ── Graphic Plan Display (TI 6110.101 ch. 5) ───────────────────────────
    const gpdV = makeView('gpd', 'Graphic Plan Display - Current Time', 'gpd');
    gpdV.querySelector('.vaf').remove();
    gpdV.querySelector('.vhead').remove();
    const gpd = {
        shows: new Map(),       // gufi -> { mode: 'show'|'all', kind }
        routes: new Map(),      // gufi -> [[lat, lon], ...]
        trial: null,
        future: 0,
        bnd: null, sectors: null,
        drag: null,
    };
    let gfx = null;     // Graphic Menu in progress (5.2.2): { r, pts: [[lat, lon]], fixes }
    const RANGES = [25, 50, 75, 100, 150, 200, 300, 400];
    const gpdBody = gpdV.querySelector('.vbody');
    gpdBody.classList.add('gpdbody');
    gpdBody.innerHTML = '<canvas></canvas>';
    const cv = gpdBody.querySelector('canvas');
    // Menu bar (5.1.2, buttons a-p in the manual's order) and its second row: the range scale and
    // the Future Time Bar (5.1.2, Fig 5-3).
    function gpdMenu() {
        const sel = selected && selected.list === 'acl' && aclRows.has(selected.gufi);
        const saved = S.gpd.saved;
        const ft = gpd.future;
        // Fig 5-2/5-3: two rows of buttons, Future Time at the right of row 2 with its minute
        // above the slider, and the range scale on a line of its own below (Map Features can
        // remove it, and the menu bar shrinks by that line).
        gpdV.querySelector('.vmenu').innerHTML =
            `<div class="gmrow">` +
            `<span class="mb ${sel ? '' : 'off'}" data-a="plan">Plan Options...</span>` +
            `<span class="mb ${sel ? '' : 'off'}" data-a="hold">Hold...</span>` +
            `<span class="mb ${sel ? '' : 'off'}" data-a="show">Show</span>` +
            `<span class="mb ${sel ? '' : 'off'}" data-a="showall">Show ${NEW ? 'ALL' : 'All'}</span>` +
            `<span class="mb ${sel ? '' : 'off'}" data-a="graphic">Graphic...</span>` +
            `<span class="mb" data-a="clean">Clean Up</span>` +
            `<span class="mb ${trialSendable(gpdTrial(), 'am') ? '' : 'off'}" data-a="sendam" title="${HOST() ? 'Send the trial plan on the GPD as an amendment' : esc(NOHOST)}">Send AM</span>` +
            `<span class="mb ${trialSendable(gpdTrial(), 'int') ? '' : 'off'}" data-a="sendint" title="${HOST() ? 'Send the trial plan on the GPD as an interim altitude' : esc(NOHOST)}">Send INT</span>` +
            `<span class="mb" data-a="tmpl">Template...</span>` +
            `<span class="mb" data-a="exit" title="Close the GPD (the map center and range are not kept)">Exit</span>` +
            `</div><div class="gmrow">` +
            `<span class="mb" data-a="recenter">Recenter</span>` +
            `<span class="mb" data-a="range" title="Left: closer, middle: farther; or the mouse wheel">Range ${S.gpd.range}</span>` +
            `<span class="mb ${S.gpd.suppress ? 'on' : ''}" data-a="supp">${S.gpd.suppress ? 'Restore' : 'Suppress'}</span>` +
            `<span class="mb" data-a="mapopt">Map Options...</span>` +
            `<span class="mb" data-a="tools">Tools...</span>` +
            `<span class="mb ${saved ? '' : 'off'}" data-a="saved"${saved ? ` title="Range ${saved.range}"` : ''}>Saved Map</span>` +
            `<span class="ftb" title="Future Time Bar: left-drag the slider, left-click to step a minute toward the cursor, middle-click to jump">` +
            `<span class="ftl">Future Time</span><span class="ftt" id="gpdFtb">` +
            `<span class="fth" style="left:${ft * 5}%"><b id="gpdFt">${ft}</b></span></span></span>` +
            `</div>` + (S.gpd.feat.scale ? `<div class="gmrow gscale"><canvas id="gpdScale" height="16"></canvas></div>` : '');
        drawScale();
        ftbWire($('gpdFtb'));
    }
    // Future Time Bar (5.1.2): works like a scroll bar.
    function setFuture(m) {
        m = Math.max(0, Math.min(20, Math.round(m)));
        if (m === gpd.future) return;
        gpd.future = m;
        const h = gpdV.querySelector('.fth');
        if (h) h.style.left = (m * 5) + '%';
        $('gpdFt').textContent = m;
        gpdTitle(); drawGpd();
    }
    // Range scale (5.1.2): a ruler of a tenth of the range (0-25 at Range 250) drawn to the map's
    // scale, with five increment marks.
    function drawScale() {
        const c = $('gpdScale');
        if (!c || !gpd.scale) return;
        const nm = S.gpd.range / 10, px = nm * gpd.scale;
        const dpr = window.devicePixelRatio || 1;
        const w = Math.ceil(px + 60);
        c.width = w * dpr; c.height = 16 * dpr; c.style.width = w + 'px'; c.style.height = '16px';
        const g = c.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineWidth = 1;
        g.beginPath(); g.moveTo(4.5, 3.5); g.lineTo(4.5 + px, 3.5);
        for (let i = 0; i <= 5; i++) { const x = Math.round(4 + px * i / 5) + 0.5; g.moveTo(x, 1); g.lineTo(x, 6); }
        g.stroke();
        g.font = '11px ' + cvFont();
        g.fillText('0', 2, 15);
        const t = String(nm); g.fillText(t, 4 + px - g.measureText(t).width / 2, 15);
    }
    function ftbWire(bar) {
        const at = (ev) => { const r = bar.getBoundingClientRect(); return (ev.clientX - r.left) / r.width * 20; };
        bar.addEventListener('contextmenu', (ev) => ev.preventDefault());
        bar.addEventListener('pointerdown', (ev) => {
            ev.preventDefault();
            const m = at(ev);
            if (ev.button === 1) { setFuture(m); return; }               // c. jump to the cursor
            if (ev.button !== 0) return;
            if (ev.target.closest('.fth')) {                    // a. drag the slider
                bar.setPointerCapture(ev.pointerId);
                const mv = (e2) => setFuture(at(e2));
                const up = () => { bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); };
                bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up);
                return;
            }
            setFuture(gpd.future + (m > gpd.future ? 1 : -1));            // b. one minute toward it
        });
    }
    function gpdTitle() {
        gpdV.querySelector('.tt').textContent = gpd.future
            ? `Graphic Plan Display - Future Time +${gpd.future}` : 'Graphic Plan Display - Current Time';
        gpdV.classList.toggle('future', gpd.future > 0);
    }
    const sameMap = (a) => a && a.range === S.gpd.range && a.lat === S.gpd.lat && a.lon === S.gpd.lon;
    gpdV.querySelector('.vmenu').addEventListener('mousedown', (ev) => {
        const b = ev.target.closest('[data-a]');
        if (!b || b.classList.contains('off')) return;
        const a = b.dataset.a;
        if (a === 'range') {
            ev.preventDefault();
            const i = RANGES.indexOf(S.gpd.range);
            const j = ev.button === 1 ? Math.min(RANGES.length - 1, i + 1) : Math.max(0, i - 1);
            S.gpd.range = RANGES[j < 0 ? 3 : j];
        } else if (ev.button !== 0) return;
        else if (a === 'clean') { gpd.shows.clear(); gpd.trial = null; sendTrial(); }
        else if (a === 'recenter') { S.gpd.lat = null; S.gpd.lon = null; }
        else if (a === 'supp') S.gpd.suppress = !S.gpd.suppress;
        else if (a === 'show' && selected) { gpdShow(selected.gufi, 'show'); return; }
        else if (a === 'showall' && selected) { gpdShow(selected.gufi, 'all'); return; }
        else if (a === 'plan' && selected) { ev.stopPropagation(); planOptions(b, aclRows.get(selected.gufi), 'gpd'); return; }
        else if (a === 'hold' && selected) { openPm('hold', aclRows.get(selected.gufi), 'acl'); return; }
        else if (a === 'graphic' && selected) { openGfx(aclRows.get(selected.gufi)); return; }
        else if (a === 'sendam' || a === 'sendint') { sendTrialAm(gpdTrial(), a === 'sendint' ? 'int' : 'am'); return; }
        else if (a === 'exit') {
            // 5.2.5: exiting the GPD loses the map center and range (Save GPD Map keeps them).
            S.gpd.lat = null; S.gpd.lon = null; S.gpd.range = DEF.gpd.range; setFuture(0);
            gpdV.hidden = true; S.views.gpd.hidden = true; save(); renderToolbar(); gpdMenu();
            return;
        }
        else if (a === 'saved' && S.gpd.saved) { Object.assign(S.gpd, { range: S.gpd.saved.range, lat: S.gpd.saved.lat, lon: S.gpd.saved.lon }); }
        else if (a === 'tmpl') { openTemplate(selected && selected.list === 'acl' ? aclRows.get(selected.gufi) : null); return; }
        else if (a === 'mapopt') { ev.stopPropagation(); mapOptions(b); return; }
        else if (a === 'tools') {
            ev.stopPropagation();   // the menu opens on this press; don't let it close it
            // 5.2.6 e: "Save GPD Map" until the current map is the saved one, then "Saved Map".
            toolsMenu(b, [sameMap(S.gpd.saved)
                ? { label: 'Saved Map', act: () => {} }
                : { label: 'Save GPD Map', act: () => { saveGpdMap(); } }]);
            return;
        }
        save(); gpdMenu(); drawGpd();
    });
    function saveGpdMap() {
        // A map never panned is centered on the traffic; keep the center actually shown.
        if (S.gpd.lat == null && gpd.view) { S.gpd.lat = gpd.view.lat0; S.gpd.lon = gpd.view.lon0; }
        S.gpd.saved = { range: S.gpd.range, lat: S.gpd.lat, lon: S.gpd.lon };
        save(); gpdMenu(); drawGpd();
    }

    // Map Options Menu (5.2.5): Map Features and AC Display.
    function mapOptions(anchor) {
        openMenu(anchor, 'Map Options Menu', [
            { label: 'Map Features...', act: () => mapFeatures(anchor) },
            { label: 'AC Display Menu...', act: () => acDisplay(anchor) },
        ], true);
    }
    // Map Features (5.2.5 item 1, symbols per Fig 5-4). Labels exist only for fixes,
    // intersections, airports and SAAs (5.1.3); boundaries and airways have none.
    const FEAT = [
        ['sector', 'Sector Boundaries'], ['centers', 'Adjacent Center Boundaries'],
        ['approach', 'Approach Control Boundaries', 'No approach control boundary source'],
        ['saa', 'Special Activity Airspace'], ['saaLbl', 'SAA Labels'], ['awy', 'Airways'],
        ['apt', 'Airports'], ['aptLbl', 'Airport Labels'], ['nav', 'NAVAIDs'], ['navLbl', 'NAVAID Labels'],
        ['wpt', 'Waypoints'], ['wptLbl', 'Waypoint Labels'], ['scale', 'Range Scale'],
    ];
    function mapFeatures(anchor) {
        openMenu(anchor, 'Map Features Menu', FEAT.map(([k, label, na]) => na ? { label, off: true } : {
            label, on: !!S.gpd.feat[k],
            act: () => { S.gpd.feat[k] = !S.gpd.feat[k]; save(); loadFeatures(); gpdMenu(); drawGpd(); mapFeatures(anchor); },
        }), true);
    }
    const altTxt = (lo, hi) => (lo == null && hi == null) ? '' : `${pad3(lo == null ? 0 : lo)}B${pad3(hi == null ? 999 : hi)}`;
    function acDisplay(anchor) {
        const ac = S.gpd.ac;
        const again = () => { save(); drawGpd(); acDisplay(anchor); };
        openMenu(anchor, 'AC Display Menu', [
            { label: 'Aircraft List Filter', on: true, off: true },
            { label: 'Altitude Filter Limits ', input: { value: altTxt(ac.altLo, ac.altHi), size: 7, max: 7, set: (v) => {
                if (!v) { ac.altLo = null; ac.altHi = null; return true; }
                const m = /^(\d{1,3})B(\d{1,3})$/.exec(v);
                if (!m || +m[1] > +m[2]) return false;
                ac.altLo = +m[1]; ac.altHi = +m[2]; return true;
            } }, act: again },
            { label: 'Auto Data Block Offset', on: ac.offset, act: () => { ac.offset = !ac.offset; again(); } },
            { label: 'Route Preview Time (min) ', input: { value: ac.preview ? String(ac.preview) : '', size: 2, max: 2, set: (v) => {
                if (!v) { ac.preview = 0; return true; }
                if (!/^\d{1,2}$/.test(v) || +v > 20) return false;
                ac.preview = +v; return true;
            } }, act: again },
        ], true);
    }

    // Map features from NASR and the FAA's special use airspace layer, fetched once when first
    // turned on and kept to this center's neighborhood.
    const featData = {};
    function nearCenter() {
        const rings = myBnd().flatMap((f) => SwimGeo.rings(f.geometry));
        if (!rings.length) return () => true;
        let a = 90, b = -90, c = 180, d = -180;
        for (const r of rings) for (const [lon, lat] of r) { a = Math.min(a, lat); b = Math.max(b, lat); c = Math.min(c, lon); d = Math.max(d, lon); }
        return (lat, lon) => lat > a - 3 && lat < b + 3 && lon > c - 4 && lon < d + 4;
    }
    function loadFeatures() {
        const f = S.gpd.feat;
        const get = (k, url, conv) => {
            if (featData[k] !== undefined) return;
            featData[k] = null;
            fetch(url).then((r) => r.ok ? r.json() : null).then((j) => {
                if (!j) { featData[k] = []; return; }
                const near = nearCenter();
                featData[k] = conv(j).filter((p) => p.pts || near(p.lat, p.lon));
                drawGpd();
            }).catch(() => { featData[k] = []; });
        };
        if (f.apt || f.aptLbl) get('apt', '/api/nasr/airports', (j) => (Array.isArray(j) ? j : []).map((p) => ({ id: p.lid || p.Lid, lat: p.lat ?? p.Lat, lon: p.lon ?? p.Lon })));
        if (f.nav || f.navLbl) get('nav', '/api/nasr/overlay/navaids', (j) => (Array.isArray(j) ? j : []).map((p) => ({ id: p[0], lat: p[1], lon: p[2] })));
        if (f.wpt || f.wptLbl) get('wpt', '/api/nasr/overlay/fixes', (j) => (Array.isArray(j) ? j : []).map((p) => ({ id: p[0], lat: p[1], lon: p[2] })));
        if (f.awy) get('awy', '/api/nasr/airways', (j) => (Array.isArray(j) ? j : []).filter((a) => a.points && a.points.some((q) => nearCenter()(q[0], q[1])))
            .map((a) => ({ id: a.id, pts: a.points, lat: a.points[0][0], lon: a.points[0][1] })));
        if (f.saa || f.saaLbl) get('saa', '/api/airspace/sua', (j) => (j.areas || []).filter((a) => a.ring && a.ring.length > 2).map((a) => {
            let x = 0, y = 0;
            for (const q of a.ring) { x += q[0]; y += q[1]; }
            return { id: a.name, type: a.type, ring: a.ring, lat: y / a.ring.length, lon: x / a.ring.length };
        }));
    }
    // Drawn under the traffic, white per Fig 5-4: airports a box, VOR/VORTACs a circle with a dot,
    // other waypoints a plus, SAAs a solid line, airways thin lines.
    function drawFeatures(g, P, w, h) {
        const f = S.gpd.feat;
        const fam = cvFont();
        g.font = '11px ' + fam; g.lineWidth = 1; g.setLineDash([]);
        const on = (x, y) => x > -20 && y > -20 && x < w + 20 && y < h + 20;
        if (f.awy && featData.awy) {
            g.strokeStyle = '#9a9a9a';
            for (const a of featData.awy) {
                g.beginPath();
                a.pts.forEach((q, i) => { const [x, y] = P(q[0], q[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
                g.stroke();
            }
        }
        if ((f.saa || f.saaLbl) && featData.saa) {
            g.strokeStyle = '#fff'; g.fillStyle = '#fff';
            for (const a of featData.saa) {
                if (f.saa) {
                    g.beginPath();
                    a.ring.forEach((q, i) => { const [x, y] = P(q[1], q[0]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
                    g.closePath(); g.stroke();
                }
                if (f.saaLbl) { const [x, y] = P(a.lat, a.lon); if (on(x, y)) g.fillText(a.id, x, y); }
            }
        }
        const pts = (k, sym, lbl) => {
            const list = featData[k];
            if (!list || (!f[k] && !f[lbl])) return;
            g.strokeStyle = '#fff'; g.fillStyle = '#fff';
            for (const p of list) {
                const [x, y] = P(p.lat, p.lon);
                if (!on(x, y)) continue;
                if (f[k]) sym(x, y);
                if (f[lbl]) g.fillText(p.id, x + 6, y - 4);
            }
        };
        pts('wpt', (x, y) => { g.beginPath(); g.moveTo(x - 4, y); g.lineTo(x + 4, y); g.moveTo(x, y - 4); g.lineTo(x, y + 4); g.stroke(); }, 'wptLbl');
        pts('nav', (x, y) => { g.beginPath(); g.arc(x, y, 4, 0, 2 * Math.PI); g.stroke(); g.fillRect(x - 1, y - 1, 2, 2); }, 'navLbl');
        pts('apt', (x, y) => { g.strokeRect(x - 3.5, y - 3.5, 7, 7); }, 'aptLbl');
    }

    function openGpd() {
        if (gpdV.hidden) { gpdV.hidden = false; S.views.gpd.hidden = false; save(); renderToolbar(); }
        gpdV.style.zIndex = ++zTop;
        drawGpd();
    }
    // Show toggles one flight's route and alerts; a second Show on the same flight removes them.
    function gpdShow(g, mode, kind) {
        const had = gpd.shows.get(g);
        if (had && had.mode === mode && had.kind === kind) gpd.shows.delete(g);
        else gpd.shows.set(g, { mode, kind });
        if (!gpd.routes.has(g)) {
            gpd.routes.set(g, null);
            fetch('/api/route/' + encodeURIComponent(g)).then((r) => r.json())
                .then((j) => { gpd.routes.set(g, j.waypoints || []); drawGpd(); })
                .catch(() => gpd.routes.set(g, []));
        }
        gpdMenu(); drawGpd();
    }

    async function loadMaps() {
        try {
            // The FAA's ARTCC boundary file, the one the ERAM scope draws, so both positions show
            // the same lines. It holds a high (ARTCC_H) and a low (ARTCC_L) outline per center.
            const r = await fetch('/ARTCC_BOUND.geojson');
            if (r.ok) gpd.bnd = await r.json();
        } catch (e) { /* the GPD still works without the map */ }
        drawGpd();
        // The SIG list keeps the SIGMETs that touch this center, and the Wind Grid Display
        // centers on it, so both wait for the boundary.
        renderSig(); drawWind(); renderToolbar(); renderAcl();
    }
    async function loadSectors() {
        if (gpd.sectors || !aclMeta || !aclMeta.sectors) return;
        gpd.sectors = [];
        for (const sec of aclMeta.sectors) {
            try {
                const r = await fetch(`/api/airspace/favs/${FAC}?sector=${encodeURIComponent(sec)}`);
                if (!r.ok) continue;
                const j = await r.json();
                for (const f of j.features || []) if (!(f.properties || {}).exclude) gpd.sectors.push(f);
            } catch (e) { /* no FAV data held for this center */ }
        }
        drawGpd(); drawWind();
    }

    // A boundary feature's center: IDENT in the FAA file.
    const bndId = (f) => String((f.properties || {}).IDENT || (f.properties || {}).id || '').toUpperCase().replace(/^K/, '');
    // This center's outline: the high-stratum pieces (ZNY has two), else whatever the file has.
    function myBnd() {
        const all = gpd.bnd ? (gpd.bnd.features || []).filter((f) => bndId(f) === FAC && f.geometry) : [];
        const high = all.filter((f) => (f.properties || {}).LOCAL_TYPE === 'ARTCC_H');
        return high.length ? high : all;
    }
    // Center boundaries (ours bold) and this position's sectors, for the GPD and the Wind Grid.
    function drawMap(g, P, c) {
        const ringPath = (ring) => {
            g.beginPath();
            ring.forEach((p, i) => { const [x, y] = P(p[1], p[0]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
            g.stroke();
        };
        if (gpd.bnd) for (const f of gpd.bnd.features || []) {
            const mine = bndId(f) === FAC;
            if (!mine && !c.other) continue;
            g.strokeStyle = mine ? c.mine : c.other; g.lineWidth = mine ? c.mineW : (c.otherW || 1);
            for (const r of SwimGeo.rings(f.geometry)) ringPath(r);
        }
        if (gpd.sectors && c.sector) {
            g.strokeStyle = c.sector; g.lineWidth = 1;
            for (const f of gpd.sectors) for (const r of SwimGeo.rings(f.geometry)) ringPath(r);
        }
    }

    // Straight-line projection along the track velocity, altitude toward the cleared altitude at
    // the probe's rate. The same model the server's probe uses (ConflictProbe.At).
    function project(t, sec) {
        if (t.lat == null || t.lon == null) return null;
        const h = sec / 3600;
        const lat = t.lat + (t.vy || 0) * h / 60;
        const cos = Math.cos(t.lat * Math.PI / 180);
        const lon = t.lon + (cos > 0.01 ? (t.vx || 0) * h / 60 / cos : 0);
        let alt = t.rAlt;
        const fpm = (aclMeta && aclMeta.probe && aclMeta.probe.vertFpm) || 2000;
        if (alt != null && t.cleared != null && Math.abs(t.cleared - alt) > 1) {
            const dz = fpm * sec / 60;
            alt = t.cleared > alt ? Math.min(t.cleared, alt + dz) : Math.max(t.cleared, alt - dz);
        }
        return { lat, lon, alt };
    }

    function drawGpd() {
        if (!gpdV || gpdV.hidden) return;
        const w = gpdBody.clientWidth, h = gpdBody.clientHeight;
        if (w < 10 || h < 10) return;
        const dpr = window.devicePixelRatio || 1;
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
            cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
            cv.style.width = w + 'px'; cv.style.height = h + 'px';
        }
        const g = cv.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
        const rows = [...aclRows.values()].filter((r) => !(S.ent[r.gufi] || {}).gone && r.lat != null);
        // Center: the user's, else the middle of the list's traffic, else the center's boundary.
        let lat0 = S.gpd.lat, lon0 = S.gpd.lon;
        if (lat0 == null) {
            if (rows.length) {
                lat0 = rows.reduce((a, r) => a + r.lat, 0) / rows.length;
                lon0 = rows.reduce((a, r) => a + r.lon, 0) / rows.length;
            } else {
                const f = myBnd()[0];
                const ring = f && f.geometry && (f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : (f.geometry.coordinates[0] || [])[0]);
                if (ring && ring.length) { lat0 = ring.reduce((a, p) => a + p[1], 0) / ring.length; lon0 = ring.reduce((a, p) => a + p[0], 0) / ring.length; }
                else { lat0 = 39; lon0 = -77; }
            }
        }
        gpd.view = { lat0, lon0 };
        const scale = Math.min(w, h) / 2 / S.gpd.range;   // px per NM
        const cosL = Math.cos(lat0 * Math.PI / 180);
        const proj = SwimGeo.flat(lat0, lon0, scale, w, h);
        const P = proj.P;
        gpd.P = P; gpd.inv = proj.inv; gpd.scale = scale;

        // Map: center boundaries (bold white for ours), sector boundaries (white).
        g.lineJoin = 'round';
        const F = S.gpd.feat;
        drawFeatures(g, P, w, h);
        drawMap(g, P, { mine: '#fff', mineW: 2.2, other: F.centers ? '#fff' : null, otherW: 2.2, sector: F.sector ? '#fff' : null });

        const t = gpd.future * 60;
        const ackOf = (r) => (S.ent[r.gufi] || {}).ack || {};

        // Shown routes, the trial plan, and conflict geometry.
        for (const [gu, sh] of gpd.shows) {
            const r = aclRows.get(gu);
            if (!r) continue;
            const wps = gpd.routes.get(gu);
            if (wps && wps.length > 1) {
                g.strokeStyle = '#fff'; g.lineWidth = 1; g.setLineDash([]);
                g.beginPath();
                // From the aircraft onward: drop the waypoints already behind it.
                let start = 0;
                if (r.lat != null) {
                    let best = Infinity;
                    wps.forEach((p, i) => { const d = (p[0] - r.lat) ** 2 + ((p[1] - r.lon) * cosL) ** 2; if (d < best) { best = d; start = i; } });
                    const [x0, y0] = P(r.lat, r.lon); g.moveTo(x0, y0);
                    // Skip the nearest point if it lies behind the track.
                    if (r.vx != null && start + 1 < wps.length) {
                        const p = wps[start];
                        const dot = (p[1] - r.lon) * cosL * r.vx + (p[0] - r.lat) * r.vy;
                        if (dot < 0) start += 1;
                    }
                }
                for (let i = start; i < wps.length; i++) { const [x, y] = P(wps[i][0], wps[i][1]); if (i === start && r.lat == null) g.moveTo(x, y); else g.lineTo(x, y); }
                g.stroke();
            }
            const list = ((r.probe || {}).list || []).filter((c) => sh.mode === 'all' || !sh.kind || c.kind === sh.kind);
            for (const c of list) {
                const col = c.kind === 'R' ? PAL.red : PAL.yellow;
                const [ax, ay] = P(c.at[0], c.at[1]);
                const [bx, by] = P(c.otherAt[0], c.otherAt[1]);
                g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1.5; g.setLineDash([4, 3]);
                g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke(); g.setLineDash([]);
                for (const [x, y] of [[ax, ay], [bx, by]]) { g.beginPath(); g.arc(x, y, 4, 0, 2 * Math.PI); g.stroke(); }
                g.font = '12px ' + cvFont();
                g.fillText(`${hhmm(c.start)}`, ax + 6, ay - 6);
                // The other aircraft, as surrounding traffic.
                if (c.other) {
                    const o = project(c.other, t);
                    if (o) {
                        const [x, y] = P(o.lat, o.lon);
                        drawTarget(g, x, y, c.other.vx, c.other.vy, '#bbb');
                        g.fillStyle = '#bbb';
                        g.fillText(c.acid || '', x + 8, y - 4);
                        g.fillText(String(Math.round((o.alt || 0) / 100)).padStart(3, '0'), x + 8, y + 9);
                    }
                }
            }
        }
        if (gpd.trial && gpd.trial.pts && gpd.trial.pts.length > 1) {
            g.strokeStyle = PAL.cyanText; g.lineWidth = 1.5; g.setLineDash([8, 4]);
            g.beginPath();
            gpd.trial.pts.forEach((p, i) => { const [x, y] = P(p[0], p[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
            g.stroke(); g.setLineDash([]);
            g.fillStyle = PAL.cyanText;
            g.font = '11px ' + cvFont();
            for (const p of gpd.trial.pts) if (p[2]) { const [x, y] = P(p[0], p[1]); g.fillRect(x - 1.5, y - 1.5, 3, 3); g.fillText(p[2], x + 4, y - 3); }
            const p0 = gpd.trial.pts[Math.floor(gpd.trial.pts.length / 2)];
            const [tx, ty] = P(p0[0], p0[1]);
            g.font = '12px ' + cvFont();
            g.fillText(gpd.trial.id, tx + 6, ty + 14);
        }

        // Graphic route being built (5.2.2): aircraft, then the points picked so far.
        const gr = gfx && !gfxV.hidden && aclRows.get(gfx.r.gufi);
        if (gr && gr.lat != null) {
            const pts = [[gr.lat, gr.lon], ...gfx.pts].map((p) => P(p[0], p[1]));
            g.strokeStyle = PAL.cyanText; g.lineWidth = 1.5; g.setLineDash([3, 3]);
            g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); g.setLineDash([]);
            g.lineWidth = 1;
            for (const [x, y] of pts.slice(1)) { g.beginPath(); g.moveTo(x - 4, y - 4); g.lineTo(x + 4, y + 4); g.moveTo(x + 4, y - 4); g.lineTo(x - 4, y + 4); g.stroke(); }
        }

        // Data blocks (TI 6110.101 5.1): line 0 alerts, ACID, altitude, destination and speed,
        // and the assigned altitude while climbing under an interim.
        const fam = cvFont();
        g.font = '13px ' + fam;
        gpd.hits = [];
        const AC = S.gpd.ac;
        const placed = [];      // data block rectangles, for Auto Data Block Offset
        for (const r of rows) {
            const p = project(r, t);
            if (!p) continue;
            // AC Display altitude filter limits (hundreds of feet).
            if ((AC.altLo != null || AC.altHi != null) && p.alt != null) {
                const a = p.alt / 100;
                if (a < (AC.altLo ?? 0) || a > (AC.altHi ?? 999)) continue;
            }
            const [x, y] = P(p.lat, p.lon);
            if (x < -60 || y < -60 || x > w + 60 || y > h + 60) continue;
            const sel = selected && selected.gufi === r.gufi;
            const shown = gpd.shows.has(r.gufi);
            // Route preview: where the flight will be in the preview time, straight along its track.
            if (AC.preview) {
                const q = project(r, t + AC.preview * 60);
                if (q) {
                    const [qx, qy] = P(q.lat, q.lon);
                    g.strokeStyle = '#fff'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(qx, qy); g.stroke();
                }
            }
            drawTarget(g, x, y, r.vx, r.vy, '#fff');
            gpd.hits.push({ x, y, gufi: r.gufi });
            if (S.gpd.suppress && !shown && !sel) continue;
            // Leader to the upper right; with Auto Data Block Offset, the first of the four
            // diagonals whose block does not overlap one already drawn.
            const BW = 80, BH = 62;
            // The block's box for a leader toward (sx, sy); its near corner sits 16 px off the target.
            const box = (sx, sy) => [sx > 0 ? x + 16 : x - 16 - BW, sy < 0 ? y - 10 - BH : y + 10];
            const free = (bx, by) => !placed.some((b) => bx < b[0] + BW && bx + BW > b[0] && by < b[1] + BH && by + BH > b[1]);
            let dx = 1, dy = -1;
            if (AC.offset) for (const [sx, sy] of [[1, -1], [-1, -1], [1, 1], [-1, 1]]) { if (free(...box(sx, sy))) { dx = sx; dy = sy; break; } }
            const [bx, by] = box(dx, dy);
            placed.push([bx, by]);
            const lx = bx + 2, ly = by + 46;     // ly: the ACID line's baseline sits two lines down
            g.strokeStyle = '#fff'; g.lineWidth = 1;
            g.beginPath(); g.moveTo(x + 4 * dx, y + 4 * dy);
            g.lineTo(dx > 0 ? bx : bx + BW, dy < 0 ? by + BH - 4 : by + 4); g.stroke();
            const lh = 14;
            let yy = ly - lh * 2 + 4;
            // Line 0
            const pr = r.probe || {};
            const ack = ackOf(r);
            if (pr.x) { g.fillStyle = PAL.brown; g.fillText('X X X', lx, yy); }
            else {
                const all = (k) => (pr.list || []).filter((c) => c.kind === k).every((c) => ack[c.acid + k]);
                let cx = lx;
                if (pr.r) { g.fillStyle = all('R') ? '#fff' : PAL.red; g.fillText(String(pr.r), cx, yy); }
                cx += 16;
                if (pr.y) { g.fillStyle = all('Y') ? '#fff' : PAL.yellow; g.fillText(String(pr.y), cx, yy); }
            }
            yy += lh;
            g.fillStyle = '#fff';
            const idw = g.measureText(r.acid || '').width;
            if (sel) { g.fillRect(lx - 2, yy - 11, idw + 4, 14); g.fillStyle = '#000'; }
            g.fillText(r.acid || '', lx, yy);
            if (r.nonAdsb && S.nonAdsb) { g.fillStyle = PAL.coral; g.fillText('A', lx + idw + 8, yy); }
            g.fillStyle = '#fff';
            yy += lh;
            // An altitude amended in this page shows as amended (5.3.5.2: "reflected in the data block").
            const altTxt = localAlt.has(r.gufi) ? shownAlt(r) : gpdAlt(r, p);
            g.fillText(altTxt, lx, yy);
            gpd.hits.push({ x: lx, y: yy - 11, w: Math.max(24, g.measureText(altTxt).width), h: 14, gufi: r.gufi, k: 'alt' });
            const dest = String(r.dest || '').slice(0, 4);
            const gs = Math.round(Math.hypot(r.vx || 0, r.vy || 0));
            yy += lh; g.fillText(`${dest.padEnd(4)} ${gs ? String(gs).padStart(3, '0') : ''}`, lx, yy);
            const l4 = gpdLine4(r, p);
            if (l4) { yy += lh; g.fillText(l4, lx, yy); }
        }
        if (!rows.length) {
            g.fillStyle = '#8a8a8a'; g.font = '13px ' + fam;
            g.fillText(aclLoaded ? 'No positioned flights on the Aircraft List.' : 'Loading...', 12, 20);
        }
        drawScale();
    }
    function drawTarget(g, x, y, vx, vy, col) {
        g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1.3;
        g.beginPath(); g.moveTo(x, y - 4); g.lineTo(x + 4, y); g.lineTo(x, y + 4); g.lineTo(x - 4, y); g.closePath(); g.fill();
        const sp = Math.hypot(vx || 0, vy || 0);
        if (sp > 1) {
            // Direction of flight arrow.
            const ux = vx / sp, uy = -vy / sp, L = 16;
            const ex = x + ux * L, ey = y + uy * L;
            g.beginPath(); g.moveTo(x + ux * 5, y + uy * 5); g.lineTo(ex, ey);
            g.moveTo(ex, ey); g.lineTo(ex - ux * 5 - uy * 3, ey - uy * 5 + ux * 3);
            g.moveTo(ex, ey); g.lineTo(ex - ux * 5 + uy * 3, ey - uy * 5 - ux * 3);
            g.stroke();
        }
    }
    const h3 = EramFmt.fl3;
    // Line 2 as on the R-side data block (shared/eram-fmt.js), from the probe's trajectory.
    function gpdAlt(r, p) {
        const traj = p.alt;
        if (r.cleared == null) return h3(traj);
        return EramFmt.altLine({
            assigned: r.cleared, reported: traj, interim: r.interim ? r.cleared : null,
            initSide: traj == null ? 0 : (traj < r.cleared ? -1 : 1),
        });
    }
    function gpdLine4(r, p) {
        if (r.interim && r.assigned != null && p.alt != null && r.assigned > p.alt) return h3(r.assigned);
        return '';
    }

    // Mouse: left selects, middle Shows, drag pans, wheel changes range.
    cv.addEventListener('contextmenu', (ev) => ev.preventDefault());
    cv.addEventListener('pointerdown', (ev) => {
        if (ev.button === 1) ev.preventDefault();
        gpd.drag = { x: ev.clientX, y: ev.clientY, moved: false, btn: ev.button, lat: gpd.view && gpd.view.lat0, lon: gpd.view && gpd.view.lon0 };
        cv.setPointerCapture(ev.pointerId);
    });
    cv.addEventListener('pointermove', (ev) => {
        const d = gpd.drag;
        if (!d || d.btn !== 0) return;
        const dx = ev.clientX - d.x, dy = ev.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) < 4) return;
        d.moved = true;
        const cosL = Math.cos(d.lat * Math.PI / 180);
        S.gpd.lat = d.lat + dy / gpd.scale / 60;
        S.gpd.lon = d.lon - dx / gpd.scale / 60 / cosL;
        drawGpd();
    });
    cv.addEventListener('pointerup', (ev) => {
        const d = gpd.drag; gpd.drag = null;
        if (!d) return;
        if (d.moved) { save(); return; }
        const rc = cv.getBoundingClientRect();
        const mx = ev.clientX - rc.left, my = ev.clientY - rc.top;
        // 5.2.2: with the Graphic Menu open, a left click picks a point of the graphic route.
        if (gfx && !gfxV.hidden && d.btn === 0 && gpd.inv) {
            const [lat, lon] = gpd.inv(mx, my);
            gfx.pts.push([lat, lon]);
            gfxV.style.zIndex = ++zTop;     // picking points keeps the menu on top of the GPD
            renderGfx(); drawGpd();
            return;
        }
        // The data block's altitude: a left click opens the Altitude Menu (5.3.5.2).
        const af = d.btn === 0 && (gpd.hits || []).find((h) => h.k === 'alt' && mx >= h.x - 2 && mx <= h.x + h.w + 2 && my >= h.y && my <= h.y + h.h);
        if (af && aclRows.get(af.gufi)) { selected = { list: 'acl', gufi: af.gufi }; renderAcl(); gpdMenu(); drawGpd(); openPm('alt', aclRows.get(af.gufi), 'acl'); return; }
        let hit = null, best = 12 * 12;
        for (const h of gpd.hits || []) { if (h.k) continue; const dd = (h.x - mx) ** 2 + (h.y - my) ** 2; if (dd < best) { best = dd; hit = h; } }
        if (!hit) return;
        if (d.btn === 0) { selected = selected && selected.gufi === hit.gufi ? null : { list: 'acl', gufi: hit.gufi }; renderAcl(); gpdMenu(); drawGpd(); }
        else if (d.btn === 1) gpdShow(hit.gufi, 'all');
        else if (d.btn === 2) openGfx(aclRows.get(hit.gufi));     // 5.2.2: right-click a data block
    });
    cv.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        const i = RANGES.indexOf(S.gpd.range);
        S.gpd.range = RANGES[Math.max(0, Math.min(RANGES.length - 1, (i < 0 ? 3 : i) + (ev.deltaY > 0 ? 1 : -1)))];
        save(); gpdMenu(); drawGpd();
    }, { passive: false });

    // ── Graphic Menu (TI 6110.101 5.2.2, Fig 5-7) ──────────────────────────
    // Opened by Graphic... with a GPD entry selected, or by right-clicking its data block (the
    // manual: the destination field). Left clicks on the map pick the points of a new route; a
    // rejoin fix from the columns completes it, and the graphic trial plan is drawn on the GPD.
    // A trial with points is probed along them and the route from the rejoin fix; with no points
    // it is a direct-to trial. Include PAR / Append * / Append (+) are amendment options,
    // grayed because nothing is sent to ERAM.
    const gfxV = fixedView('gfx', 'Graphic Menu', 'gfxm');
    gfxV.hidden = true; S.views.gfx.hidden = true;
    const llTxt = (lat, lon) => {
        const dm = (v, n) => { const a = Math.abs(v), d = Math.floor(a), m = Math.round((a - d) * 60);
            return String(m === 60 ? d + 1 : d).padStart(n, '0') + String(m === 60 ? 0 : m).padStart(2, '0'); };
        return `${dm(lat, 2)}${lat < 0 ? 'S' : 'N'}/${dm(lon, 3)}${lon < 0 ? 'W' : 'E'}`;
    };
    function openGfx(r) {
        if (!r) return;
        gfx = { r, pts: [], fixes: null };
        gfxV.hidden = false; S.views.gfx.hidden = false; gfxV.style.zIndex = ++zTop;
        renderGfx(); drawGpd(); save();
        routeFixes(r).then((f) => { if (gfx && gfx.r === r) { gfx.fixes = f; renderGfx(); } });
    }
    function closeGfx() { gfx = null; gfxV.hidden = true; S.views.gfx.hidden = true; drawGpd(); save(); }
    function renderGfx() {
        if (!gfx) return;
        const r = gfx.r;
        let cols = '';
        if (gfx.fixes == null) cols = '<div class="empty">Loading route...</div>';
        else if (!gfx.fixes.length) cols = '<div class="empty">No route fixes ahead.</div>';
        else {
            const half = Math.ceil(gfx.fixes.length / 2), c = [gfx.fixes.slice(0, half), gfx.fixes.slice(half)];
            cols = `<div class="gfxcols">` + c.map((k) => `<div class="dcol">` + k.map((f) =>
                `<div class="dfx" data-rj="${esc(f.id)}" title="${esc(f.nm + ' NM' + (f.eta ? ', ' + f.eta + 'Z' : ''))}">${esc(f.id)}</div>`).join('') + `</div>`).join('') + `</div>`;
        }
        gfxV.querySelector('.vbody').innerHTML =
            `<div class="gfxid">${esc(pad3(r.cid))} ${esc(r.acid || '')} ${esc(r.type || '')}</div>` +
            `<div class="gfxck"><span class="off" title="${esc(RO)}">&#9633; Include PAR</span>` +
            `<span class="off" title="${esc(RO)}">&#9633; Append *</span><span class="off" title="${esc(RO)}">&#9633; Append &#8853;</span></div>` +
            cols +
            `<div class="gfxpts">${gfx.pts.length ? gfx.pts.map((p) => llTxt(p[0], p[1])).join(' ') : 'Pick points on the GPD, then a rejoin fix.'}</div>` +
            `<div class="trow ends"><span class="pb${gfx.pts.length ? '' : ' off'}" data-g="undo">Undo Point</span><span class="pb" data-g="exit">Exit</span></div>`;
        const gc = gfxV.querySelector('.gfxcols');
        if (gc) skinScroll(gc, { side: 'right', auto: true });
    }
    gfxV.querySelector('.vbody').addEventListener('click', async (ev) => {
        if (!gfx) return;
        const b = ev.target.closest('[data-g]');
        if (b && !b.classList.contains('off')) {
            if (b.dataset.g === 'exit') closeGfx();
            else { gfx.pts.pop(); renderGfx(); drawGpd(); }
            return;
        }
        const f = ev.target.closest('[data-rj]');
        if (!f) return;
        const r = gfx.r, pts = gfx.pts.slice(), fixes = gfx.fixes || [];
        const i = fixes.findIndex((x) => x.id === f.dataset.rj);
        closeGfx();
        if (!pts.length) { runTrial(r, { fix: f.dataset.rj }, `Direct ${f.dataset.rj}`); openGpd(); return; }
        const desc = 'Graphic ' + pts.map((p) => llTxt(p[0], p[1])).join('..') + '..' + f.dataset.rj;
        const cur = aclRows.get(r.gufi) || r;
        const ahead = [...pts.map((p) => [p[0], p[1], '']),
            ...fixes.slice(Math.max(0, i)).filter((x) => x.lat != null).map((x) => [x.lat, x.lon, x.id])];
        // Probed along the picked points and the route from the rejoin fix on.
        const tr = await runTrial(r, { path: pathParam([[cur.lat, cur.lon, ''], ...ahead]) }, desc);
        gpd.trial = { gufi: r.gufi, id: tr.id, route: desc, pts: [[cur.lat, cur.lon, ''], ...ahead] };
        sendTrial(); renderPlans(); openGpd(); drawGpd();
    });
    new ResizeObserver(() => drawGpd()).observe(gpdBody);
    gpdTitle(); gpdMenu(); loadMaps();
    if (document.fonts) document.fonts.ready.then(() => { drawGpd(); drawWind(); });

    // ── Station link (shared/eram-link.js) ─────────────────────────────────
    // With the ERAM scope (R-side) open in another window of this browser, the two follow one
    // sector, and the on-frequency icon is shared: the ACL shows it when the radar controller sets
    // it on the FDB, replacing an N (TI 6110.101 3.1.3.1). Selections, Show/GPD routes and
    // free text stay here, as the manual keeps them at this position; heading/speed and point out
    // acknowledgment are shared flight data and cross too (see 'fdata' below). Following
    // the R-side's sector instead of signing on separately (6110.100 1.4.8) is ours.
    const rVci = new Set();   // callsigns the R-side has on frequency
    function applyVci(gufi, acid, on) {
        if (acid) { if (on) rVci.add(acid); else rVci.delete(acid); }
        let hit = false;
        for (const [g, r] of aclRows) {
            if (g !== gufi && (!acid || r.acid !== acid)) continue;
            const e = S.ent[g] || (S.ent[g] = {});
            e.freq = !!on;
            if (on && e.bk === 'N') e.bk = '';
            hit = true;
        }
        return hit;
    }
    if (window.EramLink) {
        EramLink.on('position', (m) => {
            if (m.fac === FAC && m.sec === EramLink.normSec(SEC)) return;
            const q = new URLSearchParams({ fac: m.fac, sec: m.sec });
            if (APTS.length) q.set('apts', APTS.join(','));
            location.search = q.toString();
        });
        EramLink.on('hello', () => { EramLink.announce(FAC, SEC, true); });
        EramLink.on('vci', (m) => { if (applyVci(m.gufi, m.callsign, m.on)) { save(); renderAcl(); } });
        EramLink.on('vcistate', (m) => {
            const on = new Set((m.list || []).map((x) => x.callsign).filter(Boolean));
            const gufis = new Set((m.list || []).map((x) => x.gufi));
            rVci.clear();
            for (const c of on) rVci.add(c);
            for (const [g, r] of aclRows) {
                const want = gufis.has(g) || on.has(r.acid);
                const e = S.ent[g] || (S.ent[g] = {});
                if (want) { e.freq = true; if (e.bk === 'N') e.bk = ''; }
            }
            save(); renderAcl();
        });
        // Heading/speed and point-out acknowledgment are flight data the two positions share
        // (TI 6110.101 3.1.x, TI 6110.100 ch. 4): an entry at either position shows at both.
        EramLink.on('fdata', (m) => {
            let hit = false;
            for (const [rows, ents] of [[aclRows, S.ent], [depRows, S.dent]]) {
                for (const [g, r] of rows) {
                    if (g !== m.gufi && (!m.callsign || r.acid !== m.callsign)) continue;
                    const e = ents[g] || (ents[g] = {});
                    e.sh = m.h || undefined; e.ss = m.s || undefined;
                    // An altitude amended at the scope (QZ/QQ), in this column's format.
                    if ('alt' in m) e.amAlt = m.alt || undefined;
                    if (m.poAck) { e.poAck = e.poAck || {}; for (const p of r.po || []) e.poAck[p] = 1; }
                    hit = true;
                }
            }
            if (hit) { save(); renderAcl(); renderDep(); }
        });
        // The answer to a command this position sent to the host (see hostCommand).
        EramLink.on('cmdreply', (m) => { const fn = hostPend.get(m.id); if (fn) fn(m); });
        // Optional links (ours, Options Menu). A plain click on the scope's map while this
        // position's Route Menu is open picks the nearest route fix ahead as a direct-to trial.
        EramLink.on('mapclick', (m) => {
            if (!S.link.fixPick || !routeFor || routeV.hidden || !routeFix || !routeFix.length) return;
            if (depRows.has(routeFor.gufi) && !aclRows.has(routeFor.gufi)) return;
            let best = null, bd = Infinity;
            for (const f of routeFix) {
                if (f.lat == null) continue;
                const d = SwimGeo.distNm(m.lat, m.lon, f.lat, f.lon);
                if (d < bd) { bd = d; best = f; }
            }
            if (!best || bd > Math.max(1, m.tolNm || 0)) return;
            routeV.style.zIndex = ++zTop;
            runTrial(routeFor, { fix: best.id }, `Direct ${best.id}`);
        });
        // The R-side's flight readout (QF) selects the same flight here.
        EramLink.on('select', (m) => {
            if (!S.link.pick) return;
            for (const [list, rows] of [['acl', aclRows], ['dep', depRows]]) {
                const r = rows.get(m.gufi) || [...rows.values()].find((x) => m.callsign && x.acid === m.callsign);
                if (!r) continue;
                selected = { list, gufi: r.gufi };
                (list === 'acl' ? renderAcl : renderDep)();
                const el = views[list].querySelector(`.row[data-g="${CSS.escape(r.gufi)}"]`);
                if (el) el.scrollIntoView({ block: 'nearest' });
                return;
            }
        });
        EramLink.announce(FAC, SEC);
    }
    function sendFdata(g, e) {
        if (!window.EramLink) return;
        const r = aclRows.get(g) || depRows.get(g);
        EramLink.send('fdata', { gufi: g, callsign: r ? r.acid : null, h: e.sh || null, s: e.ss || null,
            poAck: !!Object.keys(e.poAck || {}).length });
    }
    // The trial plan on the GPD, drawn dashed on the scope (ours, Options Menu). An empty list
    // clears it there.
    function sendTrial(force) {
        if (!window.EramLink || (!S.link.trial && !force)) return;
        const t = S.link.trial ? gpd.trial : null;
        EramLink.send('trial', t ? { id: t.id, gufi: t.gufi, pts: t.pts } : { pts: [] });
    }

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
                if (ents === S.ent && rVci.has(r.acid)) { e.freq = true; e.bk = ''; }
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
            aclMeta = j; aclOld = false;
            merge(j.flights || [], aclRows, S.ent, aclLoaded, S.acl.manual);
            aclLoaded = true;
            save();
            renderAcl(); renderToolbar();
            loadSectors(); gpdMenu(); drawGpd();
            if (routeFor && aclRows.has(routeFor.gufi)) routeFor = aclRows.get(routeFor.gufi);
        } catch (err) {
            // 2.2: a view whose data is old gets a yellow title bar with OLD before the title.
            aclOld = true; aclTitle();
            acl.querySelector('.vtitle').title = err.message;
            acl.querySelector('.vtitle').style.background = 'var(--yellow)';
        } finally {
            aclBusy = false;
        }
        if (!aclOld) acl.querySelector('.vtitle').style.background = '';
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

    // ── Weather Station Report and Altimeter Settings views (TI 6110.101 ch. 11-12) ──
    // Fed from live METARs (/api/metars). Real ERAM shows its own weather-station report format;
    // here the entry is the METAR body after the station and time, which is what SWIM-era
    // facilities receive. -M- marks a station with no report. Entries are typed into the view
    // menu or by WR / QD in the MCA.
    function showOrSuppress(id) {
        const v = views[id], g = S.views[id];
        g.hidden = !g.hidden; v.hidden = g.hidden;
        if (!g.hidden) { v.style.zIndex = ++zTop; pollWx(); }
    }
    const wxV = makeView('wx', 'WX', 'small wxv');
    const asV = makeView('as', 'ALTIM SET', 'small asv');
    const metars = new Map();       // typed id -> { t: 'HHMM', body, alt: '994' | null }
    const FONT_PX = [0, 12, 14, 17];
    const validId = (s) => /^[A-Z0-9]{2,5}$/.test(s);
    // METAR reading and the batched fetch are shared with the ERAM scope (shared/metar.js).
    let wxBusy = false;
    async function pollWx() {
        const ids = [...new Set([...S.wx.ids, ...S.as.slots.filter(Boolean)])].filter((x) => /^[A-Z0-9]{3,4}$/.test(x));
        if (wxBusy || !ids.length || (S.views.wx.hidden && S.views.as.hidden)) { renderWx(); renderAs(); return; }
        wxBusy = true;
        try {
            const got = await SwimMetar.fetchMany(ids, { dropMod: true });
            for (const id of ids) {
                if (got.has(id)) metars.set(id, got.get(id)); else metars.delete(id);
            }
        } catch (e) { /* keep the last reports; ERAM keeps showing old data too */ }
        finally { wxBusy = false; renderWx(); renderAs(); }
    }
    SwimLive.every(pollWx, 120000);

    function styleSmall(v, cfg) {
        const b = v.querySelector('.vbody');
        b.style.fontSize = FONT_PX[cfg.font] + 'px';
        b.style.color = `hsl(0 0% ${cfg.bright}%)`;
        return b;
    }
    function wrap25(text) {
        // 25 characters a row; words wrap whole, a word longer than a row splits by character.
        const rows = []; let cur = '';
        for (let w of text.split(' ')) {
            while (w.length > 25) { if (cur) { rows.push(cur); cur = ''; } rows.push(w.slice(0, 25)); w = w.slice(25); }
            if (!w) continue;
            if (!cur) cur = w;
            else if (cur.length + 1 + w.length <= 25) cur += ' ' + w;
            else { rows.push(cur); cur = w; }
        }
        if (cur) rows.push(cur);
        return rows;
    }
    function renderWx() {
        const b = styleSmall(wxV, S.wx);
        const lineH = FONT_PX[S.wx.font] * 1.25;
        let html = '', n = 0;
        S.wx.ids.forEach((id, i) => {
            const m = metars.get(id);
            const head = `${id} ` + (m && m.t ? `<u>${m.t}</u>` : '');
            const rows = wrap25(`${id} ${m && m.t ? m.t : ''} ${m ? m.body : '-M-'}`.replace(/\s+/g, ' ').trim());
            n += rows.length;
            const first = rows.shift() || '';
            // Re-apply the underline on the time in the first row.
            const firstHtml = m && m.t && first.startsWith(id + ' ' + m.t)
                ? head + esc(first.slice(id.length + 1 + m.t.length)) : esc(first);
            html += `<div class="se" data-i="${i}">${firstHtml}${rows.map((r) => '<br>' + esc(r)).join('')}</div>`;
        });
        b.innerHTML = html;
        b.style.maxHeight = n ? Math.min(n, S.wx.lines) * lineH + 6 + 'px' : '0px';
        b.style.width = `calc(${26}ch + 22px)`;
    }
    function renderAs() {
        const b = styleSmall(asV, S.as);
        const lineH = FONT_PX[S.as.font] * 1.25;
        const per = 24 / S.as.col;
        let last = -1;
        S.as.slots.forEach((id, i) => { if (id) last = Math.max(last, i % per); });
        const rows = last + 1;
        let html = '';
        for (let r = 0; r < rows; r++) {
            html += '<div class="asr">';
            for (let c = 0; c < S.as.col; c++) {
                const i = c * per + r, id = S.as.slots[i];
                if (!id) { html += '<span class="asc"></span>'; continue; }
                const m = metars.get(id);
                html += `<span class="asc se" data-i="${i}">${esc(id.padEnd(5))} ${m && m.t ? m.t : '    '} ${m && m.alt ? m.alt : '-M-'}</span>`;
            }
            html += '</div>';
        }
        b.innerHTML = html;
        b.style.maxHeight = rows ? Math.min(rows, S.as.lines) * lineH + 6 + 'px' : '0px';
    }
    function toggleStation(kind, id) {
        if (kind === 'wx') {
            const i = S.wx.ids.indexOf(id);
            if (i >= 0) S.wx.ids.splice(i, 1);          // compacts (11.1.2)
            else S.wx.ids.unshift(id);                   // added to the first position
        } else {
            const i = S.as.slots.indexOf(id);
            if (i >= 0) S.as.slots[i] = null;            // the position stays empty (12.1.2)
            else {
                const per = 24 / S.as.col;
                // First blank: lines top to bottom, columns left to right.
                let at = -1;
                for (let r = 0; r < per && at < 0; r++)
                    for (let c = 0; c < S.as.col; c++) { const k = c * per + r; if (!S.as.slots[k]) { at = k; break; } }
                if (at < 0) return false;
                S.as.slots[at] = id;
            }
        }
        save(); pollWx();
        return true;
    }
    function smallMenu(kind) {
        const v = views[kind], cfg = S[kind];
        v.querySelector('.smenu')?.remove();
        const items = kind === 'wx'
            ? [['lines', 'LINES', 3, 21], ['font', 'FONT', 1, 3], ['bright', 'BRIGHT', 0, 100]]
            : [['lines', 'LINES', 3, 24], ['col', 'COL', 1, 4], ['font', 'FONT', 1, 3], ['bright', 'BRIGHT', 0, 100]];
        const m = document.createElement('div');
        m.className = 'smenu';
        const draw = (input, bad) => {
            m.innerHTML = `<div class="smt"><span>${kind === 'wx' ? 'WX' : 'AS'}</span><span class="x" title="Close">X</span></div>` +
                (input != null
                    ? `<div class="sin"><input maxlength="5" value="${esc(input)}" spellcheck="false"></div>${bad ? '<div class="bad">INVALID</div>' : ''}`
                    : items.map(([k, l, lo, hi]) => `<div class="si" data-k="${k}" data-lo="${lo}" data-hi="${hi}"
                        title="Left click: decrease. Middle click (or Shift+click): increase.">${l} ${cfg[k]}</div>`).join('') +
                      (kind === 'as' ? '<div class="si off" title="Templates are site adaptation">TEMPLATE</div>' : '') +
                      '<div class="sh">Type a station id to add or remove it</div>');
            const inp = m.querySelector('input');
            if (inp) {
                inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
                inp.addEventListener('keydown', (e) => {
                    e.stopPropagation();
                    if (e.key === 'Escape') m.remove();
                    if (e.key !== 'Enter') return;
                    const id = inp.value.trim().toUpperCase();
                    if (!validId(id) || !toggleStation(kind, id)) draw(inp.value, true);
                    else m.remove();
                });
            }
        };
        draw(null);
        const step = (el, up) => {
            const k = el.dataset.k, lo = +el.dataset.lo, hi = +el.dataset.hi, d = k === 'bright' ? 2 : 1;
            const nv = cfg[k] + (up ? d : -d);
            if (nv < lo || nv > hi) return;
            if (k === 'col') {
                // Keep entries in reading order when the grid reshapes.
                const keep = S.as.slots.filter(Boolean);
                cfg.col = nv; S.as.slots = [];
                for (const id of keep) toggleStation('as', id);
            } else cfg[k] = nv;
            save(); draw(null); renderWx(); renderAs();
        };
        m.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            if (e.target.closest('.x')) { m.remove(); return; }
            const el = e.target.closest('.si:not(.off)');
            if (!el) return;
            e.preventDefault();
            if (e.button === 0) step(el, e.shiftKey);
            else if (e.button === 1) step(el, true);
        });
        m.tabIndex = 0;
        m.addEventListener('keydown', (e) => {
            if (m.querySelector('input')) return;
            if (e.key === 'Escape') { m.remove(); return; }
            if (/^[a-zA-Z0-9]$/.test(e.key)) { e.preventDefault(); draw(e.key.toUpperCase()); }
        });
        v.appendChild(m);
        m.focus();
    }
    for (const kind of ['wx', 'as']) {
        const v = views[kind];
        v.querySelector('.mm').addEventListener('mousedown', (e) => {
            if (e.button > 1) return;
            e.stopPropagation(); smallMenu(kind);
        });
        v.querySelector('.vbody').addEventListener('mousedown', (e) => {
            if (e.button > 1) return;
            v.querySelectorAll('.se.sel').forEach((x) => x.classList.remove('sel'));
            v.querySelector('.delpop')?.remove();
            const se = e.target.closest('.se');
            if (!se) return;
            e.preventDefault();
            se.classList.add('sel');
            const i = +se.dataset.i;
            const id = kind === 'wx' ? S.wx.ids[i] : S.as.slots[i];
            const pop = document.createElement('div');
            pop.className = 'delpop';
            pop.textContent = 'DELETE ' + id;
            const r = se.getBoundingClientRect(), vr = v.getBoundingClientRect();
            pop.style.top = (r.top - vr.top) + 'px';
            pop.style.left = (r.right - vr.left + 2) + 'px';
            pop.addEventListener('mousedown', (ev) => {
                ev.stopPropagation();
                if (ev.button > 1) return;
                toggleStation(kind, id); pop.remove();
            });
            v.appendChild(pop); placePop(pop, v, r);
        });
    }
    document.addEventListener('mousedown', (e) => {
        for (const kind of ['wx', 'as']) {
            const v = views[kind];
            if (v.contains(e.target)) continue;
            v.querySelector('.delpop')?.remove();
            v.querySelectorAll('.se.sel').forEach((x) => x.classList.remove('sel'));
        }
    });
    renderWx(); renderAs();
    if (!S.views.wx.hidden || !S.views.as.hidden) pollWx();

    // ── SIGMETS view (TI 6110.101 ch. 10) ──────────────────────────────────
    // ERAM receives SIGMETs, CWAs and MISs over its weather links; here they come from the
    // Aviation Weather Center (/api/wx/sigmets). A SIGMET is listed when its outline touches this
    // center's boundary, a CWA when this center's CWSU issued it; MISs are not on that API. Entries
    // are DDHHMM receipt time, product header and text, cut at 80 characters with a boxed * that
    // shows the rest. New entries underline the time until acknowledged; with no printer here,
    // PRINT only acknowledges.
    const sigV = makeView('sig', `SIGMETS SECTOR ${SEC.padStart(2, '0')}`, 'small sigv');
    sigV.querySelector('.vtitle .min').insertAdjacentHTML('beforebegin',
        '<span class="sprint" data-nodrag title="Acknowledge every entry (no printer here)">PRINT</span>');
    const ddhhmm = (iso) => {
        const d = new Date(iso);
        if (isNaN(d)) return '      ';
        const p = (n) => String(n).padStart(2, '0');
        return p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes());
    };
    function centerRings() {
        const fs = myBnd();
        if (!fs.length) return null;
        // [lon, lat] -> [lat, lon]
        return fs.flatMap((f) => SwimGeo.rings(f.geometry).map((r) => r.map((p) => [p[1], p[0]])));
    }
    const inPoly = SwimGeo.inPoly;
    function segX(p1, p2, p3, p4) {
        const d = (a, b, c) => (c[1] - a[1]) * (b[0] - a[0]) - (b[1] - a[1]) * (c[0] - a[0]);
        const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
        return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
    }
    // Do two outlines ([lat, lon] lists) overlap? Edge crossings, or one inside the other.
    function touches(poly, rings) {
        if (!poly || poly.length < 2 || !rings) return false;
        const closed = poly.length > 2 ? poly.concat([poly[0]]) : poly;
        for (const ring of rings) {
            if (poly.length > 2 && ring.some((p) => inPoly(p, poly))) return true;
            if (poly.some((p) => inPoly(p, ring))) return true;
            for (let i = 1; i < closed.length; i++)
                for (let k = 1; k < ring.length; k++)
                    if (segX(closed[i - 1], closed[i], ring[k - 1], ring[k])) return true;
        }
        return false;
    }
    let sigRingCache = null;
    function sigList() {
        if (!sigRingCache && gpd && gpd.bnd) sigRingCache = centerRings();
        return WXS.sig.filter((it) => it.kind === 'CWA' ? it.cwsu === FAC : touches(it.coords, sigRingCache))
            .sort((a, b) => String(b.receipt).localeCompare(String(a.receipt)));
    }
    function sigButton() {
        let items = [];
        try { items = sigList(); } catch (e) { /* boundary not loaded yet */ }
        const unack = items.filter((i) => !S.sig.ack[i.id]).length;
        const cls = [S.views.sig && !S.views.sig.hidden ? 'shown' : '', unack ? 'alert' : '',
            WXS.sigOk === false || WXS.sigStale ? 'old' : ''].join(' ');
        const label = unack ? `SIG<span class="n">${cnt(unack)}</span>` : items.length ? 'SIG <span class="ck">&#10003;</span>' : 'SIG';
        return `<div class="tb ${cls}" data-tb="sig" title="SIGMETs and CWAs (Aviation Weather Center)">${label}</div>`;
    }
    function renderSig() {
        const b = styleSmall(sigV, S.sig);
        const items = sigList();
        if (WXS.sigOk) {
            // Forget acknowledgements of entries that have expired.
            const ids = new Set(WXS.sig.map((i) => i.id));
            for (const k of ['ack', 'supp', 'open']) for (const id of Object.keys(S.sig[k])) if (!ids.has(id)) delete S.sig[k][id];
        }
        const sup = items.filter((i) => S.sig.supp[i.id]), un = items.filter((i) => !S.sig.supp[i.id]);
        let rows = 0;
        const entry = (it, gray) => {
            const t = ddhhmm(it.receipt);
            const rest = ` ${it.header} ${it.text}`;
            const full = t + rest;
            const open = !!S.sig.open[it.id];
            const tHtml = S.sig.ack[it.id] ? esc(t) : `<u>${esc(t)}</u>`;
            let html;
            if (full.length <= 80) { html = tHtml + esc(rest); rows++; }
            else if (!open) { html = tHtml + esc(rest.slice(0, 80 - t.length)) + '<span class="more" title="Show the whole entry">*</span>'; rows++; }
            else {
                const lines = [];
                for (let i = 80 - t.length; i < rest.length; i += 80) lines.push(rest.slice(i, i + 80));
                html = tHtml + esc(rest.slice(0, 80 - t.length)) + '<span class="more on" title="Show one line">*</span>' +
                    lines.map((l) => '<br>' + esc(l)).join('');
                rows += 1 + lines.length;
            }
            return `<div class="se${gray ? ' supp' : ''}" data-id="${esc(it.id)}">${html}</div>`;
        };
        let html = '';
        if (S.sig.viewSupp && sup.length) { html += sup.map((i) => entry(i, true)).join('') + '<div class="ssep"></div>'; }
        html += un.map((i) => entry(i, false)).join('');
        if (!items.length) html = `<div class="sempty">${WXS.sigOk === false ? 'NO SIGMET DATA' : ''}</div>`;
        b.innerHTML = html;
        const lineH = FONT_PX[S.sig.font] * 1.25;
        b.style.maxHeight = Math.max(1, Math.min(rows || 1, S.sig.lines)) * lineH + 8 + 'px';
        b.style.width = 'calc(82ch + 26px)';
    }
    async function pollSig() {
        try {
            const r = await fetch('/api/wx/sigmets', { cache: 'no-store' });
            const j = await r.json();
            if (j.ok) { WXS.sig = j.items || []; WXS.sigOk = true; WXS.sigStale = !!j.stale; }
            else WXS.sigOk = false;
        } catch (e) { WXS.sigOk = false; }
        renderSig(); renderToolbar(); save();
    }
    function sigAck(ids) { for (const id of ids) S.sig.ack[id] = true; save(); renderSig(); renderToolbar(); }
    sigV.querySelector('.sprint').addEventListener('mousedown', (e) => {
        e.stopPropagation();
        if (e.button !== 0) return;
        sigAck(sigList().map((i) => i.id));
    });
    function sigMenu() {
        sigV.querySelector('.smenu')?.remove();
        const m = document.createElement('div');
        m.className = 'smenu';
        const draw = () => {
            m.innerHTML = '<div class="smt"><span>SIG</span><span class="x" title="Close">X</span></div>' +
                [['lines', 'LINES', 3, 50], ['font', 'FONT', 1, 3], ['bright', 'BRIGHT', 0, 100]].map(([k, l, lo, hi]) =>
                    `<div class="si" data-k="${k}" data-lo="${lo}" data-hi="${hi}"
                        title="Left click: decrease. Middle click (or Shift+click): increase.">${l} ${S.sig[k]}</div>`).join('') +
                `<div class="si ${S.sig.viewSupp ? 'on' : ''}" data-t="view">VIEW SUPPRESS</div>` +
                `<div class="si ${S.sig.viewSupp ? '' : 'on'}" data-t="hide">HIDE SUPPRESS</div>` +
                '<div class="si" data-t="printall" title="No printer here: acknowledges every entry">PRINT ALL</div>';
        };
        draw();
        m.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            if (e.target.closest('.x')) { m.remove(); return; }
            const el = e.target.closest('.si');
            if (!el || e.button > 1) return;
            e.preventDefault();
            if (el.dataset.k) {
                const k = el.dataset.k, lo = +el.dataset.lo, hi = +el.dataset.hi, d = k === 'bright' ? 2 : 1;
                const nv = S.sig[k] + (e.button === 1 || e.shiftKey ? d : -d);
                if (nv >= lo && nv <= hi) S.sig[k] = nv;
            } else if (e.button === 0) {
                if (el.dataset.t === 'view') S.sig.viewSupp = true;
                else if (el.dataset.t === 'hide') S.sig.viewSupp = false;
                else if (el.dataset.t === 'printall') sigAck(sigList().map((i) => i.id));
            }
            save(); draw(); renderSig();
        });
        m.tabIndex = 0;
        m.addEventListener('keydown', (e) => { if (e.key === 'Escape') m.remove(); });
        sigV.appendChild(m);
        m.focus();
    }
    sigV.querySelector('.mm').addEventListener('mousedown', (e) => {
        if (e.button > 1) return;
        e.stopPropagation(); sigMenu();
    });
    sigV.querySelector('.vbody').addEventListener('mousedown', (e) => {
        if (e.button > 1) return;
        sigV.querySelectorAll('.se.sel').forEach((x) => x.classList.remove('sel'));
        sigV.querySelector('.sigpop')?.remove();
        const se = e.target.closest('.se');
        if (!se) return;
        e.preventDefault();
        const id = se.dataset.id;
        if (e.target.closest('.more')) {
            if (S.sig.open[id]) delete S.sig.open[id]; else S.sig.open[id] = true;
            save(); renderSig();
            return;
        }
        se.classList.add('sel');
        const supp = !!S.sig.supp[id];
        const pop = document.createElement('div');
        pop.className = 'sigpop';
        pop.innerHTML = `<div class="delpop" data-a="supp">${supp ? 'RESTORE' : 'SUPPRESS'}</div>` +
            '<div class="delpop" data-a="print" title="No printer here: acknowledges the entry">PRINT</div>';
        const r = se.getBoundingClientRect(), vr = sigV.getBoundingClientRect();
        pop.style.top = (r.top - vr.top) + 'px';
        pop.style.left = (Math.min(r.right, vr.right) - vr.left + 2) + 'px';
        pop.addEventListener('mousedown', (ev) => {
            ev.stopPropagation();
            const a = ev.target.closest('[data-a]');
            if (!a || ev.button > 1) return;
            if (a.dataset.a === 'supp') { if (supp) delete S.sig.supp[id]; else S.sig.supp[id] = true; save(); renderSig(); renderToolbar(); }
            else sigAck([id]);
            pop.remove();
        });
        sigV.appendChild(pop); placePop(pop, sigV, r);
    });
    sigV.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('mousedown', (e) => {
        if (sigV.contains(e.target)) return;
        sigV.querySelector('.sigpop')?.remove();
        sigV.querySelectorAll('.se.sel').forEach((x) => x.classList.remove('sel'));
    });
    renderSig();
    pollSig();
    SwimLive.every(pollSig, 120000);

    // ── NOTAMS view (TI 6110.101 ch. 8) ──────────────────────────────────────
    // NOTAMs from the FAA NOTAM Management Service over SWIM (/api/notams): this center's own
    // and those of the airports in it. Header: M, title, filter, sort, PRINT, minimize (Fig 8-1).
    // An entry is the location, then the NOTAM as written, cut at 80 characters with a boxed *
    // that shows the rest; the time of a new entry is underlined until acknowledged (PRINT,
    // which has no printer here). Suppress/restore and the menus work as in the SIGMETS view.
    const NOT_FILTERS = { all: 'ALL ENTRIES', navapp: 'NAVAID & APPROACH', navout: 'NAVAID OUTAGES ONLY' };
    const NOT_SORTS = { cancel: 'CANCELLED TIME', eff: 'EFFECTIVE TIME', exp: 'EXPIRATION TIME', loc: 'LOCATION ID', id: 'NOTAM ID', type: 'NOTAM TYPE' };
    const notV = makeView('not', 'NOTAMS', 'small sigv notv');
    notV.querySelector('.vtitle .min').insertAdjacentHTML('beforebegin',
        '<span class="nfs"></span><span class="sprint" data-nodrag title="Acknowledge every entry (no printer here)">PRINT</span>');
    // The keyword: the feed's, else the domestic format's fourth word (!LOC NN/NNN LOC KEYWORD).
    const notKw = (n) => (n.keyword || String(n.simple || '').trim().split(/\s+/)[3] || '').toUpperCase();
    const notText = (n) => String(n.simple || [n.id, n.loc, n.text].filter(Boolean).join(' ')).replace(/\s+/g, ' ').trim();
    function notList() {
        const f = S.not.filter;
        const items = WXS.not.filter((n) => {
            const kw = notKw(n), t = notText(n);
            if (f === 'navapp') return kw === 'NAV' || kw === 'IAP' || kw === 'SID' || kw === 'STAR' || kw === 'ODP';
            if (f === 'navout') return kw === 'NAV' && /\b(U\/S|OTS|OUT OF SERVICE|DECOMMISSIONED)\b/.test(t);
            return true;
        });
        const key = { cancel: (n) => n.end || '', eff: (n) => n.start || n.issued || '', exp: (n) => (n.perm ? '9' : n.end || '9'),
            loc: (n) => n.loc || n.icao || '', id: (n) => n.id || '', type: (n) => n.cls || '' }[S.not.sort] || ((n) => n.id || '');
        return items.sort((a, b) => String(key(a)).localeCompare(String(key(b))) || String(a.id).localeCompare(String(b.id)));
    }
    // 8.1.2 NOTE: pop-up picks sit right of the entry, else left of it, and move up to stay on
    // the screen. pop is already in view v; r is the entry's rectangle.
    function placePop(pop, v, r) {
        const vr = v.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
        const right = Math.min(r.right, vr.right) + 2;
        const x = right + pw <= window.innerWidth ? right : Math.max(0, r.left - pw - 2);
        const y = Math.max(0, Math.min(r.top, window.innerHeight - ph));
        pop.style.left = (x - vr.left) + 'px'; pop.style.top = (y - vr.top) + 'px';
    }
    function notButton() {
        const items = WXS.not || [];
        const unack = items.filter((i) => !S.not.ack[i.key]).length;
        const cls = [S.views.not && !S.views.not.hidden ? 'shown' : '', unack ? 'alert' : '', WXS.notOk === false ? 'old' : '',
            WXS.notOn === false ? 'na' : ''].join(' ');
        const label = unack ? `NOT<span class="n">${cnt(unack)}</span>` : items.length ? 'NOT <span class="ck">&#10003;</span>' : 'NOT';
        const tip = WXS.notOn === false ? 'No NOTAM feed on this server' : 'NOTAMs (FAA NOTAM Management Service over SWIM)';
        return `<div class="tb ${cls}" data-tb="not" title="${tip}">${label}</div>`;
    }
    function renderNot() {
        const b = styleSmall(notV, S.not);
        notV.querySelector('.nfs').textContent = `${NOT_FILTERS[S.not.filter] || ''}   ${NOT_SORTS[S.not.sort] || ''}`;
        const items = notList();
        if (WXS.notOk) {
            const keys = new Set(WXS.not.map((i) => i.key));
            for (const k of ['ack', 'supp', 'open']) for (const id of Object.keys(S.not[k])) if (!keys.has(id)) delete S.not[k][id];
        }
        const sup = items.filter((i) => S.not.supp[i.key]), un = items.filter((i) => !S.not.supp[i.key]);
        let rows = 0;
        // The location in its own column, the NOTAM beside it; an open entry wraps under the text.
        // The EDST font draws "!" as a symbol, so the NOTAM's leading "!" is set in a plain face.
        const bang = (t) => esc(t).replace(/!/g, '<span class="bang">!</span>');
        const entry = (n, gray) => {
            const loc = SwimUtil.lid(n.loc || n.icao || '').slice(0, 5);
            const rest = notText(n);
            const open = !!S.not.open[n.key];
            const room = 80 - 6;
            const locHtml = `<span class="nloc">${S.not.ack[n.key] ? esc(loc) : `<u>${esc(loc)}</u>`}</span>`;
            let tx;
            if (rest.length <= room) tx = bang(rest);
            else if (!open) tx = bang(rest.slice(0, room)) + '<span class="more" title="Show the whole NOTAM">*</span>';
            else tx = bang(rest) + '<span class="more on" title="Show one line">*</span>';
            rows += open ? Math.ceil(rest.length / room) : 1;
            return `<div class="se${gray ? ' supp' : ''}${open ? ' open' : ''}" data-id="${esc(n.key)}">${locHtml}<span class="ntx">${tx}</span></div>`;
        };
        let html = '';
        if (S.not.viewSupp && sup.length) html += sup.map((i) => entry(i, true)).join('') + '<div class="ssep"></div>';
        html += un.map((i) => entry(i, false)).join('');
        if (!items.length) html = `<div class="sempty">${WXS.notOn === false ? 'NO NOTAM FEED' : WXS.notOk === false ? 'NO NOTAM DATA' : ''}</div>`;
        b.innerHTML = html;
        const lineH = FONT_PX[S.not.font] * 1.25;
        b.style.maxHeight = Math.max(1, Math.min(rows || 1, S.not.lines)) * lineH + 8 + 'px';
        b.style.width = 'calc(82ch + 26px)';
    }
    async function pollNot() {
        try {
            const r = await fetch('/api/notams?center=' + encodeURIComponent(FAC), { cache: 'no-store' });
            const j = await r.json();
            WXS.notOn = !!j.enabled;
            WXS.not = (j.notams || []).filter((n) => n.key);
            WXS.notOk = r.ok;
        } catch (e) { WXS.notOk = false; }
        renderNot(); renderToolbar(); save();
    }
    function notAck(keys) { for (const k of keys) S.not.ack[k] = true; save(); renderNot(); renderToolbar(); }
    notV.querySelector('.sprint').addEventListener('mousedown', (e) => {
        e.stopPropagation();
        if (e.button === 0) notAck(notList().map((i) => i.key));
    });
    function notMenu(sub) {
        notV.querySelector('.smenu')?.remove();
        const m = document.createElement('div');
        m.className = 'smenu';
        const draw = () => {
            if (sub === 'sort' || sub === 'filter') {
                const opts = sub === 'sort' ? NOT_SORTS : NOT_FILTERS, cur = sub === 'sort' ? S.not.sort : S.not.filter;
                m.innerHTML = `<div class="smt"><span>${sub === 'sort' ? 'SORT' : 'FILTER ENTRIES'}</span><span class="x" title="Close">X</span></div>` +
                    Object.entries(opts).map(([k, l]) => `<div class="si ${k === cur ? 'on' : ''}" data-${sub}="${k}">${esc(sub === 'filter' && k === 'all' ? 'ALL NOTAM ENTRIES' : l)}</div>`).join('');
                return;
            }
            m.innerHTML = '<div class="smt"><span>NOTAMS</span><span class="x" title="Close">X</span></div>' +
                [['lines', 'LINES', 3, 50], ['font', 'FONT', 1, 3], ['bright', 'BRIGHT', 0, 100]].map(([k, l, lo, hi]) =>
                    `<div class="si" data-k="${k}" data-lo="${lo}" data-hi="${hi}"
                        title="Left click: decrease. Middle click (or Shift+click): increase.">${l} ${S.not[k]}</div>`).join('') +
                '<div class="si" data-t="sort">SORT</div><div class="si" data-t="filter">FILTER ENTRIES</div>' +
                `<div class="si ${S.not.viewSupp ? 'on' : ''}" data-t="view">VIEW SUPPRESS</div>` +
                `<div class="si ${S.not.viewSupp ? '' : 'on'}" data-t="hide">HIDE SUPPRESS</div>` +
                '<div class="si" data-t="printall" title="No printer here: acknowledges every entry">PRINT ALL</div>';
        };
        draw();
        m.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            if (e.target.closest('.x')) { m.remove(); return; }
            const el = e.target.closest('.si');
            if (!el || e.button > 1) return;
            e.preventDefault();
            if (el.dataset.sort) { S.not.sort = el.dataset.sort; m.remove(); }
            else if (el.dataset.filter) { S.not.filter = el.dataset.filter; m.remove(); }
            else if (el.dataset.k) {
                const k = el.dataset.k, lo = +el.dataset.lo, hi = +el.dataset.hi, d = k === 'bright' ? 2 : 1;
                const nv = S.not[k] + (e.button === 1 || e.shiftKey ? d : -d);
                if (nv >= lo && nv <= hi) S.not[k] = nv;
            } else if (e.button === 0) {
                if (el.dataset.t === 'sort' || el.dataset.t === 'filter') { notMenu(el.dataset.t); return; }
                if (el.dataset.t === 'view') S.not.viewSupp = true;
                else if (el.dataset.t === 'hide') S.not.viewSupp = false;
                else if (el.dataset.t === 'printall') notAck(notList().map((i) => i.key));
            }
            save(); if (m.isConnected) draw(); renderNot();
        });
        m.tabIndex = 0;
        m.addEventListener('keydown', (e) => { if (e.key === 'Escape') m.remove(); });
        notV.appendChild(m);
        m.focus();
    }
    notV.querySelector('.mm').addEventListener('mousedown', (e) => {
        if (e.button > 1) return;
        e.stopPropagation(); notMenu();
    });
    notV.querySelector('.vbody').addEventListener('mousedown', (e) => {
        if (e.button > 1) return;
        notV.querySelectorAll('.se.sel').forEach((x) => x.classList.remove('sel'));
        notV.querySelector('.sigpop')?.remove();
        const se = e.target.closest('.se');
        if (!se) return;
        e.preventDefault();
        const id = se.dataset.id;
        if (e.target.closest('.more')) {
            if (S.not.open[id]) delete S.not.open[id]; else S.not.open[id] = true;
            save(); renderNot();
            return;
        }
        se.classList.add('sel');
        const supp = !!S.not.supp[id];
        const pop = document.createElement('div');
        pop.className = 'sigpop';
        pop.innerHTML = `<div class="delpop" data-a="supp">${supp ? 'RESTORE' : 'SUPPRESS'}</div>` +
            '<div class="delpop" data-a="print" title="No printer here: acknowledges the entry">PRINT</div>';
        const r = se.getBoundingClientRect(), vr = notV.getBoundingClientRect();
        pop.style.top = (r.top - vr.top) + 'px';
        pop.style.left = (Math.min(r.right, vr.right) - vr.left + 2) + 'px';
        pop.addEventListener('mousedown', (ev) => {
            ev.stopPropagation();
            const a = ev.target.closest('[data-a]');
            if (!a || ev.button > 1) return;
            if (a.dataset.a === 'supp') { if (supp) delete S.not.supp[id]; else S.not.supp[id] = true; save(); renderNot(); renderToolbar(); }
            else notAck([id]);
            pop.remove();
        });
        notV.appendChild(pop); placePop(pop, notV, r);
    });
    notV.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('mousedown', (e) => {
        if (notV.contains(e.target)) return;
        notV.querySelector('.sigpop')?.remove();
        notV.querySelectorAll('.se.sel').forEach((x) => x.classList.remove('sel'));
    });
    renderNot();
    pollNot();
    SwimLive.every(pollNot, 60000);

    // ── GI Messages View (TI 6110.101 ch. 9, Figs 9-1, 9-3) ─────────────────
    // General Information messages reach ERAM over NADIN; ATCSCC advisories are among them (they
    // print on FDIO as "GI" messages). Here the view lists the ATCSCC advisories of the last 12
    // hours (/api/tfms/advisories) that name this center: its facility, element or a word in the
    // text. Entry: HHMM GI text, word-wrapped at 80 characters, the time underlined while new.
    // Entry pick: FORWARD (grayed: no other positions), DELETE (default), PRINT (no printer here:
    // it acknowledges). Header DELETE deletes several: left picks, middle picks the last.
    const giV = makeView('gi', 'GENERAL INFORMATION MESSAGES', 'small giv');
    giV.querySelector('.vtitle .min').insertAdjacentHTML('beforebegin',
        '<span class="sprint" data-nodrag data-h="delete" title="Delete several: left-click entries, then middle-click (or Shift+click) the last, or pick DELETE again">DELETE</span>' +
        '<span class="sprint" data-nodrag data-h="print" title="No printer here: acknowledges every entry">PRINT</span>');
    let giMulti = null;     // Set of keys while header DELETE is active
    const giWords = (t) => new Set(String(t || '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean));
    function giList() {
        return WXS.gi.filter((a) => !S.gi.del[a.key] && (a.center === FAC || SwimUtil.lid(a.element || '') === FAC || giWords(a.text).has(FAC)))
            .sort((a, b) => Date.parse(b.issued) - Date.parse(a.issued));
    }
    function giButton() {
        let items = [];
        try { items = giList(); } catch (e) { /* the GI section has not run yet */ }
        const unack = items.filter((i) => !S.gi.ack[i.key]).length;
        const cls = [S.views.gi && !S.views.gi.hidden ? 'shown' : '', unack ? 'alert' : '', WXS.giOk === false ? 'old' : ''].join(' ');
        const label = unack ? `GI<span class="n">${cnt(unack)}</span>` : items.length && !NEW ? 'GI <span class="ck">&#10003;</span>' : 'GI';
        return `<div class="tb ${cls}" data-tb="gi" title="General Information messages (ATCSCC advisories naming this center)">${label}</div>`;
    }
    function giWrap(text, first) {
        const out = [];
        let line = first;
        for (const w of String(text || '').toUpperCase().replace(/\s+/g, ' ').trim().split(' ')) {
            if (line.length + 1 + w.length > 80 && line.trim()) { out.push(line); line = w; }
            else line = line ? line + ' ' + w : w;
        }
        if (line) out.push(line);
        return out;
    }
    function renderGi() {
        const b = styleSmall(giV, S.gi);
        const items = giList();
        if (WXS.giOk) {
            const keys = new Set(WXS.gi.map((a) => a.key));
            for (const k of ['ack', 'del']) for (const id of Object.keys(S.gi[k])) if (!keys.has(id)) delete S.gi[k][id];
        }
        let rows = 0;
        b.innerHTML = items.map((a) => {
            const t = hhmm(a.issued);
            const lines = giWrap(a.text || a.title || '', t + ' GI');
            rows += lines.length;
            const head = S.gi.ack[a.key] ? esc(t) : `<u class="gt">${esc(t)}</u>`;
            const html = head + esc(lines[0].slice(t.length)) + lines.slice(1).map((l) => '<br>' + esc(l)).join('');
            const sel = giMulti && giMulti.has(a.key);
            return `<div class="se${sel ? ' sel' : ''}" data-id="${esc(a.key)}">${html}</div>`;
        }).join('') || `<div class="sempty">${WXS.giOk === false ? 'NO GI DATA' : ''}</div>`;
        const lineH = FONT_PX[S.gi.font] * 1.25;
        b.style.maxHeight = Math.max(1, Math.min(rows || 1, S.gi.lines)) * lineH + 8 + 'px';
        b.style.width = 'calc(82ch + 26px)';
        giV.querySelector('[data-h="delete"]').classList.toggle('on', !!giMulti);
    }
    async function pollGi() {
        try {
            const r = await fetch('/api/tfms/advisories?hours=12', { cache: 'no-store' });
            const j = await r.json();
            if (r.ok) { WXS.gi = (j.advisories || []).filter((a) => (a.text || a.title || '').trim()); WXS.giOk = true; }
            else WXS.giOk = false;
        } catch (e) { WXS.giOk = false; }
        renderGi(); renderToolbar(); save();
    }
    function giAck(keys) { for (const k of keys) S.gi.ack[k] = true; save(); renderGi(); renderToolbar(); }
    function giDelete(keys) { for (const k of keys) S.gi.del[k] = true; save(); renderGi(); renderToolbar(); }
    giV.querySelector('.vtitle').addEventListener('mousedown', (e) => {
        const h = e.target.closest('[data-h]');
        if (!h || e.button > 1) return;
        e.stopPropagation();
        if (h.dataset.h === 'print') giAck(giList().map((i) => i.key));
        else if (giMulti && giMulti.size) {
            // Ours: picking DELETE again deletes what is picked, for a mouse or a touch screen
            // with no middle button (9.3.4 finishes on a middle-click).
            const keys = [...giMulti]; giMulti = null; giAck(keys); giDelete(keys);
        } else { giMulti = giMulti ? null : new Set(); renderGi(); }
    });
    function giMenu() {
        giV.querySelector('.smenu')?.remove();
        const m = document.createElement('div');
        m.className = 'smenu';
        const draw = () => {
            m.innerHTML = '<div class="smt"><span>GI</span><span class="x" title="Close">X</span></div>' +
                [['lines', 'LINES', 3, 21], ['font', 'FONT', 1, 3], ['bright', 'BRIGHT', 0, 100]].map(([k, l, lo, hi]) =>
                    `<div class="si" data-k="${k}" data-lo="${lo}" data-hi="${hi}"
                        title="Left click: decrease. Middle click (or Shift+click): increase.">${l} ${S.gi[k] >= 21 && k === 'lines' ? '21+' : S.gi[k]}</div>`).join('') +
                '<div class="si" data-t="printall" title="No printer here: acknowledges every entry">PRINT ALL</div>';
        };
        draw();
        m.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            if (e.target.closest('.x')) { m.remove(); return; }
            const el = e.target.closest('.si');
            if (!el || e.button > 1) return;
            e.preventDefault();
            if (el.dataset.k) {
                const k = el.dataset.k, lo = +el.dataset.lo, hi = +el.dataset.hi, d = k === 'bright' ? 2 : 1;
                const nv = S.gi[k] + (e.button === 1 || e.shiftKey ? d : -d);
                if (nv >= lo && nv <= hi) S.gi[k] = nv;
            } else if (e.button === 0 && el.dataset.t === 'printall') giAck(giList().map((i) => i.key));
            save(); draw(); renderGi();
        });
        m.tabIndex = 0;
        m.addEventListener('keydown', (e) => { if (e.key === 'Escape') m.remove(); });
        giV.appendChild(m);
        m.focus();
    }
    giV.querySelector('.mm').addEventListener('mousedown', (e) => {
        if (e.button > 1) return;
        e.stopPropagation(); giMenu();
    });
    giV.querySelector('.vbody').addEventListener('mousedown', (e) => {
        if (e.button > 1) return;
        const se = e.target.closest('.se');
        giV.querySelector('.sigpop')?.remove();
        if (!se) return;
        e.preventDefault();
        const id = se.dataset.id;
        if (giMulti) {
            // Header DELETE (9.3.4): left picks entries, middle picks the last and deletes them all.
            giMulti.add(id);
            if (e.button === 1 || e.shiftKey) { const keys = [...giMulti]; giMulti = null; giAck(keys); giDelete(keys); }
            else renderGi();
            return;
        }
        // The time field removes the new entry coding (9.3.7).
        if (e.target.closest('.gt')) { giAck([id]); return; }
        const was = se.classList.contains('sel');
        giV.querySelectorAll('.se.sel').forEach((x) => x.classList.remove('sel'));
        if (was) { giAck([id]); return; }      // picking it again deselects and acknowledges
        se.classList.add('sel');
        const pop = document.createElement('div');
        pop.className = 'sigpop';
        pop.innerHTML = '<div class="delpop off" title="No other positions to forward to">FORWARD</div>' +
            '<div class="delpop" data-a="del">DELETE</div>' +
            '<div class="delpop" data-a="print" title="No printer here: acknowledges the entry">PRINT</div>';
        const r = se.getBoundingClientRect(), vr = giV.getBoundingClientRect();
        pop.style.top = (r.top - vr.top) + 'px';
        pop.style.left = (Math.min(r.right, vr.right) - vr.left + 2) + 'px';
        pop.addEventListener('mousedown', (ev) => {
            ev.stopPropagation();
            const a = ev.target.closest('[data-a]');
            if (!a || ev.button > 1) return;
            giAck([id]);
            if (a.dataset.a === 'del') giDelete([id]);
            pop.remove();
        });
        giV.appendChild(pop); placePop(pop, giV, r);
    });
    giV.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('mousedown', (e) => {
        if (giV.contains(e.target)) return;
        giV.querySelector('.sigpop')?.remove();
        giV.querySelectorAll('.se.sel').forEach((x) => x.classList.remove('sel'));
    });
    renderGi();
    pollGi();
    SwimLive.every(pollGi, 120000);

    // ── Airspace Status View (TI 6110.101 3.2.5.1, Figs 3-36/3-37) ─────────
    // The SAAs inside this center from the FAA's special use airspace layer (the TSD's source):
    // name, bottom, top and the published times of use. STATUS is ERAM's own, from SFDPS
    // (/api/airspace/sua-status, matched by name): an active SAA is ON and orange with its live
    // altitudes. An SAA ERAM has said nothing about in the last day has a blank STATUS, not OFF.
    // Pending requests are not on the feed. The buttons only show state: activating an SAA is
    // ERAM's. FACILITIES adds the SAAs just outside the center (gray, as the figure shows other
    // facilities' SAAs). COMPRESSED lists the active ones only.
    const saaV = makeView('saa', 'AIRSPACE STATUS - EXPANDED', 'small saav');
    saaV.hidden = true; S.views.saa.hidden = true;
    {
        const t = saaV.querySelector('.vtitle');
        t.querySelector('.mm').insertAdjacentHTML('afterend',
            '<span class="sprint on" data-nodrag data-h="fw" title="Every SAA in the facility (no operational-interest list here)">FACILITY-WIDE</span>' +
            '<span class="sprint" data-nodrag data-h="fac" title="Add the SAAs of adjacent facilities">FACILITIES</span>');
        t.querySelector('.min').outerHTML = '<span class="sx" data-nodrag title="Close">X</span>';
    }
    let saaAreas = null;
    function saaAlt(v) {
        const t = String(v || '').toUpperCase().trim();
        if (!t) return '';
        if (t === 'SFC') return '000';
        if (t === 'UNL') return '999';
        const fl = /^FL\s*(\d+)/.exec(t);
        if (fl) return fl[1].padStart(3, '0');
        const n = /^(\d+)/.exec(t);
        return n ? String(Math.round(+n[1] / 100)).padStart(3, '0') : t;
    }
    async function openSaa() {
        saaV.hidden = false; S.views.saa.hidden = false; saaV.style.zIndex = ++zTop; save();
        if (!saaAreas) {
            saaV.querySelector('.vbody').innerHTML = '<div class="sempty">LOADING</div>';
            try {
                const r = await fetch('/api/airspace/sua');
                const j = await r.json();
                saaAreas = (j.areas || []).map((a) => ({ ...a, pts: (a.ring || []).map((q) => [q[1], q[0]]) }));
            } catch (e) { saaAreas = []; }
        }
        renderSaa();
        placeOnOpen('saa');   // it opened at the size of LOADING
        pollSaa();
    }
    let saaLive = [];
    async function pollSaa() {
        if (saaV.hidden) return;
        try {
            const r = await fetch('/api/airspace/sua-status', { cache: 'no-store' });
            if (r.ok) { saaLive = (await r.json()).saas || []; renderSaa(); }
        } catch { /* keep the last answer */ }
    }
    SwimLive.every(pollSaa, 60000);
    // SCH: a period under way or starting within 48 hours, for an SAA that is not active.
    const saaSch = (st) => st.state !== 'ON' && (st.schedule || []).some((s) => Date.parse(s.from) - Date.now() < 48 * 3600000);
    const saaSched = (st) => (st.schedule || []).slice(0, 2).map((s) => ddhhmm(s.from) + '-' + ddhhmm(s.to)).join(' ') + (st.schedule.length > 2 ? ' ...' : '');
    const saaFt = (v) => /^\d+$/.test(v || '') ? String(Math.round(+v / 100)).padStart(3, '0') : saaAlt(v);
    function renderSaa() {
        if (!saaAreas) return;
        const liveOf = new Map();
        for (const s of saaLive) for (const n of s.areas || []) liveOf.set(n, s);
        const rings = centerRings();
        const near = nearCenter();
        const rows = [];
        for (const a of saaAreas) {
            if (a.pts.length < 3) continue;
            const inside = rings ? touches(a.pts, rings) : false;
            if (!inside && !(S.saa.adj && a.pts.some((p) => near(p[0], p[1])))) continue;
            rows.push({ a, inside, st: liveOf.get(a.name) });
        }
        // An SAA of this center that ERAM reports under a name the FAA layer does not have.
        for (const s of saaLive)
            if (!(s.areas || []).length && (s.facility === FAC || (S.saa.adj && !s.facility)))
                rows.push({ a: { name: s.name }, inside: s.facility === FAC, st: s });
        const total = rows.length;
        if (S.saa.comp) rows.splice(0, rows.length, ...rows.filter((r) => r.st && r.st.state === 'ON'));
        rows.sort((x, y) => (y.inside - x.inside) || String(x.a.name).localeCompare(String(y.a.name)));
        const rb = (on) => `<span class="rb${on ? ' on' : ''}"></span>`;
        saaV.querySelector('.tt').textContent = 'AIRSPACE STATUS - ' + (S.saa.comp ? 'COMPRESSED' : 'EXPANDED');
        saaV.querySelector('[data-h="fac"]').classList.toggle('on', !!S.saa.adj);
        const b = saaV.querySelector('.vbody');
        b.innerHTML = '<div class="saah"><span>REQ</span><span>ON</span><span>OFF</span><span>SCH</span><span>NAME</span>' +
            '<span>STATUS</span><span>BOTTOM</span><span>TOP</span><span>SCHEDULE</span></div>' +
            (rows.map(({ a, inside, st }) => `<div class="saar${inside ? '' : ' adj'}${st?.state === 'ON' ? ' act' : ''}"${st ? ` title="${esc('ERAM status ' + (st.status || 'not sent') + ', received ' + ddhhmm(st.seen) + 'Z')}"` : ''}>` +
                `${rb(false)}${rb(st?.state === 'ON')}${rb(st?.state === 'OFF' && !saaSch(st))}${rb(st ? saaSch(st) : !!a.times)}` +
                `<span class="nm">${esc(String(a.name || '').toUpperCase() + (!inside && st?.facility ? ` (${st.facility})` : ''))}</span><span>${esc(st ? st.state || st.status || '' : '')}</span>` +
                `<span>${esc(st?.lo ? saaFt(st.lo) : saaAlt(a.lo))}</span><span>${esc(st?.hi ? saaFt(st.hi) : saaAlt(a.hi))}</span><span class="sch">${esc(st?.schedule?.length ? saaSched(st) : String(a.times || '').toUpperCase())}</span></div>`).join('')
                || `<div class="sempty">${total ? 'NO ACTIVE SAA REPORTED' : saaAreas.length ? 'NO SAA IN THIS FACILITY' : 'NO SAA DATA'}</div>`);
    }
    saaV.querySelector('.vtitle').addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('.sx')) { e.stopPropagation(); saaV.hidden = true; S.views.saa.hidden = true; save(); return; }
        const h = e.target.closest('[data-h="fac"]');
        if (h) { e.stopPropagation(); S.saa.adj = !S.saa.adj; save(); renderSaa(); }
    });
    saaV.querySelector('.mm').addEventListener('mousedown', (e) => {
        if (e.button > 1) return;
        e.stopPropagation();
        saaV.querySelector('.smenu')?.remove();
        const m = document.createElement('div');
        m.className = 'smenu';
        m.innerHTML = '<div class="smt"><span>AIRSPACE STATUS</span><span class="x" title="Close">X</span></div>' +
            `<div class="si${S.saa.comp ? '' : ' on'}" data-c="0">EXPANDED</div><div class="si${S.saa.comp ? ' on' : ''}" data-c="1" title="Active SAAs only. Pending ones are not on our feeds">COMPRESSED</div>`;
        m.addEventListener('mousedown', (ev) => {
            ev.stopPropagation();
            const c = ev.target.closest('[data-c]');
            if (c) { S.saa.comp = c.dataset.c === '1'; save(); renderSaa(); }
            if (c || ev.target.closest('.x')) m.remove();
        });
        saaV.appendChild(m);
    });

    // ── Wind Grid Display (TI 6110.101 ch. 7) ─────────────────────────────
    // ERAM draws a regular grid from its weather model. Here the grid is NOAA's GFS model through
    // Open-Meteo (/api/wx/winds), 2 degrees apart, interpolated between its pressure levels
    // to the selected altitude.
    // Each point is a dot with a short arrow pointing downwind and the speed in knots under it;
    // Show Temp shows whole degrees Celsius instead.
    const windV = makeView('wind', 'Wind Grid Display', 'gpd windv');
    windV.querySelector('.vaf').remove();
    const windHead = windV.querySelector('.vhead');
    windHead.classList.add('windind');
    const windBody = windV.querySelector('.vbody');
    windBody.classList.add('gpdbody');
    const wcv = document.createElement('canvas');
    windBody.appendChild(wcv);
    const wind = { recenter: false, P: null, inv: null };
    // 7.3.3: the cursor is an X while a new center is picked.
    const XCUR = 'url("data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15"><path d="M2 2L13 13M13 2L2 13" stroke="white" stroke-width="1.5"/></svg>') + '") 7 7, crosshair';
    function windOld() {
        const w = WXS.wind;
        if (WXS.windOk === false) return true;
        return !!w && (w.stale || (w.useTo && Date.now() > Date.parse(w.useTo)));
    }
    function windMenu() {
        windV.querySelector('.vmenu').innerHTML =
            `<span class="mb ${wind.recenter ? 'on' : ''}" data-a="recenter" title="Then click the new center; right click cancels">Recenter</span>` +
            `<span class="mb" data-a="range" title="Left click: closer. Middle click: farther.">Range ${S.wind.range}</span>` +
            `<span class="mb ${S.wind.altMenu ? 'on' : ''}" data-a="alt">Altitude...</span>` +
            `<span class="mb" data-a="temp">${S.wind.temp ? 'Remove Temp' : 'Show Temp'}</span>` +
            '<span class="mb" data-a="exit">Exit</span>';
    }
    function windInd() {
        const w = WXS.wind;
        const p = (n) => String(n).padStart(2, '0');
        let date = '--/--/----', time = '--:--';
        if (w && w.valid) {
            const d = new Date(w.valid);
            date = `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}/${d.getUTCFullYear()}`;
            time = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
        }
        // Fig 7-1: Alt and Date at the left, Time further right, the scale under them.
        const sc = windHead.querySelector('.wscale');
        windHead.innerHTML = `<div class="wline"><span>Alt: ${(S.wind.alt * 100).toLocaleString('en-US')} Ft.</span><span>Date: ${date}</span>` +
            `<span class="wtime">Time: <span class="${windOld() ? 'old' : ''}" title="${w && w.source ? esc(w.source) + ', valid time' : 'Valid time'}">${time}</span></span></div>`;
        windHead.appendChild(sc || Object.assign(document.createElement('div'), { className: 'wscale' }));
    }
    windV.querySelector('.vmenu').addEventListener('mousedown', (ev) => {
        const b = ev.target.closest('[data-a]');
        if (!b) return;
        const a = b.dataset.a;
        if (a === 'range') {
            ev.preventDefault();
            if (ev.button > 1) return;
            const i = Math.max(0, RANGES.indexOf(S.wind.range));
            S.wind.range = RANGES[ev.button === 1 ? Math.min(RANGES.length - 1, i + 1) : Math.max(0, i - 1)];
        } else if (ev.button !== 0) return;
        else if (a === 'recenter') wind.recenter = !wind.recenter;
        else if (a === 'alt') { S.wind.altMenu = !S.wind.altMenu; altMenu(); }
        else if (a === 'temp') S.wind.temp = !S.wind.temp;
        else if (a === 'exit') { S.views.wind.hidden = true; windV.hidden = true; altMenu(); save(); renderToolbar(); return; }
        save(); windMenu(); windInd(); drawWind();
    });
    windV.querySelector('.min').addEventListener('click', () => altMenu());
    wcv.addEventListener('contextmenu', (e) => e.preventDefault());
    wcv.addEventListener('mousedown', (e) => {
        if (!wind.recenter) return;
        e.preventDefault();
        if (e.button === 2) { wind.recenter = false; }
        else if (e.button === 0 && wind.inv) {
            const r = wcv.getBoundingClientRect();
            const [lat, lon] = wind.inv(e.clientX - r.left, e.clientY - r.top);
            S.wind.lat = lat; S.wind.lon = lon; wind.recenter = false; save();
        }
        windMenu(); drawWind();
    });

    // Altitude Menu (7.3): a typed altitude (hundreds of feet, rounded to the nearest button) or
    // one of the buttons 000-410 by 10 and 430-590 by 20; the current one in reverse video.
    const ALT_BTNS = [];
    for (let a = 0; a <= 410; a += 10) ALT_BTNS.push(a);
    for (let a = 430; a <= 590; a += 20) ALT_BTNS.push(a);
    const altEl = document.createElement('div');
    altEl.className = 'altmenu';
    altEl.hidden = true;
    desk.appendChild(altEl);
    function altMenu() {
        const show = S.wind.altMenu && !S.views.wind.hidden;
        altEl.hidden = !show;
        if (!show) return;
        altEl.innerHTML = '<div class="smt"><span>Altitude Menu</span></div>' +
            '<div class="sin"><input maxlength="3" inputmode="numeric" spellcheck="false" placeholder="nnn"></div>' +
            '<div class="altgrid">' + ALT_BTNS.map((a) =>
                `<span class="ab ${a === S.wind.alt ? 'cur' : ''}" data-alt="${a}">${String(a).padStart(3, '0')}</span>`).join('') + '</div>' +
            '<div class="altexit"><span class="mb" data-x="1">Exit</span></div>';
        altEl.style.left = Math.min(desk.clientWidth - 230, windV.offsetLeft + windV.offsetWidth + 4) + 'px';
        altEl.style.top = windV.offsetTop + 'px';
        altEl.style.zIndex = +windV.style.zIndex + 1;
        const inp = altEl.querySelector('input');
        inp.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key !== 'Enter') return;
            const v = inp.value.trim();
            if (v === '') return;
            if (!/^\d{1,3}$/.test(v)) { inp.value = ''; return; }
            const n = Math.min(590, +v);
            setAlt(windRound(n));
        });
    }
    // 16.7 b: to the nearest button, a value at the halfway point up; 591-999 is 590.
    const windRound = (n) => ALT_BTNS.reduce((best, v) => Math.abs(v - n) <= Math.abs(best - n) ? v : best, ALT_BTNS[0]);
    function setAlt(a) { S.wind.alt = a; save(); altMenu(); windInd(); drawWind(); }
    altEl.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const b = e.target.closest('[data-alt]');
        if (b) { e.preventDefault(); setAlt(+b.dataset.alt); return; }
        if (e.target.closest('[data-x]')) { S.wind.altMenu = false; save(); altMenu(); windMenu(); }
    });

    // Interpolates one grid point's levels ([ft, dir, spd, temp, lv]) to an altitude: wind as
    // east/north components, linearly between the levels either side. Null outside its levels.
    function windAt(levels, ft) {
        let lo = null, hi = null;
        for (const l of levels) { if (l[0] <= ft) lo = l; if (l[0] >= ft && !hi) hi = l; }
        if (!lo || !hi) return null;
        const rad = Math.PI / 180;
        const uv = (l) => l[4] ? [0, 0] : [-l[2] * Math.sin(l[1] * rad), -l[2] * Math.cos(l[1] * rad)];
        const f = hi[0] === lo[0] ? 0 : (ft - lo[0]) / (hi[0] - lo[0]);
        const [u0, v0] = uv(lo), [u1, v1] = uv(hi);
        const u = u0 + (u1 - u0) * f, v = v0 + (v1 - v0) * f;
        let temp = null;
        if (lo[3] != null && hi[3] != null) temp = lo[3] + (hi[3] - lo[3]) * f;
        else if (f === 0 && lo[3] != null) temp = lo[3];
        return { spd: Math.round(Math.hypot(u, v)), to: Math.atan2(u, v) / rad, temp };
    }

    function drawWind() {
        if (windV.hidden) return;
        const w = windBody.clientWidth, h = windBody.clientHeight;
        if (w < 10 || h < 10) return;
        const dpr = window.devicePixelRatio || 1;
        if (wcv.width !== Math.round(w * dpr) || wcv.height !== Math.round(h * dpr)) {
            wcv.width = Math.round(w * dpr); wcv.height = Math.round(h * dpr);
            wcv.style.width = w + 'px'; wcv.style.height = h + 'px';
        }
        // The recenter X (101 7.3.3) is the one cursor that replaces the crosshair (edst.css).
        if (wind.recenter) wcv.style.setProperty('cursor', XCUR, 'important'); else wcv.style.removeProperty('cursor');
        const g = wcv.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
        let lat0 = S.wind.lat, lon0 = S.wind.lon;
        if (lat0 == null) {
            const rings = centerRings();
            const ring = rings && rings[0];
            if (ring && ring.length) { lat0 = ring.reduce((a, p) => a + p[0], 0) / ring.length; lon0 = ring.reduce((a, p) => a + p[1], 0) / ring.length; }
            else { lat0 = 39; lon0 = -77; }
        }
        const scale = Math.min(w, h) / 2 / S.wind.range;
        const proj = SwimGeo.flat(lat0, lon0, scale, w, h), P = proj.P;
        wind.inv = proj.inv;
        const fam = cvFont();

        // Map: center boundaries (ours bold) and this position's sectors, as on the GPD.
        drawMap(g, P, { mine: '#bbb', mineW: 2, other: '#555', sector: '#8a8a8a' });

        const data = WXS.wind;
        let drawn = 0;
        if (data && data.stations) {
            const ft = S.wind.alt * 100;
            g.font = '12px ' + fam; g.textAlign = 'center';
            // The grid is 2 degrees; zoomed out, points closer than an arrow and its label are
            // skipped so the arrows never run into each other.
            const placed = [], gap = 34;
            for (const st of data.stations) {
                const [x, y] = P(st.lat, st.lon);
                if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
                if (placed.some(([px, py]) => Math.abs(px - x) < gap && Math.abs(py - y) < gap)) continue;
                placed.push([x, y]);
                const v = windAt(st.w, ft);
                if (!v) continue;
                if (S.wind.temp && v.temp == null) continue;
                drawn++;
                g.fillStyle = '#e6e6e6'; g.strokeStyle = '#e6e6e6'; g.lineWidth = 1.2;
                g.beginPath(); g.arc(x, y, 1.8, 0, 2 * Math.PI); g.fill();
                if (S.wind.temp) { g.fillText(String(Math.round(v.temp)), x, y + 14); continue; }
                if (v.spd >= 1) {
                    const a = v.to * Math.PI / 180, ux = Math.sin(a), uy = -Math.cos(a), L = 14;
                    const ex = x + ux * L, ey = y + uy * L;
                    g.beginPath(); g.moveTo(x, y); g.lineTo(ex, ey);
                    g.moveTo(ex, ey); g.lineTo(ex - ux * 4 - uy * 3, ey - uy * 4 + ux * 3);
                    g.moveTo(ex, ey); g.lineTo(ex - ux * 4 + uy * 3, ey - uy * 4 - ux * 3);
                    g.stroke();
                }
                g.fillText(String(v.spd), x, y + 14);
            }
            g.textAlign = 'left';
        }
        // 7.3.3: while Recenter is armed a crosshair marks the current center.
        if (wind.recenter) {
            g.strokeStyle = '#e6e6e6'; g.lineWidth = 1;
            g.beginPath(); g.moveTo(w / 2 - 12, h / 2); g.lineTo(w / 2 + 12, h / 2); g.moveTo(w / 2, h / 2 - 12); g.lineTo(w / 2, h / 2 + 12); g.stroke();
        }
        if (!drawn) {
            g.fillStyle = PAL.yellow; g.font = 'bold 28px ' + fam; g.textAlign = 'center';
            g.fillText(WXS.windOk === null ? 'LOADING' : 'NO WEATHER DATA', w / 2, h / 2);
            g.textAlign = 'left';
        }
        // Scale (7.1, Fig 7-1): a bar under the indicators, its ends labeled 0 and its length in NM.
        const nm = Math.max(5, Math.round(S.wind.range / 8 / 5) * 5), px = Math.round(nm * scale);
        let sc = windHead.querySelector('.wscale');
        if (!sc) { windInd(); sc = windHead.querySelector('.wscale'); }
        sc.innerHTML = `<svg width="${px + 30}" height="20"><path d="M4 4H${4 + px}M4 1V7M${4 + px} 1V7" stroke="#c0c0c0" fill="none"/>` +
            `<text x="2" y="18" fill="#c0c0c0" font-size="11" font-family="${esc(fam)}">0</text>` +
            `<text x="${px}" y="18" fill="#c0c0c0" font-size="11" font-family="${esc(fam)}">${nm}</text></svg>`;
    }
    new ResizeObserver(() => drawWind()).observe(windBody);

    let windBusy = false;
    async function pollWind(force) {
        if (windBusy) return;
        const have = WXS.wind;
        if (!force && have && Date.now() - (WXS.windAt || 0) < 10 * 60000 && !windOld()) { windInd(); drawWind(); return; }
        windBusy = true;
        try {
            const got = await (await fetch('/api/wx/winds', { cache: 'no-store' })).json();
            // While the server is still filling the grid (a piece every 30 s), ask again in a minute.
            if (got.ok) { WXS.wind = got; WXS.windOk = true; WXS.windAt = got.partial ? Date.now() - 9 * 60000 : Date.now(); }
            else WXS.windOk = false;
        } catch (e) { WXS.windOk = false; }
        finally { windBusy = false; }
        windInd(); drawWind(); renderToolbar();
    }
    function openWind() {
        windMenu(); windInd(); altMenu(); drawWind();
        pollWind(false);
    }
    windMenu(); windInd();
    if (!S.views.wind.hidden) openWind();
    SwimLive.every(() => { if (!S.views.wind.hidden) pollWind(false); }, 60000);

    // ── Message Composition Area and Response Area (TI 6110.101 1.2.6.2-1.2.6.3) ──
    // The D-position has its own MCA and RA, opened from its toolbar, separate from the R-side's
    // (each position has its own channel; commands are routed between them, TI 6110.101 ch. 14,
    // TI 6110.111 Table D-1). The editing, BUSY lock, RECALL and accept/reject layout are the
    // ERAM scope's, from shared/eram-mca.js (TI 6110.100 6.1). Neither view has a title bar: a
    // left click picks the view up and the next left click puts it down; the middle button opens
    // its view menu.
    function mcaRaView(id, cls) {
        const v = makeView(id, '', 'mcara ' + cls);
        v.querySelector('.vtitle').remove();
        v.querySelector('.vmenu').remove(); v.querySelector('.vaf').remove(); v.querySelector('.vhead').remove();
        // makeView sized it from S.views (0 x 0 for these views); they size to their content.
        v.style.width = ''; v.style.height = ''; v.style.resize = 'none';
        let carry = null;
        v.addEventListener('mousedown', (e) => {
            if (e.button === 1) { e.preventDefault(); return; }
            if (e.button !== 0 || e.target.closest('.mca-kb')) return;
            e.preventDefault();
            if (carry) { carry = null; v.classList.remove('carry'); remember(id); return; }
            carry = { dx: e.clientX - v.offsetLeft, dy: e.clientY - v.offsetTop };
            v.classList.add('carry');
        });
        document.addEventListener('mousemove', (e) => {
            if (!carry) return;
            // The whole view stays on the desk (it may cover other views; the stack decides),
            // but never on the other of MCA / RA (owner's rule 2026-12-21).
            const x = Math.max(0, Math.min(desk.clientWidth - v.offsetWidth, e.clientX - carry.dx));
            const y = Math.max(0, Math.min(desk.clientHeight - v.offsetHeight, e.clientY - carry.dy));
            const [px, py] = clearOf(v, id === 'mca' ? raV : mcaV, x, y);
            v.style.left = px + 'px'; v.style.top = py + 'px';
        });
        // The put-down click can land off the view (it was pushed clear of the other one), so a
        // left click anywhere drops a carried view.
        document.addEventListener('mousedown', (e) => {
            if (!carry || e.button !== 0 || v.contains(e.target)) return;
            e.preventDefault(); e.stopPropagation();
            carry = null; v.classList.remove('carry'); remember(id);
        }, true);
        v.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); mcaRaMenu(id, e); } });
        document.addEventListener('keydown', (e) => { if (carry && e.key === 'Escape') { carry = null; v.classList.remove('carry'); } }, true);
        return v;
    }
    // MCA and RA never overlap (owner's rule 2026-12-21; the manual is silent). The view at
    // (x, y) is pushed off `other` along the axis it overlaps least, to the side with room.
    function clearOf(v, other, x, y) {
        if (!other || other.hidden || v.hidden) return [x, y];
        const w = v.offsetWidth, h = v.offsetHeight, dw = desk.clientWidth, dh = desk.clientHeight;
        const ox = other.offsetLeft, oy = other.offsetTop, ow = other.offsetWidth, oh = other.offsetHeight;
        const ix = Math.min(x + w, ox + ow) - Math.max(x, ox), iy = Math.min(y + h, oy + oh) - Math.max(y, oy);
        if (ix <= 0 || iy <= 0) return [x, y];
        if (ix < iy) {
            const left = ox - w, right = ox + ow;
            const fitsL = left >= 0, fitsR = right + w <= dw;
            x = fitsL && (!fitsR || x + w / 2 < ox + ow / 2) ? left : fitsR ? right : Math.max(0, left);
        } else {
            const up = oy - h, down = oy + oh;
            const fitsU = up >= 0, fitsD = down + h <= dh;
            y = fitsU && (!fitsD || y + h / 2 < oy + oh / 2) ? up : fitsD ? down : Math.max(0, up);
        }
        return [x, y];
    }
    // Either view growing (new RA lines, WIDTH, FONT, PA LINES) moves the RA clear of the MCA.
    function keepMcaRaApart() {
        if (mcaV.hidden || raV.hidden || raV.classList.contains('carry')) return;
        // Kept on the desk too, so a growing RA doesn't run off the bottom.
        const x0 = Math.max(0, Math.min(desk.clientWidth - raV.offsetWidth, raV.offsetLeft));
        const y0 = Math.max(0, Math.min(desk.clientHeight - raV.offsetHeight, raV.offsetTop));
        const [x, y] = clearOf(raV, mcaV, x0, y0);
        if (x !== raV.offsetLeft || y !== raV.offsetTop) { raV.style.left = x + 'px'; raV.style.top = y + 'px'; remember('ra'); }
    }
    // Keep both views on the desk: a position saved on a taller screen, or the first-run default,
    // would otherwise leave them below the bottom edge. With no saved position the MCA sits at the
    // bottom left and the RA above it.
    function mcaRaPlace() {
        const dh = desk.clientHeight, dw = desk.clientWidth;
        if (!dh || !dw) return;
        for (const [id, v] of [['mca', mcaV], ['ra', raV]]) {
            if (v.hidden) continue;
            const g = S.views[id];
            let x = v.offsetLeft, y = v.offsetTop;
            if (!g.placed) {
                x = 8;
                y = id === 'mca' ? dh - mcaV.offsetHeight - 8 : dh - mcaV.offsetHeight - raV.offsetHeight - 16;
                g.placed = true;
            }
            x = Math.max(0, Math.min(dw - Math.min(v.offsetWidth, dw), x));
            y = Math.max(0, Math.min(dh - Math.min(v.offsetHeight, dh), y));
            v.style.left = x + 'px'; v.style.top = y + 'px';
        }
        keepMcaRaApart();
        save();
    }
    addEventListener('resize', mcaRaPlace);
    const mcaV = mcaRaView('mca', 'mcav');
    mcaV.querySelector('.vbody').innerHTML = '<div class="mca-pa eram-mca-pa"></div><div class="mca-fb eram-mca-fb"></div>';
    const raV = mcaRaView('ra', 'rav');
    raV.querySelector('.vbody').innerHTML = '<div class="ra-body eram-ra-body"></div>';
    {
        const ro = new ResizeObserver(() => requestAnimationFrame(keepMcaRaApart));
        ro.observe(mcaV); ro.observe(raV);
    }

    const mca = EramMca.create({ maxChars: 1500, process: (cmd) => dsideCommand(cmd), render: () => mcaRender() });
    function mcaRender() {
        mcaV.querySelector('.mca-pa').innerHTML = EramMca.previewHtml(mca);
        mcaV.querySelector('.mca-fb').innerHTML = EramMca.feedbackHtml(mca.feedback);
    }
    function mcaRaStyle() {
        // Same sizes and brightness curve as the ERAM scope's MCA/RA (EramMca.viewStyle).
        const ms = EramMca.viewStyle(S.mcaV), rs = EramMca.viewStyle(S.raV);
        Object.assign(mcaV.style, { fontSize: ms.fontSize, width: ms.width, filter: ms.filter });
        mcaV.querySelector('.mca-pa').style.minHeight = ms.paMinHeight;
        Object.assign(raV.style, { fontSize: rs.fontSize, width: rs.width, filter: rs.filter });
    }
    function showRaise(id) {
        const v = views[id], g = S.views[id];
        v.hidden = false; g.hidden = false; v.style.zIndex = ++zTop;
    }
    function mcaRaToggle(id) {
        const v = views[id], g = S.views[id];
        g.hidden = !g.hidden; v.hidden = g.hidden;
        if (!g.hidden) { v.style.zIndex = ++zTop; mcaRaPlace(); }
    }
    // View menus (Figs 1-16, 1-18): a gray header with the view name and X, then one green row per
    // setting; RA ends with CLEAR on black. WIDTH switches 30/50 (MCA) or 25/50 (RA); PA LINES,
    // FONT 1-3 and BRIGHT 0-100 (steps of 2) go down on a left click and up on a middle click
    // (1.2.6.2-1.2.6.3).
    let mrMenu = null;
    function mcaRaMenuClose() { if (mrMenu) mrMenu.remove(); mrMenu = null; }
    function mcaRaMenu(id, e) {
        mcaRaMenuClose();
        const c = id === 'mca' ? S.mcaV : S.raV;
        const ws = id === 'mca' ? [30, 50] : [25, 50];
        const rows = () => {
            const out = [];
            if (id === 'mca') out.push({ label: `PA LINES ${c.paLines}`, step: (d) => { c.paLines = Math.max(2, Math.min(30, c.paLines + d)); } });
            out.push({ label: `WIDTH ${c.width}`, step: () => { c.width = c.width === ws[0] ? ws[1] : ws[0]; } },
                { label: `FONT ${c.font}`, step: (d) => { c.font = Math.max(1, Math.min(3, c.font + d)); } },
                { label: `BRIGHT ${c.bright}`, step: (d) => { c.bright = Math.max(0, Math.min(100, c.bright + 2 * d)); } });
            if (id === 'ra') out.push({ label: 'CLEAR', clear: true, step: () => raShow([]) });
            return out;
        };
        const m = document.createElement('div');
        m.className = 'mrmenu';
        const draw = () => {
            m.innerHTML = `<div class="mrt"><span>${id === 'mca' ? 'MCA' : 'RA'}</span><span class="mrx">X</span></div>` +
                rows().map((r, i) => `<div class="mrr${r.clear ? ' clr' : ''}" data-i="${i}">${r.label}</div>`).join('');
        };
        draw();
        const act = (ev, d) => {
            ev.preventDefault(); ev.stopPropagation();
            if (ev.target.closest('.mrx')) { mcaRaMenuClose(); return; }
            const row = ev.target.closest('.mrr');
            if (!row) return;
            rows()[+row.dataset.i].step(d);
            save(); mcaRaStyle(); draw();
        };
        m.addEventListener('mousedown', (ev) => { ev.stopPropagation(); if (ev.button === 1) ev.preventDefault(); });
        m.addEventListener('click', (ev) => act(ev, -1));
        m.addEventListener('auxclick', (ev) => { if (ev.button === 1) act(ev, 1); });
        document.body.appendChild(m);
        mrMenu = m;
        const r = m.getBoundingClientRect();
        m.style.left = Math.max(0, Math.min(innerWidth - r.width, e.clientX)) + 'px';
        m.style.top = Math.max(0, Math.min(innerHeight - r.height, e.clientY)) + 'px';
    }
    document.addEventListener('mousedown', (ev) => { if (mrMenu && !mrMenu.contains(ev.target)) mcaRaMenuClose(); });

    // One message at a time; a new one replaces it and raises the view. It shows 4 to 10 lines,
    // then scrolls, up to 300 lines (1.2.6.3).
    function raShow(lines) {
        const b = raV.querySelector('.ra-body');
        b.textContent = '';
        for (const l of lines.slice(0, 300)) {
            const d = document.createElement('div');
            if (Array.isArray(l)) d.append(...l); else d.textContent = l;
            b.append(d);
        }
        if (lines.length) { showRaise('ra'); mcaRaPlace(); }
    }
    // Flight plan readout in the layout of TI 6110.100 Fig 6-5, which TI 6110.101 Fig 1-17 shows in
    // the D-side RA: time; [coral A, non-ADS-B] CID ACID type beacon speed fix time altitude; route;
    // remarks.
    function raReadout(r) {
        const spd = r.reqSpd != null ? String(r.reqSpd).padStart(3, '0') : '';
        const tim = r.pTime ? 'P' + hhmm(r.pTime) : r.coordTime ? 'E' + r.coordTime : '';
        let route = fieldRoute(r);
        if (r.dest && !route.toUpperCase().includes(String(r.dest).toUpperCase())) route += (route ? '.' : '') + r.dest;
        const head = [];
        if (r.nonAdsb) { const a = document.createElement('span'); a.className = 'ra-nonadsb'; a.textContent = 'A'; head.push(a, ' '); }
        head.push([pad3(r.cid).trim() ? pad3(r.cid) : '', r.acid || '', r.type || '', r.code || '', spd, r.coordFix || r.orig || '', tim, r.alt || ''].filter(Boolean).join(' '));
        const lines = [zNow(), head, route.replace(/([./])/g, '$1\u200b')];
        if (r.remarks) lines.push(r.remarks);
        return lines;
    }

    // FLID: CID, ACID or beacon code. Every list row that matches.
    function findRows(flid) {
        const v = String(flid || '').toUpperCase();
        const out = [];
        for (const [list, rows] of [['acl', aclRows], ['dep', depRows]])
            for (const r of rows.values())
                if (r.acid === v || (r.cid && r.cid.replace(/^0+/, '') === v.replace(/^0+/, '')) || r.code === v) out.push({ list, r });
        return out;
    }
    const ok = (what) => ({ feedback: [{ type: 'ok', text: 'ACCEPT' }].concat(what ? [{ type: 'info', text: what }] : []) });
    const err = (text) => ({ feedback: [{ type: 'err', text }] });
    // Commands that would amend or query ERAM itself. SWIM is read only, so they are rejected
    // with ERAM's own wording for a function the system cannot perform (TI 6110.111 Table D-1).
    const AMEND = new Set(['AM', 'FP', 'VP', 'RS', 'DM', 'RF', 'CO', 'QQ', 'QU', 'QZ', 'QP', 'QX', 'QB', 'QS', 'QR', 'QH', 'QT',
        'QL', 'QN', 'QM', 'QA', 'QE', 'QC', 'QG', 'QV', 'QI', 'QO', 'QW', 'QK', 'HM', 'PR', 'SR', 'TD', 'LF', 'AR', 'GI', 'UA']);
    const SORTS = { B: 'boundary', T: 'ctime', C: 'cstat', A: 'acid', D: 'dest' };

    function dsideCommand(cmd) {
        const parts = cmd.toUpperCase().split(/\s+/).filter(Boolean);
        const verb = parts[0];
        if (verb === 'UU') return uuCommand(parts.slice(1));
        // //<FLID>: on-frequency (VCI) toggle, shared with the R-side like the middle click on
        // the bookkeeping column (3.1.3.1). The typed form is the scope's (CRC).
        if (verb.startsWith('//')) {
            const flid = (verb.slice(2) + parts.slice(1).join('')).trim();
            if (!flid) return err('FORMAT');
            const h = findRows(flid).find((x) => x.list === 'acl');
            if (!h) return err('FLID NOT FOUND');
            const e = S.ent[h.r.gufi] || (S.ent[h.r.gufi] = {});
            e.freq = !e.freq; if (e.bk === 'N') e.bk = '';
            if (window.EramLink) EramLink.send('vci', { gufi: h.r.gufi, callsign: h.r.acid, on: e.freq });
            save(); renderAcl();
            return ok('TOGGLE ON-FREQUENCY ' + [h.r.acid, pad3(h.r.cid).trim()].filter(Boolean).join('/'));
        }
        // QF / FR <FLID>: flight plan readout to the RA. More than one plan for the FLID gives
        // the FLID Duplication list (3.3.18), the system-preferred plan marked with an arrow.
        if (verb === 'QF' || verb === 'FR') {
            const flid = parts.slice(1).join('');
            if (!flid) return err('FORMAT');
            const hits = findRows(flid);
            const uniq = [...new Map(hits.map((h) => [h.r.gufi, h])).values()];
            if (!uniq.length) return err('FLID NOT FOUND');
            if (uniq.length > 1) {
                raShow([zNow(), 'FLID DUPLICATION ' + flid].concat(uniq.map((h, i) =>
                    `${i === 0 ? '\u2192' : ' '} ${pad3(h.r.cid)} ${h.r.acid || ''} ${h.r.orig || ''} ${h.r.dest || ''} ${h.list === 'dep' ? 'P' + hhmm(h.r.pTime) : ''}`.trimEnd())));
                return ok();
            }
            raShow(raReadout(uniq[0].r));
            return ok();
        }
        // WR <station>: add or remove it in the Weather Station Report view (ch. 11); QD
        // <station>: the same for Altimeter Settings (ch. 12). WR ... P prints, which needs a
        // printer this page does not have.
        if ((verb === 'WR' && parts[1] !== 'R') || verb === 'QD') {
            const id = parts[1] || '';
            if (verb === 'WR' && parts[2] === 'P') return err('FUNCTION UNAVAILABLE');
            if (!validId(id) || parts.length > 2) return err('FORMAT');
            const kind = verb === 'WR' ? 'wx' : 'as';
            if (!toggleStation(kind, id)) return err('NO ROOM');
            showRaise(kind);
            return ok(id);
        }
        // Every other entry goes to the host, as the D-side keyboard's entries do on a real
        // station (one ERAM host serves both positions): the linked scope runs it on the flight
        // data both positions share and answers here.
        return hostCommand(cmd, verb);
    }

    // A real ERAM host serves the R and D positions of a sector; here the ERAM scope window
    // holds the flight data, so an entry made at this position runs there over the station link
    // (ours). Its feedback comes back to this MCA and any readout to this RA; what it changes
    // (assigned or interim altitude, heading/speed, point outs, data blocks, route lines) shows
    // on the scope. With no scope open there is no host, so the entry is rejected.
    const hostPend = new Map();
    let hostSeq = 0;
    function hostCommand(cmd, verb) {
        const none = { feedback: [{ type: 'err', text: 'FUNCTION UNAVAILABLE' }, { type: 'info', text: 'NO R-POSITION OPEN' }] };
        if (!window.EramLink || !EramLink.available) return none;
        const id = Date.now().toString(36) + '.' + (++hostSeq);
        return new Promise((resolve) => {
            const t = setTimeout(() => { hostPend.delete(id); resolve(none); }, 2000);
            hostPend.set(id, (m) => {
                clearTimeout(t); hostPend.delete(id);
                if (m.ra && m.ra.length) raShow(m.ra);
                let fb = m.feedback || [];
                // Entries the scope does not model either (AM, FP, ...): ERAM's wording for a
                // function the system cannot perform (TI 6110.111 Table D-1).
                if (AMEND.has(verb) && fb.length && fb[0].text === 'INVALID ENTRY') fb = [{ type: 'err', text: 'FUNCTION UNAVAILABLE' }];
                resolve({ feedback: fb });
            });
            EramLink.send('cmd', { id, cmd, fac: FAC, sec: SEC });
        });
    }

    // Keyboard shortcuts, TI 6110.101 ch. 16. Each is typed as UU, a space, then the rest.
    function uuCommand(a) {
        const [x, y] = a;
        if (!x) { showRaise('acl'); return ok(); }                                              // 16.1: UU alone
        if (a.length === 1 && x === 'A') { showRaise('acl'); return ok(); }                     // 16.1
        if (a.length === 1 && x === 'D') { showRaise('dep'); return ok(); }                     // 16.4
        if (a.length === 1 && x === 'G') { showRaise('gpd'); drawGpd(); return ok(); }          // 16.5
        if (x === 'W' && a.length <= 2) {                                                        // 16.7
            if (y && !/^\d{3}$/.test(y)) return err('FORMAT');
            showRaise('wind'); openWind();
            if (y) setAlt(windRound(+y));
            return ok();
        }
        if (a.length === 1 && x === 'P') {                                                       // 16.8
            S.acl.manual = !S.acl.manual;
            if (!S.acl.manual) for (const e of Object.values(S.ent)) if (e.area === 'manual') e.area = 'normal';
            save(); renderAcl();
            return ok();
        }
        if (a.length === 1 && /^O(S?)([BTCAD]?)$/.test(x)) {                                    // 16.9
            const m = /^O(S?)([BTCAD]?)$/.exec(x);
            S.acl.sectorFirst = !!m[1];
            S.acl.sort = SORTS[m[2] || 'B'];   // UU O and UU OS: boundary time (16.9)
            save(); renderAcl();
            return ok();
        }
        if ((a.length === 1 && /^[\u2191\u2193]$/.test(x)) || (a.length === 2 && x === 'D' && /^[\u2191\u2193]$/.test(y))) { // 16.10
            const id = a.length === 2 ? 'dep' : 'acl', arrow = a[a.length - 1];
            showRaise(id);
            const b = views[id].querySelector('.vbody');
            b.scrollTop = arrow === '\u2191' ? 0 : b.scrollHeight;
            return ok();
        }
        if (a.length === 1 && x === 'X') {                                                       // 16.11
            menu.hidden = true;
            document.querySelectorAll('.smenu').forEach((el) => el.remove());
            return ok();
        }
        if (a.length === 1 && x === 'R') {                                                       // 16.12
            // The lists, GPD, Plans Display and the Response Display go back to their default
            // sizes and places; one minimized or closed takes them the next time it opens.
            S.views.ra.placed = false; S.views.mca.placed = false;
            mcaRaPlace(); bandH(true);
            for (const id of ['acl', 'dep', 'gpd', 'plans']) {
                Object.assign(S.views[id], { moved: false, max: null });
                if (!views[id].hidden) setRect(id, slotRect(id));
            }
            return ok();
        }
        if (a.length === 1 && x === 'C') { cleanUp(aclRows, S.ent); renderAcl(); renderToolbar(); return ok(); }   // 16.13
        if (x === 'H' && a.length === 2) {                                                       // 16.3
            const h = findRows(y)[0];
            if (!h) return err('FLID NOT FOUND');
            const ents = h.list === 'acl' ? S.ent : S.dent;
            const e = ents[h.r.gufi] || (ents[h.r.gufi] = {});
            e.hl = !e.hl;
            save(); (h.list === 'acl' ? renderAcl : renderDep)();
            return ok();
        }
        if (x === 'A' && a.length === 2) {                                                       // 16.6
            const h = findRows(y)[0];
            if (!h) return err('FLID NOT FOUND');
            openGpd(); gpdShow(h.r.gufi, 'all');
            return ok();
        }
        if (a.length === 1) {                                                                    // 16.2
            const h = findRows(x)[0];
            const list = h ? h.list : 'acl';
            addFind(list, x); showRaise(list);
            return ok(x);
        }
        return err('FORMAT');
    }

    // Typing goes to the MCA wherever the cursor is, unless a text box has the keyboard (the
    // D-side keyboard routes function keys to the MCA and raises it, 1.3.3).
    document.addEventListener('keydown', (e) => {
        const t = e.target;
        if (t && t !== document.body && t.closest && t.closest('input, textarea, select, [contenteditable="true"], [tabindex]')) return;
        if (e.key === 'Escape' && !menu.hidden) return;
        // UU [D] <up arrow> / <down arrow> (16.10): the arrow is echoed in the MCA.
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && /^UU (D )?$/i.test(mca.text.slice(0, mca.cursor)) && mca.cursor === mca.text.length) {
            e.preventDefault();
            mca.insertChar(e.key === 'ArrowUp' ? '\u2191' : '\u2193');
            if (S.views.mca.hidden) showRaise('mca');
            return;
        }
        if (mca.key(e)) {
            e.preventDefault();
            if (S.views.mca.hidden) showRaise('mca'); else mcaV.style.zIndex = ++zTop;
        }
    });
    // A pick in the ACL or DL while a command is being typed adds that flight's FLID.
    desk.addEventListener('click', (e) => {
        if (!mca.text.trim()) return;
        const row = e.target.closest('.row[data-g]');
        if (!row) return;
        const r = aclRows.get(row.dataset.g) || depRows.get(row.dataset.g);
        if (r && (r.cid || r.acid)) mca.appendWord(r.cid ? pad3(r.cid) : r.acid);
    }, true);
    mcaRaStyle(); mcaRender();
    // First the MCA and RA (their band sets the others' slots), then every open view that keeps its
    // default place.
    requestAnimationFrame(() => { mcaRaPlace(); bandH(true); for (const id of Object.keys(views)) placeOnOpen(id); });

    // Facility letters are shared with the ERAM scope (shared/eram-codes.js); without them the
    // facility ids are shown.
    EramCodes.load().then(renderAcl);

    applyTbPos();
    aclAddFind(); depAddFind();
    renderToolbar(); renderAcl(); renderDep(); renderPlans();
    pollAcl(); pollDep();
    SwimLive.every(pollAcl, 5000);
    SwimLive.every(pollDep, 15000);
})();
