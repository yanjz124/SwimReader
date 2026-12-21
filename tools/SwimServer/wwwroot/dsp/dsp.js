// Departure Spacing Program tower screen (/dsp/{apt}): a period replica of the PHL DSP touch
// screen. Reads SFDPS departure plans (via the FDIO terminal strip API), TDLS clearances and,
// where the airport has it, TFDM. Read only: the keys that would change the real departure
// sequence are drawn and grayed. Rows are built in dsp-model.js; sources in docs/fidelity/dsp.md.
(function () {
    'use strict';
    const $ = (id) => document.getElementById(id);
    const M = window.DspModel;
    const seg = (location.pathname.match(/^\/dsp\/([a-z0-9]{3,4})\/?$/i) || [])[1];
    if (!seg) { location.replace('/dsp/phl' + location.search); return; }
    const LID = (seg.length === 4 && /^K/i.test(seg) ? seg.slice(1) : seg).toUpperCase();
    const ICAO = LID.length === 3 ? 'K' + LID : LID;
    const DEP_LEAD = 120;

    let strips = [], tdls = [], tfdm = [], tfdmInfo = null, tfdmHas = false;
    let rows = [], selected = null, dialogFor = null;
    const stripNo = new Map();
    let stripSeq = 0;

    // ── fit the 1280x1024 screen to the window ─────────────────────
    function fit() {
        const st = $('stage');
        const s = Math.min(innerWidth / 1280, innerHeight / 1024);
        st.style.transform = `scale(${s})`;
        st.style.left = Math.max(0, (innerWidth - 1280 * s) / 2) + 'px';
        st.style.top = Math.max(0, (innerHeight - 1024 * s) / 2) + 'px';
    }
    addEventListener('resize', fit);

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }

    // ── lists ───────────────────────────────────────────────────────
    function rowEl(r, cells, extra) {
        const d = el('div', 'row ' + (extra || '') + ' ' + M.rowClass(r) + (selected === r.acid ? ' sel' : ''));
        for (const c of cells) d.appendChild(el('span', '', c));
        d.addEventListener('click', () => select(r.acid));
        d.addEventListener('dblclick', () => { select(r.acid); openDialog(); });
        return d;
    }
    function renderLists() {
        const all = $('all');
        const keep = all.scrollTop;
        all.replaceChildren();
        if (!rows.length) all.appendChild(el('div', 'nod', 'No Data'));
        for (const r of rows) all.appendChild(rowEl(r, [r.acid, r.csi]));
        all.scrollTop = keep;
        const panes = M.paneRunways(rows, 3);
        ['p1', 'p2', 'p3'].forEach((id, i) => {
            const box = $(id), k = box.scrollTop, rwy = panes[i];
            box.replaceChildren();
            if (!rwy) { box.appendChild(el('div', 'nod', 'No Data')); return; }
            box.appendChild(el('div', 'hdr', 'Rwy ' + rwy));
            for (const r of M.runwayList(rows, rwy)) box.appendChild(rowEl(r, [r.acid, r.listTime, r.csi, r.status], 'r'));
            box.scrollTop = k;
        });
        const s = rows.find(r => r.acid === selected);
        $('sel').textContent = s ? s.acid + (s.cid ? '/' + s.cid : '') : '';
    }
    function select(acid) {
        selected = selected === acid ? null : acid;
        renderLists();
    }

    // ── runway keys (drawn from NASR; Edit Rwy is grayed, so they are too) ──
    async function loadRunways() {
        try {
            const j = await getJson('/api/airport/' + encodeURIComponent(LID));
            const ends = [];
            for (const rw of j.runways || []) for (const e of rw.ends || []) {
                // The photo's keys read 9L and 8, not 09L and 08.
                const id = String(e.id || '').replace(/^0(\d)/, '$1');
                if (id && !ends.includes(id)) ends.push(id);
            }
            const box = $('rbtns');
            box.replaceChildren();
            for (const id of ends.slice(0, 8)) {
                const b = el('button', 'key rb', id);
                b.type = 'button'; b.disabled = true;
                b.title = 'Runway ' + id + '. Assigning a runway (Edit Rwy) is not simulated.';
                box.appendChild(b);
            }
        } catch (e) { /* keys stay empty */ }
    }

    // ── DSP Flight Information dialog ───────────────────────────────
    function openDialog() {
        const r = rows.find(x => x.acid === selected);
        if (!r) return;
        dialogFor = r.acid;
        fillDialog(r);
        $('dlg').hidden = false;
    }
    function closeDialog() { $('dlg').hidden = true; dialogFor = null; }
    function fillDialog(r) {
        $('dlgTitle').textContent = 'DSP Flight Information (on ' + LID.toLowerCase() + 'twr1)';
        $('fAcid').textContent = r.acid;
        $('fType').textContent = r.type;
        $('fCid').textContent = r.cid;
        $('fBcn').textContent = r.beacon;
        $('fPt').textContent = r.ptime ? 'P' + r.ptime : '';
        $('fAlt').textContent = r.alt;
        $('fOrig').textContent = r.orig || LID;
        $('fSum').textContent = r.summary;
        $('fSt').textContent = r.status;
        $('fCsi').textContent = r.csi;
        $('fGate').textContent = r.gate;
        $('fRwy').textContent = r.rwy;
        drawPit(r);
    }
    function drawPit(r) {
        const p = $('pit');
        p.replaceChildren();
        const b = (n) => { const d = el('div', 'b' + n); p.appendChild(d); return d; };
        const b1 = b(1);
        b1.append(el('div', 'acid', r.acid), el('div', 'typ', r.type), el('div', 'tas', r.tas ? 'T' + r.tas : ''));
        const cl = el('div', 'cidl');
        cl.appendChild(el('b', '', r.cid));
        if (!stripNo.has(r.acid)) { stripSeq = (stripSeq % 99) + 1; stripNo.set(r.acid, stripSeq); }
        const rv = el('span', '', String(stripNo.get(r.acid)).padStart(2, '0') + '/');
        const rev = Math.max(0, (r.rev || 1) - 1);
        if (rev > 0 || r.revisions > 0) rv.appendChild(el('span', r.revisions > 0 ? 'rev' : '', String(Math.max(rev, r.revisions))));
        cl.appendChild(rv);
        b1.appendChild(cl);
        b(2);
        const b3 = b(3);
        b3.append(el('div', 'arrow', '\u2191'), el('div', 'box'), el('div', 'box2'), el('div', 'boxv'),
            el('div', 'post', (r.origIcao || ICAO) + '  ' + (r.ptime ? 'P' + r.ptime : '')));
        b(4);
        b(5).appendChild(el('div', 'alt', r.alt));
        const b6 = b(6);
        b6.append((r.origIcao || ICAO) + ' ');
        if (r.amendedRoute) {
            b6.appendChild(el('span', 'red', r.amendedRoute));
            if (r.destIcao && !r.amendedRoute.endsWith(r.destIcao)) b6.append(' ' + r.destIcao);
        }
        else b6.append(r.route && r.destIcao && !r.route.endsWith(r.destIcao) ? r.route + ' ' + r.destIcao : r.route);
        b(7).appendChild(el('div', 'bcn', r.beacon));
    }

    // ── clock and delay box ─────────────────────────────────────────
    function tick() {
        const d = new Date(), p = (n) => String(n).padStart(2, '0');
        $('clock').textContent = p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
    }
    function renderDelay() {
        const box = $('delay');
        if (!tfdmHas) {
            box.className = 'delay none';
            box.innerHTML = 'No<br>Current<br>Delay';
            box.title = 'No TFDM data for ' + LID + ': departure delay unknown.';
            return;
        }
        const min = tfdmInfo ? minutes(tfdmInfo.departureDelay) : null;
        box.className = 'delay' + (min > 0 ? ' on' : '');
        box.innerHTML = min > 0 ? 'Delay<br>' + Math.round(min) + '<br>min' : 'No<br>Current<br>Delay';
        box.title = 'Departure delay from TFDM';
    }
    function minutes(v) {
        if (v == null || v === '') return null;
        if (typeof v === 'number') return v;
        const m = String(v).match(/^P?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
        if (m && (m[1] || m[2] || m[3])) return (+m[1] || 0) * 60 + (+m[2] || 0) + (+m[3] || 0) / 60;
        const n = parseFloat(v);
        return isNaN(n) ? null : n;
    }

    // ── data ────────────────────────────────────────────────────────
    async function getJson(u) { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); return r.json(); }
    let tdlsKey = ICAO;
    async function findTdlsKey() {
        try {
            const dir = await getJson('/api/tdls');
            const hit = (dir || []).find(d => d.airport === ICAO) || (dir || []).find(d => d.airport === LID);
            if (hit) tdlsKey = hit.airport;
        } catch (e) { /* keep the ICAO guess */ }
    }
    async function loadPlans() {
        try {
            const j = await getJson('/api/fdio/terminal?apts=' + encodeURIComponent(LID) + '&dep=' + DEP_LEAD + '&arr=0');
            strips = j.strips || [];
        } catch (e) { /* keep the last */ }
    }
    async function loadTdls() {
        try { tdls = (await getJson('/api/tdls/' + encodeURIComponent(tdlsKey))).aircraft || []; } catch (e) { /* keep */ }
    }
    async function loadTfdm() {
        try {
            const j = await getJson('/api/tfdm/' + encodeURIComponent(LID));
            tfdm = j.flights || [];
            tfdmInfo = j.info || null;
            tfdmHas = tfdm.length > 0 || !!tfdmInfo;
        } catch (e) { tfdmHas = false; }
    }
    function rebuild() {
        rows = M.build(strips, tdls, tfdm, window.TdlsPdc.parse);
        if (selected && !rows.some(r => r.acid === selected)) selected = null;
        renderLists();
        renderDelay();
        if (dialogFor) {
            const r = rows.find(x => x.acid === dialogFor);
            if (r) fillDialog(r); else closeDialog();
        }
    }
    async function refresh() {
        await Promise.all([loadPlans(), loadTdls(), loadTfdm()]);
        rebuild();
    }

    async function start() {
        document.title = 'DSP ' + LID;
        fit(); tick(); setInterval(tick, 1000);
        $('editFlight').addEventListener('click', openDialog);
        $('esc').addEventListener('click', () => { selected = null; closeDialog(); renderLists(); });
        $('ok').addEventListener('click', closeDialog);
        $('cancel').addEventListener('click', closeDialog);
        addEventListener('keydown', (e) => { if (e.key === 'Escape') { selected = null; closeDialog(); renderLists(); } });
        loadRunways();
        await findTdlsKey();
        await refresh();
        SwimLive.every(refresh, 15000);
    }
    start();
})();
