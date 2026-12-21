'use strict';
// POET v2.2 replica (POET v2.2 User Guide). Data: /api/tfm/postops (PostOpsRecorder). The sources
// and deviations of every part are in docs/fidelity/postops.md.
(function () {
    const $ = id => document.getElementById(id);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const mdi = $('mdi');
    const hm = t => t ? String(t).slice(11, 16).replace(':', '') : '';
    const mdy = t => t ? `${String(t).slice(5, 7)}/${String(t).slice(8, 10)}/${String(t).slice(0, 4)}` : '';
    const f1 = v => v == null ? '' : Number(v).toFixed(1);
    const pct = v => v == null || !isFinite(v) ? '' : Number(v).toFixed(1) + '%';

    // ---- Metrics (guide "Available FAA Performance Metrics", Figure 93 order) ----
    const METRICS = [
        { k: 'edct', t: 'EDCT', lab: 'EDCT(%)' },
        { k: 'dist', t: 'Distance', lab: 'Distance(miles)', off: true },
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
        { h: 'Arrival Time Bin', items: [{ k: 'hour', t: 'Actual ON (60 min)' }] },
        { h: 'Fix', items: [{ k: 'fix', t: 'ETMS Final Arrival Fix' }] },
    ];
    const GNAME = {};
    for (const g of GROUPS) for (const i of g.items) GNAME[i.k] = g.h + ': ' + i.t;

    // ---- State ----
    const qp = new URLSearchParams(location.search);
    const S = {
        crit: { carrier: qp.get('carrier') || '', dep: qp.get('dep') || '', arr: qp.get('arr') || '', aid: qp.get('aid') || '',
            type: qp.get('type') || '', from: qp.get('from') || '', to: qp.get('to') || '', min: +(qp.get('min') || 1) || 1 },
        by: (qp.get('by') || 'dep,arr').split(',').filter(k => GNAME[k]).slice(0, 3),
        metrics: (qp.get('m') || 'air').split(',').filter(k => MET[k] && !MET[k].off),
        page: 'home', hist: ['home'], histAt: 0, tab: 'crit', sumRep: null, avail: null,
        n: 0, res: null, sel: new Set(), deleted: new Set(), open: new Set(), groupFlights: {}, chartTab: 'scatter',
        toolbar: true, statusbar: true,
    };
    if (!S.by.length) S.by = ['arr'];
    if (!S.metrics.length) S.metrics = ['air'];

    function status(t, busy) { $('status').textContent = t; $('led').classList.toggle('busy', !!busy); }

    // ---- Child windows ----
    const wins = {};
    let zTop = 10;
    function win(id, title, opts = {}) {
        let w = wins[id];
        if (!w) {
            w = document.createElement('div');
            w.className = 'pt-cw';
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
    function focusWin(id) {
        for (const k in wins) wins[k].classList.toggle('active', k === id);
        wins[id].style.zIndex = ++zTop;
    }
    function closeWin(id) {
        const w = wins[id];
        if (!w) return;
        w.remove();
        delete wins[id];
        if (id === 'chart') chartCanvas = null;
        if (id === 'map') mapObj = null;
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
        const title = page === 'flight' ? 'POET Home - Search' + (S.n + 1) : page === 'summary' ? 'POET Home - Report' + (S.n + 1) : 'POET Home - Search' + (S.n + 1);
        const body = win('home', title, { rect: [0, 0, 1, 1], noClose: true });
        const nav = [
            ['home', 'Home'], ['summary', 'Summary Reports'], [null, 'Searches'], ['flight', 'Flight-Based', 'sub'],
            ['airspace', 'Airspace-Based', 'sub off'], ['charts', 'Advanced Charts', 'off'], ['bugs', 'Bug Reports', 'off'], ['exit', 'Exit POET'],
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
        if (page === 'flight') renderBuilder(pg);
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
            <p><b>Airspace-Based Searches</b>, <b>Advanced Charts</b> and <b>Bug Reports</b> are not available here.</p>
            <p style="color:#404040">Legs are recorded from TFMS once a minute; planned times are TFMS's original
            departure and arrival times, not ETMS-modeled times.</p></div>`;
    }

    // ---- Flight-Based Search Builder (Figures 38, 39, 54) ----
    function searchText() {
        const c = S.crit, p = [`MinInstsForFlt: ${c.min}`];
        if (c.carrier) p.push('Airline: ' + c.carrier.replace(/,/g, ', '));
        if (c.dep) p.push('DptApt: ' + c.dep.replace(/,/g, ', '));
        if (c.arr) p.push('ArrApt: ' + c.arr.replace(/,/g, ', '));
        if (c.aid) p.push('CallSign: ' + c.aid.replace(/,/g, ', '));
        if (c.type) p.push('AcType: ' + c.type.replace(/,/g, ', '));
        const a = S.avail;
        const from = c.from || (a && a.last), to = c.to || (a && a.last);
        if (from) p.push(`ArrDate: ${mdy(from)} To ${mdy(to)}`);
        p.push('DataQuality: None');
        return 'Default: ' + p.join('; ');
    }
    function renderBuilder(pg) {
        pg.innerHTML = `<div class="pt-sb">
            <div class="desc"><b>Search:</b><div class="box" id="sdesc"></div></div>
            <div class="pt-tabs" id="sbtabs"><span data-tab="crit">Selection Criteria</span><span data-tab="grp">Flight Groupings</span><span data-tab="dq" class="off">Data Quality</span></div>
            <div class="pt-tabpane" id="sbpane"></div>
            <div class="btns"><button class="pt-btn" disabled>Open Template...</button><button class="pt-btn" disabled>Save Template...</button><span class="sp"></span>
                <button class="pt-btn def" id="sbRun">Run Search</button><button class="pt-btn" id="sbCancel">Cancel</button><button class="pt-btn" id="sbReset"><u>R</u>eset</button></div></div>`;
        pg.querySelectorAll('#sbtabs span').forEach(s => s.addEventListener('click', () => {
            if (s.classList.contains('off')) return;
            readCrit(); S.tab = s.dataset.tab; drawTab();
        }));
        pg.querySelector('#sbRun').onclick = () => { readCrit(); runSearch(); };
        pg.querySelector('#sbCancel').onclick = () => showPage('home');
        pg.querySelector('#sbReset').onclick = () => {
            S.crit = { carrier: '', dep: '', arr: '', aid: '', type: '', from: '', to: '', min: 1 };
            S.by = ['dep', 'arr']; drawTab();
        };
        drawTab();
    }
    function drawTab() {
        const pane = $('sbpane');
        if (!pane) return;
        document.querySelectorAll('#sbtabs span').forEach(s => s.classList.toggle('cur', s.dataset.tab === S.tab));
        $('sdesc').textContent = searchText();
        if (S.tab === 'grp') return drawGroupings(pane);
        const c = S.crit, a = S.avail || {};
        const fld = (id, t, v, hint) => `<label>${t}<input type="text" id="c_${id}" value="${esc(v)}" placeholder="${hint}"></label>`;
        pane.innerHTML = `<div class="pt-crit">
            <div class="row"><b>Minimum Number of Flight Instances:</b><input type="number" id="c_min" min="1" value="${c.min}" style="width:50px"></div>
            ${fld('carrier', 'Airline', c.carrier, 'any (e.g. DAL,UAL)')}
            ${fld('dep', 'Departure Airport', c.dep, 'any (e.g. LAX,ATL)')}
            ${fld('arr', 'Arrival Airport (actual)', c.arr, 'any (e.g. DFW)')}
            <label class="off">Filed Departure Center<input type="text" disabled></label>
            <label class="off">Filed Arrival Center<input type="text" disabled></label>
            <label class="off"><span><input type="checkbox" checked disabled> Show Major Airlines Only</span><span><input type="checkbox" checked disabled> Show Major Airports Only</span></label>
            <fieldset><legend>Arrival Date: Actual ON (Z)</legend>From <input type="date" id="c_from" value="${esc(c.from || a.last || '')}" min="${esc(a.first || '')}" max="${esc(a.last || '')}">
                To <input type="date" id="c_to" value="${esc(c.to || a.last || '')}" min="${esc(a.first || '')}" max="${esc(a.last || '')}"></fieldset>
            <fieldset class="off"><legend>Time Constraints For Each Day</legend>Departure Time: Actual OFF (Z) From <input type="text" disabled size="5"> To <input type="text" disabled size="5">
                &nbsp; Arrival Time: Actual ON (Z) From <input type="text" disabled size="5"> To <input type="text" disabled size="5"></fieldset>
            ${fld('aid', 'Flight: Call Sign', c.aid, 'any')}
            ${fld('type', 'Flight: Aircraft Type', c.type, 'any (e.g. B738)')}
            <label class="off">Routings: Filed Route<input type="text" disabled></label>
            <label class="off">Filed Centers or Sectors<input type="text" disabled></label>
            <div class="row"><button class="pt-btn" disabled>Additional Selection Criteria...</button>
                <span class="hint">Several values in one field mean any of them; values in different fields must all match.</span></div></div>`;
        pane.querySelectorAll('input').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') { readCrit(); runSearch(); } }));
        pane.querySelectorAll('input').forEach(i => i.addEventListener('change', () => { readCrit(); $('sdesc').textContent = searchText(); }));
    }
    function readCrit() {
        const v = id => { const e = $('c_' + id); return e ? e.value.trim().toUpperCase().replace(/[\s;]+/g, ',').replace(/,+/g, ',').replace(/^,|,$/g, '') : null; };
        for (const k of ['carrier', 'dep', 'arr', 'aid', 'type']) { const x = v(k); if (x != null) S.crit[k] = x; }
        if ($('c_from')) { S.crit.from = $('c_from').value; S.crit.to = $('c_to').value; }
        if ($('c_min')) S.crit.min = Math.max(1, +$('c_min').value || 1);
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
            la.innerHTML = avail().map(r => r.h != null ? `<div class="h">${esc(r.h)}</div>`
                : `<div class="${opts.tree ? 'i' : ''} ${r.dis ? 'dis' : ''} ${r.k === selA ? 'sel' : ''}" data-k="${r.k}">${esc(r.t)}</div>`).join('');
            ls.innerHTML = selected.map(k => `<div class="${k === selS ? 'sel' : ''}" data-k="${k}">${esc(opts.name(k))}</div>`).join('');
        };
        const add = k => { if (!k || selected.includes(k)) return; if (opts.max && selected.length >= opts.max) { status(`At most ${opts.max} groupings.`); return; } selected.push(k); opts.change(); };
        const rem = k => { const i = selected.indexOf(k); if (i >= 0 && selected.length > 1) { selected.splice(i, 1); opts.change(); } };
        la.addEventListener('click', e => { const d = e.target.closest('[data-k]'); if (d && !d.classList.contains('dis')) { selA = d.dataset.k; draw(); } });
        ls.addEventListener('click', e => { const d = e.target.closest('[data-k]'); if (d) { selS = d.dataset.k; draw(); } });
        la.addEventListener('dblclick', e => { const d = e.target.closest('[data-k]'); if (d && !d.classList.contains('dis')) { add(d.dataset.k); draw(); } });
        ls.addEventListener('dblclick', e => { const d = e.target.closest('[data-k]'); if (d) { rem(d.dataset.k); draw(); } });
        host.querySelectorAll('[data-b]').forEach(b => b.addEventListener('click', () => {
            const a = b.dataset.b;
            if (a === 'add') add(selA);
            else if (a === 'rem') rem(selS);
            else if (a === 'addAll') for (const r of avail()) if (r.k && !r.dis) add(r.k);
            else if (a === 'remAll') { selected.splice(1); opts.change(); }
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
            <div style="margin-top:6px"><button class="pt-btn" disabled>Subgroupings</button></div>`;
        dualList($('grpHost'), () => GROUPS.flatMap(g => [{ h: g.h }, ...g.items.filter(i => !S.by.includes(i.k))]), S.by,
            { tree: true, max: 3, name: k => GNAME[k], change: () => { $('sdesc').textContent = searchText(); } });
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
            S.crit = { carrier: '', dep: '', arr: '', aid: '', type: '', from: $('sp_from').value, to: $('sp_to').value, min: 1 };
            for (const [, k] of r.p) S.crit[k] = $('sp_' + k).value.trim().toUpperCase().replace(/[\s;]+/g, ',');
            S.by = r.by.slice(); S.metrics = r.m.slice();
            runSearch();
        };
    }

    // ---- Search ----
    function queryParams(extra) {
        const p = new URLSearchParams();
        const c = S.crit;
        for (const k of ['carrier', 'dep', 'arr', 'aid', 'type', 'from', 'to']) if (c[k]) p.set(k, c[k]);
        if (!c.from && !c.to) p.set('days', '1');
        p.set('by', S.by.join(','));
        for (const k in extra || {}) p.set(k, extra[k]);
        return p;
    }
    async function runSearch() {
        status('Searching...', true);
        const p = queryParams({ limit: 2000 });
        const share = queryParams(); share.set('m', S.metrics.join(',')); if (S.crit.min > 1) share.set('min', S.crit.min);
        history.replaceState(null, '', location.pathname + '?' + share);
        let data;
        try { data = await (await fetch('/api/tfm/postops?' + p)).json(); }
        catch { status('Search failed.'); return; }
        if (data.enabled === false) { status('Post-ops recorder is off.'); return; }
        if (data.available) S.avail = data.available;
        if (!data.total) { status('Ready'); alertBox('No Search Results', 'No flights matched your search criteria.'); return; }
        S.n++;
        S.res = data; S.sel.clear(); S.deleted.clear(); S.open = new Set(['all']); S.groupFlights = {};
        S.desc = searchText();
        status(`Ready (${data.total} flights)`);
        drawResults(true);
    }
    function alertBox(title, text) {
        const b = win('alert', title, { rect: [0.35, 0.35, 0.3, 0.16] });
        b.innerHTML = `<div class="pt-dlg"><div>${esc(text)}</div><div class="btns"><button class="pt-btn def" id="alertOk">OK</button></div></div>`;
        b.querySelector('#alertOk').onclick = () => closeWin('alert');
    }

    // ---- Statistics ----
    const isDel = f => S.deleted.has('f:' + fKey(f)) || S.deleted.has('g:' + f.key);
    const fKey = f => f.aid + '|' + f.dep + '|' + f.arr + '|' + (f.off || f.on || '');
    function statsOf(flights) {
        const avg = a => { const x = a.filter(v => v != null); return x.length ? { v: x.reduce((s, y) => s + y, 0) / x.length, n: x.length } : { v: null, n: 0 }; };
        const off = avg(flights.map(f => f.offMin)), on = avg(flights.map(f => f.onMin)), air = avg(flights.map(f => f.airMin));
        const pa = avg(flights.map(f => f.airMin != null ? f.planAir : null)), aa = avg(flights.map(f => f.airMin != null ? f.actAir : null));
        return { flights: flights.length, avgOff: off.v, nOff: off.n, avgOn: on.v, nOn: on.n, avgAir: air.v, nAir: air.n, avgPlanAir: pa.v, avgActAir: aa.v,
            hold: flights.filter(f => f.hold).length, fixChanged: flights.filter(f => f.fixChanged).length, nrp: flights.filter(f => f.nrp).length,
            edct: flights.filter(f => f.edct).length, edctOk: flights.filter(f => f.edctOk === true).length };
    }
    // A group's figures: the server's, unless flights in it are deleted and all of them are loaded.
    function groupStats(g) {
        const fl = S.groupFlights[g.key];
        if (S.deleted.has('g:' + g.key)) return { ...statsOf([]), deletedAll: true };
        if (fl && fl.length === g.flights && fl.some(isDel)) { const s = statsOf(fl.filter(f => !isDel(f))); s.deleted = fl.filter(isDel).length; return s; }
        return { ...g, deleted: 0 };
    }
    function overallStats() {
        const gs = S.res.groups.map(groupStats);
        if (!gs.some(g => g.deleted || g.deletedAll)) return { ...S.res.overall, deleted: 0 };
        const w = (k, n) => { let s = 0, c = 0; for (const g of gs) if (g[k] != null && g[n]) { s += g[k] * g[n]; c += g[n]; } return c ? s / c : null; };
        const sum = k => gs.reduce((s, g) => s + (g[k] || 0), 0);
        return { flights: sum('flights'), avgOff: w('avgOff', 'nOff'), avgOn: w('avgOn', 'nOn'), avgAir: w('avgAir', 'nAir'),
            avgPlanAir: w('avgPlanAir', 'nAir'), avgActAir: w('avgActAir', 'nAir'), hold: sum('hold'), fixChanged: sum('fixChanged'),
            nrp: sum('nrp'), edct: sum('edct'), edctOk: sum('edctOk'), deleted: S.res.total - sum('flights') };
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
        }
        return ['', '', '', ''];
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
        const o = overallStats();
        let rows = `<tr data-r="all" class="${S.sel.has('all') ? 'sel' : ''}"><td class="lab">${tog(S.open.has('all'), true)}Flights</td><td class="n">${o.flights}</td><td class="n">${o.deleted || 0}</td>${metricCells(ms.map(m => cellsGroup(m, o)))}</tr>`;
        if (S.open.has('all')) {
            let groups = S.res.groups.filter(g => g.flights >= S.crit.min);
            if (sortKey) groups = sortGroups(groups);
            for (const g of groups) {
                const gs = groupStats(g), gid = 'g:' + g.key, isOpen = S.open.has(gid);
                const cls = (S.sel.has(gid) ? 'sel ' : '') + (gs.deletedAll ? 'del' : '');
                rows += `<tr data-r="${esc(gid)}" class="${cls}"><td class="lab" style="padding-left:18px">${tog(isOpen, true)}${esc(g.key)}</td><td class="n">${gs.deletedAll ? 0 : gs.flights}</td><td class="n">${gs.deletedAll ? g.flights : gs.deleted || 0}</td>${metricCells(ms.map(m => cellsGroup(m, gs.deletedAll ? g : gs)))}</tr>`;
                if (!isOpen) continue;
                const fl = S.groupFlights[g.key];
                if (!fl) { rows += `<tr><td class="lab" style="padding-left:40px">Loading...</td><td colspan="7"></td></tr>`; continue; }
                for (const f of fl) {
                    const fid = 'f:' + fKey(f), del = isDel(f);
                    rows += `<tr data-r="${esc(fid)}" class="${S.sel.has(fid) ? 'sel ' : ''}${del ? 'del' : ''}"><td class="lab" style="padding-left:40px">${tog(false, false)}${mdy(f.off || f.on)} ${esc(f.aid)}</td><td class="n">${del ? 0 : 1}</td><td class="n">${del ? 1 : 0}</td>${metricCells(ms.map(m => cellsFlight(m, f)))}</tr>`;
                }
                if (fl.length < g.flights) rows += `<tr><td class="lab" style="padding-left:40px">(newest ${fl.length} of ${g.flights})</td><td colspan="7"></td></tr>`;
            }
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
        const val = g => sortKey.k === 'flights' ? g.flights : parseFloat(cellsGroup(m, groupStats(g))[idx]);
        return groups.slice().sort((a, b) => {
            const x = val(a), y = val(b);
            if (isNaN(x) && isNaN(y)) return 0; if (isNaN(x)) return -1 * sortKey.d; if (isNaN(y)) return 1 * sortKey.d;
            return (x - y) * sortKey.d;
        });
    }
    function wireTable(body) {
        body.querySelector('.tw').addEventListener('contextmenu', e => { e.preventDefault(); popup([['Routes...', routesDialog]], e.clientX, e.clientY); });
        body.querySelectorAll('th[data-s]').forEach(th => th.addEventListener('dblclick', () => {
            const k = th.dataset.s;
            sortKey = sortKey && sortKey.k === k ? { k, d: -sortKey.d } : { k, d: 1 };
            drawResults();
        }));
        // One listener on the body for every row: a group can list 2,000 flights.
        const tb = body.querySelector('tbody');
        tb.addEventListener('click', e => {
            const tr = e.target.closest('tr[data-r]');
            if (!tr) return;
            const r = tr.dataset.r;
            if (e.target.classList.contains('tg')) return toggleRow(r);
            if (!(e.ctrlKey || e.metaKey)) S.sel.clear();
            if (S.sel.has(r) && (e.ctrlKey || e.metaKey)) S.sel.delete(r); else S.sel.add(r);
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
    // A selection change only restyles rows and redraws the map: rebuilding the table for it took
    // 135 ms with 1,500 flights listed, on every click.
    function showSel() {
        const t = wins.table;
        if (t) t.querySelectorAll('tr[data-r]').forEach(tr => tr.classList.toggle('sel', S.sel.has(tr.dataset.r)));
        updateMap();
    }
    async function toggleRow(r) {
        if (S.open.has(r)) { S.open.delete(r); drawResults(); drawChart(); return; }
        S.open.add(r);
        drawResults();
        if (r.startsWith('g:')) {
            const key = r.slice(2);
            if (!S.groupFlights[key]) {
                try {
                    const d = await (await fetch('/api/tfm/postops?' + queryParams({ group: key, limit: 2000 }))).json();
                    S.groupFlights[key] = d.flights || [];
                } catch { S.groupFlights[key] = []; }
            }
            drawResults(); drawChart();
        }
    }
    // Edit > Delete, or the Delete key: deletes the selected rows, or reinstates them if deleted (guide p. 82-83).
    function deleteSelected() {
        if (!S.res) return;
        for (const r of S.sel) {
            if (r === 'all') continue;
            if (r.startsWith('g:')) { if (S.deleted.has(r)) S.deleted.delete(r); else S.deleted.add(r); continue; }
            if (S.deleted.has(r)) { S.deleted.delete(r); continue; }
            const f = findFlight(r.slice(2));
            if (f && S.deleted.has('g:' + f.key)) continue;
            S.deleted.add(r);
        }
        drawResults(); drawChart();
    }
    function allLoadedFlights() {
        const m = new Map();
        for (const f of S.res.flights) m.set(fKey(f), f);
        for (const k in S.groupFlights) for (const f of S.groupFlights[k]) m.set(fKey(f), f);
        return [...m.values()];
    }
    const findFlight = k => allLoadedFlights().find(f => fKey(f) === k);

    // ---- Flight window (Figures 89, 90) ----
    function openFlight(k) {
        const f = findFlight(k);
        if (!f) return;
        const id = 'fl:' + k;
        if (!S.sel.has('f:' + k)) { S.sel.add('f:' + k); showSel(); }
        const body = win(id, `${mdy(f.off || f.on)} ${f.aid}`, { rect: [0.2, 0.15, 0.6, 0.55] });
        const carrier = /^[A-Z]{3}\d/.test(f.aid) ? f.aid.slice(0, 3) : '';
        const dow = t => t ? new Date(t).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }) : '<null>';
        const nul = v => v || '<null>';
        const gi = [
            ['Airline', carrier], ['Flight: Call Sign', f.aid], ['Flight: Aircraft Type', f.type || ''], ['Flight: EDCT Issued', f.edct ? 'Yes' : 'No'],
            ['Airport: Departure (actual)', f.dep], ['Airport: Arrival (actual)', f.arr],
            ['Departure Date: Actual OFF(Z)', nul(mdy(f.off))], ['Departure Time: Planned OFF(Z)', nul(hm(f.planOff))],
            ['Departure Time: Actual OFF(Z)', nul(hm(f.off))], ['Departure Time: Controlled OFF(Z)', nul(hm(f.edct))],
            ['Arrival Date: Actual ON(Z)', nul(mdy(f.on))], ['Arrival Time: Planned ON(Z)', nul(hm(f.planOn))],
            ['Arrival Time: Actual ON(Z)', nul(hm(f.on))], ['Day of Week: Departure (Actual)', dow(f.off)],
            ['Day of Week: Arrival (Actual)', dow(f.on)], ['Fix: ETMS First Arrival Fix', nul(f.fixFirst)], ['Fix: ETMS Final "Actual" Arrival Fix', nul(f.fixLast)],
        ];
        let tab = 'gi';
        const draw = () => {
            const pane = tab === 'gi'
                ? `<div class="pt-gi">${gi.map(([a, b]) => `<span class="k">${esc(a)}:</span><span>${esc(b)}</span>`).join('')}</div>`
                : `<table class="pt-pm"><tr><th>Performance Metrics</th><th>Planned</th><th>Actual</th><th>Difference (Actual - Planned)</th><th></th></tr>
                   ${METRICS.slice().reverse().filter(m => !m.off).map(m => `<tr><td>${esc(m.lab)}</td>${cellsFlight(m.k, f).map(c => `<td class="n">${esc(c)}</td>`).join('')}</tr>`).join('')}
                   <tr><td style="color:#808080">Distance(miles)</td><td colspan="4" style="color:#808080">not computed</td></tr></table>`;
            body.innerHTML = `<div class="pt-fw"><div class="pt-tabs"><span data-t="gi">General Information</span><span data-t="pm">Performance Metrics</span>
                <span class="off">Routing Information</span><span class="off">Message History</span></div><div class="pt-tabpane" style="background:${tab === 'pm' ? '#fff' : ''}">${pane}</div></div>`;
            body.querySelectorAll('.pt-tabs span').forEach(s => {
                s.classList.toggle('cur', s.dataset.t === tab);
                s.addEventListener('click', () => { if (s.dataset.t) { tab = s.dataset.t; draw(); } });
            });
        };
        draw();
    }

    // ---- Performance Metrics dialog (Figure 93) ----
    function metricsDialog() {
        const body = win('metrics', 'Performance Metrics...', { rect: [0.3, 0.2, 0.36, 0.42] });
        const sel = S.metrics.slice();
        body.innerHTML = `<div class="pt-dlg"><div id="mHost" style="flex:1;min-height:0"></div><div class="btns"><button class="pt-btn def" id="mOk">OK</button><button class="pt-btn" id="mCancel">Cancel</button></div></div>`;
        dualList(body.querySelector('#mHost'), () => METRICS.filter(m => !sel.includes(m.k)).map(m => ({ k: m.k, t: m.t, dis: m.off })), sel,
            { all: true, name: k => MET[k].t, change: () => {} });
        body.querySelector('#mOk').onclick = () => {
            S.metrics = sel.filter(k => !MET[k].off);
            closeWin('metrics');
            if (S.res) { drawResults(); drawChart(); const u = new URL(location.href); u.searchParams.set('m', S.metrics.join(',')); history.replaceState(null, '', u); }
        };
        body.querySelector('#mCancel').onclick = () => closeWin('metrics');
    }

    // ---- Search Results Charts (Figures 85, guide "Scatter Chart") ----
    let chartCanvas = null;
    function drawChart() {
        if (!S.res) return;
        const body = win('chart', `Search${S.n}: Results - Charts`, { rect: [0, 0, 1, 0.42] });
        if (!chartCanvas || !body.contains(chartCanvas)) {
            body.innerHTML = `<div class="pt-ch"><canvas></canvas><div class="bot"><div class="pt-tabs"><span data-c="scatter">Scatter Chart</span><span data-c="bar">Bar Chart</span><span class="off">Special Chart</span></div>
                <span style="flex:1"></span><button class="pt-btn" disabled>Chart Settings...</button></div></div>`;
            chartCanvas = body.querySelector('canvas');
            body.querySelectorAll('[data-c]').forEach(s => s.addEventListener('click', () => { S.chartTab = s.dataset.c; drawChart(); }));
            new ResizeObserver(() => paintChart()).observe(chartCanvas);
        }
        body.querySelectorAll('[data-c]').forEach(s => s.classList.toggle('cur', s.dataset.c === S.chartTab));
        paintChart();
    }
    function paintChart() {
        const cv = chartCanvas;
        if (!cv || !S.res) return;
        const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
        if (!W || !H) return;
        cv.width = W * dpr; cv.height = H * dpr;
        const g = cv.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = '#d4d0c8'; g.fillRect(0, 0, W, H);
        const m = S.metrics.find(k => k === 'air' || k === 'off' || k === 'on') || 'air';
        const field = { air: 'airMin', off: 'offMin', on: 'onMin' }[m];
        const L = 60, R = 20, T = 26, B = 38, pw = W - L - R, ph = H - T - B;
        g.fillStyle = '#fff'; g.fillRect(L, T, pw, ph);
        g.strokeStyle = '#000'; g.strokeRect(L, T, pw, ph);
        g.font = '11px Tahoma, sans-serif'; g.fillStyle = '#000'; g.textAlign = 'center';
        let pts, bars;
        if (S.chartTab === 'bar') {
            bars = S.res.groups.filter(x => x.flights >= S.crit.min).slice(0, 40).map(x => {
                const s = groupStats(x); return { k: x.key, v: s.deletedAll ? null : s[{ air: 'avgAir', off: 'avgOff', on: 'avgOn' }[m]] };
            }).filter(b => b.v != null);
            pts = bars.map(b => b.v);
            g.fillText(`${GNAME[S.by[0]] || ''}${S.by.length > 1 ? ' ...' : ''}`, L + pw / 2, H - 6);
        } else {
            const fl = allLoadedFlights().filter(f => f[field] != null && (f.off || f.on)).sort((a, b) => String(a.off || a.on).localeCompare(String(b.off || b.on)));
            pts = fl.map(f => f[field]);
            g.fillText('Flights', L + pw / 2, H - 6);
            const t0 = fl.length ? fl[0].off || fl[0].on : null, t1 = fl.length ? fl[fl.length - 1].off || fl[fl.length - 1].on : null;
            g.fillText('Departure Date: Actual OFF', L + pw / 2, 14);
            g.textAlign = 'left'; if (t0) g.fillText(mdy(t0), L, T - 2);
            g.textAlign = 'right'; if (t1) g.fillText(mdy(t1), L + pw, T - 2);
            bars = null;
            var flights = fl;
        }
        if (!pts.length) { g.textAlign = 'center'; g.fillText('No data for this metric', L + pw / 2, T + ph / 2); return; }
        let lo = Math.min(0, ...pts), hi = Math.max(0, ...pts);
        const step = Math.max(1, Math.ceil((hi - lo) / 10 / 5) * 5);
        lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step || step;
        const y = v => T + ph - (v - lo) / (hi - lo) * ph;
        g.textAlign = 'right'; g.strokeStyle = '#c0c0c0'; g.setLineDash([2, 3]);
        for (let v = lo; v <= hi; v += step) { g.beginPath(); g.moveTo(L, y(v)); g.lineTo(L + pw, y(v)); g.stroke(); g.fillStyle = '#000'; g.fillText(v.toFixed(1), L - 4, y(v) + 4); }
        g.setLineDash([]);
        g.save(); g.translate(14, T + ph / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center';
        g.fillText(`${MET[m].t} - Actual-Planned`, 0, 0); g.restore();
        if (bars) {
            const bw = pw / bars.length;
            bars.forEach((b, i) => {
                g.fillStyle = '#2040c0';
                const y0 = y(0), y1 = y(b.v);
                g.fillRect(L + i * bw + bw * 0.15, Math.min(y0, y1), bw * 0.7, Math.abs(y1 - y0) || 1);
                if (bw > 26) { g.fillStyle = '#000'; g.textAlign = 'center'; g.fillText(b.k.length > 9 ? b.k.slice(0, 8) + '.' : b.k, L + i * bw + bw / 2, T + ph + 12); }
            });
        } else {
            const n = flights.length;
            flights.forEach((f, i) => {
                g.fillStyle = isDel(f) ? '#a0a0a0' : '#0000c0';
                g.beginPath(); g.arc(L + (n === 1 ? pw / 2 : i / (n - 1) * pw), y(f[field]), 3, 0, 7); g.fill();
            });
        }
    }

    // ---- Search Results Map (guide pp. 120-146; drawing in poet-map.js) ----
    // Tracks shown: every flight listed under an opened group, plus selected flight rows (guide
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
            });
            mapObj.el = body.firstChild;
        }
        updateMap();
    }
    function mapFlights() {
        if (!S.res) return [];
        const out = new Map();
        for (const r of S.open) if (r.startsWith('g:') && S.groupFlights[r.slice(2)]) for (const f of S.groupFlights[r.slice(2)]) out.set(fKey(f), f);
        for (const r of S.sel) if (r.startsWith('f:')) { const f = findFlight(r.slice(2)); if (f) out.set(r.slice(2), f); }
        return [...out.values()].filter(f => !isDel(f));
    }
    function updateMap() {
        if (!mapObj) return;
        const fl = mapFlights();
        const now = Date.now();
        const want = fl.filter(f => { const t = S.trk.get(fKey(f)); return !t || (t.next && now >= t.next); });
        if (want.length && !trkBusy) fetchTracks(want);
        const shown = [], none = { before: 0, none: 0, wait: 0 };
        for (const f of fl) {
            const t = S.trk.get(fKey(f));
            if (t && t.p) shown.push({ key: fKey(f), label: `${mdy(f.off || f.on)} ${f.aid}`, p: t.p, sel: S.sel.has('f:' + fKey(f)) });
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
                S.trk.set(k, { state: t.state === 'pending' && !wait ? 'none' : t.state, p: t.p, tries, next: wait ? Date.now() + wait : 0 });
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
        const b = win('routes', 'Routes...', { rect: [0.36, 0.18, 0.26, 0.3] });
        const opts = cur => ROUTE_COLORS.map(([v, t]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${t}</option>`).join('');
        const sw = (c, w) => c === 'rainbow' ? 'background:linear-gradient(90deg,red,orange,yellow,green,blue,violet);height:' + Math.max(1, w) + 'px'
            : `border-top:${Math.max(1, w)}px solid ${c}`;
        const box = (k, label, r, off) => `<fieldset class="pm-rt${off ? ' off' : ''}"><label><input type="checkbox" id="rt_${k}_s"${r.show ? ' checked' : ''}${off ? ' disabled' : ''}>${label}</label>
            <div class="r">Width: <input id="rt_${k}_w" type="number" min="1" max="8" value="${r.width}"${off ? ' disabled' : ''}>
            Color: <select id="rt_${k}_c"${off ? ' disabled' : ''}>${opts(r.color)}</select></div>
            <div class="r">Preview: <i id="rt_${k}_p" style="${sw(r.color, r.width)}"></i></div></fieldset>`;
        b.innerHTML = `<div class="pt-dlg"><div>${esc(sel.length === 1 ? `${mdy(sel[0].off || sel[0].on)} ${sel[0].aid}` : `${mapFlights().length} flights`)}</div>
            ${box('filed', 'Show Filed Route', M.route.filed, true)}${box('flown', 'Show Flown Route', M.route.flown, false)}
            <div class="btns"><button class="pt-btn" data-b="def" style="margin-right:auto">Defaults</button><button class="pt-btn def" data-b="ok">OK</button><button class="pt-btn" data-b="cancel">Cancel</button></div></div>`;
        const pv = () => { const c = b.querySelector('#rt_flown_c').value, w = +b.querySelector('#rt_flown_w').value || 1; b.querySelector('#rt_flown_p').setAttribute('style', sw(c, w)); };
        b.querySelector('#rt_flown_c').onchange = pv; b.querySelector('#rt_flown_w').oninput = pv;
        b.querySelector('[data-b=def]').onclick = () => { b.querySelector('#rt_flown_s').checked = true; b.querySelector('#rt_flown_w').value = 1; b.querySelector('#rt_flown_c').value = '#000000'; pv(); };
        b.querySelector('[data-b=ok]').onclick = () => {
            M.route.flown = { show: b.querySelector('#rt_flown_s').checked, width: Math.max(1, Math.min(8, +b.querySelector('#rt_flown_w').value || 1)), color: b.querySelector('#rt_flown_c').value };
            closeWin('routes'); mapObj.draw();
        };
        b.querySelector('[data-b=cancel]').onclick = () => closeWin('routes');
    }

    // ---- Menus ----
    const MENUS = {
        file: () => [['New Search', () => newSearch()], ['Open...', null], ['Save', null], ['Save As...', null], '-', ['Print...', () => print()], '-', ['Exit POET', exitPoet]],
        edit: () => [['Delete', S.res && S.sel.size ? deleteSelected : null]],
        view: () => [['Toolbar', () => toggleBar('toolbar'), S.toolbar], ['Status Bar', () => toggleBar('statusbar'), S.statusbar], '-', ['Performance Metrics...', metricsDialog], ['Routes...', routesDialog]],
        go: () => [['Back', S.histAt > 0 ? back : null], ['Forward', S.histAt < S.hist.length - 1 ? fwd : null], '-', ['Home', () => showPage('home')]],
        report: () => [['Summary Reports...', () => showPage('summary')]],
        tools: () => [['Data Viewers', null, false, true]],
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
    function newSearch() { S.tab = 'crit'; showPage('flight'); }
    function exitPoet() {
        if (window.WsHost && window.WsHost.close) window.WsHost.close(window);
        else location.href = '/';
    }
    $('appClose').onclick = exitPoet;

    document.querySelectorAll('#toolbar button').forEach(b => b.addEventListener('click', () => {
        const t = b.dataset.t;
        if (t === 'back') back();
        else if (t === 'fwd') fwd();
        else if (t === 'new') newSearch();
        else if (t === 'print') print();
        else if (t === 'metrics') metricsDialog();
        else if (t === 'routes') routesDialog();
    }));
    addEventListener('keydown', e => {
        if (e.key === 'Delete' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); deleteSelected(); }
        if (e.key === 'Escape') closeMenu();
    });
    addEventListener('resize', () => { for (const k in wins) if (wins[k].dataset.max) { delete wins[k].dataset.max; toggleMax(k); } });

    // ---- Start: POET Home, or a shared search from the URL ----
    (async () => {
        try {
            const d = await (await fetch('/api/tfm/postops?days=1&limit=1')).json();
            if (d.available) S.avail = d.available;
            if (d.enabled === false) status('Post-ops recorder is off.');
        } catch { /* Home still opens */ }
        showPage('home', false);
        if (['dep', 'arr', 'carrier', 'aid', 'type', 'from', 'by'].some(k => qp.get(k))) runSearch();
    })();
})();
