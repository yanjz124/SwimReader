'use strict';
// POET v2.2 replica (POET v2.2 User Guide). Data: /api/tfm/postops (PostOpsRecorder). The sources
// and deviations of every part are in docs/fidelity/postops.md. Pure helpers: poet-model.js.
(function () {
    const $ = id => document.getElementById(id);
    const PM = window.PoetModel;
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const mdi = $('mdi');
    const hm = t => t ? String(t).slice(11, 16).replace(':', '') : '';
    const mdy = t => t ? `${String(t).slice(5, 7)}/${String(t).slice(8, 10)}/${String(t).slice(0, 4)}` : '';
    const f1 = v => v == null ? '' : Number(v).toFixed(1);
    const pct = v => v == null || !isFinite(v) ? '' : Number(v).toFixed(1) + '%';
    const store = {
        get(k, d) { try { const v = localStorage.getItem('poet.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
        set(k, v) { try { localStorage.setItem('poet.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
    };

    // ---- Metrics (guide "Available FAA Performance Metrics", Figure 93 order) ----
    const METRICS = [
        { k: 'edct', t: 'EDCT', lab: 'EDCT(%)' },
        { k: 'dist', t: 'Distance', lab: 'Distance(miles)' },
        { k: 'fix', t: 'Changed ETMS Arrival Fix', lab: 'Changed ETMS Arrival Fix(%)' },
        { k: 'hold', t: 'Circular Holding', lab: 'Circular Holding(%)' },
        { k: 'nrp', t: 'NRP', lab: 'NRP(%)' },
        { k: 'on', t: 'Arrival Time (ON)', lab: 'Arrival Time (ON)(Z)' },
        { k: 'off', t: 'Departure Time (OFF)', lab: 'Departure Time (OFF)(Z)' },
        { k: 'air', t: 'AirTime', lab: 'AirTime(mins)' },
    ];
    const MET = Object.fromEntries(METRICS.map(m => [m.k, m]));

    // ---- Flight groupings (Figure 54 tree; only the leaves this data can fill) ----
    const GROUPS = [
        { h: 'Airline', items: [{ k: 'carrier', t: 'Airline' }] },
        { h: 'Flight', items: [{ k: 'type', t: 'Aircraft Type' }] },
        { h: 'Airport', items: [{ k: 'dep', t: 'Departure (actual)' }, { k: 'arr', t: 'Arrival (actual)' }] },
        { h: 'Arrival Date', items: [{ k: 'day', t: 'Actual ON' }] },
        { h: 'Arrival Time Bin', items: [{ k: 'hour', t: 'Actual ON' }] },
        { h: 'Fix', items: [{ k: 'fix', t: 'ETMS Final "Actual" Arrival Fix' }] },
        { h: 'Routings', items: [{ k: 'route', t: 'Filed Route' }] },
        { h: 'Sector/Center', items: [{ k: 'depctr', t: 'Filed Departure Center' }, { k: 'arrctr', t: 'Filed Arrival Center' }] },
    ];
    const GNAME = {};
    for (const g of GROUPS) for (const i of g.items) GNAME[i.k] = g.h + ': ' + i.t;

    // ---- POET Properties (Figures 77, 78), kept in this browser ----
    const PROPS0 = { minInst: 1, metric: 'air', logLevel: 9, bin: 60, autoZoom: false, msgHist: true, showFiled: true, showFlown: true };
    const props = Object.assign({}, PROPS0, store.get('props', {}));

    // ---- State ----
    const qp = new URLSearchParams(location.search);
    const blankCrit = () => ({ carrier: '', dep: '', arr: '', aid: '', type: '', from: '', to: '', min: props.minInst, offt: '', ont: '', route: '', dctr: '', actr: '', ctrs: '' });
    const CRITK = ['carrier', 'dep', 'arr', 'aid', 'type', 'route', 'dctr', 'actr', 'ctrs'];
    const S = {
        crit: Object.assign(blankCrit(), { carrier: qp.get('carrier') || '', dep: qp.get('dep') || '', arr: qp.get('arr') || '', aid: qp.get('aid') || '',
            type: qp.get('type') || '', from: qp.get('from') || '', to: qp.get('to') || '', min: +(qp.get('min') || props.minInst) || 1,
            route: qp.get('route') || '', dctr: qp.get('dctr') || '', actr: qp.get('actr') || '', ctrs: qp.get('ctrs') || '' }),
        by: (qp.get('by') || 'dep,arr').split(',').filter(k => GNAME[k]).slice(0, 3),
        metrics: (qp.get('m') || props.metric).split(',').filter(k => MET[k] && !MET[k].off),
        xc: [], dq: store.get('dqLast', 'Standard'), dqRules: null, sub: [],
        page: 'home', hist: ['home'], histAt: 0, tab: 'crit', sumRep: null, avail: null,
        n: 0, res: null, sel: new Set(), deleted: new Set(), reinst: new Set(), open: new Set(), groupFlights: {},
        mode: 'flight', air: null, adv: null, chartN: 0, subOf: {}, combined: [], chartTab: 'scatter', note: '', name: null, searches: [],
        toolbar: true, statusbar: true,
    };
    if (!S.by.length) S.by = ['arr'];
    if (!S.metrics.length) S.metrics = ['air'];
    const dqSaved = () => store.get('dq', {});
    function dqRulesOf(name) {
        if (name === 'Custom') return S.dqRules || [];
        if (PM.DQ[name]) return PM.dqRules(PM.DQ[name].r);
        return (dqSaved()[name] || {}).r || [];
    }

    function status(t, busy) { $('status').textContent = t; $('led').classList.toggle('busy', !!busy); }

    // ---- Child windows ----
    const wins = {};
    let zTop = 10;
    function win(id, title, opts = {}) {
        let w = wins[id];
        if (!w) {
            w = document.createElement('div');
            w.className = 'pt-cw' + (opts.cls ? ' ' + opts.cls : '');
            w.innerHTML = `<div class="pt-cw-title"><span class="t"></span><button data-a="min">_</button><button data-a="max">&#9633;</button><button data-a="close">&#10005;</button></div><div class="pt-cw-body"></div>`;
            mdi.appendChild(w);
            wins[id] = w;
            w.addEventListener('mousedown', () => focusWin(id));
            const tb = w.firstChild;
            tb.addEventListener('dblclick', () => toggleMax(id));
            tb.querySelector('[data-a=min]').onclick = e => { e.stopPropagation(); w.classList.toggle('min'); };
            tb.querySelector('[data-a=max]').onclick = e => { e.stopPropagation(); toggleMax(id); };
            tb.querySelector('[data-a=close]').onclick = e => { e.stopPropagation(); closeWin(id); };
            if (opts.noClose) tb.querySelector('[data-a=close]').disabled = true;
            if (opts.dialog) { tb.querySelector('[data-a=min]').hidden = true; tb.querySelector('[data-a=max]').hidden = true; }
            tb.addEventListener('mousedown', e => {
                if (e.target.tagName === 'BUTTON' || w.dataset.max) return;
                const sx = e.clientX, sy = e.clientY, ox = w.offsetLeft, oy = w.offsetTop;
                const mv = ev => { w.style.left = Math.max(0, ox + ev.clientX - sx) + 'px'; w.style.top = Math.max(0, oy + ev.clientY - sy) + 'px'; };
                const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); };
                addEventListener('mousemove', mv); addEventListener('mouseup', up);
            });
            place(w, opts.rect || [0.1, 0.1, 0.6, 0.6]);
        }
        w.querySelector('.t').textContent = title;
        w.hidden = false;
        w.classList.remove('min');
        focusWin(id);
        return w.lastChild;
    }
    function place(w, [x, y, ww, hh]) {
        const W = mdi.clientWidth, H = mdi.clientHeight;
        delete w.dataset.max;
        Object.assign(w.style, { left: Math.round(x * W) + 'px', top: Math.round(y * H) + 'px', width: Math.round(ww * W) + 'px', height: Math.round(hh * H) + 'px' });
    }
    function toggleMax(id) {
        const w = wins[id];
        if (w.dataset.max) { const r = JSON.parse(w.dataset.max); Object.assign(w.style, r); delete w.dataset.max; return; }
        w.dataset.max = JSON.stringify({ left: w.style.left, top: w.style.top, width: w.style.width, height: w.style.height });
        Object.assign(w.style, { left: '0px', top: '0px', width: mdi.clientWidth - 4 + 'px', height: mdi.clientHeight - 4 + 'px' });
        w.classList.remove('min');
    }
    let activeWin = null;
    function focusWin(id) {
        for (const k in wins) wins[k].classList.toggle('active', k === id);
        wins[id].style.zIndex = ++zTop;
        activeWin = id;
    }
    function closeWin(id) {
        const w = wins[id];
        if (!w) return;
        w.remove();
        delete wins[id];
        if (id === 'chart') chartCanvas = null;
        if (id === 'map') mapObj = null;
        if (activeWin === id) activeWin = null;
    }
    const visible = () => Object.keys(wins).filter(k => !wins[k].hidden);

    // Window menu arrangements (guide "Arranging Windows", Figures 8-11).
    function arrange(how) {
        const ids = visible().filter(k => k !== 'home');
        // Figure 8: the Table across the top half, the Charts under it on the left and the Map
        // beside them on the right.
        if (how === 'default') {
            if (wins.home) place(wins.home, [0, 0, 1, 1]);
            const low = wins.chart || wins.map;
            if (wins.table) place(wins.table, [0, 0, 1, low ? 0.5 : 1]);
            if (wins.chart) place(wins.chart, [0, 0.5, wins.map ? 0.4 : 1, 0.5]);
            if (wins.map) place(wins.map, [wins.chart ? 0.4 : 0, 0.5, wins.chart ? 0.6 : 1, 0.5]);
            let i = 0;
            for (const k of ids) if (!['chart', 'table', 'map'].includes(k)) place(wins[k], [0.25 + 0.03 * i, 0.12 + 0.04 * i++, 0.55, 0.62]);
            for (const k of ['home', 'chart', 'map', 'table']) if (wins[k]) focusWin(k);
            return;
        }
        const all = visible();
        all.forEach((k, i) => {
            wins[k].classList.remove('min');
            if (how === 'cascade') place(wins[k], [0.03 * i, 0.05 * i, 0.7, 0.7]);
            else if (how === 'horiz') place(wins[k], [0, i / all.length, 1, 1 / all.length]);
            else place(wins[k], [i / all.length, 0, 1 / all.length, 1]);
            focusWin(k);
        });
    }

    // ---- POET Home (Figure 2) and its pages ----
    function availText() {
        const a = S.avail;
        if (!a) return '';
        return `Data Currently Available:<br>${mdy(a.first)}<br>To<br>${mdy(a.last)}`;
    }
    function showPage(page, push = true) {
        S.page = page;
        if (push) { S.hist = S.hist.slice(0, S.histAt + 1); S.hist.push(page); S.histAt = S.hist.length - 1; }
        const title = page === 'summary' ? 'POET Home - Report' + (S.n + 1) : 'POET Home - Search' + (S.n + 1);
        const body = win('home', title, { rect: [0, 0, 1, 1], noClose: true });
        const nav = [
            ['home', 'Home'], ['summary', 'Summary Reports'], [null, 'Searches'], ['flight', 'Flight-Based', 'sub'],
            ['airspace', 'Airspace-Based', 'sub'], ['charts', 'Advanced Charts'], ['bugs', 'Bug Reports', 'off'], ['exit', 'Exit POET'],
        ];
        body.innerHTML = `<div class="pt-home"><div class="pt-nav">${nav.map(([k, t, c]) => k
            ? `<a data-p="${k}" class="${c || ''} ${k === page ? 'cur' : ''}">${t}</a>` : `<span class="lbl">${t}</span>`).join('')}
            <div class="avail" id="avail">${availText()}</div></div><div class="pt-page" id="page"></div></div>`;
        body.querySelectorAll('.pt-nav a').forEach(a => a.addEventListener('click', () => {
            const p = a.dataset.p;
            if (a.classList.contains('off')) return;
            if (p === 'exit') return exitPoet();
            showPage(p);
        }));
        const pg = body.querySelector('#page');
        if (page === 'flight' || page === 'airspace') renderBuilder(pg);
        else if (page === 'charts') renderAdvCharts(pg);
        else if (page === 'summary') renderSummary(pg);
        else renderHomeText(pg);
    }
    function renderHomeText(pg) {
        pg.innerHTML = `<div class="pt-hometext"><h2>POET 2.2</h2>
            <p>The Post Operations Evaluation Tool compares planned and actual flight performance in the NAS
            after the fact: departure and arrival times, air time, holding, arrival fix changes, NRP and EDCTs.</p>
            <p><b>Summary Reports</b> run a pre-defined search for a single question (an airline, an airport, a call sign).</p>
            <p><b>Flight-Based Searches</b> find groups of flights with common characteristics (for example, flights from BOS to ATL)
            and group them as you choose.</p>
            <p><b>Airspace-Based Searches</b> find flights that flew through sectors, centers, near fixes or inside an area you draw.</p>
            <p><b>Advanced Charts</b> run a pre-defined algorithm (sector and center volume, airport arrivals and departures,
            the top 10 airports for holding and arrival fix changes) without a search.</p>
            <p><b>Bug Reports</b> opened the POET program office's web site, which no longer exists.</p>
            <p style="color:#404040">Legs are recorded from TFMS once a minute; planned times are TFMS's original
            departure and arrival times, not ETMS-modeled times. Flown tracks come from the ERAM replay recording,
            as far back as it keeps them.</p></div>`;
    }

    // ---- Flight-Based Search Builder (Figures 38, 39, 54, 58) ----
    const EXN = Object.fromEntries(PM.EXPR.map(e => [e.k, e.t]));
    const ruleText = r => `${EXN[r.e] || r.e}${r.o === 'between' ? ` Between ${r.v} And ${r.v2}` : `${PM.OPNAME[r.o] ? ' ' + PM.OPNAME[r.o] + ' ' : r.o}${r.v}`}`;
    function searchText(c = S.crit) {
        const p = [`MinInstsForFlt: ${c.min}`];
        if (c.carrier) p.push('Airline: ' + c.carrier.replace(/,/g, ', '));
        if (c.dep) p.push('DptApt: ' + c.dep.replace(/,/g, ', '));
        if (c.arr) p.push('ArrApt: ' + c.arr.replace(/,/g, ', '));
        if (c.aid) p.push('CallSign: ' + c.aid.replace(/,/g, ', '));
        if (c.type) p.push('AcType: ' + c.type.replace(/,/g, ', '));
        if (c.dctr) p.push('FiledDptCtr: ' + c.dctr.replace(/,/g, ', '));
        if (c.actr) p.push('FiledArrCtr: ' + c.actr.replace(/,/g, ', '));
        if (c.route) p.push('FiledRoute: ' + c.route.replace(/,/g, ', '));
        if (c.ctrs) p.push('FiledCtrs: ' + c.ctrs.replace(/,/g, ', '));
        const a = S.avail;
        const from = c.from || (a && a.last), to = c.to || (a && a.last);
        if (from) p.push(`ArrDate: ${mdy(from)} To ${mdy(to)}`);
        if (c.offt) p.push('DptTime: ' + c.offt.replace('-', ' To '));
        if (c.ont) p.push('ArrTime: ' + c.ont.replace('-', ' To '));
        if (S.xc.length) p.push('Additional Criteria: ' + S.xc.map((r, i) => (i ? (r.j === 'or' ? 'Or ' : 'And ') : '') + ruleText(r)).join(' '));
        if (S.sub.length) p.push('Subgroupings: ' + S.sub.map(s => PM.SUBLEAF[s.k].name).join(', '));
        p.push('DataQuality: ' + S.dq);
        return 'Default: ' + p.join('; ');
    }
    function renderBuilder(pg) {
        pg.innerHTML = `<div class="pt-sb">
            <div class="desc"><b>Search:</b><div class="box" id="sdesc"></div></div>
            <div class="pt-tabs" id="sbtabs"><span data-tab="crit">Selection Criteria</span><span data-tab="grp">Flight Groupings</span><span data-tab="dq">Data Quality</span></div>
            <div class="pt-tabpane" id="sbpane"></div>
            <div class="btns"><button class="pt-btn" id="sbOpenT">Open Template...</button><button class="pt-btn" id="sbSaveT">Save Template...</button><span class="sp"></span>
                <button class="pt-btn def" id="sbRun">Run Search</button><button class="pt-btn" id="sbCancel">Cancel</button><button class="pt-btn" id="sbReset"><u>R</u>eset</button></div></div>`;
        pg.querySelectorAll('#sbtabs span').forEach(s => s.addEventListener('click', () => {
            readCrit(); S.tab = s.dataset.tab; drawTab();
        }));
        pg.querySelector('#sbRun').onclick = () => { readCrit(); runSearch(); };
        pg.querySelector('#sbCancel').onclick = () => showPage('home');
        pg.querySelector('#sbReset').onclick = () => { resetSearch(); drawTab(); };
        pg.querySelector('#sbSaveT').onclick = () => { readCrit(); saveTemplate(); };
        pg.querySelector('#sbOpenT').onclick = openTemplate;
        drawTab();
    }
    // Reset: the template saved as "Default" if there is one (guide p 77), else empty fields.
    function resetSearch() {
        const d = store.get('defaultTemplate', null);
        if (d) { applyTemplate(d); return; }
        S.crit = blankCrit(); S.by = ['dep', 'arr']; S.xc = []; S.sub = [];
    }
    function drawTab() {
        const pane = $('sbpane');
        if (!pane) return;
        document.querySelectorAll('#sbtabs span').forEach(s => s.classList.toggle('cur', s.dataset.tab === S.tab));
        const air = S.page === 'airspace';
        $('sdesc').textContent = air ? airText() : searchText();
        if (S.tab === 'grp') return drawGroupings(pane);
        if (S.tab === 'dq') return drawDataQuality(pane);
        if (air) return drawAirCrit(pane);
        const c = S.crit, a = S.avail || {};
        const fld = (id, t, v, hint) => `<label>${t}<input type="text" id="c_${id}" value="${esc(v)}" placeholder="${hint}"></label>`;
        const [o1, o2] = (c.offt || '-').split('-'), [n1, n2] = (c.ont || '-').split('-');
        pane.innerHTML = `<div class="pt-crit">
            <div class="row"><b>Minimum Number of Flight Instances:</b><input type="number" id="c_min" min="1" value="${c.min}" style="width:50px"></div>
            ${fld('carrier', 'Airline', c.carrier, 'any (e.g. DAL,UAL)')}
            ${fld('dep', 'Departure Airport', c.dep, 'any (e.g. LAX,ATL)')}
            ${fld('arr', 'Arrival Airport (actual)', c.arr, 'any (e.g. DFW)')}
            ${fld('dctr', 'Filed Departure Center', c.dctr, 'any (e.g. ZTL)')}
            ${fld('actr', 'Filed Arrival Center', c.actr, 'any (e.g. ZDC)')}
            <label class="off"><span><input type="checkbox" checked disabled> Show Major Airlines Only</span><span><input type="checkbox" checked disabled> Show Major Airports Only</span></label>
            <fieldset><legend>Arrival Date: Actual ON (Z)</legend>From <input type="date" id="c_from" value="${esc(c.from || a.last || '')}" min="${esc(a.first || '')}" max="${esc(a.last || '')}">
                To <input type="date" id="c_to" value="${esc(c.to || a.last || '')}" min="${esc(a.first || '')}" max="${esc(a.last || '')}"></fieldset>
            <fieldset><legend>Time Constraints For Each Day</legend>Departure Time: Actual OFF (Z) From <input type="text" id="c_o1" size="5" maxlength="4" value="${esc(o1)}" placeholder="0000"> To <input type="text" id="c_o2" size="5" maxlength="4" value="${esc(o2)}" placeholder="2359">
                &nbsp; Arrival Time: Actual ON (Z) From <input type="text" id="c_n1" size="5" maxlength="4" value="${esc(n1)}" placeholder="0000"> To <input type="text" id="c_n2" size="5" maxlength="4" value="${esc(n2)}" placeholder="2359"></fieldset>
            ${fld('aid', 'Flight: Call Sign', c.aid, 'any')}
            ${fld('type', 'Flight: Aircraft Type', c.type, 'any (e.g. B738)')}
            ${fld('route', 'Routings: Filed Route', c.route, 'any (e.g. TXO.UKW3, JEN)')}
            ${fld('ctrs', 'Filed Centers or Sectors', c.ctrs, 'any center (e.g. ZDC,ZNY)')}
            <div class="row"><button class="pt-btn" id="c_xc">Additional Selection Criteria...</button>
                <span class="hint">Several values in one field mean any of them; values in different fields must all match.</span></div></div>`;
        pane.querySelectorAll('input').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') { readCrit(); runSearch(); } }));
        pane.querySelectorAll('input').forEach(i => i.addEventListener('change', () => { readCrit(); $('sdesc').textContent = searchText(); }));
        pane.querySelector('#c_xc').onclick = () => { readCrit(); rulesDialog('xc'); };
    }
    function readCrit() {
        const v = id => { const e = $('c_' + id); return e ? e.value.trim().toUpperCase().replace(/[\s;]+/g, ',').replace(/,+/g, ',').replace(/^,|,$/g, '') : null; };
        for (const k of ['carrier', 'dep', 'arr', 'aid', 'type', 'dctr', 'actr', 'ctrs']) { const x = v(k); if (x != null) S.crit[k] = x; }
        // A filed route segment keeps its dots and spaces ("TXO.UKW3"); commas separate segments.
        if ($('c_route')) S.crit.route = $('c_route').value.toUpperCase().split(',').map(x => x.trim().replace(/\s+/g, ' ')).filter(Boolean).join(',');
        if ($('c_from')) { S.crit.from = $('c_from').value; S.crit.to = $('c_to').value; }
        if ($('c_min')) S.crit.min = Math.max(1, +$('c_min').value || 1);
        const win4 = (a, b) => {
            const t = s => /^\d{4}$/.test(s) && +s.slice(0, 2) < 24 && +s.slice(2) < 60;
            const x = ($(a).value || '').trim(), y = ($(b).value || '').trim();
            if (!x && !y) return '';
            return `${t(x) ? x : '0000'}-${t(y) ? y : '2359'}`;
        };
        if ($('c_o1')) { S.crit.offt = win4('c_o1', 'c_o2'); S.crit.ont = win4('c_n1', 'c_n2'); }
        readAir();
    }

    // Available / Selected lists with arrows (Figures 54, 93).
    function dualList(host, avail, selected, opts) {
        let selA = null, selS = null;
        host.innerHTML = `<div class="pt-grp"><div class="col"><b>Available</b><div class="pt-list" data-l="a"></div></div>
            <div class="mid"><button data-b="add" title="Move to selected list">&gt;</button>${opts.all ? '<button data-b="addAll">&gt;&gt;</button>' : ''}
            <button data-b="rem">&lt;</button>${opts.all ? '<button data-b="remAll">&lt;&lt;</button>' : ''}</div>
            <div class="col"><b>Selected</b><div class="pt-list" data-l="s"></div></div>
            <div class="ud"><button data-b="up">&#9650;</button><button data-b="dn">&#9660;</button></div></div>`;
        const la = host.querySelector('[data-l=a]'), ls = host.querySelector('[data-l=s]');
        const draw = () => {
            la.innerHTML = avail().map(r => r.h != null ? `<div class="h ${r.dis ? 'dis' : ''}">${esc(r.h)}</div>`
                : `<div class="${opts.tree ? 'i' : ''} ${r.dis ? 'dis' : ''} ${r.k === selA ? 'sel' : ''}" data-k="${r.k}">${esc(r.t)}</div>`).join('');
            ls.innerHTML = selected.map(k => `<div class="${k === selS ? 'sel' : ''}" data-k="${k}">${esc(opts.name(k))}</div>`).join('');
            if (opts.focus) opts.focus(selS || selA);
        };
        const min = opts.min ?? 1;
        const add = k => { if (!k || selected.includes(k)) return; if (opts.max && selected.length >= opts.max) { status(`At most ${opts.max} groupings.`); return; } selected.push(k); opts.change(); };
        const rem = k => { const i = selected.indexOf(k); if (i >= 0 && selected.length > min) { selected.splice(i, 1); opts.change(); } };
        // A click only moves the highlight: rebuilding the list under the pointer would swallow
        // the double-click that moves an item.
        const mark = (list, k) => { list.querySelectorAll('[data-k]').forEach(x => x.classList.toggle('sel', x.dataset.k === k)); if (opts.focus) opts.focus(k); };
        la.addEventListener('click', e => { const d = e.target.closest('[data-k]'); if (d && !d.classList.contains('dis')) { selA = d.dataset.k; mark(la, selA); } });
        ls.addEventListener('click', e => { const d = e.target.closest('[data-k]'); if (d) { selS = d.dataset.k; mark(ls, selS); } });
        la.addEventListener('dblclick', e => { const d = e.target.closest('[data-k]'); if (d && !d.classList.contains('dis')) { add(d.dataset.k); draw(); } });
        ls.addEventListener('dblclick', e => { const d = e.target.closest('[data-k]'); if (d) { rem(d.dataset.k); draw(); } });
        host.querySelectorAll('[data-b]').forEach(b => b.addEventListener('click', () => {
            const a = b.dataset.b;
            if (a === 'add') add(selA);
            else if (a === 'rem') rem(selS);
            else if (a === 'addAll') for (const r of avail()) if (r.k && !r.dis) add(r.k);
            else if (a === 'remAll') { selected.splice(min); opts.change(); }
            else if (selS) {
                const i = selected.indexOf(selS), j = a === 'up' ? i - 1 : i + 1;
                if (i >= 0 && j >= 0 && j < selected.length) { [selected[i], selected[j]] = [selected[j], selected[i]]; opts.change(); }
            }
            draw();
        }));
        draw();
    }
    function drawGroupings(pane) {
        pane.innerHTML = `<fieldset style="border:1px solid #808080;height:calc(100% - 40px);margin:0"><legend><b>Top Level Flight Groupings:</b></legend><div id="grpHost" style="height:100%"></div></fieldset>
            <div style="margin-top:6px;text-align:right"><button class="pt-btn" id="grpSub">Subgroupings</button></div>`;
        dualList($('grpHost'), () => GROUPS.flatMap(g => [{ h: g.h }, ...g.items.filter(i => !S.by.includes(i.k))]), S.by,
            { tree: true, max: 3, name: k => GNAME[k], change: () => { $('sdesc').textContent = searchText(); } });
        $('grpSub').onclick = () => subgroupDialog(S.sub, list => { S.sub = list; drawTab(); });
    }

    // Sub-grouping tree (Figures 57, 98), shared by the Subgroupings and Data Mining windows.
    const subAvail = taken => PM.SUB.flatMap(g => [{ h: g.h, dis: g.off }, ...(g.items || []).filter(i => !taken.includes(i.k)).map(i => ({ k: i.k, t: i.t }))]);
    function subgroupDialog(current, done) {
        const b = win('subgroups', 'Subgroupings...', { rect: [0.2, 0.15, 0.55, 0.62], dialog: true });
        const sel = current.map(s => s.k), par = Object.fromEntries(current.map(s => [s.k, s.p]));
        b.innerHTML = `<div class="pt-dlg"><div id="sgHost" style="flex:1;min-height:0"></div>
            <div style="display:flex;gap:8px;height:110px"><fieldset class="pt-fs" style="flex:1"><legend><b>Description:</b></legend><div id="sgDesc" class="pt-desc"></div></fieldset>
            <fieldset class="pt-fs" style="flex:1"><legend><b>Parameters:</b></legend><div id="sgPar"></div></fieldset></div>
            <div class="btns"><button class="pt-btn def" data-b="ok">Ok</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
        const focus = k => {
            const l = k && PM.SUBLEAF[k];
            b.querySelector('#sgDesc').textContent = l ? `This algorithm clusters the flights into different groups based on the flights' ${l.name} data.` : '';
            b.querySelector('#sgPar').innerHTML = l && l.p ? `<table class="pt-param"><tr><td>Bin Size (min)</td><td><input id="sgP" value="${esc(par[k] || l.p)}"></td></tr></table>` : '';
            const i = b.querySelector('#sgP');
            if (i) i.onchange = () => { par[k] = Math.max(1, +i.value || l.p); };
        };
        dualList(b.querySelector('#sgHost'), () => subAvail(sel), sel, { tree: true, min: 0, max: 3, name: k => PM.SUBLEAF[k].name, change: () => {}, focus });
        b.querySelector('[data-b=ok]').onclick = () => { closeWin('subgroups'); done(sel.map(k => ({ k, p: par[k] || PM.SUBLEAF[k].p }))); };
        b.querySelector('[data-b=cancel]').onclick = () => closeWin('subgroups');
    }

    // ---- Additional Selection Criteria (Figure 53) and Data Quality Details (Figures 59, 60) ----
    // One dialog for both: rows of Expression, Operator, Value(s) (and And for Between); the
    // criteria rows also have the And/Or joiner on the left.
    function rulesDialog(kind, preset) {
        const isXc = kind === 'xc';
        const id = isXc ? 'xcDlg' : 'dqDlg';
        const title = isXc ? 'Additional Selection Criteria...' : `${S.dq === 'Custom' ? 'Custom' : S.dq} Data Quality Details...`;
        const b = win(id, title, { rect: [0.18, 0.1, 0.56, 0.7], dialog: true });
        const rows = (preset || (isXc ? S.xc : dqRulesOf(S.dq))).map(r => ({ ...r }));
        while (rows.length < 10) rows.push({ e: '', o: '', v: '' });
        const exOpts = cur => `<option value=""></option>` + PM.EXPR.map(e => `<option value="${e.k}"${e.k === cur ? ' selected' : ''}>${esc(e.t)}</option>`).join('');
        const opOpts = (e, cur) => `<option value=""></option>` + PM.opsFor(e).map(o => `<option value="${o}"${o === cur ? ' selected' : ''}>${esc(PM.OPNAME[o] || o)}</option>`).join('');
        const draw = () => {
            b.innerHTML = `<div class="pt-dlg"><table class="pt-rules"><tr>${isXc ? '<th></th>' : ''}<th>Expression:</th><th>Operator:</th><th>Value(s):</th><th></th></tr>
                ${rows.map((r, i) => `<tr data-i="${i}">${isXc ? `<td>${i ? `<select data-f="j"><option value="and"${r.j !== 'or' ? ' selected' : ''}>And</option><option value="or"${r.j === 'or' ? ' selected' : ''}>Or</option></select>` : ''}</td>` : ''}
                    <td><select data-f="e">${exOpts(r.e)}</select></td><td><select data-f="o">${opOpts(r.e, r.o)}</select></td>
                    <td><input data-f="v" value="${esc(r.v || '')}"></td><td>${r.o === 'between' ? `And <input data-f="v2" value="${esc(r.v2 || '')}" style="width:60px">` : ''}</td></tr>`).join('')}</table>
                <div class="hint">Times of day are hhmm (Z); Yes/No metrics take Yes or No; Null tests for a missing value.</div>
                <div class="btns"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="cancel">Cancel</button><button class="pt-btn" data-b="reset">Reset</button></div></div>`;
            b.querySelectorAll('tr[data-i] [data-f]').forEach(el => el.addEventListener('change', () => {
                const r = rows[+el.closest('tr').dataset.i];
                r[el.dataset.f] = el.value;
                if (el.dataset.f === 'e' && !PM.opsFor(r.e).includes(r.o)) r.o = '';
                if (el.dataset.f === 'e' || el.dataset.f === 'o') draw();
            }));
            b.querySelector('[data-b=ok]').onclick = () => {
                const list = rows.filter(r => r.e && r.o && (r.v || '').trim()).map(r => ({ j: r.j || 'and', e: r.e, o: r.o, v: r.v.trim(), v2: (r.v2 || '').trim() || undefined }));
                if (isXc) S.xc = list;
                else {
                    const rules = list.map(r => ({ e: r.e, o: r.o, v: r.v, v2: r.v2 }));
                    const same = (a, b) => JSON.stringify(a.map(r => [r.e, r.o, r.v, r.v2 || ''])) === JSON.stringify(b.map(r => [r.e, r.o, r.v, r.v2 || '']));
                    if (!same(rules, dqRulesOf(S.dq))) { S.dqRules = rules; S.dq = 'Custom'; }
                }
                closeWin(id); drawTab();
            };
            b.querySelector('[data-b=cancel]').onclick = () => closeWin(id);
            b.querySelector('[data-b=reset]').onclick = () => { rows.forEach(r => { r.e = ''; r.o = ''; r.v = ''; r.v2 = ''; r.j = 'and'; }); draw(); };
        };
        draw();
    }

    // Data Quality tab (Figure 58).
    function drawDataQuality(pane) {
        const saved = dqSaved();
        const names = [...Object.keys(PM.DQ), ...Object.keys(saved), ...(S.dq === 'Custom' ? ['Custom'] : [])];
        const desc = name => PM.DQ[name] ? PM.DQ[name].d : name === 'Custom' ? 'Custom requirements:\n' + dqRulesOf('Custom').map(ruleText).join('\n')
            : (saved[name] && saved[name].d) || '';
        pane.innerHTML = `<div class="pt-dq"><p>Flights not meeting the data quality requirements will be returned in your search results but will be
            deleted/grayed. None of these flights will be used when calculating a flight's performance metric statistics.</p>
            <label>Data Quality Setting:<select id="dqSel">${names.map(n => `<option${n === S.dq ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
            <label>Description:<div class="box" id="dqDesc"></div></label>
            <div class="btns"><button class="pt-btn" id="dqSave" ${S.dq === 'Custom' ? '' : 'disabled'}>Save...</button><button class="pt-btn" id="dqDet">Details...</button></div></div>`;
        const show = () => {
            const rules = dqRulesOf(S.dq);
            $('dqDesc').textContent = desc(S.dq) + (rules.length && S.dq !== 'Custom' ? '\n\nRequires:\n' + rules.map(ruleText).join('\n') : '');
        };
        $('dqSel').onchange = () => { S.dq = $('dqSel').value; drawTab(); };
        $('dqDet').onclick = () => rulesDialog('dq');
        $('dqSave').onclick = saveDqDialog;
        show();
    }
    function saveDqDialog() {
        const b = win('dqSave', 'Save Data Quality...', { rect: [0.35, 0.25, 0.26, 0.34], dialog: true });
        b.innerHTML = `<div class="pt-dlg"><label>Name:<input id="dqN" style="width:100%"></label>
            <label style="flex:1;display:flex;flex-direction:column">Description:<textarea id="dqD" style="flex:1"></textarea></label>
            <div class="btns"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
        b.querySelector('[data-b=ok]').onclick = () => {
            const n = b.querySelector('#dqN').value.trim();
            if (!n || PM.DQ[n] || n === 'Custom') { status('Enter a new name.'); return; }
            const all = dqSaved();
            all[n] = { d: b.querySelector('#dqD').value, r: S.dqRules || [] };
            store.set('dq', all);
            S.dq = n; closeWin('dqSave'); drawTab();
        };
        b.querySelector('[data-b=cancel]').onclick = () => closeWin('dqSave');
    }

    // ---- Search templates (guide pp 76-78): .sct files; one named Default fills Reset ----
    const tplOf = () => ({ poet: 'sct', v: 1, mode: S.mode, air: S.air ? { ...S.air } : null, crit: { ...S.crit }, by: S.by.slice(), xc: S.xc.slice(), sub: S.sub.slice(), dq: S.dq, dqRules: S.dqRules });
    function applyTemplate(t) {
        S.crit = Object.assign(blankCrit(), t.crit || {});
        S.mode = t.mode === 'airspace' ? 'airspace' : 'flight';
        if (t.air && typeof t.air === 'object') S.air = Object.assign(blankAir(), t.air);
        if (Array.isArray(t.by)) S.by = t.by.filter(k => GNAME[k]).slice(0, 3);
        if (!S.by.length) S.by = ['arr'];
        S.xc = Array.isArray(t.xc) ? t.xc : [];
        S.sub = Array.isArray(t.sub) ? t.sub.filter(s => s && PM.SUBLEAF[s.k]) : [];
        if (t.dq) { S.dq = t.dq; S.dqRules = t.dqRules || null; }
    }
    function download(name, data, type) {
        const blob = data instanceof Blob ? data : new Blob([data], { type: type || 'application/octet-stream' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    function pickFile(accept, cb) {
        const i = document.createElement('input');
        i.type = 'file'; i.accept = accept;
        i.onchange = async () => { const f = i.files[0]; if (!f) return; try { cb(JSON.parse(await f.text()), f.name); } catch { alertBox('POET', 'That file is not a POET file.'); } };
        i.click();
    }
    // A Windows-style "Save As" name prompt; the browser then saves the file to its downloads.
    function namePrompt(title, label, def, done) {
        const b = win('namePrompt', title, { rect: [0.32, 0.3, 0.34, 0.2], dialog: true });
        b.innerHTML = `<div class="pt-dlg"><label>${esc(label)}<input id="npN" value="${esc(def)}" style="width:100%"></label>
            <div class="btns"><button class="pt-btn def" data-b="ok">Save</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
        const n = b.querySelector('#npN');
        n.focus(); n.select();
        const ok = () => { const v = n.value.trim(); if (!v) return; closeWin('namePrompt'); done(v); };
        b.querySelector('[data-b=ok]').onclick = ok;
        n.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
        b.querySelector('[data-b=cancel]').onclick = () => closeWin('namePrompt');
    }
    function saveTemplate() {
        namePrompt('Save Search Template', 'File name:', 'Search Template', name => {
            name = name.replace(/\.sct$/i, '');
            const t = tplOf();
            if (name.toLowerCase() === 'default') store.set('defaultTemplate', t);
            download(name + '.sct', JSON.stringify(t, null, 1), 'application/json');
            status(`Template ${name}.sct saved${name.toLowerCase() === 'default' ? '; Reset now fills it in' : ''}.`);
        });
    }
    function openTemplate() {
        pickFile('.sct,.json', t => {
            if (t.poet !== 'sct' && t.poet !== 'sch') throw new Error();
            applyTemplate(t); S.tab = 'crit'; showPage('flight');
        });
    }

    // ---- Summary Reports (Figures 20, 21) ----
    const REPORTS = [
        { k: 'apo', t: 'Airline Performance Overview', off: true },
        { k: 'airline', t: 'Analysis of Airline', d: 'Groups one airline\'s flights by arrival airport and compares planned and actual departure, arrival and air times.',
            p: [['Airline', 'carrier']], by: ['arr'], m: ['off', 'on', 'air'] },
        { k: 'on', t: 'Analysis of Arrival Time (ON)', d: 'Compares planned and actual arrival times at the arrival airports, grouped by departure airport.',
            p: [['Arrival Airport', 'arr']], by: ['dep'], m: ['on'] },
        { k: 'cs', t: 'Analysis of Call Sign', d: 'Shows all information associated with a call sign over the dates chosen, one group per day.',
            p: [['Call Sign', 'aid']], by: ['day'], m: ['off', 'on', 'air', 'fix', 'hold', 'nrp', 'edct'] },
        { k: 'fix', t: 'Analysis of Changed ETMS Arrival Fix', d: 'Counts arrivals whose ETMS arrival fix changed while they were tracked, by final arrival fix.',
            p: [['Arrival Airport', 'arr']], by: ['fix'], m: ['fix'] },
        { k: 'hold', t: 'Analysis of Circular Holding', d: 'Counts arrivals seen in circular holding, by arrival airport and hour of arrival.',
            p: [['Arrival Airport', 'arr']], by: ['arr', 'hour'], m: ['hold'] },
        { k: 'apt', t: 'Analysis of an Airport', d: 'Departures from one airport, grouped by arrival airport, with planned versus actual times.',
            p: [['Airport', 'dep']], by: ['arr'], m: ['off', 'on', 'air'] },
        { k: 'nas', t: 'NAS-Wide', h: true },
        { k: 'atd', t: 'Air Traffic Delays', off: true, sub: true },
        { k: 'sdu', t: 'Sector Demand Uncertainty', off: true },
    ];
    function renderSummary(pg) {
        const r = REPORTS.find(x => x.k === S.sumRep);
        pg.innerHTML = `<div class="pt-sb"><div class="btns"><span class="sp"></span><button class="pt-btn def" id="srRun" ${r ? '' : 'disabled'}>Run Search</button>
            <button class="pt-btn" id="srCancel">Cancel</button><button class="pt-btn" id="srReset"><u>R</u>eset</button></div>
            <div class="pt-sumrep"><div class="pt-list" id="srList">${REPORTS.map(x => `<div data-k="${x.k}" class="${x.h ? 'h' : ''} ${x.sub ? 'i' : ''} ${x.off ? 'dis' : ''} ${x.k === S.sumRep ? 'sel' : ''}">${esc(x.t)}</div>`).join('')}</div>
            <div class="right">${r ? `<fieldset><legend>Parameters:</legend><table class="pt-param">${r.p.map(([t, k]) => `<tr><td>${t}</td><td><input id="sp_${k}" value="${esc(S.crit[k])}"></td></tr>`).join('')}
                <tr><td>Start Arrival Date: Actual ON</td><td><input type="date" id="sp_from" value="${esc(S.crit.from || (S.avail && S.avail.last) || '')}"></td></tr>
                <tr><td>End Arrival Date: Actual ON</td><td><input type="date" id="sp_to" value="${esc(S.crit.to || (S.avail && S.avail.last) || '')}"></td></tr></table></fieldset>` : '<div style="flex:1"></div>'}
            <fieldset style="flex:1"><legend>Description:</legend><div style="background:#d4d0c8;padding:4px;min-height:80px">${r ? esc(r.d) : ''}</div></fieldset></div></div></div>`;
        pg.querySelectorAll('#srList [data-k]').forEach(d => d.addEventListener('click', () => {
            const x = REPORTS.find(q => q.k === d.dataset.k);
            if (x.off || x.h) return;
            S.sumRep = x.k; renderSummary(pg);
        }));
        pg.querySelector('#srCancel').onclick = () => showPage('home');
        pg.querySelector('#srReset').onclick = () => { S.sumRep = null; renderSummary(pg); };
        if (r) pg.querySelector('#srRun').onclick = () => {
            S.crit = Object.assign(blankCrit(), { from: $('sp_from').value, to: $('sp_to').value, min: 1 });
            for (const [, k] of r.p) S.crit[k] = $('sp_' + k).value.trim().toUpperCase().replace(/[\s;]+/g, ',');
            S.by = r.by.slice(); S.metrics = r.m.slice(); S.xc = []; S.sub = [];
            runSearch();
        };
    }

    // ---- Airspace-Based Search (guide pp 61-67; Figures 64-70) ----
    // Flown tracks are the ERAM replay recording (FlownTracks, one point a minute with its
    // controlling sector); the server side is PoetAirspace. FCA/FEA history is not recorded.
    const AIRNOTE = '\n\nNOTES:\n1) This algorithm may retrieve a large number of flights and take a long time to run if the time interval is set too large. Here a search reads at most 24 hours of tracks.';
    const ALGS = [
        { k: 'sector', t: 'Flights Flown Through Sector(s)', item: 'Sector', d: 'This search retrieves those flights that flew through the specified sector(s) during the specified time range based on the actual track.  The user can set control statements of "AND" or "OR" for multiple sectors.' + AIRNOTE + '\n\n2) A flight is in a sector while ERAM names it as the controlling sector. Sector changes (FPAs added or subtracted) are not recorded.' },
        { k: 'fix', t: 'Flights Flown Through Fix(es)', item: 'FixName', d: 'This algorithm will find those flights that flew within X miles of the specified fix(es) during the specified time.  The user can set control statements of "AND" or "OR" for multiple fixes.' + AIRNOTE },
        { k: 'area', t: 'General Area Search', d: 'This algorithm searches for flights associated with a user-defined polygon during the specified date and time range.  Only flown tracks are recorded here, so the Route Type is Flown.' + AIRNOTE },
        { k: 'center', t: 'Flights Flown Through Center(s)', item: 'Center', d: 'This algorithm searches for flights that flew through specified center or centers during the specified time range based on the actual track.  The user can set control statements of "AND" or "OR" for multiple centers.' + AIRNOTE + '\n\n2) A flight is in a center while that center controls it.' },
        { h: 'FCA/FEA' },
        { k: 'fca', t: 'General Area Search', sub: true, d: 'This algorithm finds all or any group of filed, flown, scheduled, or amended flights that are associated with any FCA or FEA.  Here: flown flights that entered the FCA or FEA (its outline and altitude band) during the specified time.  FCA/FEA definitions are kept from TFMS from the day this replica began recording them.' + AIRNOTE },
        { k: 'fcalist', t: 'Flight List Generator', sub: true, d: 'This algorithm creates a flight list of all flights that actually go through a specified FCA or FEA, as it was defined at the specified date and time.  Here the flights are those whose flown track entered the area while it was in effect (at most 12 hours either side of the timestamp).' },
    ];
    const lastDay = () => (S.avail && S.avail.last) || new Date().toISOString().slice(0, 10);
    const blankAir = () => ({ alg: 'sector', sector: '', fix: '', center: '', andor: 'OR', nm: '5', sd: lastDay(), st: '0000', ed: lastDay(), et: '2359',
        route: 'Flown', altf: 'OFF', amin: '0', amax: '100000', area: '', tsd: lastDay(), tst: '1200', ts2d: '', ts2t: '', fca: null, fcaName: '', filter: 'OFF' });
    const DATES = [['Start Date', 'sd', 'date'], ['Start Time (hhmm)', 'st'], ['End Date', 'ed', 'date'], ['End Time (hhmm)', 'et']];
    const ALT = [['Altitude Filter', 'altf', 'onoff'], ['Min Altitude', 'amin'], ['Max Altitude', 'amax']];
    function airFields(alg) {
        if (alg === 'sector') return [['Sector', 'sector'], ['And/Or', 'andor', 'andor'], ...DATES];
        if (alg === 'center') return [['Center', 'center'], ['And/Or', 'andor', 'andor'], ...DATES];
        if (alg === 'fix') return [['FixName', 'fix'], ['And/Or', 'andor', 'andor'], ['Threshold (miles)', 'nm'], ...DATES, ...ALT];
        if (alg === 'fca') return [...DATES, ['Route Type', 'route', 'route'], ['FCA/FEA', 'fcaName', 'fca'], ['Filter', 'filter', 'filter']];
        if (alg === 'fcalist') return [['Timestamp Date', 'tsd', 'date'], ['Timestamp Time (hhmm)', 'tst'], ['2nd Timestamp Date (optional)', 'ts2d', 'off'],
            ['2nd Timestamp Time (hhmm) optional', 'ts2t', 'off'], ['FCA/FEA', 'fcaName', 'fca'], ['Filter', 'filter', 'filter']];
        return [...DATES, ['Route Type', 'route', 'route'], ...ALT, ['Area Coordinates', 'area', 'map']];
    }
    function paramRows(fields, a, prefix) {
        return fields.map(([lab, k, kind]) => {
            const v = esc(a[k] ?? '');
            let inp = `<input id="${prefix}${k}" value="${v}">`;
            if (kind === 'date') inp = `<input type="date" id="${prefix}${k}" value="${v}">`;
            else if (kind === 'andor') inp = `<select id="${prefix}${k}">${['OR', 'AND'].map(o => `<option${o === a[k] ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
            else if (kind === 'onoff') inp = `<select id="${prefix}${k}">${['OFF', 'ON'].map(o => `<option${o === a[k] ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
            else if (kind === 'route') inp = `<select id="${prefix}${k}"><option>Flown</option><option disabled>Scheduled</option><option disabled>Amended-Latest</option><option disabled>All</option></select>`;
            else if (kind === 'chart') inp = `<select id="${prefix}${k}">${['Bar', 'Line'].map(o => `<option${o === a[k] ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
            else if (kind === 'fca') inp = `<span class="pt-mapf"><input id="${prefix}${k}" value="${v}" readonly><button class="pt-btn" id="${prefix}${k}Pick">...</button></span>`;
            else if (kind === 'filter') inp = `<select id="${prefix}${k}" disabled><option>OFF</option></select>`;
            else if (kind === 'off') inp = `<input id="${prefix}${k}" disabled>`;
            else if (kind === 'map') inp = `<span class="pt-mapf"><input id="${prefix}${k}" value="${v}" placeholder="lat,lon lat,lon ..."><button class="pt-btn" id="${prefix}${k}Map">map</button></span>`;
            return `<tr><td>${esc(lab)}</td><td>${inp}</td></tr>`;
        }).join('');
    }
    function algTree(list, cur, id) {
        return `<div class="pt-list pt-tree" id="${id}">${list.map(x => x.h ? `<div class="h">${esc(x.h)}</div>`
            : `<div data-k="${x.k}" class="${x.sub ? 'i' : ''} ${x.off ? 'dis' : ''} ${x.k === cur ? 'sel' : ''}">${esc(x.t)}</div>`).join('')}</div>`;
    }
    function drawAirCrit(pane) {
        S.air = S.air || blankAir();
        const a = S.air, al = ALGS.find(x => x.k === a.alg);
        pane.innerHTML = `<div class="pt-air">${algTree(ALGS, a.alg, 'alList')}<div class="right">
            <fieldset class="pt-fs"><legend>Description:</legend><div class="pt-desc pt-pre">${esc(al.d)}</div></fieldset>
            <fieldset class="pt-fs grow"><legend>Parameters:</legend><table class="pt-param pt-grid">${paramRows(airFields(a.alg), a, 'ap_')}</table></fieldset></div></div>`;
        pane.querySelectorAll('#alList [data-k]').forEach(d => d.addEventListener('click', () => {
            const x = ALGS.find(q => q.k === d.dataset.k);
            if (x.off) return;
            readAir(); a.alg = x.k; drawAirCrit(pane); $('sdesc').textContent = airText();
        }));
        pane.querySelectorAll('input,select').forEach(i => {
            i.addEventListener('change', () => { readAir(); $('sdesc').textContent = airText(); });
            i.addEventListener('keydown', e => { if (e.key === 'Enter') { readAir(); runSearch(); } });
        });
        const mb = pane.querySelector('#ap_areaMap');
        if (mb) mb.onclick = () => { readAir(); areaMap(); };
        // Figure 70: the Find FCAs/FEAs window picks the area.
        const fb = pane.querySelector('#ap_fcaNamePick');
        if (fb) fb.onclick = () => { readAir(); fcaViewer(r => { S.air.fca = { id: r.id, name: r.name || r.id, start: r.start, end: r.end }; S.air.fcaName = S.air.fca.name; drawTab(); }); };
    }
    function readAir() {
        if (!S.air) return;
        for (const [, k, kind] of airFields(S.air.alg)) {
            const e = $('ap_' + k);
            if (e && kind !== 'fca' && kind !== 'off' && kind !== 'filter') S.air[k] = ['sector', 'fix', 'center'].includes(k) ? e.value.trim().toUpperCase() : e.value.trim();
        }
    }
    const parsePoly = t => { const n = (String(t || '').match(/-?\d+(\.\d+)?/g) || []).map(Number), out = []; for (let i = 0; i + 1 < n.length; i += 2) out.push([n[i], n[i + 1]]); return out; };
    const polyText = pts => pts.map(([la, lo]) => `${la.toFixed(2)},${lo.toFixed(2)}`).join(' ');
    // From the parameters to the server's spec (PoetAirspace.Parse); the end time is the whole minute.
    function zIso(d, hm) { return d && /^\d{4}$/.test(hm) && +hm.slice(0, 2) < 24 && +hm.slice(2) < 60 ? `${d}T${hm.slice(0, 2)}:${hm.slice(2)}:00Z` : null; }
    function window24(a) {
        const from = zIso(a.sd, a.st), to0 = zIso(a.ed, a.et);
        if (!from || !to0) return { error: 'Enter the start and end dates, and the times as hhmm.' };
        const to = new Date(Date.parse(to0) + 60000).toISOString().replace('.000', '');
        const h = (Date.parse(to) - Date.parse(from)) / 3600000;
        if (h <= 0) return { error: 'The end date and time must be after the start.' };
        if (h > 24) return { error: 'This POET reads at most 24 hours of tracks at a time. Narrow the dates or times.' };
        return { from, to };
    }
    function airSpec(a = S.air) {
        if (a.alg === 'fcalist') {
            if (!a.fca) return { error: 'Click ... beside FCA/FEA to choose the area.' };
            const at = zIso(a.tsd, a.tst);
            if (!at) return { error: 'Enter the timestamp date, and the time as hhmm.' };
            const t = Date.parse(at), h12 = 12 * 3600000;
            const from = Math.max(a.fca.start ? Date.parse(a.fca.start) : t - h12, t - h12), to = Math.min(a.fca.end ? Date.parse(a.fca.end) : t + h12, t + h12);
            if (to <= from) return { error: 'The FCA/FEA was not in effect near that timestamp.' };
            const iso = v => new Date(v).toISOString().replace('.000', '');
            return { spec: { alg: 'fcalist', fca: a.fca.id, at, from: iso(from), to: iso(to) } };
        }
        const w = window24(a);
        if (w.error) return w;
        const sp = { alg: a.alg, from: w.from, to: w.to };
        const al = ALGS.find(x => x.k === a.alg);
        if (a.alg === 'fca') {
            if (!a.fca) return { error: 'Click ... beside FCA/FEA to choose the area.' };
            sp.fca = a.fca.id; sp.at = w.from;
            return { spec: sp };
        }
        if (a.alg === 'area') {
            sp.poly = parsePoly(a.area);
            if (sp.poly.length < 3) return { error: 'Enter at least three Area Coordinates, or click map to draw the area.' };
        } else {
            sp.items = a[a.alg];
            if (!sp.items) return { error: `Enter the ${al.item}.` };
            sp.or = a.andor !== 'AND';
        }
        if (a.alg === 'fix') sp.nm = +a.nm > 0 ? +a.nm : 5;
        if ((a.alg === 'fix' || a.alg === 'area') && a.altf === 'ON') { sp.altf = true; sp.amin = Math.round(+a.amin || 0); sp.amax = Math.round(+a.amax || 100000); }
        return { spec: sp };
    }
    // The Search box text (Figure 64).
    function airText(a = S.air || blankAir()) {
        const al = ALGS.find(x => x.k === a.alg);
        const p = airFields(a.alg).map(([lab, k, kind]) => `${lab}=${kind === 'date' ? mdy(a[k]) : a[k] || ''}`);
        return `Default; ${al.t}: ${p.join(', ')}; DataQuality: ${S.dq}`;
    }
    // Figures 68-69: click the vertices, double-click to finish, then Yes to keep the polygon.
    function areaMap() {
        const body = win('areaMap', 'Area Coordinates', { rect: [0.12, 0.08, 0.7, 0.8] });
        const m = window.PoetMap.create(body, {
            popup, dialog: (id, title, rect) => win(id, title, { rect, dialog: true }), close: closeWin, pick() { },
            polygon(pts) {
                const b = win('polyOk', 'Customized Area Polygon Coordinates', { rect: [0.32, 0.3, 0.36, 0.24], dialog: true });
                b.innerHTML = `<div class="pt-dlg"><div>Use these coordinates for the search?</div><div class="box pt-pre" style="flex:1;overflow:auto">${esc(pts.map(([la, lo]) => `${la.toFixed(4)}, ${lo.toFixed(4)}`).join('\n'))}</div>
                    <div class="btns" style="justify-content:center"><button class="pt-btn def" data-b="y">Yes</button><button class="pt-btn" data-b="n">No</button></div></div>`;
                b.querySelector('[data-b=y]').onclick = () => {
                    S.air.area = polyText(pts); closeWin('polyOk'); closeWin('areaMap');
                    if (S.page === 'airspace' && S.tab === 'crit') drawTab();
                };
                b.querySelector('[data-b=n]').onclick = () => { closeWin('polyOk'); m.clearPolygon(); };
            },
        });
        const cur = parsePoly(S.air.area);
        if (cur.length >= 3) m.setPolygon(cur);
    }

    // ---- Advanced Charts (guide pp 30-39; Figures 28-37) ----
    const ADV = [
        { k: 'sector', t: 'Sector Volume', d: 'This algorithm determines the total number of flights in a sector(s) during each time bin for the specified time period, plotting the results as a line chart.\n\nHere a flight is in a sector while ERAM names it as the controlling sector, from the replay recording; at most 24 hours.',
            p: [['Sector', 'sector'], ['Time Bin (min)', 'bin'], ...DATES] },
        { k: 'sched', t: 'Airport Arrivals & Departures (Scheduled)', off: true, d: 'Scheduled (OAG) times are not recorded here.', p: [] },
        { k: 'filed', t: 'Airport Arrivals & Departures (Filed)', d: 'This algorithm creates a bar or line chart showing the number of departures and arrivals at an airport by filed (planned) OFF and ON time during each time bin for the specified date and time period.',
            p: [['Airport', 'apt'], ['Time Bin (min)', 'bin'], ...DATES, ['Chart Type', 'type', 'chart']] },
        { k: 'act', t: 'Airport Arrivals & Departures (Actual)', d: 'This algorithm creates a bar or line chart showing the number of departures and arrivals at an airport that actually occurred during each time bin for the specified date and time period.',
            p: [['Airport', 'apt'], ['Time Bin (min)', 'bin'], ...DATES, ['Chart Type', 'type', 'chart']] },
        { k: 'hold', t: 'Top 10 Arrival Airports with Circular Holding Chart', d: 'This algorithm creates a bar chart showing the top 10 arrival airports with the most circularly held flights that arrived during your specified date and time period.',
            p: [['StartDate', 'sd', 'date'], ['StartTime', 'st'], ['EndDate', 'ed', 'date'], ['EndTime', 'et']] },
        { k: 'fixchg', t: 'Top 10 Airports with Arrival Fix Changes Chart', d: 'This algorithm creates a bar chart showing the top 10 airports with the most arrival fix changes (planned vs. actual) for flights that arrived during your specified date and time period.',
            p: [['StartDate', 'sd', 'date'], ['StartTime', 'st'], ['EndDate', 'ed', 'date'], ['EndTime', 'et']] },
        { k: 'center', t: 'Center Volume', d: 'This algorithm determines the total number of flights in a center or multiple centers during each time bin for the specified time period, and then plots the results as a line chart.\n\nHere a flight is in a center while that center controls it, from the replay recording; at most 24 hours.',
            p: [['Center', 'center'], ['Time Bin (min)', 'bin'], ...DATES] },
    ];
    const blankAdv = () => ({ k: 'sector', sector: '', center: '', apt: '', bin: '15', sd: lastDay(), st: '0000', ed: lastDay(), et: '2359', type: 'Bar' });
    function renderAdvCharts(pg) {
        S.adv = S.adv || blankAdv();
        const a = S.adv, c = ADV.find(x => x.k === a.k);
        pg.innerHTML = `<div class="pt-sb"><div class="pt-air adv">${algTree(ADV, a.k, 'acList')}<div class="right">
            <fieldset class="pt-fs"><legend>Description:</legend><div class="pt-desc pt-pre">${esc(c.d)}</div></fieldset>
            <fieldset class="pt-fs grow"><legend>Parameters:</legend><table class="pt-param pt-grid">${paramRows(c.p, a, 'ac_')}</table></fieldset></div></div>
            <div class="btns"><span class="sp"></span><button class="pt-btn def" id="acRun">Run Search</button><button class="pt-btn" id="acCancel">Cancel</button><button class="pt-btn" id="acReset"><u>R</u>eset</button></div></div>`;
        const read = () => { for (const [, k] of c.p) { const e = $('ac_' + k); if (e) a[k] = ['sector', 'center', 'apt'].includes(k) ? e.value.trim().toUpperCase() : e.value.trim(); } };
        pg.querySelectorAll('#acList [data-k]').forEach(d => d.addEventListener('click', () => {
            const x = ADV.find(q => q.k === d.dataset.k);
            if (x.off) return;
            read(); a.k = x.k; renderAdvCharts(pg);
        }));
        pg.querySelectorAll('input,select').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') { read(); runAdvChart(); } }));
        pg.querySelector('#acRun').onclick = () => { read(); runAdvChart(); };
        pg.querySelector('#acCancel').onclick = () => showPage('home');
        pg.querySelector('#acReset').onclick = () => { S.adv = blankAdv(); renderAdvCharts(pg); };
    }
    async function runAdvChart() {
        const a = S.adv, c = ADV.find(x => x.k === a.k);
        const from = zIso(a.sd, a.st), t0 = zIso(a.ed, a.et);
        if (!from || !t0) return alertBox('POET', 'Enter the start and end dates, and the times as hhmm.');
        const to = new Date(Date.parse(t0) + 60000).toISOString().replace('.000', '');
        if (Date.parse(to) <= Date.parse(from)) return alertBox('POET', 'The end date and time must be after the start.');
        // Only the track charts are held to 24 hours: each hour is a whole NAS hour of tracks.
        if (/^(sector|center)$/.test(a.k) && Date.parse(to) - Date.parse(from) > 24 * 3600000) return alertBox('POET', 'This POET reads at most 24 hours of tracks at a time. Narrow the dates or times.');
        const item = a.k === 'sector' ? a.sector : a.k === 'center' ? a.center : a.apt;
        if (c.p.some(([, k]) => k === 'sector' || k === 'center' || k === 'apt') && !item) return alertBox('POET', `Enter the ${c.p[0][0]}.`);
        const bin = Math.max(1, Math.min(1440, +a.bin || 15));
        const p = new URLSearchParams({ c: a.k, from, to, bin, items: item || '' });
        executing(`${c.t}: ` + c.p.map(([lab, k]) => `${lab}=${k === 'sd' || k === 'ed' ? mdy(a[k]) : a[k]}`).join(', '));
        status('Searching...', true);
        searchAbort = new AbortController();
        let data;
        try {
            data = await getPostops('/api/tfm/postops/advchart?' + p, searchAbort.signal);
        } catch (e) { closeWin('exec'); status(e && e.name === 'AbortError' ? 'Search interrupted.' : 'Search failed.'); if (e && e.name !== 'AbortError') alertBox('POET', e.message); return; }
        finally { searchAbort = null; }
        closeWin('exec');
        const pend = data.pendingHours || 0;
        status(pend ? `Ready. ${pend} hour(s) of tracks are still being indexed from the replay recording; run the chart again in a minute for them.` : 'Ready');
        const empty = data.top ? !data.top.length : !(data.series || []).some(s => s.values.some(v => v > 0));
        if (empty) return alertBox('POET', pend ? `No flights yet: ${pend} hour(s) of tracks are still being indexed. Run the chart again in a minute.` : 'No flights meet your search requirements.', true);
        S.chartN = (S.chartN || 0) + 1;
        const id = 'adv' + S.chartN;
        const body = win(id, `Chart${S.chartN}: ${c.t.replace(/ Chart$/, '')}`, { rect: [0.2 + (S.chartN % 5) * 0.02, 0.15 + (S.chartN % 5) * 0.02, 0.5, 0.5], cls: 'pt-advwin' });
        body.innerHTML = '<canvas class="pt-adv"></canvas>';
        const cv = body.querySelector('canvas');
        const job = { def: c, a: { ...a }, from, to, data };
        new ResizeObserver(() => paintAdv(cv, job)).observe(cv);
        paintAdv(cv, job);
    }
    // Figures 29-37: gray plot area with a dashed grid, blue (then green) series, title above,
    // legend at the right.
    const ADV_COLORS = ['#0000ff', '#00ff00', '#ff0000', '#ff00ff', '#00c0c0', '#c08000', '#8000ff', '#000000', '#808000', '#008080'];
    function paintAdv(cv, job) {
        const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
        if (!W || !H) return;
        cv.width = W * dpr; cv.height = H * dpr;
        const g = cv.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = '#c4c2c4'; g.fillRect(0, 0, W, H);
        g.font = '11px Tahoma, sans-serif'; g.fillStyle = '#000';
        const { def, data, a } = job;
        const dt = t => `${mdy(t)} ${hm(t)}`;
        const period = `${dt(job.from)} to ${dt(new Date(Date.parse(job.to) - 60000).toISOString())}`;
        const legendBox = (x, y, items, line) => {
            const w = Math.max(...items.map(([, t]) => g.measureText(t).width)) + 34, h = items.length * 15 + 6;
            g.fillStyle = '#000'; g.fillRect(x + 3, y + 3, w, h);
            g.fillStyle = '#fff'; g.fillRect(x, y, w, h); g.strokeStyle = '#000'; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, w, h);
            items.forEach(([col, t], i) => {
                g.fillStyle = col;
                if (line) g.fillRect(x + 5, y + 10 + i * 15, 12, 2); else { g.fillRect(x + 5, y + 5 + i * 15, 22, 10); g.strokeRect(x + 5.5, y + 5.5 + i * 15, 22, 10); }
                g.fillStyle = '#000'; g.textAlign = 'left'; g.fillText(t, x + (line ? 22 : 31), y + 14 + i * 15);
            });
            return w;
        };
        if (data.top) {
            // Figures 35 and 36.
            const L = 52, T = 50, B = 52, n = data.top.length, bw = 16, gap = 5, pw = Math.max(n * (bw + gap) + gap, 60), ph = H - T - B;
            const max = Math.max(...data.top.map(x => x.flights)), step = PM.niceStep(max || 1, 8), top = Math.ceil(max / step) * step || 1;
            const y = v => T + ph - v / top * ph;
            g.textAlign = 'left'; g.font = '12px Tahoma, sans-serif'; g.fillStyle = '#000';
            g.fillText(def.k === 'hold' ? 'Top 10 Arrival Airports with Circular Holding' : 'Top 10 Arrival Airports with Arrival Fix Change', 8, 30);
            g.font = '11px Tahoma, sans-serif';
            g.strokeStyle = '#808080'; g.setLineDash([3, 3]);
            for (let v = 0; v <= top + 1e-9; v += step) { g.beginPath(); g.moveTo(L, y(v)); g.lineTo(L + pw, y(v)); g.stroke(); g.fillStyle = '#000'; g.textAlign = 'right'; g.fillText(String(Math.round(v)), L - 4, y(v) + 4); }
            g.setLineDash([]); g.strokeStyle = '#000'; g.strokeRect(L + 0.5, T + 0.5, pw, ph);
            data.top.forEach((x, i) => {
                const x0 = L + gap + i * (bw + gap);
                g.fillStyle = '#0000ff'; g.fillRect(x0, y(x.flights), bw, T + ph - y(x.flights));
                g.strokeRect(x0 + 0.5, y(x.flights) + 0.5, bw, T + ph - y(x.flights));
                g.fillStyle = '#000'; g.textAlign = 'center'; g.fillText(x.airport, x0 + bw / 2, T + ph + 14 + (i % 2) * 12);
            });
            g.textAlign = 'center'; g.fillText('Airport', L + pw / 2, H - 8);
            g.save(); g.translate(14, T + ph / 2); g.rotate(-Math.PI / 2); g.fillText(def.k === 'hold' ? 'Flights Held' : '# of Flights w/ Changed Arrival Fix', 0, 0); g.restore();
            legendBox(L + pw + 16, T - 22, [['#0000ff', `Arrivals from ${period}`]], false);
            return;
        }
        const series = data.series, n = data.labels.length;
        const bar = (def.k === 'act' || def.k === 'filed') && a.type === 'Bar';
        const items = series.map((s, i) => [ADV_COLORS[i % ADV_COLORS.length], s.name]);
        g.font = '11px Tahoma, sans-serif';
        const lw = (def.k === 'sector' && series.length < 2) ? 0 : Math.max(...items.map(([, t]) => g.measureText(t).width)) + 60;
        const L = 64, R = lw + 14, T = 34, B = 40, pw = Math.max(20, W - L - R), ph = Math.max(20, H - T - B);
        const vals = series.flatMap(s => s.values);
        let lo = bar ? 0 : Math.min(...vals), hi = Math.max(...vals);
        if (hi === lo) { hi += 1; lo = Math.max(0, lo - 1); }
        const step = PM.niceStep(hi - lo, 12);
        lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
        const y = v => T + ph - (v - lo) / (hi - lo) * ph;
        const xs = i => bar ? L + (i + 0.5) * pw / n : L + (n > 1 ? i / (n - 1) : 0.5) * pw;
        const title = def.k === 'sector' ? 'Sector Load' : def.k === 'center' ? `Center Load on ${period}` : '';
        g.fillStyle = '#000'; g.textAlign = 'center';
        if (title) g.fillText(title, L + pw / 2, 20);
        g.strokeStyle = '#808080'; g.setLineDash([3, 3]); g.lineWidth = 1;
        for (let v = lo; v <= hi + 1e-9; v += step) {
            g.beginPath(); g.moveTo(L, y(v)); g.lineTo(L + pw, y(v)); g.stroke();
            g.fillStyle = '#000'; g.textAlign = 'right'; g.fillText(bar ? String(Math.round(v)) : v.toFixed(1), L - 4, y(v) + 4);
        }
        const lab = i => {
            const t = data.labels[i];
            if (!bar) return hm(t);
            const e = new Date(Date.parse(t) + data.bin * 60000).toISOString();
            return `${t.slice(11, 19)} to ${e.slice(11, 19)}`;
        };
        // Labels on round times (Figures 29-30, 34): the first of 15, 30, 60 ... minutes, in whole
        // bins, that leaves room for the text.
        const lwid = g.measureText(lab(0)).width + 12, need = Math.max(1, Math.ceil(lwid / (bar ? pw / n : pw / Math.max(1, n - 1))));
        const every = ([15, 30, 60, 120, 180, 240, 360, 720, 1440].map(m => m / data.bin).find(k => Number.isInteger(k) && k >= need)) || need;
        for (let i = 0; i < n; i += every) {
            const x = xs(i);
            g.beginPath(); g.moveTo(x, T); g.lineTo(x, T + ph); g.stroke();
            g.fillStyle = '#000'; g.textAlign = 'center'; g.fillText(lab(i), x, T + ph + 14);
        }
        g.setLineDash([]); g.strokeStyle = '#000'; g.strokeRect(L + 0.5, T + 0.5, pw, ph);
        g.save(); g.beginPath(); g.rect(L, T, pw, ph); g.clip();
        series.forEach((s, si) => {
            const col = ADV_COLORS[si % ADV_COLORS.length];
            if (bar) {
                const bw = pw / n * 0.7 / series.length;
                s.values.forEach((v, i) => {
                    const x0 = L + i * pw / n + pw / n * 0.15 + si * bw;
                    g.fillStyle = col; g.fillRect(x0, y(v), bw, T + ph - y(v));
                    g.strokeStyle = '#000'; g.strokeRect(x0 + 0.5, y(v) + 0.5, bw - 1, T + ph - y(v));
                });
            } else {
                g.strokeStyle = col; g.lineWidth = 2; g.beginPath();
                s.values.forEach((v, i) => { if (i) g.lineTo(xs(i), y(v)); else g.moveTo(xs(i), y(v)); });
                g.stroke();
            }
        });
        g.restore();
        g.fillStyle = '#000'; g.textAlign = 'center'; g.fillText(def.k === 'act' && !bar ? 'Time' : 'Time(Z)', L + pw / 2, H - 8);
        g.save(); g.translate(14, T + ph / 2); g.rotate(-Math.PI / 2);
        g.fillText(def.k === 'center' ? `Max # of Flights in Center (${data.bin} min bins)` : '# of Flights', 0, 0); g.restore();
        if (lw) legendBox(L + pw + 12, T + 8, items, !bar);
    }

    // ---- Data Viewers (Tools menu; guide pp 13-22, Figures 12-19) ----
    // FCA/FEA: the areas FcaHistory kept from TFMS. CDR: the FAA's CDR file (as the Route
    // Management Tool reads it). Dynamic Sector is grayed: sector changes are not recorded.
    const dtLocal = t => t ? `${mdy(t)} ${hm(t)}` : '<null>';
    function findWindow(id, title, tab, fields, cols, find, pick) {
        const b = win(id, title, { rect: [0.12, 0.1, 0.62, 0.6] });
        b.innerHTML = `<div class="pt-find"><div class="top"><div class="pt-tabs"><span class="cur">${esc(tab)}</span></div>
            <div class="opts">${fields}</div><div class="side"><button class="pt-btn" data-b="find">Find Now</button><button class="pt-btn" data-b="reset">Reset</button><button class="pt-btn" data-b="stop" disabled>Stop</button></div></div>
            <div class="res"><table class="pt-rt"><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody></tbody></table></div>
            <div class="foot"><span class="left"></span><span class="sp"></span><button class="pt-btn" data-b="ok" disabled>OK</button><button class="pt-btn" data-b="cancel">Cancel</button></div>
            <div class="pt-findst"><span class="msg"></span><span></span></div></div>`;
        const tb = b.querySelector('tbody'), msg = b.querySelector('.msg'), ok = b.querySelector('[data-b=ok]');
        let rows = [], sel = -1, ctl = null;
        const draw = () => {
            tb.innerHTML = rows.map((r, i) => `<tr data-i="${i}" class="${i === sel ? 'sel' : ''}">${r.cells.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
            ok.disabled = !(pick && sel >= 0);
        };
        // A click only moves the highlight: rebuilding the rows would swallow a double-click.
        tb.addEventListener('click', e => {
            const tr = e.target.closest('tr'); if (!tr) return;
            sel = +tr.dataset.i;
            tb.querySelectorAll('tr').forEach(x => x.classList.toggle('sel', x === tr));
            ok.disabled = !pick;
        });
        tb.addEventListener('dblclick', e => { const tr = e.target.closest('tr'); if (tr && pick) { sel = +tr.dataset.i; ok.click(); } });
        b.querySelector('[data-b=find]').onclick = async () => {
            ctl = new AbortController(); b.querySelector('[data-b=stop]').disabled = false; msg.textContent = 'Searching...';
            try { rows = await find.run(b, ctl.signal); sel = -1; msg.textContent = `${rows.length} record(s) found` + (find.note ? find.note() : ''); }
            catch (e) { msg.textContent = e.name === 'AbortError' ? 'Stopped' : e.message || 'Search failed'; }
            finally { b.querySelector('[data-b=stop]').disabled = true; ctl = null; }
            draw();
        };
        b.querySelector('[data-b=stop]').onclick = () => ctl && ctl.abort();
        b.querySelector('[data-b=reset]').onclick = () => { find.reset(b); rows = []; sel = -1; msg.textContent = ''; draw(); };
        b.querySelector('[data-b=cancel]').onclick = () => closeWin(id);
        ok.onclick = () => { if (pick && sel >= 0) { pick(rows[sel].rec); closeWin(id); } };
        b.querySelectorAll('.opts input').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') b.querySelector('[data-b=find]').click(); }));
        return b;
    }
    const FCA_COLS = ['Name', 'Domain', 'Last Update', 'Reason', 'Type', 'Color ID', 'Start Time', 'End Time', 'Format', 'Circle Center', 'Circle Radius',
        'Circle Ceiling', 'Circle Floor', 'Circle Points', 'Polygon Direction', 'Polygon Speed', 'NAS Value'];
    // Figure 14-15. Domain, Color ID, circle and movement columns are not in the TFMS feed and stay blank.
    function fcaViewer(pick) {
        const d = lastDay();
        const dtf = (p, dv, tv) => `<input type="date" id="${p}d" value="${dv}"> <input id="${p}t" value="${tv}" size="4" maxlength="4">`;
        let first = null;
        const b = findWindow('fcaView', 'POET Find: FCA/FEA(s)', 'Name & Time',
            `<label>Name: <input id="fvName" style="width:260px"></label><div>Date/Time (Z): ${dtf('fvF', d, '0000')} To ${dtf('fvT', d, '2359')}</div>`,
            FCA_COLS, {
                async run(b, signal) {
                    const from = zIso(b.querySelector('#fvFd').value, b.querySelector('#fvFt').value), to = zIso(b.querySelector('#fvTd').value, b.querySelector('#fvTt').value);
                    if (!from || !to) throw new Error('Enter the dates, and the times as hhmm.');
                    const r = await fetch('/api/tfm/postops/fca?' + new URLSearchParams({ name: b.querySelector('#fvName').value.trim(), from, to }), { signal });
                    const j = await r.json();
                    if (!r.ok) throw new Error(j.error || 'Search failed');
                    if (j.enabled === false) throw new Error('FCA/FEA history is off.');
                    first = j.first;
                    const fmt = s => /^poly/i.test(s || '') ? 'Custom Polygon' : /^line/i.test(s || '') ? 'Flow Line' : (s || '');
                    return j.rows.map(r => ({ rec: r, cells: [r.name || r.id, '', dtLocal(r.updated), r.reason || '', r.type || '', '', dtLocal(r.start), dtLocal(r.end), fmt(r.shape),
                        '', '', r.ceilingFt != null ? String(r.ceilingFt / 100) : '', r.floorFt != null ? String(r.floorFt / 100) : '',
                        (r.points || []).map(([la, lo]) => `${Math.round(la * 100)},${Math.round(lo * 100)}`).join(' '), '', '', ''] }));
                },
                note: () => first ? ` (history from ${mdy(first)})` : '',
                reset(b) { b.querySelector('#fvName').value = ''; },
            }, pick);
        b.querySelector('.foot .left').innerHTML = '<button class="pt-btn" disabled>Show Primary Filter</button>';
    }
    function cdrViewer() {
        const f = (id, lab, w = 120) => `<label>${lab}<input id="${id}" style="width:${w}px"></label>`;
        const any = v => v.trim().toUpperCase().split(/[\s,]+/).filter(Boolean).join('|');
        findWindow('cdrView', 'POET Find: CDR(s)', 'Options',
            `<div class="grid2">${f('cvCode', 'Route Code(s):')}${f('cvArr', 'Arrival Center/Airport(s):')}${f('cvDep', 'Departure Center/Airport(s):')}${f('cvTc', 'Traversed Center(s):')}${f('cvFix', 'Departure Fix(s):')}<span></span>${f('cvRoute', 'Route String:', 380)}</div>`,
            ['rcode', 'orig', 'dest', 'dfix', 'route', 'dcntr', 'acntr', 'centers', 'rlength', 'errs', 'Play', 'atcflag'], {
                async run(b, signal) {
                    const v = id => b.querySelector('#' + id).value;
                    const q = new URLSearchParams({ code: any(v('cvCode')), orig: any(v('cvDep')), dest: any(v('cvArr')), depfix: any(v('cvFix')), tcntr: any(v('cvTc')), route: v('cvRoute').trim().toUpperCase(), limit: 2000 });
                    for (const [k, x] of [...q]) if (!x) q.delete(k);
                    const r = await fetch('/api/tfm/cdr?' + q, { signal });
                    const j = await r.json();
                    if (!r.ok) throw new Error(j.error || 'Search failed');
                    return j.rows.map(c => ({ rec: c, cells: [c.code, c.orig, c.dest, c.depFix, c.route, c.dcntr, c.acntr, c.centers, '', '', c.play || '', ''] }));
                },
                reset(b) { b.querySelectorAll('.opts input').forEach(i => { i.value = ''; }); },
            }, null);
    }
    function dataViewersMenu(x, y) {
        popup([['Dynamic Sector...', null], ['FCA/FEA...', () => fcaViewer(null)], ['CDR...', cdrViewer]], x, y);
    }

    // ---- Search ----
    function queryParams(extra) {
        const p = new URLSearchParams();
        const c = S.crit;
        if (S.mode === 'airspace') {
            const a = airSpec();
            if (a.spec) p.set('as', JSON.stringify(a.spec));
        } else {
            for (const k of [...CRITK, 'from', 'to', 'offt', 'ont']) if (c[k]) p.set(k, c[k]);
            if (!c.from && !c.to) p.set('days', '1');
            if (S.xc.length) p.set('xc', JSON.stringify(S.xc));
        }
        p.set('by', S.by.join(','));
        const dq = dqRulesOf(S.dq);
        if (dq.length) p.set('dq', JSON.stringify(dq));
        if (props.bin !== 60) p.set('bin', props.bin);
        for (const k in extra || {}) p.set(k, extra[k]);
        return p;
    }
    let searchAbort = null;
    // Executing Search window (Figure 71); Esc or Cancel interrupts (guide p 69).
    function executing(text) {
        const b = win('exec', 'Executing Search', { rect: [0.3, 0.3, 0.4, 0.2], dialog: true });
        b.innerHTML = `<div class="pt-dlg"><div>Searching the post-operations data...</div><div class="box" style="flex:1;overflow:auto">${esc(text)}</div>
            <div class="btns"><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
        b.querySelector('[data-b=cancel]').onclick = () => { if (searchAbort) searchAbort.abort(); };
    }
    // The server answers {building:true} while it is still reading the day files; ask again until
    // it is done or the search is canceled.
    async function getPostops(url, signal) {
        for (;;) {
            const r = await fetch(url, { signal });
            const d = await r.json();
            if (!r.ok) throw new Error(d.error || 'Search failed.');
            if (!d.building) return d;
            await new Promise(done => setTimeout(done, 2000));
            if (signal && signal.aborted) throw new DOMException('Canceled', 'AbortError');
        }
    }
    async function runSearch(restore) {
        if (!restore && (S.page === 'flight' || S.page === 'airspace' || S.page === 'summary')) S.mode = S.page === 'airspace' ? 'airspace' : 'flight';
        const air = S.mode === 'airspace';
        if (air) { const a = airSpec(); if (a.error) return alertBox('POET', a.error); }
        status('Searching...', true);
        const p = queryParams({ limit: 2000 });
        const share = queryParams(); share.set('m', S.metrics.join(',')); if (S.crit.min > 1) share.set('min', S.crit.min);
        share.delete('xc'); share.delete('dq'); share.delete('as');
        history.replaceState(null, '', location.pathname + '?' + share);
        store.set('dqLast', S.dq === 'Custom' ? 'Standard' : S.dq);
        executing(air ? airText() : searchText());
        searchAbort = new AbortController();
        let data;
        try {
            data = await getPostops('/api/tfm/postops?' + p, searchAbort.signal);
        } catch (e) {
            closeWin('exec'); status(e && e.name === 'AbortError' ? 'Search interrupted.' : 'Search failed.');
            if (e && e.name !== 'AbortError' && e.message) alertBox('POET', e.message);
            return;
        }
        finally { searchAbort = null; }
        closeWin('exec');
        if (data.enabled === false) { status('Post-ops recorder is off.'); return; }
        if (data.available) S.avail = data.available;
        const as = data.airspace, pend = as ? as.pendingHours : 0;
        const notes = [];
        if (as && as.unknownFixes && as.unknownFixes.length) notes.push(`Unknown fix: ${as.unknownFixes.join(', ')}.`);
        if (pend) notes.push(`${pend} hour(s) of tracks are still being indexed from the replay recording; run the search again in a minute for them.`);
        if (as && as.unrecordedHours) notes.push(`${as.unrecordedHours} hour(s) of the period are not in the replay recording.`);
        // Figure 72.
        if (!data.total) { status('Ready'); alertBox('POET', ['No flights meet your search requirements.', ...notes].join(' '), true); return; }
        S.n++;
        S.res = data; S.sel.clear(); S.deleted.clear(); S.reinst.clear(); S.open = new Set(['all']); S.groupFlights = {};
        S.subOf = {}; S.combined = []; chartView = null;
        S.desc = air ? airText() : searchText();
        if (restore) applySaved(restore);
        const name = S.name || 'Search' + S.n;
        S.searches.push({ n: S.n, name, tpl: tplOf(), metrics: S.metrics.slice(), res: data, desc: S.desc, flights: [] });
        status(`Ready (${data.total} flights)` + (notes.length ? '. ' + notes.join(' ') : ''));
        drawResults(true);
        if (S.note) noteWindow(true);
    }
    function alertBox(title, text, info) {
        const b = win('alert', title, { rect: [0.35, 0.35, 0.3, 0.16], dialog: true });
        b.innerHTML = `<div class="pt-dlg"><div class="pt-alert">${info ? '<i class="pt-info">i</i>' : ''}<span>${esc(text)}</span></div><div class="btns" style="justify-content:center"><button class="pt-btn def" id="alertOk">OK</button></div></div>`;
        b.querySelector('#alertOk').onclick = () => closeWin('alert');
    }

    // ---- The results tree: all -> groups (server groups and combined ones) -> sub-groups -> flights ----
    const fKey = f => f.aid + '|' + f.dep + '|' + f.arr + '|' + (f.off || f.on || '');
    // A flight data quality deleted stays deleted until reinstated (guide p 82-83).
    const isDel = f => (f.dq ? !S.reinst.has(fKey(f)) : S.deleted.has('f:' + fKey(f))) || S.deleted.has('g:' + f.key);
    function allLoadedFlights() {
        const m = new Map();
        for (const f of S.res.flights) m.set(fKey(f), f);
        for (const k in S.groupFlights) for (const f of S.groupFlights[k]) m.set(fKey(f), f);
        for (const c of S.combined) for (const f of c.flights) m.set(fKey(f), f);
        return [...m.values()];
    }
    const findFlight = k => allLoadedFlights().find(f => fKey(f) === k);
    const fullyLoaded = g => { const fl = S.groupFlights[g.key]; return fl && fl.length >= g.flights + (g.deleted || 0); };
    // The flights under a row (null when a server group's flights are not loaded yet).
    function rowFlights(id) {
        if (id === 'all') return allLoadedFlights();
        if (id.startsWith('g:')) return S.groupFlights[id.slice(2)] || null;
        if (id.startsWith('c:')) { const c = S.combined.find(x => 'c:' + x.id === id); return c ? c.flights : []; }
        if (id.startsWith('f:')) { const f = findFlight(id.slice(2)); return f ? [f] : []; }
        const n = subNodes.get(id);
        return n ? n.flights : [];
    }
    function rowLabel(id) {
        if (id === 'all') return 'Search' + S.n;
        if (id.startsWith('f:')) { const f = findFlight(id.slice(2)); return f ? `${mdy(f.off || f.on)} ${f.aid}` : id; }
        if (id.startsWith('c:')) { const c = S.combined.find(x => 'c:' + x.id === id); return c ? c.name : id; }
        if (id.startsWith('g:')) return id.slice(2);
        const n = subNodes.get(id);
        return n ? n.label : id;
    }
    async function ensureFlights(key) {
        if (S.groupFlights[key]) return S.groupFlights[key];
        try {
            const d = await getPostops('/api/tfm/postops?' + queryParams({ group: key, limit: 2000 }));
            S.groupFlights[key] = d.flights || [];
        } catch { S.groupFlights[key] = []; }
        return S.groupFlights[key];
    }
    // Statistics of a row: the server's for a group not fully loaded, else computed here so that
    // deletions and reinstatements count.
    function nodeStats(id, flights, serverGroup) {
        if (serverGroup && S.deleted.has('g:' + serverGroup.key)) return { ...PM.statsOf([]), deleted: serverGroup.flights + (serverGroup.deleted || 0), deletedAll: true };
        if (serverGroup && !(flights && fullyLoaded(serverGroup))) return { ...serverGroup, deleted: serverGroup.deleted || 0 };
        const fl = flights || [];
        const s = PM.statsOf(fl.filter(f => !isDel(f)));
        s.deleted = fl.filter(isDel).length;
        return s;
    }
    function overallStats() {
        const o = S.res.overall;
        const changed = S.deleted.size || S.reinst.size;
        if (!changed) return { ...o, deleted: o.deleted || 0 };
        const gs = S.res.groups.map(g => nodeStats('g:' + g.key, S.groupFlights[g.key], g));
        const w = (k, n) => { let s = 0, c = 0; for (const g of gs) if (g[k] != null && g[n]) { s += g[k] * g[n]; c += g[n]; } return c ? s / c : null; };
        const sum = k => gs.reduce((s, g) => s + (g[k] || 0), 0);
        return { flights: sum('flights'), avgOff: w('avgOff', 'nOff'), avgOn: w('avgOn', 'nOn'), avgAir: w('avgAir', 'nAir'),
            avgPlanAir: w('avgPlanAir', 'nAir'), avgActAir: w('avgActAir', 'nAir'), hold: sum('hold'), fixChanged: sum('fixChanged'),
            avgDist: w('avgDist', 'nDist'), avgPlanDist: w('avgPlanDist', 'nDist'), avgActDist: w('avgActDist', 'nDist'), nDist: sum('nDist'),
            nrp: sum('nrp'), edct: sum('edct'), edctOk: sum('edctOk'), deleted: sum('deleted') };
    }
    // Sub-grouping of a row: Data Mining's for that row if any, else (top-level groups) the
    // search's Subgroupings, else what is left of its parent's list.
    const subNodes = new Map();
    function subsFor(id, inherited) {
        if (S.subOf[id]) return S.subOf[id];
        if (id.startsWith('g:') && S.sub.length) return S.sub;
        return inherited || [];
    }
    // Visible rows, in order: { id, label, depth, kind, flights?, stats, open, canOpen }.
    function visibleRows() {
        subNodes.clear();
        const out = [];
        const o = overallStats();
        out.push({ id: 'all', label: 'Flights', depth: 0, kind: 'all', stats: o, open: S.open.has('all'), canOpen: true });
        if (!S.open.has('all')) return out;
        const addChildren = (id, flights, depth, list) => {
            if (list.length) {
                const [first, ...rest] = list;
                for (const [val, fl] of PM.subgroup(flights, first.k, first.p)) {
                    const sid = `s:${id}>${first.k}=${val}`;
                    subNodes.set(sid, { label: val, flights: fl });
                    const open = S.open.has(sid);
                    out.push({ id: sid, label: val, depth, kind: 'sub', stats: nodeStats(sid, fl), open, canOpen: true, flights: fl });
                    if (open) addChildren(sid, fl, depth + 1, subsFor(sid, rest));
                }
                return;
            }
            for (const f of flights) out.push({ id: 'f:' + fKey(f), label: `${mdy(f.off || f.on)} ${f.aid}`, depth, kind: 'flight', flight: f, open: false, canOpen: false });
        };
        let groups = S.res.groups.filter(g => g.flights + (g.deleted || 0) >= S.crit.min);
        if (sortKey) groups = sortGroups(groups);
        for (const g of groups) {
            const gid = 'g:' + g.key, fl = S.groupFlights[g.key], open = S.open.has(gid);
            out.push({ id: gid, label: g.key, depth: 1, kind: 'group', stats: nodeStats(gid, fl, g), open, canOpen: true, group: g });
            if (!open) continue;
            if (!fl) { out.push({ id: null, label: 'Loading...', depth: 2, kind: 'note' }); continue; }
            addChildren(gid, fl, 2, subsFor(gid));
            if (fl.length < g.flights + (g.deleted || 0)) out.push({ id: null, label: `(newest ${fl.length} of ${g.flights + (g.deleted || 0)})`, depth: 2, kind: 'note' });
        }
        for (const c of S.combined) {
            const cid = 'c:' + c.id, open = S.open.has(cid);
            out.push({ id: cid, label: c.name, depth: 1, kind: 'group', stats: nodeStats(cid, c.flights), open, canOpen: true });
            if (open) addChildren(cid, c.flights, 2, subsFor(cid));
        }
        return out;
    }

    // One metric's Planned / Actual / Difference / % cells for a group (Figure 85) or a flight (Figure 90).
    function cellsGroup(m, s) {
        const p = c => s.flights ? 100 * c / s.flights : null;
        switch (m) {
            case 'air': return [f1(s.avgPlanAir), f1(s.avgActAir), f1(s.avgAir), s.avgPlanAir ? pct(100 * s.avgAir / s.avgPlanAir) : ''];
            case 'off': return ['', '', f1(s.avgOff), ''];
            case 'on': return ['', '', f1(s.avgOn), ''];
            case 'nrp': return ['', s.nrp, '', pct(p(s.nrp))];
            case 'hold': return ['', s.hold, '', pct(p(s.hold))];
            case 'fix': return ['', s.fixChanged, '', pct(p(s.fixChanged))];
            case 'edct': return ['', s.edct, '', pct(p(s.edct))];
            case 'dist': return [f1(s.avgPlanDist), f1(s.avgActDist), f1(s.avgDist), s.avgPlanDist ? pct(100 * s.avgDist / s.avgPlanDist) : ''];
        }
        return ['', '', '', ''];
    }
    function cellsFlight(m, f) {
        const yn = b => b ? 'Yes' : 'No';
        switch (m) {
            case 'air': return [f1(f.planAir), f1(f.actAir), f1(f.airMin), f.planAir ? pct(100 * f.airMin / f.planAir) : ''];
            case 'off': return [hm(f.planOff), hm(f.off), f1(f.offMin), ''];
            case 'on': return [hm(f.planOn), hm(f.on), f1(f.onMin), ''];
            case 'nrp': return ['', yn(f.nrp), '', ''];
            case 'hold': return ['', yn(f.hold), '', ''];
            case 'fix': return [f.fixFirst || '', f.fixLast || '', f.fixFirst && f.fixLast ? yn(f.fixChanged) : '', ''];
            case 'edct': return [f.edct ? hm(f.edct) : '', f.edct ? hm(f.off) : '', f.edct ? (f.edctOk === false ? 'No' : 'Yes') : 'No', ''];
            case 'dist': return f.dist == null ? ['', '', '', ''] : [f1(f.filedNm), f1(f.flownNm), f1(f.dist), f.filedNm ? pct(100 * f.dist / f.filedNm) : ''];
        }
        return ['', '', '', ''];
    }
    // A row as table cells: label, included, deleted, then per metric [name, plan, act, diff, %].
    function rowCells(r) {
        if (r.kind === 'flight') {
            const del = isDel(r.flight);
            return { inc: del ? 0 : 1, del: del ? 1 : 0, m: S.metrics.map(m => cellsFlight(m, r.flight)), isDel: del };
        }
        const s = r.stats;
        return { inc: s.deletedAll ? 0 : s.flights, del: s.deleted || 0, m: S.metrics.map(m => cellsGroup(m, s.deletedAll && r.group ? r.group : s)), isDel: !!s.deletedAll || (!s.flights && s.deleted > 0) };
    }

    // ---- Search Results Table (Figures 85-88) ----
    let sortKey = null;
    function drawResults(first) {
        const body = win('table', `Search${S.n}: Results - Table`, { rect: [0, 0, 1, 0.5] });
        if (first) { drawChart(); drawMap(); arrange('default'); focusWin('table'); }
        const ms = S.metrics;
        const line = cells => cells.map(c => `<div>${esc(c) || '&nbsp;'}</div>`).join('');
        const metricCells = arr => {
            let h = `<td class="m">${ms.map(m => `<div>${esc(MET[m].lab)}</div>`).join('')}</td>`;
            for (let i = 0; i < 4; i++) h += `<td class="n">${line(arr.map(a => a[i]))}</td>`;
            return h;
        };
        const tog = (open, can) => can ? `<span class="tg">${open ? '-' : '+'}</span>` : '<span class="tg" style="visibility:hidden"></span>';
        let rows = '';
        for (const r of visibleRows()) {
            const pad = 4 + r.depth * 18;
            if (r.kind === 'note') { rows += `<tr><td class="lab" style="padding-left:${pad + 18}px">${esc(r.label)}</td><td colspan="7"></td></tr>`; continue; }
            const c = rowCells(r);
            rows += `<tr data-r="${esc(r.id)}" class="${S.sel.has(r.id) ? 'sel ' : ''}${c.isDel ? 'del' : ''}"><td class="lab" style="padding-left:${pad}px">${tog(r.open, r.canOpen)}${esc(r.label)}</td>`
                + `<td class="n">${c.inc}</td><td class="n">${c.del}</td>${metricCells(c.m)}</tr>`;
        }
        const tw = body.querySelector('.tw'), st = tw ? tw.scrollTop : 0;
        body.innerHTML = `<div class="pt-res"><div class="tw"><table class="pt-rt"><thead><tr><th></th><th data-s="flights">Flights Included</th><th>Flights Deleted<br>(by Data Quality)</th>
            <th>Performance Metrics</th><th data-s="plan">Planned</th><th data-s="act">Actual</th><th data-s="diff">Difference<br>(Actual - Planned)</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
            <div class="search"><b>Search:</b><div class="box">${esc('Search' + S.n + ': ' + S.desc)}</div></div></div>`;
        body.querySelector('.tw').scrollTop = st;
        wireTable(body);
        updateMap();
    }
    function sortGroups(groups) {
        const m = S.metrics[0], idx = { plan: 0, act: 1, diff: 2 }[sortKey.k];
        const val = g => sortKey.k === 'flights' ? g.flights : parseFloat(cellsGroup(m, nodeStats('g:' + g.key, S.groupFlights[g.key], g))[idx]);
        return groups.slice().sort((a, b) => {
            const x = val(a), y = val(b);
            if (isNaN(x) && isNaN(y)) return 0; if (isNaN(x)) return -1 * sortKey.d; if (isNaN(y)) return 1 * sortKey.d;
            return (x - y) * sortKey.d;
        });
    }
    function wireTable(body) {
        body.querySelector('.tw').addEventListener('contextmenu', e => {
            e.preventDefault();
            popup([['Performance Metrics...', metricsDialog], ['Data Mining...', miningDialog], ['Routes...', routesDialog]], e.clientX, e.clientY);
        });
        body.querySelectorAll('th[data-s]').forEach(th => th.addEventListener('dblclick', () => {
            const k = th.dataset.s;
            sortKey = sortKey && sortKey.k === k ? { k, d: -sortKey.d } : { k, d: 1 };
            drawResults();
        }));
        // One listener on the body for every row: a group can list 2,000 flights.
        const tb = body.querySelector('tbody');
        let lastClick = null;
        tb.addEventListener('click', e => {
            const tr = e.target.closest('tr[data-r]');
            if (!tr) return;
            const r = tr.dataset.r;
            if (e.target.classList.contains('tg')) return toggleRow(r);
            if (e.shiftKey && lastClick) {
                const ids = [...tb.querySelectorAll('tr[data-r]')].map(x => x.dataset.r), a = ids.indexOf(lastClick), b = ids.indexOf(r);
                if (!(e.ctrlKey || e.metaKey)) S.sel.clear();
                for (let i = Math.min(a, b); i <= Math.max(a, b); i++) S.sel.add(ids[i]);
            } else {
                if (!(e.ctrlKey || e.metaKey)) S.sel.clear();
                if (S.sel.has(r) && (e.ctrlKey || e.metaKey)) S.sel.delete(r); else S.sel.add(r);
                lastClick = r;
            }
            showSel();
        });
        tb.addEventListener('dblclick', e => {
            const tr = e.target.closest('tr[data-r]');
            if (!tr) return;
            const r = tr.dataset.r;
            if (r.startsWith('f:')) return openFlight(r.slice(2));
            toggleRow(r);
        });
    }
    // A selection change only restyles rows and redraws the map and charts: rebuilding the table
    // for it took 135 ms with 1,500 flights listed, on every click.
    function showSel() {
        const t = wins.table;
        if (t) t.querySelectorAll('tr[data-r]').forEach(tr => tr.classList.toggle('sel', S.sel.has(tr.dataset.r)));
        updateMap();
        chartView = null;
        loadSelected().then(paintChart);
    }
    // Server groups behind the selected rows, fetched so the charts can show their flights.
    async function loadSelected() {
        const need = [...S.sel].filter(r => r.startsWith('g:') && !S.groupFlights[r.slice(2)]).slice(0, 10);
        if (!need.length) return;
        await Promise.all(need.map(r => ensureFlights(r.slice(2))));
    }
    async function toggleRow(r) {
        if (S.open.has(r)) { S.open.delete(r); drawResults(); paintChart(); return; }
        S.open.add(r);
        drawResults();
        if (r.startsWith('g:') && !S.groupFlights[r.slice(2)]) { await ensureFlights(r.slice(2)); drawResults(); paintChart(); }
    }
    // Edit > Delete, or the Delete key: deletes the selected rows, or reinstates them if deleted (guide p. 82-83).
    function toggleFlightDel(f) {
        const k = fKey(f);
        if (f.dq) { if (S.reinst.has(k)) S.reinst.delete(k); else S.reinst.add(k); }
        else if (S.deleted.has('f:' + k)) S.deleted.delete('f:' + k); else S.deleted.add('f:' + k);
    }
    function deleteSelected() {
        if (!S.res) return;
        for (const r of S.sel) {
            if (r === 'all') continue;
            if (r.startsWith('g:')) { if (S.deleted.has(r)) S.deleted.delete(r); else S.deleted.add(r); continue; }
            if (r.startsWith('f:')) {
                const f = findFlight(r.slice(2));
                if (f && !S.deleted.has('g:' + f.key)) toggleFlightDel(f);
                continue;
            }
            // A sub-group or combined group: delete its flights, or reinstate them if all are deleted.
            const fl = rowFlights(r) || [];
            const allDel = fl.length && fl.every(isDel);
            for (const f of fl) if (isDel(f) === allDel) toggleFlightDel(f);
        }
        drawResults(); paintChart();
    }

    // ---- Data Mining (guide pp 91-99, Figure 98): Subgroup By and Combine ----
    function miningDialog() {
        if (!S.res) return alertBox('Data Mining', 'Data Mining applies to the Search Results Table. Run a search first.');
        const b = win('mining', 'Data Mining...', { rect: [0.25, 0.12, 0.45, 0.62], dialog: true });
        let selK = null;
        const par = {};
        const draw = () => {
            b.innerHTML = `<div class="pt-dlg"><div style="display:flex;gap:8px;flex:1;min-height:0">
                <div class="pt-list" style="flex:1.3" id="dmList"><div class="h">Subgroup By</div>${PM.SUB.map(g => `<div class="h i ${g.off ? 'dis' : ''}">${esc(g.h)}</div>`
                    + (g.items || []).map(i => `<div class="i ii ${selK === i.k ? 'sel' : ''}" data-k="${i.k}">${esc(i.t)}</div>`).join('')).join('')}
                    <div class="i ${selK === 'combine' ? 'sel' : ''}" data-k="combine">Combine Selected Rows Into New Flight Group</div></div>
                <div style="flex:1;display:flex;flex-direction:column;gap:6px"><fieldset class="pt-fs" style="flex:1"><legend><b>Description:</b></legend><div class="pt-desc" id="dmDesc"></div></fieldset>
                <fieldset class="pt-fs"><legend><b>Parameters:</b></legend><div id="dmPar"></div></fieldset></div></div>
                <div class="btns"><button class="pt-btn def" data-b="run" ${selK ? '' : 'disabled'}>Run</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
            const l = selK && PM.SUBLEAF[selK];
            b.querySelector('#dmDesc').textContent = selK === 'combine' ? 'Creates a new flight group from the flights and flight groups selected in the Search Results Table.'
                : l ? `Subgroups the selected flight groups by the flights' ${l.name} data.` : '';
            b.querySelector('#dmPar').innerHTML = selK === 'combine' ? `<table class="pt-param"><tr><td>Group Name</td><td><input id="dmP" value="${esc(par.combine || 'Combined Flights')}"></td></tr></table>`
                : l && l.p ? `<table class="pt-param"><tr><td>Bin Size (min)</td><td><input id="dmP" value="${esc(par[selK] || l.p)}"></td></tr></table>` : '';
            const pi = b.querySelector('#dmP');
            if (pi) pi.oninput = () => { par[selK] = pi.value; };
            b.querySelectorAll('#dmList [data-k]').forEach(d => d.addEventListener('click', () => { if (selK !== d.dataset.k) { selK = d.dataset.k; draw(); } }));
            b.querySelectorAll('#dmList [data-k]').forEach(d => d.addEventListener('dblclick', run));
            b.querySelector('[data-b=run]').onclick = run;
            b.querySelector('[data-b=cancel]').onclick = () => closeWin('mining');
        };
        const run = async () => {
            if (!selK) return;
            if (selK === 'combine') { closeWin('mining'); return combineSelected(par.combine || 'Combined Flights'); }
            const rows = [...S.sel].filter(r => !r.startsWith('f:'));
            if (!rows.length) return alertBox('Data Mining', 'Select one or more flight groups in the Search Results Table first.');
            closeWin('mining');
            const p = Math.max(1, +(par[selK] || PM.SUBLEAF[selK].p || 60));
            for (const r of rows) {
                if (r.startsWith('g:')) await ensureFlights(r.slice(2));
                S.subOf[r] = [{ k: selK, p }];
                S.open.add(r);
            }
            drawResults();
        };
        draw();
    }
    // Edit > Remove Subgroupings: on a selected sub-group row, its parent's; on a group, its own.
    function removeSubgroupings() {
        for (const r of S.sel) {
            const parent = r.startsWith('s:') ? r.slice(2, r.lastIndexOf('>')) : r;
            S.subOf[parent] = [];
        }
        drawResults();
    }
    // Combine (Figure 106): a new flight group from the selected flights and flight groups.
    function combineDialog() {
        if (!S.res || !S.sel.size) return alertBox('Combine', 'Select flights or flight groups in the Search Results Table first.');
        const b = win('combine', 'Combine', { rect: [0.32, 0.3, 0.34, 0.2], dialog: true });
        b.innerHTML = `<div class="pt-dlg"><div style="display:flex;gap:8px"><span style="flex:1">Name of the new flight created by the algorithm:</span>
            <div style="display:flex;flex-direction:column;gap:4px"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>
            <input id="cbN" value="Combined Flights" style="width:100%"></div>`;
        const n = b.querySelector('#cbN');
        n.focus(); n.select();
        b.querySelector('[data-b=ok]').onclick = () => { closeWin('combine'); combineSelected(n.value.trim() || 'Combined Flights'); };
        b.querySelector('[data-b=cancel]').onclick = () => closeWin('combine');
    }
    async function combineSelected(name) {
        if (!S.sel.size) return alertBox('Combine', 'Select flights or flight groups in the Search Results Table first.');
        await loadSelected();
        const m = new Map();
        for (const r of S.sel) for (const f of rowFlights(r) || []) m.set(fKey(f), f);
        if (!m.size) return;
        const id = String(Date.now() % 1e8);
        S.combined.push({ id, name, flights: [...m.values()] });
        S.sel = new Set(['c:' + id]);
        drawResults(); paintChart();
    }

    // ---- Flight window (Figures 89, 90) ----
    function openFlight(k) {
        const f = findFlight(k);
        if (!f) return;
        const id = 'fl:' + k;
        if (!S.sel.has('f:' + k)) { S.sel.add('f:' + k); showSel(); }
        const cur = S.searches[S.searches.length - 1];
        const label = `${mdy(f.off || f.on)} ${f.aid}`;
        if (cur && !cur.flights.some(x => x.k === k)) cur.flights.push({ k, label });
        const body = win(id, label, { rect: [0.2, 0.15, 0.6, 0.55] });
        let tab = 'gi';
        const draw = () => {
            body.innerHTML = `<div class="pt-fw"><div class="pt-tabs"><span data-t="gi">General Information</span><span data-t="pm">Performance Metrics</span>
                <span data-t="ri">Routing Information</span>${props.msgHist ? '<span data-t="mh">Message History</span>' : ''}</div><div class="pt-tabpane" style="background:${tab === 'gi' ? '' : '#fff'}">${flightPane(f, tab)}</div></div>`;
            body.querySelectorAll('.pt-tabs span').forEach(s => {
                s.classList.toggle('cur', s.dataset.t === tab);
                s.addEventListener('click', () => { if (s.dataset.t) { tab = s.dataset.t; draw(); } });
            });
            if (tab === 'ri') wireRouting(body, f);
            if ((tab === 'ri' || tab === 'mh') && !S.fdet.has(k)) loadFlightDetail(f).then(draw);
        };
        draw();
    }
    // Routing Information and Message History (Figures 91, 92), fetched once per flight.
    S.fdet = new Map();
    async function loadFlightDetail(f) {
        const k = fKey(f);
        S.fdet.set(k, { loading: true });
        try {
            const r = await fetch('/api/tfm/postops/routes', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ msgs: true, flights: [{ aid: f.aid, dep: f.dep, arr: f.arr, off: f.off, on: f.on, filed: f.filed, route: f.route }] }),
            });
            const d = await r.json();
            const x = (d.routes || [])[0] || {};
            S.fdet.set(k, { r: x, msgs: d.msgs || null });
            if (x.filed) S.rte.set(k, { filed: x.filed, amended: x.amended });
        } catch { S.fdet.set(k, { error: true }); }
        updateMap();
    }
    function routingPane(f) {
        const d = S.fdet.get(fKey(f));
        if (!d || d.loading) return '<div class="pt-ri-msg">Loading...</div>';
        if (d.error) return '<div class="pt-ri-msg">The routes could not be loaded.</div>';
        const r = d.r || {};
        const nul = a => a && a.length ? a.join(' ') : '<null>';
        const block = (type, t, x, rk) => `<tr data-rk="${rk}"><td>${esc(type)}</td><td>${esc(t)}</td><td class="lab">Route:<br>Fix List:<br>Airway List:<br>Sector List:</td>
            <td>${esc(x.text || '')}<br>${esc(nul(x.fixes))}<br>${esc(nul(x.airways))}<br>${esc(nul(x.centers))}</td></tr>`;
        const at = t => t ? `${mdy(t)} ${hm(t)}` : '';
        let rows = '';
        if (r.filed) rows += block('Filed Route(1)', at(f.off || f.planOff), r.filed, 'filed');
        if (r.amended) rows += block('Amendment(1)', '', r.amended, 'amended');
        const t = S.trk.get(fKey(f));
        rows += `<tr data-rk="flown"><td>Actual Route</td><td>${esc(at(f.off))}</td><td class="lab">${t && t.p ? 'Track Points:' : ''}</td><td>${t && t.p ? Math.floor(t.p.length / 3) + ' (ERAM replay, one a minute)' : ''}</td></tr>`;
        const note = !r.filed ? 'No filed route is on file for this flight.' : r.fromHistory ? 'Routes from flight history (recorded before routes were kept with post-ops legs).' : '';
        return `<table class="pt-ri"><tr><th>Route Type</th><th>Time</th><th></th><th></th></tr>${rows}</table>${note ? `<div class="pt-ri-msg">${esc(note)}</div>` : ''}`;
    }
    // Clicking a route highlights it on the Search Results Map (guide p 85).
    function wireRouting(body, f) {
        body.querySelectorAll('tr[data-rk]').forEach(tr => tr.addEventListener('click', () => {
            body.querySelectorAll('tr[data-rk]').forEach(x => x.classList.toggle('sel', x === tr));
            S.hl = { k: fKey(f), kind: tr.dataset.rk };
            if (!mapObj && S.res) drawMap();
            updateMap();
        }));
    }
    function msgPane(f) {
        const d = S.fdet.get(fKey(f));
        if (!d || d.loading) return '<div class="pt-ri-msg">Loading...</div>';
        const m = d.msgs;
        if (!m || !m.events || !m.events.length) return '<div class="pt-ri-msg">No messages are on file for this flight.</div>';
        // Figure 92's form: 4/18/2004 8:43:17 PM (UTC here).
        const ts = t => {
            const x = new Date(t);
            if (!t || isNaN(x)) return t || '';
            const h = x.getUTCHours(), p2 = n => String(n).padStart(2, '0');
            return `${x.getUTCMonth() + 1}/${x.getUTCDate()}/${x.getUTCFullYear()} ${h % 12 || 12}:${p2(x.getUTCMinutes())}:${p2(x.getUTCSeconds())} ${h < 12 ? 'AM' : 'PM'}`;
        };
        return `<table class="pt-mh"><tr><th>fid</th><th>Msg Time</th><th>Msg Type</th><th>Msg Subtype</th><th>Dept Airport</th><th>Arr Airport</th><th>Altitude</th><th>Message</th></tr>
            ${m.events.map(e => `<tr><td>${esc(m.cid || '')}</td><td>${esc(ts(e.time))}</td><td>${esc(e.source || '')}</td><td>${esc(e.center || '')}</td>
            <td>${esc(m.dep || '')}</td><td>${esc(m.arr || '')}</td><td class="n">-</td><td>${esc(e.summary || '')}</td></tr>`).join('')}</table>`;
    }
    function flightGI(f) {
        const carrier = /^[A-Z]{3}\d/.test(f.aid) ? f.aid.slice(0, 3) : '';
        const dow = t => t ? new Date(t).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }) : '<null>';
        const nul = v => v || '<null>';
        return [
            ['Airline', carrier], ['Flight: Call Sign', f.aid], ['Flight: Aircraft Type', f.type || ''], ['Flight: EDCT Issued', f.edct ? 'Yes' : 'No'],
            ['Airport: Departure (actual)', f.dep], ['Airport: Arrival (actual)', f.arr],
            ['Departure Date: Actual OFF(Z)', nul(mdy(f.off))], ['Departure Time: Planned OFF(Z)', nul(hm(f.planOff))],
            ['Departure Time: Actual OFF(Z)', nul(hm(f.off))], ['Departure Time: Controlled OFF(Z)', nul(hm(f.edct))],
            ['Arrival Date: Actual ON(Z)', nul(mdy(f.on))], ['Arrival Time: Planned ON(Z)', nul(hm(f.planOn))],
            ['Arrival Time: Actual ON(Z)', nul(hm(f.on))], ['Day of Week: Departure (Actual)', dow(f.off)],
            ['Day of Week: Arrival (Actual)', dow(f.on)], ['Fix: ETMS First Arrival Fix', nul(f.fixFirst)], ['Fix: ETMS Final "Actual" Arrival Fix', nul(f.fixLast)],
            ['Sector/Center: Filed Departure Center', nul(PM.ctrsOf(f)[0])], ['Sector/Center: Filed Arrival Center', nul(PM.ctrsOf(f).slice(-1)[0])],
        ];
    }
    function flightPMTable(f) {
        return `<table class="pt-pm"><tr><th>Performance Metrics</th><th>Planned</th><th>Actual</th><th>Difference (Actual - Planned)</th><th></th></tr>
            ${METRICS.slice().reverse().filter(m => !m.off).map(m => `<tr><td>${esc(m.lab)}</td>${cellsFlight(m.k, f).map(c => `<td class="n">${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;
    }
    function flightPane(f, tab) {
        if (tab === 'ri') return routingPane(f);
        if (tab === 'mh') return msgPane(f);
        return tab === 'gi' ? `<div class="pt-gi">${flightGI(f).map(([a, b]) => `<span class="k">${esc(a)}:</span><span>${esc(b)}</span>`).join('')}</div>` : flightPMTable(f);
    }

    // ---- Performance Metrics dialog (Figure 93) ----
    function metricsDialog() {
        const body = win('metrics', 'Performance Metrics...', { rect: [0.3, 0.2, 0.36, 0.42], dialog: true });
        const sel = S.metrics.slice();
        body.innerHTML = `<div class="pt-dlg"><div id="mHost" style="flex:1;min-height:0"></div><div class="btns"><button class="pt-btn def" id="mOk">OK</button><button class="pt-btn" id="mCancel">Cancel</button></div></div>`;
        dualList(body.querySelector('#mHost'), () => METRICS.filter(m => !sel.includes(m.k)).map(m => ({ k: m.k, t: m.t, dis: m.off })), sel,
            { all: true, name: k => MET[k].t, change: () => {} });
        body.querySelector('#mOk').onclick = () => {
            S.metrics = sel.filter(k => !MET[k].off);
            closeWin('metrics');
            if (S.res) { drawResults(); paintChart(); const u = new URL(location.href); u.searchParams.set('m', S.metrics.join(',')); history.replaceState(null, '', u); }
        };
        body.querySelector('#mCancel').onclick = () => closeWin('metrics');
    }

    // ---- Search Results Charts (guide pp 102-123, Figures 110-126) ----
    // What each chart shows. Scatter: y metric against x (a date or a metric); Bar: a histogram
    // of one metric; Special: one of the pre-defined analyses.
    const CMET = [['air', 'AirTime'], ['off', 'Departure Time (OFF)'], ['on', 'Arrival Time (ON)'], ['hold', 'Circular Holding'],
        ['fix', 'Changed ETMS Arrival Fix'], ['nrp', 'NRP'], ['edct', 'EDCT'], ['dist', 'Distance']];
    const XDATE = [['offPlanD', 'Departure Date: Filed OFF', 'planOff'], ['offD', 'Departure Date: Actual OFF', 'off'],
        ['onPlanD', 'Arrival Date: Filed ON', 'planOn'], ['onD', 'Arrival Date: Actual ON', 'on']];
    const WHICH = [['plan', 'User Filed'], ['act', 'Actual'], ['diff', 'Actual - User Filed']];
    const SPECIAL = [
        { k: 'altRel', t: 'ETMS Altitude vs Time (relative)', off: true }, { k: 'altAbs', t: 'ETMS Altitude vs Time (absolute)', off: true },
        { k: 'gs', t: 'Time vs. Ground Speed', off: true }, { k: 'etaErr', t: 'TZ ETA Error', off: true }, { k: 'etaHist', t: 'TZ ETA History', off: true },
        { k: 'fixVsFix', t: 'Percent Changed Arrival Fix vs Filed Arrival Fix', d: 'For each filed arrival fix, the percent of flights whose arrival fix changed.' },
        { k: 'fixVsBin', t: 'Percentage Changed Arrival Fix vs Filed Arrival Time Bin', d: 'For each hour of filed arrival time, the percent of flights whose arrival fix changed.' },
        { k: 'holdVsFix', t: 'Percent Circular Holding vs Filed Arrival Fix', d: 'For each filed arrival fix, the percent of flights that held.' },
    ];
    const CH = store.get('charts', null) || {
        scatter: { y: 'air', yw: 'diff', x: 'offPlanD', xw: 'act', yAuto: true, yMin: '', yMax: '', xAuto: true, xMin: '', xMax: '' },
        bar: { m: 'air', w: 'diff', n: 10, manual: false, size: '', start: '', series: true, yAuto: true, yMin: '', yMax: '' },
        special: { k: null, yAuto: true, yMin: '', yMax: '' },
    };
    const saveCharts = () => store.set('charts', CH);
    const SERIES_COLORS = ['#0000ff', '#ff0000', '#00c000', '#ff00ff', '#00c0c0', '#c08000', '#8000ff', '#808080', '#000080', '#008000'];
    let chartCanvas = null, chartView = null, chartHits = [];
    function drawChart() {
        if (!S.res) return;
        const body = win('chart', `Search${S.n}: Results - Charts`, { rect: [0, 0, 1, 0.42] });
        if (!chartCanvas || !body.contains(chartCanvas)) {
            body.innerHTML = `<div class="pt-ch"><div class="top"><div class="pt-tabs"><span data-c="scatter">Scatter Chart</span><span data-c="bar">Bar Chart</span><span data-c="special">Special Chart</span></div>
                <span style="flex:1"></span><button class="pt-btn" id="chSet">Chart Settings...</button></div><canvas tabindex="0"></canvas></div>`;
            chartCanvas = body.querySelector('canvas');
            body.querySelectorAll('[data-c]').forEach(s => s.addEventListener('click', () => { S.chartTab = s.dataset.c; chartView = null; drawChart(); }));
            body.querySelector('#chSet').onclick = chartSettings;
            new ResizeObserver(() => paintChart()).observe(chartCanvas);
            wireChart(chartCanvas);
        }
        body.querySelectorAll('[data-c]').forEach(s => s.classList.toggle('cur', s.dataset.c === S.chartTab));
        paintChart();
    }
    // The chart's series: one per selected row (guide pp 106-107), else the whole search.
    function chartSeries() {
        const rows = [...S.sel].filter(r => r !== 'all');
        if (!rows.length) return [{ id: 'all', label: 'Search' + S.n, flights: allLoadedFlights() }];
        return rows.map(r => ({ id: r, label: rowLabel(r), flights: rowFlights(r) || [], flight: r.startsWith('f:') })).filter(s => s.flights.length);
    }
    const mName = k => { const x = CMET.find(y => y[0] === k); return x ? x[1] : k; };
    const wName = w => { const x = WHICH.find(y => y[0] === w); return x ? x[1] : ''; };
    const isTimeOfDay = (m, w) => (m === 'off' || m === 'on') && w !== 'diff';
    const fmtTod = v => `${String(Math.floor(v / 60) % 24).padStart(2, '0')}${String(Math.round(v % 60)).padStart(2, '0')}`;
    const fmtDate = v => { const d = new Date(v); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}`; };
    function axisFrame(g, W, H, lo, hi, opts) {
        const L = 60, R = opts.legend ? 150 : 16, T = 26, B = 40, pw = Math.max(10, W - L - R), ph = Math.max(10, H - T - B);
        g.fillStyle = '#fff'; g.fillRect(L, T, pw, ph);
        g.strokeStyle = '#000'; g.setLineDash([]); g.strokeRect(L, T, pw, ph);
        const step = PM.niceStep(hi - lo || 1, 6);
        const y = v => T + ph - (v - lo) / (hi - lo || 1) * ph;
        g.font = '11px Tahoma, sans-serif'; g.textAlign = 'right'; g.strokeStyle = '#c0c0c0'; g.setLineDash([2, 3]);
        for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
            g.beginPath(); g.moveTo(L, y(v)); g.lineTo(L + pw, y(v)); g.stroke();
            g.fillStyle = '#000'; g.fillText(opts.ytod ? fmtTod(v) : Number(v.toFixed(2)).toString(), L - 4, y(v) + 4);
        }
        g.setLineDash([]);
        g.save(); g.translate(14, T + ph / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText(opts.ylab, 0, 0); g.restore();
        g.textAlign = 'center'; g.fillText(opts.xlab, L + pw / 2, H - 6);
        if (opts.title) g.fillText(opts.title, L + pw / 2, 16);
        return { L, T, pw, ph, y };
    }
    function legend(g, W, T, items) {
        const x = W - 140;
        g.fillStyle = '#fff'; g.fillRect(x, T, 130, items.length * 14 + 6); g.strokeStyle = '#000'; g.strokeRect(x, T, 130, items.length * 14 + 6);
        g.textAlign = 'left'; g.font = '11px Tahoma, sans-serif';
        items.forEach(([c, t], i) => { g.fillStyle = c; g.fillRect(x + 4, T + 4 + i * 14, 10, 10); g.fillStyle = '#000'; g.fillText(t.length > 18 ? t.slice(0, 17) + '.' : t, x + 18, T + 13 + i * 14); });
    }
    const range = (vals, auto, mn, mx) => {
        let lo = Math.min(...vals), hi = Math.max(...vals);
        if (!vals.length) { lo = 0; hi = 1; }
        if (lo === hi) { lo -= 1; hi += 1; }
        if (!auto) { if (mn !== '' && isFinite(+mn)) lo = +mn; if (mx !== '' && isFinite(+mx)) hi = +mx; }
        return [lo, hi];
    };
    function paintChart() {
        const cv = chartCanvas;
        if (!cv || !S.res) return;
        const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
        if (!W || !H) return;
        cv.width = W * dpr; cv.height = H * dpr;
        const g = cv.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = '#d4d0c8'; g.fillRect(0, 0, W, H);
        g.font = '11px Tahoma, sans-serif'; g.fillStyle = '#000'; g.textAlign = 'center';
        chartHits = [];
        const series = chartSeries();
        const msg = t => { g.fillStyle = '#000'; g.textAlign = 'center'; g.fillText(t, W / 2, H / 2); };
        if (S.chartTab === 'special') return paintSpecial(g, W, H, series, msg);
        if (S.chartTab === 'bar') return paintBar(g, W, H, series, msg);
        const c = CH.scatter, xd = XDATE.find(x => x[0] === c.x);
        // Figure 113 coloring: one flight red; several flights or groups, a color each with a
        // legend; one group, one color.
        const multi = series.length > 1;
        const pts = [];
        series.forEach((s, i) => {
            const col = !multi ? (s.flight ? '#ff0000' : '#0000ff') : SERIES_COLORS[i % SERIES_COLORS.length];
            for (const f of s.flights) {
                const yv = PM.metricValue(f, c.y, c.yw);
                const xv = xd ? (f[xd[2]] ? Date.parse(f[xd[2]]) : null) : PM.metricValue(f, c.x, c.xw);
                if (yv == null || xv == null) continue;
                pts.push({ x: xv, y: yv, f, col });
            }
        });
        if (!pts.length) return msg('No data for this metric');
        let [xlo, xhi] = range(pts.map(p => p.x), c.xAuto, xd ? '' : c.xMin, xd ? '' : c.xMax);
        let [ylo, yhi] = range(pts.map(p => p.y), c.yAuto, c.yMin, c.yMax);
        if (chartView) ({ x0: xlo, x1: xhi, y0: ylo, y1: yhi } = chartView);
        const pad = (yhi - ylo) * 0.05; if (!chartView) { ylo -= pad; yhi += pad; }
        const fr = axisFrame(g, W, H, ylo, yhi, { ylab: `${mName(c.y)}: ${wName(c.yw)}`, xlab: xd ? xd[1] : `${mName(c.x)}: ${wName(c.xw)}`, legend: multi, ytod: isTimeOfDay(c.y, c.yw) });
        const x = v => fr.L + (v - xlo) / (xhi - xlo || 1) * fr.pw;
        g.fillStyle = '#000'; g.textAlign = 'left'; g.fillText(xd ? fmtDate(xlo) : isTimeOfDay(c.x, c.xw) ? fmtTod(xlo) : f1(xlo), fr.L, fr.T + fr.ph + 14);
        g.textAlign = 'right'; g.fillText(xd ? fmtDate(xhi) : isTimeOfDay(c.x, c.xw) ? fmtTod(xhi) : f1(xhi), fr.L + fr.pw, fr.T + fr.ph + 14);
        g.save(); g.beginPath(); g.rect(fr.L, fr.T, fr.pw, fr.ph); g.clip();
        for (const p of pts) {
            const px = x(p.x), py = fr.y(p.y);
            g.fillStyle = isDel(p.f) ? '#a0a0a0' : p.col;
            g.beginPath(); g.arc(px, py, 3, 0, 7); g.fill();
            chartHits.push({ x: px, y: py, flights: [p.f] });
        }
        g.restore();
        if (multi) legend(g, W, fr.T, series.map((s, i) => [SERIES_COLORS[i % SERIES_COLORS.length], s.label]));
        chartFrame = { ...fr, xlo, xhi, ylo, yhi };
    }
    let chartFrame = null;
    function paintBar(g, W, H, series, msg) {
        const c = CH.bar;
        const sv = series.map(s => s.flights.filter(f => !isDel(f)).map(f => ({ f, v: PM.metricValue(f, c.m, c.w) })).filter(x => x.v != null));
        const all = sv.flat().map(x => x.v);
        if (!all.length) return msg('No data for this metric');
        const bins = PM.histBins(all, c.n, c.manual ? +c.size : null, c.manual ? +c.start : null);
        const groups = c.series ? sv : [sv.flat()];
        const counts = groups.map(list => { const n = bins.map(() => []); for (const x of list) n[bins.index(x.v)].push(x.f); return n; });
        let [ylo, yhi] = range([0, ...counts.flat().map(l => l.length)], c.yAuto, c.yMin, c.yMax);
        ylo = Math.min(0, ylo);
        if (chartView) ({ y0: ylo, y1: yhi } = chartView);
        const title = series.length === 1 ? series[0].label : '';
        const multi = c.series && groups.length > 1;
        const fr = axisFrame(g, W, H, ylo, yhi, { ylab: 'Flights', xlab: `${mName(c.m)}: ${wName(c.w)}`, legend: multi, title });
        const bw = fr.pw / bins.length, gw = bw * 0.7 / groups.length;
        g.save(); g.beginPath(); g.rect(fr.L, fr.T, fr.pw, fr.ph); g.clip();
        counts.forEach((cnt, si) => cnt.forEach((fl, bi) => {
            if (!fl.length) return;
            const x0 = fr.L + bi * bw + bw * 0.15 + si * gw, y0 = fr.y(Math.max(0, ylo)), y1 = fr.y(fl.length);
            g.fillStyle = groups.length > 1 ? SERIES_COLORS[si % SERIES_COLORS.length] : '#0000ff';
            g.fillRect(x0, Math.min(y0, y1), gw, Math.abs(y1 - y0) || 1);
            chartHits.push({ x0, x1: x0 + gw, y0: Math.min(y0, y1), y1: Math.max(y0, y1), flights: fl });
        }));
        g.restore();
        g.fillStyle = '#000'; g.textAlign = 'center';
        const every = Math.max(1, Math.ceil(70 / bw));
        bins.forEach((b, i) => { if (i % every === 0) g.fillText(bins.label(i), fr.L + i * bw + bw / 2, fr.T + fr.ph + 14); });
        if (multi) legend(g, W, fr.T, series.map((s, i) => [SERIES_COLORS[i % SERIES_COLORS.length], s.label]));
        chartFrame = { ...fr, ylo, yhi };
    }
    function paintSpecial(g, W, H, series, msg) {
        const sp = SPECIAL.find(x => x.k === CH.special.k);
        if (!sp || sp.off) return msg('Choose a chart in Chart Settings.');
        const fl = series.flatMap(s => s.flights).filter(f => !isDel(f));
        const cat = f => sp.k === 'fixVsBin' ? (f.planOn ? hm(f.planOn).slice(0, 2) + '00' : null) : f.fixFirst || null;
        const hit = f => sp.k === 'holdVsFix' ? !!f.hold : !!(f.fixFirst && f.fixLast && f.fixChanged);
        const m = new Map();
        for (const f of fl) { const k = cat(f); if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(f); }
        const bars = [...m.entries()].map(([k, l]) => ({ k, l, v: 100 * l.filter(hit).length / l.length })).sort((a, b) => sp.k === 'fixVsBin' ? (a.k < b.k ? -1 : 1) : b.l.length - a.l.length).slice(0, 40);
        if (!bars.length) return msg('No data for this chart');
        let [ylo, yhi] = range([0, 100], CH.special.yAuto, CH.special.yMin, CH.special.yMax);
        if (chartView) ({ y0: ylo, y1: yhi } = chartView);
        const fr = axisFrame(g, W, H, ylo, yhi, { ylab: 'Percent of Flights', xlab: sp.k === 'fixVsBin' ? 'Filed Arrival Time Bin (Z)' : 'Filed Arrival Fix', title: sp.t });
        const bw = fr.pw / bars.length;
        bars.forEach((b, i) => {
            const x0 = fr.L + i * bw + bw * 0.15, y0 = fr.y(0), y1 = fr.y(b.v);
            g.fillStyle = '#0000ff'; g.fillRect(x0, Math.min(y0, y1), bw * 0.7, Math.abs(y1 - y0) || 1);
            chartHits.push({ x0, x1: x0 + bw * 0.7, y0: Math.min(y0, y1), y1: Math.max(y0, y1), flights: b.l });
            if (bw > 24) { g.fillStyle = '#000'; g.textAlign = 'center'; g.fillText(b.k.length > 6 ? b.k.slice(0, 6) : b.k, fr.L + i * bw + bw / 2, fr.T + fr.ph + 14); }
        });
        chartFrame = { ...fr, ylo, yhi };
    }
    // Zoom by dragging down-right, reset by dragging up-left, pan with the right button (guide
    // pp 102-104); click a dot and press Delete to delete its flight; double-click a dot or bar
    // for the Flight window, or a Flight List when a bar holds several flights (Figure 112).
    function wireChart(cv) {
        let drag = null, picked = null;
        const at = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
        const hitAt = (x, y) => chartHits.find(h => h.x0 != null ? x >= h.x0 && x <= h.x1 && y >= h.y0 - 2 && y <= h.y1 : Math.hypot(h.x - x, h.y - y) <= 4);
        cv.addEventListener('contextmenu', e => e.preventDefault());
        cv.addEventListener('mousedown', e => {
            const [x, y] = at(e);
            drag = { x, y, b: e.button, view: chartView || (chartFrame && { x0: chartFrame.xlo, x1: chartFrame.xhi, y0: chartFrame.ylo, y1: chartFrame.yhi }) };
            const h = hitAt(x, y);
            picked = h && h.flights.length === 1 ? h.flights[0] : null;
            cv.focus();
        });
        addEventListener('mouseup', e => {
            if (!drag || !chartFrame) { drag = null; return; }
            const [x, y] = at(e), d = drag, fr = chartFrame;
            drag = null;
            if (Math.abs(x - d.x) < 4 && Math.abs(y - d.y) < 4) return;
            const v = d.view || {};
            const xv = px => v.x0 + (px - fr.L) / fr.pw * (v.x1 - v.x0), yv = py => v.y0 + (fr.T + fr.ph - py) / fr.ph * (v.y1 - v.y0);
            if (d.b === 2) {
                const dx = (x - d.x) / fr.pw * (v.x1 - v.x0), dy = (y - d.y) / fr.ph * (v.y1 - v.y0);
                chartView = { x0: v.x0 - dx, x1: v.x1 - dx, y0: v.y0 + dy, y1: v.y1 + dy };
            } else if (x > d.x && y > d.y) {
                chartView = { x0: xv(d.x), x1: xv(x), y0: yv(y), y1: yv(d.y) };
                if (S.chartTab !== 'scatter') { chartView.x0 = v.x0; chartView.x1 = v.x1; }
            } else chartView = null;
            paintChart();
        });
        cv.addEventListener('keydown', e => {
            if (e.key === 'Delete' && picked) { e.preventDefault(); e.stopPropagation(); toggleFlightDel(picked); drawResults(); paintChart(); }
        });
        cv.addEventListener('dblclick', e => {
            const h = hitAt(...at(e));
            if (!h) return;
            if (h.flights.length === 1) openFlight(fKey(h.flights[0])); else flightList(h.flights);
        });
    }
    function flightList(fl) {
        const b = win('flist', 'Flight List', { rect: [0.35, 0.2, 0.3, 0.45] });
        b.innerHTML = `<div class="pt-dlg"><div class="pt-list" style="flex:1">${fl.map(f => `<div data-k="${esc(fKey(f))}">${esc(mdy(f.off || f.on) + ' ' + f.aid)}</div>`).join('')}</div></div>`;
        b.querySelectorAll('[data-k]').forEach(d => d.addEventListener('dblclick', () => openFlight(d.dataset.k)));
    }
    // Chart Settings (Figures 114, 115, 122, 125, 126): Data and Axis Scale tabs.
    function chartSettings() {
        const kind = S.chartTab;
        const title = kind === 'scatter' ? 'Settings - Scatter Plot' : kind === 'bar' ? 'Settings - Histogram' : 'Settings - Special Plot';
        const b = win('chset', title, { rect: [0.3, 0.1, 0.3, 0.6], dialog: true });
        const c = JSON.parse(JSON.stringify(CH[kind]));
        let tab = 'data';
        const metricSel = (id, cur) => `<select id="${id}">${CMET.map(([k, t, off]) => `<option value="${k}"${k === cur ? ' selected' : ''}${off ? ' disabled' : ''}>${esc(t)}</option>`).join('')}</select>`;
        const radios = (name, cur, dis) => WHICH.map(([k, t]) => `<label class="${dis ? 'off' : ''}"><input type="radio" name="${name}" value="${k}"${k === cur ? ' checked' : ''}${dis ? ' disabled' : ''}> ${t}</label>`).join('');
        const scale = (ax, lab, dis) => `<fieldset class="pt-fs"><legend>${lab}:</legend><label class="${dis ? 'off' : ''}"><input type="checkbox" id="${ax}Auto"${c[ax + 'Auto'] || dis ? ' checked' : ''}${dis ? ' disabled' : ''}> Automatic</label>
            <div class="pt-row">Minimum: <input id="${ax}Min" value="${esc(c[ax + 'Min'])}"${c[ax + 'Auto'] || dis ? ' disabled' : ''}></div>
            <div class="pt-row">Maximum: <input id="${ax}Max" value="${esc(c[ax + 'Max'])}"${c[ax + 'Auto'] || dis ? ' disabled' : ''}></div></fieldset>`;
        const read = () => {
            const v = id => b.querySelector('#' + id);
            const r = n => (b.querySelector(`input[name=${n}]:checked`) || {}).value;
            if (tab === 'data') {
                if (kind === 'scatter') { c.y = v('cY').value; c.yw = r('yw') || c.yw; c.x = v('cX').value; c.xw = r('xw') || c.xw; }
                if (kind === 'bar') { c.m = v('cM').value; c.w = r('mw') || c.w; c.n = Math.max(1, Math.min(100, +v('cN').value || 10)); c.manual = v('cMan').value === 'manual'; c.size = v('cSize').value; c.start = v('cStart').value; c.series = v('cSer').checked; }
                if (kind === 'special') c.k = v('cSp').value;
            } else {
                for (const ax of ['y', 'x']) if (v(ax + 'Auto') && !v(ax + 'Auto').disabled) { c[ax + 'Auto'] = v(ax + 'Auto').checked; c[ax + 'Min'] = v(ax + 'Min').value; c[ax + 'Max'] = v(ax + 'Max').value; }
            }
        };
        const draw = () => {
            let pane;
            if (tab === 'data') {
                if (kind === 'scatter') {
                    const xIsDate = XDATE.some(x => x[0] === c.x);
                    pane = `<fieldset class="pt-fs"><legend>Y-Axis:</legend>${metricSel('cY', c.y)}${radios('yw', c.yw)}</fieldset>
                        <fieldset class="pt-fs"><legend>X-Axis:</legend><select id="cX">${XDATE.map(([k, t]) => `<option value="${k}"${k === c.x ? ' selected' : ''}>${t}</option>`).join('')}
                        ${CMET.map(([k, t, off]) => `<option value="${k}"${k === c.x ? ' selected' : ''}${off ? ' disabled' : ''}>${t}</option>`).join('')}</select>${radios('xw', c.xw, xIsDate)}</fieldset>`;
                } else if (kind === 'bar') {
                    pane = `<fieldset class="pt-fs"><legend>Data:</legend>${metricSel('cM', c.m)}${radios('mw', c.w)}</fieldset>
                        <fieldset class="pt-fs"><legend>Bin Settings:</legend><div class="pt-row">Number of Bins: <input id="cN" value="${c.n}" style="width:40px"></div>
                        <div class="pt-row">Bin Sizes: <select id="cMan"><option value="auto">Automatic</option><option value="manual"${c.manual ? ' selected' : ''}>Manual</option></select></div>
                        <div class="pt-row">Bin Size: <input id="cSize" value="${esc(c.size)}" style="width:60px"> Start Value: <input id="cStart" value="${esc(c.start)}" style="width:60px"></div></fieldset>
                        <label><input type="checkbox" id="cSer"${c.series ? ' checked' : ''}> Plot Rows As Separate Series</label>`;
                } else {
                    const sp = SPECIAL.find(x => x.k === c.k);
                    pane = `<fieldset class="pt-fs" style="flex:1"><legend>Data:</legend><select id="cSp" size="9" style="width:100%">${SPECIAL.map(x => `<option value="${x.k}"${x.k === c.k ? ' selected' : ''}${x.off ? ' disabled' : ''}>${esc(x.t)}</option>`).join('')}</select>
                        <div class="pt-desc" style="margin-top:6px">${esc(sp ? sp.d || '' : '')}</div></fieldset>`;
                }
            } else pane = scale('y', 'Y Axis') + (kind === 'scatter' ? scale('x', 'X Axis', XDATE.some(x => x[0] === c.x)) : '');
            b.innerHTML = `<div class="pt-dlg"><div class="pt-tabs"><span data-t="data">Data</span><span data-t="axis">Axis Scale</span></div>
                <div class="pt-tabpane pt-chs">${pane}</div><div class="btns"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
            b.querySelectorAll('.pt-tabs span').forEach(s => { s.classList.toggle('cur', s.dataset.t === tab); s.onclick = () => { read(); tab = s.dataset.t; draw(); }; });
            const cx = b.querySelector('#cX'); if (cx) cx.onchange = () => { read(); draw(); };
            const cs = b.querySelector('#cSp'); if (cs) cs.onchange = () => { read(); draw(); };
            for (const ax of ['y', 'x']) { const a = b.querySelector('#' + ax + 'Auto'); if (a) a.onchange = () => { b.querySelector('#' + ax + 'Min').disabled = b.querySelector('#' + ax + 'Max').disabled = a.checked; }; }
            b.querySelector('[data-b=ok]').onclick = () => { read(); CH[kind] = c; saveCharts(); chartView = null; closeWin('chset'); paintChart(); };
            b.querySelector('[data-b=cancel]').onclick = () => closeWin('chset');
        };
        draw();
    }

    // ---- Search Results Map (guide pp. 120-146; drawing in poet-map.js) ----
    // Tracks shown: every flight listed under an opened row, plus selected flight rows (guide
    // p. 120), less deleted flights (p. 81). Flown tracks come from the ERAM replay recording.
    let mapObj = null;
    S.trk = new Map();          // fKey -> { state, p } from /api/tfm/postops/tracks
    S.trkHist = null;
    let trkTimer = null, trkBusy = false;
    function drawMap() {
        if (!window.PoetMap) return;
        const body = win('map', `Search${S.n}: Results - Map`, { rect: [0.4, 0.5, 0.6, 0.5] });
        if (!mapObj || !body.contains(mapObj.el)) {
            mapObj = window.PoetMap.create(body, {
                popup, close: closeWin, pick: pickFromMap,
                dialog: (id, title, rect) => win(id, title, { rect }),
                title: () => `Search${S.n} Map`,
            });
            mapObj.el = body.firstChild;
        }
        mapObj.M.autoZoom = props.autoZoom;
        if (!mapObj.inited) { mapObj.inited = true; mapObj.M.route.filed.show = props.showFiled; mapObj.M.route.flown.show = props.showFlown; }
        updateMap();
    }
    function mapFlights() {
        if (!S.res) return [];
        const out = new Map();
        for (const r of visibleRows()) if (r.kind === 'flight') out.set(fKey(r.flight), r.flight);
        for (const r of S.sel) if (r.startsWith('f:')) { const f = findFlight(r.slice(2)); if (f) out.set(r.slice(2), f); }
        return [...out.values()].filter(f => !isDel(f));
    }
    function updateMap() {
        if (!mapObj) return;
        const fl = mapFlights();
        const now = Date.now();
        const want = fl.filter(f => { const t = S.trk.get(fKey(f)); return !t || (t.next && now >= t.next); });
        if (want.length && !trkBusy) fetchTracks(want);
        if (mapObj.M.route.filed.show) {
            const wantR = fl.filter(f => !S.rte.has(fKey(f)));
            if (wantR.length && !rteBusy) fetchRoutes(wantR);
        }
        const shown = [], none = { before: 0, none: 0, wait: 0 };
        for (const f of fl) {
            const t = S.trk.get(fKey(f)), r = S.rte.get(fKey(f)), k = fKey(f);
            const fp = r && r.filed ? tri(r.filed) : null;
            if ((t && t.p) || fp) shown.push({ key: k, label: `${mdy(f.off || f.on)} ${f.aid}`, p: t && t.p, t0: t && t.t0, t: t && t.t, f: fp, a: r && r.amended ? tri(r.amended) : null,
                aid: f.aid, dep: f.dep, arr: f.arr, type: f.type,
                sel: S.sel.has('f:' + k), hl: S.hl && S.hl.k === k ? S.hl.kind : null });
            if (!t || t.state === 'pending') none.wait++;
            else if (t.state === 'before') none.before++;
            else if (!t.p) none.none++;
        }
        mapObj.setTracks(shown);
        mapObj.setHistory(histText(fl.length, shown.length, none));
    }
    // Where the recorded history ends, said on the map (the real tool has years of ETMS tracks).
    function histText(n, shown, none) {
        const h = S.trkHist;
        const at = t => t ? `${mdy(t)} ${hm(t)}Z` : '';
        let t = h ? `Flown tracks recorded ${at(h.first)} to ${at(h.last)}` : (S.trkHistKnown ? 'No flown tracks recorded' : '');
        if (n) {
            t += ` | ${shown} of ${n} flights drawn`;
            if (none.wait) t += `, ${none.wait} loading`;
            if (none.before) t += `, ${none.before} before the recording starts`;
            if (none.none) t += `, ${none.none} with no recorded track`;
        }
        return t;
    }
    // A leg whose hours are recorded but not yet indexed comes back pending (the server indexes a
    // couple of hours per request), or partial while its last hour is still being recorded; both
    // are asked for again later, a pending one every 5 s up to 60 times.
    // Filed routes for the Map (Show Filed Route): resolved points come as lat/lon pairs (x1e5);
    // the map takes the track layout, triples with altitude.
    S.rte = new Map();
    let rteBusy = false;
    const TRI = new WeakMap();
    function tri(x) {
        if (!x || !x.p || x.p.length < 4) return null;
        let a = TRI.get(x);
        if (!a) { a = []; for (let i = 0; i + 1 < x.p.length; i += 2) a.push(x.p[i], x.p[i + 1], 0); TRI.set(x, a); }
        return a;
    }
    async function fetchRoutes(list) {
        rteBusy = true;
        const batch = list.slice(0, 300);
        try {
            const r = await fetch('/api/tfm/postops/routes', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ flights: batch.map(f => ({ aid: f.aid, dep: f.dep, arr: f.arr, off: f.off, on: f.on, filed: f.filed, route: f.route })) }),
            });
            const d = await r.json();
            for (const x of d.routes || []) S.rte.set(fKey(batch[x.i]), { filed: x.filed, amended: x.amended });
        } catch { /* left unasked; drawn without filed routes */ }
        for (const f of batch) if (!S.rte.has(fKey(f))) S.rte.set(fKey(f), {});
        rteBusy = false;
        if (list.length > batch.length) setTimeout(updateMap, 50);
        updateMap();
    }
    async function fetchTracks(list) {
        trkBusy = true;
        const batch = list.slice(0, 300);
        let soonest = list.length > batch.length ? 500 : Infinity;
        try {
            const r = await fetch('/api/tfm/postops/tracks', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ flights: batch.map(f => ({ aid: f.aid, dep: f.dep, arr: f.arr, off: f.off, on: f.on })) }),
            });
            const d = await r.json();
            S.trkHistKnown = true;
            S.trkHist = d.history || null;
            for (const t of d.tracks || []) {
                const k = fKey(batch[t.i]), old = S.trk.get(k), tries = (old && old.tries || 0) + 1;
                let wait = 0;
                if (t.state === 'pending' && tries < 60) wait = d.pendingHours > 0 ? 5000 : 30000;
                else if (t.state === 'partial' && tries < 40) wait = 120000;
                S.trk.set(k, { state: t.state === 'pending' && !wait ? 'none' : t.state, p: t.p, t0: t.t0, t: t.t, tries, next: wait ? Date.now() + wait : 0 });
                if (wait) soonest = Math.min(soonest, wait);
            }
        } catch {
            for (const f of batch) if (!S.trk.has(fKey(f))) S.trk.set(fKey(f), { state: 'none', p: null });
        }
        trkBusy = false;
        if (isFinite(soonest)) { clearTimeout(trkTimer); trkTimer = setTimeout(updateMap, soonest + 50); }
        updateMap();
    }
    function pickFromMap(key, additive) {
        if (!additive) S.sel.clear();
        S.sel.add('f:' + key);
        showSel();
        const tr = wins.table && wins.table.querySelector(`tr[data-r="${CSS.escape('f:' + key)}"]`);
        if (tr) tr.scrollIntoView({ block: 'nearest' });
    }

    // ---- Routes window (Figure 128; colors Figure 130) ----
    const ROUTE_COLORS = [['#000000', 'Black'], ['#048204', 'Green'], ['#ff00ff', 'Magenta'], ['#0000ff', 'Blue'], ['#ff0000', 'Red'],
        ['#800080', 'Purple'], ['#ff8000', 'Orange'], ['#008080', 'Teal'], ['#ffffff', 'White'], ['rainbow', 'Rainbow']];
    function routesDialog() {
        if (!mapObj) { if (S.res) drawMap(); else return alertBox('Routes', 'Routes apply to the Search Results Map. Run a search first.'); }
        const M = mapObj.M, sel = mapFlights().filter(f => S.sel.has('f:' + fKey(f)));
        const b = win('routes', 'Routes...', { rect: [0.36, 0.18, 0.26, 0.3], dialog: true });
        const opts = cur => ROUTE_COLORS.map(([v, t]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${t}</option>`).join('');
        const sw = (c, w) => c === 'rainbow' ? 'background:linear-gradient(90deg,red,orange,yellow,green,blue,violet);height:' + Math.max(1, w) + 'px'
            : `border-top:${Math.max(1, w)}px solid ${c}`;
        const box = (k, label, r, off) => `<fieldset class="pm-rt${off ? ' off' : ''}"><label><input type="checkbox" id="rt_${k}_s"${r.show ? ' checked' : ''}${off ? ' disabled' : ''}>${label}</label>
            <div class="r">Width: <input id="rt_${k}_w" type="number" min="1" max="8" value="${r.width}"${off ? ' disabled' : ''}>
            Color: <select id="rt_${k}_c"${off ? ' disabled' : ''}>${opts(r.color)}</select></div>
            <div class="r">Preview: <i id="rt_${k}_p" style="${sw(r.color, r.width)}"></i></div></fieldset>`;
        b.innerHTML = `<div class="pt-dlg"><div>${esc(sel.length === 1 ? `${mdy(sel[0].off || sel[0].on)} ${sel[0].aid}` : `${mapFlights().length} flights`)}</div>
            ${box('filed', 'Show Filed Route', M.route.filed, false)}${box('flown', 'Show Flown Route', M.route.flown, false)}
            <div class="btns"><button class="pt-btn" data-b="def" style="margin-right:auto">Defaults</button><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
        const q = (k, x) => b.querySelector(`#rt_${k}_${x}`);
        const pv = k => q(k, 'p').setAttribute('style', sw(q(k, 'c').value, +q(k, 'w').value || 1));
        for (const k of ['filed', 'flown']) { q(k, 'c').onchange = () => pv(k); q(k, 'w').oninput = () => pv(k); }
        const DEF = { filed: [2, '#048204'], flown: [1, '#000000'] };
        b.querySelector('[data-b=def]').onclick = () => {
            for (const k of ['filed', 'flown']) { q(k, 's').checked = true; q(k, 'w').value = DEF[k][0]; q(k, 'c').value = DEF[k][1]; pv(k); }
        };
        b.querySelector('[data-b=ok]').onclick = () => {
            for (const k of ['filed', 'flown']) M.route[k] = { show: q(k, 's').checked, width: Math.max(1, Math.min(8, +q(k, 'w').value || 1)), color: q(k, 'c').value };
            closeWin('routes'); updateMap();
        };
        b.querySelector('[data-b=cancel]').onclick = () => closeWin('routes');
    }

    // ---- Notes (guide p 69, Figure 73): saved with the search, shown when it is opened ----
    function noteWindow(show) {
        const b = win('note', 'NOTE(1)', { rect: [0.6, 0.06, 0.24, 0.2], cls: 'pt-note' });
        b.innerHTML = `<textarea class="pt-notetext" spellcheck="false"></textarea>`;
        const t = b.firstChild;
        t.value = S.note || '';
        t.oninput = () => { S.note = t.value; };
        if (!show) t.focus();
    }

    // ---- Saving and opening searches (guide pp 70-73): .sch files ----
    // The real file holds the results; this one holds the search and what was done to its results
    // (deleted, reinstated, opened, selected, sub-grouped, combined), and the search runs again
    // against the recorder when the file is opened.
    function snapshot() {
        return { ...tplOf(), poet: 'sch', v: 1, name: S.name, metrics: S.metrics.slice(), note: S.note,
            deleted: [...S.deleted], reinst: [...S.reinst], open: [...S.open], sel: [...S.sel], subOf: S.subOf,
            combined: S.combined.map(c => ({ id: c.id, name: c.name, flights: c.flights })), charts: CH };
    }
    function applySaved(s) {
        S.deleted = new Set(s.deleted || []); S.reinst = new Set(s.reinst || []); S.open = new Set(s.open || ['all']);
        S.sel = new Set(s.sel || []); S.subOf = s.subOf || {}; S.combined = Array.isArray(s.combined) ? s.combined : [];
        for (const r of S.open) if (r.startsWith('g:')) ensureFlights(r.slice(2)).then(() => { drawResults(); paintChart(); });
    }
    function saveSearch(as) {
        if (!S.res) return alertBox('POET', 'Run a search first: a search is saved from the Search Results display.');
        const go = name => { S.name = name; const cur = S.searches[S.searches.length - 1]; if (cur) cur.name = name; download(name + '.sch', JSON.stringify(snapshot()), 'application/json'); status(`Saved ${name}.sch`); };
        if (!as && S.name) return go(S.name);
        namePrompt('Save As', 'File name:', S.name || 'Search ' + S.n, n => go(n.replace(/\.sch$/i, '')));
    }
    function openSearch() {
        pickFile('.sch,.json', (s, fname) => {
            if (s.poet !== 'sch') throw new Error();
            applyTemplate(s);
            if (Array.isArray(s.metrics)) S.metrics = s.metrics.filter(k => MET[k] && !MET[k].off);
            if (!S.metrics.length) S.metrics = ['air'];
            if (s.charts) Object.assign(CH, s.charts);
            S.note = s.note || '';
            S.name = s.name || fname.replace(/\.(sch|json)$/i, '');
            runSearch(s);
        });
    }

    // ---- History (guide pp 78-79, Figure 84) ----
    function historyWindow() {
        const b = win('history', 'History (Double Click to Open)', { rect: [0.02, 0.06, 0.2, 0.5] });
        b.innerHTML = `<div class="pt-list pt-tree" style="height:100%;box-sizing:border-box">${S.searches.map((s, i) =>
            `<div data-h="${i}" data-w="b">${esc(s.name)}</div><div class="i" data-h="${i}" data-w="r">Results</div>`
            + s.flights.map(f => `<div class="i ii" data-h="${i}" data-w="f" data-k="${esc(f.k)}">${esc(f.label)}</div>`).join('')).join('') || '<div class="dis">No searches run yet.</div>'}</div>`;
        b.querySelectorAll('[data-h]').forEach(d => d.addEventListener('dblclick', () => {
            const s = S.searches[+d.dataset.h];
            if (d.dataset.w === 'b') { applyTemplate(s.tpl); S.tab = 'crit'; showPage(S.mode === 'airspace' ? 'airspace' : 'flight'); return; }
            showSearch(s);
            if (d.dataset.w === 'f') openFlight(d.dataset.k);
        }));
    }
    // Back to an earlier search's results, as History does.
    function showSearch(s) {
        if (S.res === s.res) { drawResults(); return; }
        applyTemplate(s.tpl); S.metrics = s.metrics.slice();
        S.n = s.n; S.res = s.res; S.desc = s.desc; S.name = s.name.startsWith('Search') ? null : s.name;
        S.sel.clear(); S.deleted.clear(); S.reinst.clear(); S.open = new Set(['all']); S.groupFlights = {}; S.subOf = {}; S.combined = []; chartView = null;
        for (const k of ['table', 'chart', 'map']) closeWin(k);
        drawResults(true);
    }

    // ---- POET Properties (Edit menu; Figures 77, 78) ----
    function propertiesDialog() {
        const b = win('props', 'POET Properties', { rect: [0.3, 0.15, 0.34, 0.52], dialog: true });
        const p = { ...props };
        let tab = 'gen';
        const draw = () => {
            const gen = `<div class="pt-props"><label>Search Type:<select disabled><option>Default</option></select></label><hr>
                <label>Default Minimum Number of Flight Instances:<input id="pMin" value="${p.minInst}"></label>
                <label>Default Performance Metric:<select id="pMet">${METRICS.filter(m => !m.off).map(m => `<option value="${m.k}"${m.k === p.metric ? ' selected' : ''}>${m.t}</option>`).join('')}</select></label>
                <label class="off">Logging Level:<input value="${p.logLevel}" disabled></label>
                <label>Bin Size for Time Data (mins.):<input id="pBin" value="${p.bin}"></label>
                <label>Auto Zoom To Fit Tracks:<select id="pZoom"><option value="1"${p.autoZoom ? ' selected' : ''}>Yes</option><option value="0"${p.autoZoom ? '' : ' selected'}>No</option></select></label>
                <label>Display Message History<input type="checkbox" id="pMsg"${p.msgHist ? ' checked' : ''}></label></div>`;
            const rts = `<div class="pt-props"><div>Default Route Display for Low Level Flights:</div>
                <fieldset class="pm-rt"><label><input type="checkbox" id="pFiled"${p.showFiled ? ' checked' : ''}> Show Filed Route</label></fieldset>
                <fieldset class="pm-rt"><label><input type="checkbox" id="pFlown"${p.showFlown ? ' checked' : ''}> Show Flown Route</label></fieldset>
                <div><button class="pt-btn" disabled>Additional Route Settings...</button></div></div>`;
            b.innerHTML = `<div class="pt-dlg"><div class="pt-tabs"><span data-t="gen">General</span><span data-t="rts">Routes</span></div>
                <div class="pt-tabpane">${tab === 'gen' ? gen : rts}</div><div class="btns"><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
            const read = () => {
                const v = id => b.querySelector('#' + id);
                if (v('pMin')) { p.minInst = Math.max(1, +v('pMin').value || 1); p.metric = v('pMet').value; p.bin = Math.max(5, Math.min(1440, +v('pBin').value || 60)); p.autoZoom = v('pZoom').value === '1'; }
                if (v('pFlown')) { p.showFlown = v('pFlown').checked; p.showFiled = v('pFiled').checked; }
                if (v('pMsg')) p.msgHist = v('pMsg').checked;
            };
            b.querySelectorAll('.pt-tabs span').forEach(s => { s.classList.toggle('cur', s.dataset.t === tab); s.onclick = () => { read(); tab = s.dataset.t; draw(); }; });
            b.querySelector('[data-b=ok]').onclick = () => {
                read(); Object.assign(props, p); store.set('props', props); closeWin('props');
                if (mapObj) { mapObj.M.autoZoom = props.autoZoom; mapObj.M.route.flown.show = props.showFlown; mapObj.M.route.filed.show = props.showFiled; updateMap(); }
            };
            b.querySelector('[data-b=cancel]').onclick = () => closeWin('props');
        };
        draw();
    }

    // ---- Exports (File menu, Figure 108; guide pp 87, 99-101, 123) ----
    function tableRowsForExport(raw) {
        const head = ['Row', 'Flights Included', 'Flights Deleted', 'Performance Metric', 'Planned', 'Actual', 'Difference (Actual - Planned)', '%'];
        const out = [head];
        const push = (label, c) => S.metrics.forEach((m, i) => out.push([i ? '' : label, i ? '' : c.inc, i ? '' : c.del, MET[m].lab, ...c.m[i]]));
        if (!raw) {
            for (const r of visibleRows()) if (r.kind !== 'note') push('  '.repeat(r.depth) + r.label, rowCells(r));
            return out;
        }
        // Raw data: every flight, under its group, whether or not it was expanded.
        const byKey = new Map();
        for (const f of allLoadedFlights()) { if (!byKey.has(f.key)) byKey.set(f.key, []); byKey.get(f.key).push(f); }
        for (const [k, fl] of byKey) for (const f of fl) push(`${k} / ${mdy(f.off || f.on)} ${f.aid}`, rowCells({ kind: 'flight', flight: f }));
        return out;
    }
    function exportTable(how) {
        if (!S.res) return alertBox('POET', 'Run a search first.');
        const name = (S.name || 'Search' + S.n);
        if (how === 'html') {
            const rows = tableRowsForExport(false);
            const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(name)}</title><style>body{font:12px Tahoma,sans-serif}table{border-collapse:collapse}td,th{border:1px solid #999;padding:1px 4px;white-space:pre}</style></head><body>
                <h3>${esc(name)}: Results - Table</h3><p>${esc(S.desc)}</p><table><tr>${rows[0].map(h => `<th>${esc(h)}</th>`).join('')}</tr>
                ${rows.slice(1).map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
            return download(name + '.htm', html, 'text/html');
        }
        download(name + (how === 'raw' ? '_raw' : '') + '.csv', PM.csv(tableRowsForExport(how === 'raw')), 'text/csv');
        if (how === 'raw' && S.res.total > allLoadedFlights().length) status(`Exported the ${allLoadedFlights().length} loaded flights of ${S.res.total}.`);
    }
    function exportChart() {
        if (!chartCanvas) return alertBox('POET', 'There is no chart to export.');
        chartCanvas.toBlob(b => download(`${S.name || 'Search' + S.n}_chart.jpg`, b), 'image/jpeg', 0.92);
    }
    function exportInstance() {
        const id = activeWin && activeWin.startsWith('fl:') ? activeWin : Object.keys(wins).reverse().find(k => k.startsWith('fl:'));
        const f = id && findFlight(id.slice(3));
        if (!f) return;
        const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(f.aid)}</title><style>body{font:12px Tahoma,sans-serif}table{border-collapse:collapse}td,th{border:1px solid #999;padding:1px 4px}</style></head><body>
            <h3>${esc(mdy(f.off || f.on) + ' ' + f.aid)}</h3><h4>General Information</h4><table>${flightGI(f).map(([a, b]) => `<tr><th align="right">${esc(a)}</th><td>${esc(b)}</td></tr>`).join('')}</table>
            <h4>Performance Metrics</h4>${flightPMTable(f)}</body></html>`;
        download(`${mdy(f.off || f.on).replace(/\//g, '')}${f.aid}.htm`, html, 'text/html');
    }

    // ---- Menus ----
    const hasFlightWin = () => Object.keys(wins).some(k => k.startsWith('fl:'));
    const MENUS = {
        file: () => [['New Search\tCtrl+N', () => newSearch()], ['Open Search\tCtrl+O', openSearch], '-',
            ['Save\tCtrl+S', S.res ? () => saveSearch(false) : null], ['Save As...', S.res ? () => saveSearch(true) : null], '-',
            ['Print...\tCtrl+P', () => print()], '-',
            ['Export Table As HTML...', S.res ? () => exportTable('html') : null], ['Export Table As CSV...', S.res ? () => exportTable('csv') : null],
            ['Export Table (raw data only) As CSV...', S.res ? () => exportTable('raw') : null], ['Export Chart As JPEG...', chartCanvas ? exportChart : null],
            ['Export Map As GIF...', mapObj && wins.map ? () => mapObj.exportGif() : null], ['Export Instance As HTML...', hasFlightWin() ? exportInstance : null], '-', ['Exit', exitPoet]],
        edit: () => [['Delete', S.res && S.sel.size ? deleteSelected : null], ['Insert Note', () => noteWindow()],
            ['Remove Subgroupings', S.res && S.sel.size ? removeSubgroupings : null], '-', ['POET Properties...', propertiesDialog]],
        view: () => [['Toolbar', () => toggleBar('toolbar'), S.toolbar], ['Status Bar', () => toggleBar('statusbar'), S.statusbar], '-', ['History', historyWindow], '-',
            ['Performance Metrics...', metricsDialog], ['Data Mining...', miningDialog], ['Routes...', routesDialog]],
        go: () => [['Back', S.histAt > 0 ? back : null], ['Forward', S.histAt < S.hist.length - 1 ? fwd : null], '-', ['Home', () => showPage('home')]],
        report: () => [['Summary Reports...', () => showPage('summary')]],
        tools: () => [['Data Viewers', () => { const r = $('menubar').querySelector('[data-m=tools]').getBoundingClientRect(); dataViewersMenu(r.left + 120, r.bottom); }, false, true]],
        window: () => [['Default Window Arrangement', () => arrange('default')], ['Cascade', () => arrange('cascade')],
            ['Tile Horizontal', () => arrange('horiz')], ['Tile Vertical', () => arrange('vert')], '-',
            ...visible().map(k => [wins[k].querySelector('.t').textContent, () => { wins[k].classList.remove('min'); focusWin(k); }])],
        help: () => [['POET Help', null], ['About POET', () => alertBox('About POET', 'POET 2.2 (replica). Post-ops data from this site\'s TFMS recorder.')]],
    };
    const menuEl = $('menu');
    let menuOpen = null;
    function openMenu(name, anchor) {
        const r = anchor.getBoundingClientRect();
        popup(MENUS[name](), r.left, r.bottom, anchor);
        menuOpen = name;
    }
    // A drop-down or pop-up menu of [label (a tab before the shortcut), action or null when grayed,
    // checked, has submenu] items and '-' separators. The Map window's own menu uses it too.
    function popup(items, x, y, anchor) {
        closeMenu();
        if (anchor) anchor.classList.add('open');
        menuEl.innerHTML = items.map((it, i) => {
            if (it === '-') return '<div class="sep"></div>';
            const [t, key] = String(it[0]).split('\t');
            return `<div data-i="${i}" class="${it[1] ? '' : 'dis'} ${it[2] ? 'chk' : ''} ${it[3] ? 'sub' : ''}">${esc(t)}${key ? `<span class="key">${esc(key)}</span>` : ''}</div>`;
        }).join('');
        menuEl.querySelectorAll('[data-i]').forEach(d => d.addEventListener('click', () => {
            const it = items[+d.dataset.i];
            if (!it[1]) return;
            closeMenu(); it[1]();
        }));
        menuEl.style.left = x + 'px'; menuEl.style.top = y + 'px';
        menuEl.hidden = false;
        const mr = menuEl.getBoundingClientRect();
        if (mr.right > innerWidth) menuEl.style.left = Math.max(0, innerWidth - mr.width - 2) + 'px';
        if (mr.bottom > innerHeight) menuEl.style.top = Math.max(0, y - mr.height) + 'px';
    }
    function closeMenu() {
        menuEl.hidden = true; menuOpen = null;
        document.querySelectorAll('#menubar span, .pm-menubar span').forEach(s => s.classList.remove('open'));
    }
    document.querySelectorAll('#menubar span').forEach(s => {
        s.addEventListener('mousedown', e => { e.stopPropagation(); if (menuOpen === s.dataset.m) closeMenu(); else openMenu(s.dataset.m, s); });
        s.addEventListener('mouseenter', () => { if (menuOpen && menuOpen !== s.dataset.m) openMenu(s.dataset.m, s); });
    });
    menuEl.addEventListener('mousedown', e => e.stopPropagation());
    addEventListener('mousedown', closeMenu);

    function toggleBar(k) {
        S[k] = !S[k];
        $(k).classList.toggle('off', !S[k]);
        if (S.res) setTimeout(paintChart, 0);
    }
    function back() { if (S.histAt > 0) showPage(S.hist[--S.histAt], false); }
    function fwd() { if (S.histAt < S.hist.length - 1) showPage(S.hist[++S.histAt], false); }
    function newSearch() { S.tab = 'crit'; S.name = null; showPage('flight'); }
    function exitPoet() {
        if (window.WsHost && window.WsHost.close) window.WsHost.close(window);
        else location.href = '/';
    }
    $('appClose').onclick = exitPoet;

    const TOOL = { back, fwd, new: newSearch, print: () => print(), metrics: metricsDialog, routes: routesDialog, history: historyWindow,
        open: openSearch, save: () => saveSearch(false), note: () => noteWindow(), mining: miningDialog, combine: combineDialog };
    document.querySelectorAll('#toolbar button').forEach(b => b.addEventListener('click', () => { const f = TOOL[b.dataset.t]; if (f) f(); }));
    addEventListener('keydown', e => {
        const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
        if (e.key === 'Delete' && !typing) { e.preventDefault(); deleteSelected(); }
        if (e.key === 'Escape') { closeMenu(); if (searchAbort) searchAbort.abort(); }
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !typing) {
            const k = e.key.toLowerCase();
            const act = { n: newSearch, o: openSearch, s: () => saveSearch(false), p: () => print() }[k];
            if (act) { e.preventDefault(); act(); }
        }
    });
    addEventListener('resize', () => { for (const k in wins) if (wins[k].dataset.max) { delete wins[k].dataset.max; toggleMax(k); } });

    // ---- Start: POET Home, or a shared search from the URL ----
    (async () => {
        try {
            const d = await (await fetch('/api/tfm/postops?info=1')).json();
            if (d.available) S.avail = d.available;
            if (d.enabled === false) status('Post-ops recorder is off.');
        } catch { /* Home still opens */ }
        showPage('home', false);
        if ([...CRITK, 'from', 'by'].some(k => qp.get(k))) runSearch();
    })();
})();
