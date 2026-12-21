// Route Management Tool (/tfm/rmt), after the RMT 1.50 User's Guide. Written for this repo.
// The CDR, NFDC (PrefRoutes) and PLAYBOOK tools query the FAA's own files (fly.faa.gov, through
// /api/tfm/cdr, /api/tfm/prefroutes and /api/tfm/playbook). ROG and AD HOC need the TFMS hub and
// a user's ad hoc group, so their tabs are grayed. Selected records go to the RMT Map
// (/tfm/rmt/map, the TSD scope with no flights), which reads them from localStorage.
// Sources and deviations: docs/fidelity/rmt.md.
(() => {
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } },
};
const UI_KEY = 'rmt.ui.v1', MAP_KEY = 'rmt.map.v1';
const ui = Object.assign({ tool: 'cdr', font: 'medium', nfdc: 'pref' }, store.get(UI_KEY, {}));
const saveUi = () => store.set(UI_KEY, ui);

// The guide's query fields per tool, in its order ("Query Fields in the ... Tool"). A null
// parameter is a field the published files do not carry: shown, grayed.
const TOOLS = {
    cdr: {
        tab: 'CDR Tool', name: 'CDR', url: '/api/tfm/cdr', map: true,
        fields: [['Route Code', 'code'], ['Origin/Dep Center', 'orig'], ['Destination/Arr Center', 'dest'], ['Traversed Centers', 'tcntr'],
            ['Departure Fix', 'depfix'], ['Mod Date/Time', null], ['Route String', 'route'], ['Remarks', null],
            ['Warnings', null], ['ModFlag', null], ['Route Length', null], ['Coordination Required', 'coord'],
            ['Nav Eqp', 'nav'], ['Associated Play', 'play'], ['PlayModFlag', null], ['ModInit', null], ['ModUser', null]],
        // Columns the files carry, in the guide's order; ModTime, ModFlag, Length, Remarks,
        // Warnings, PlayModFlag, ModInit and ModUser are eliminated (the guide lets a user hide columns).
        cols: [['RCode', 'code'], ['Orig', 'orig'], ['Dest', 'dest'], ['Route String', 'route', 'l'], ['CoordReq', 'coord'],
            ['DepFix', 'depFix'], ['DCNTR', 'dcntr'], ['ACNTR', 'acntr'], ['TCNTRs', 'centers'], ['Play', 'play'], ['NavEqp', 'navEqp']],
        label: r => r.code, ends: r => [r.orig, r.dest],
    },
    nfdc: {
        tab: 'NFDC Tool', name: 'NFDC', url: '/api/tfm/prefroutes', map: true,
        fields: [['Origin/Dep Center', 'orig'], ['Destination/Arr Center', 'dest'], ['Route Type', 'type'], ['Area', 'area'],
            ['Route String', 'route'], ['Altitude', 'altitude'], ['Aircraft Types', 'aircraft'], ['Direction', 'direction']],
        cols: [['Origin', 'orig'], ['Route String', 'route', 'l'], ['Destination', 'dest'], ['Hours 1', 'hours'], ['Type', 'type'],
            ['Area', 'area', 'l'], ['Altitude', 'altitude'], ['Aircraft', 'aircraft'], ['Direction', 'direction'], ['Seq', 'seq'],
            ['DCNTR', 'dcntr'], ['ACNTR', 'acntr']],
        label: r => `${r.orig}-${r.dest}`, ends: r => [r.orig, r.dest],
    },
    pb: {
        tab: 'PLAYBOOK Tool', name: 'PLAYBOOK', url: '/api/tfm/playbook', map: false,
        fields: [['Play Name', 'name'], ['Category', 'cat'], ['Facilities Included', null], ['Mod Date/Time', null],
            ['Origin/Dep Center', null], ['Route String', null], ['Destination/Arr Center', null], ['ModFlag', null]],
        cols: [['Play Name', 'name'], ['Category', 'cat'], ['Impacted Area or Flow', 'impacted', 'l'], ['Facilities Included', 'facilities', 'l']],
    },
    rog: { tab: 'ROG Tool', off: true },
    adhoc: { tab: 'AD HOC Tool', off: true },
};
// NFDC reference tables ("Searching in the NFDC Tool", "Query Fields in the NFDC Tool"). PrefRoutes
// is the FAA's preferred route file; the others are built from the NASR cycle the server holds
// (/api/tfm/nfdc). AwyIntxn has no NASR source: grayed. A null parameter is a field NASR does not
// carry: shown, grayed. Only PrefRoutes records are routes, so only they go to the map.
const NFDC_TABLES = [
    ['PrefRoutes', 'pref'],
    ['LocID', 'locid', [['LocID', 'locid'], ['Name', 'name'], ['Location', 'location'], ['FLTWO', null], ['Tie-in Facility', null], ['Center', 'center']],
        [['LocID', 'locid'], ['Name', 'name', 'l'], ['Location', 'location', 'l'], ['FLTWO', 'fltwo'], ['Tie-in', 'tie'], ['Center', 'center']]],
    ['AwyIntxn', null],
    ['Fixes', 'fixes', [['Fix Name', 'name'], ['State', 'state'], ['Category', 'category'], ['Center', 'center'], ['Fix Use', 'use'],
        ['Pitch', 'pitch'], ['Catch', 'catch'], ['SUA', 'sua'], ['Ext Name', 'ext']],
        [['Fix Name', 'name'], ['State', 'state'], ['Latitude', 'lat'], ['Longitude', 'lon'], ['Category', 'category'], ['Center', 'center'],
            ['Fix Use', 'use', 'l'], ['Pitch', 'pitch'], ['Catch', 'catch'], ['SUA', 'sua'], ['Ext Name', 'ext', 'l']]],
    ['Airways', 'airways', [['Airway', 'airway'], ['Fix', 'fix'], ['Minimum Altitude', null], ['Type', 'type'], ['RNAV', 'rnav']],
        [['Airway', 'airway'], ['Seq', 'seq'], ['Fix', 'fix'], ['Type', 'type'], ['Latitude', 'lat'], ['Longitude', 'lon'], ['Min Alt', 'minalt'], ['RNAV', 'rnav']]],
    ['Navaids', 'navaids', [['Navaid', 'name'], ['Type', 'type'], ['Center', 'center'], ['Class', 'class'], ['Pitch', 'pitch'], ['Catch', 'catch'], ['SUA', 'sua']],
        [['Navaid', 'name'], ['Type', 'type'], ['Latitude', 'lat'], ['Longitude', 'lon'], ['Center', 'center'], ['Class', 'class', 'l'],
            ['Pitch', 'pitch'], ['Catch', 'catch'], ['SUA', 'sua']]],
    ['Airports', 'airports', [['Airport', 'airport'], ['Name', 'name'], ['City', 'city'], ['State', 'state'], ['Center', 'center']],
        [['Airport', 'airport'], ['Name', 'name', 'l'], ['Latitude', 'lat'], ['Longitude', 'lon'], ['Elev', 'elev'], ['City', 'city', 'l'],
            ['State', 'state'], ['Center', 'center']]],
    ['DPs', 'dps', procFields(), procCols()],
    ['STARs', 'stars', procFields(), procCols()],
];
function procFields() {
    return [['Procedure', 'proc'], ['Transition', 'trans'], ['Transition Name', 'tname'], ['Type', 'type'], ['Fix', 'fix'], ['Ext Name', 'ext']];
}
function procCols() {
    return [['Procedure', 'proc'], ['Transition', 'trans'], ['Trans Name', 'tname'], ['Seq', 'seq'], ['Fix', 'fix'], ['Type', 'type'],
        ['Latitude', 'lat'], ['Longitude', 'lon'], ['Ext Name', 'ext', 'l']];
}
const PREF = { url: TOOLS.nfdc.url, fields: TOOLS.nfdc.fields, cols: TOOLS.nfdc.cols, map: true };
// The NFDC tool's current table: PrefRoutes, or one of the NASR tables.
function nfdcDef() {
    const t = NFDC_TABLES.find(x => x[1] === ui.nfdc && x[1]);
    if (!t || t[1] === 'pref') return PREF;
    return { url: '/api/tfm/nfdc', table: t[1], fields: t[2], cols: t[3], map: false };
}
const def = k => k === 'nfdc' ? { ...TOOLS.nfdc, ...nfdcDef() } : TOOLS[k];
const stKey = k => k === 'nfdc' ? 'nfdc.' + (ui.nfdc || 'pref') : k;

const state = {};   // per tool: { rows, sel:Set, sortKey, sortDir, updated, matched, total, q }
const stFor = k => (state[k] ??= { rows: [], sel: new Set(), sortKey: null, sortDir: 1, updated: null, q: {} });
for (const k of Object.keys(TOOLS)) stFor(k);
let abort = null, plays = null;
const playCache = new Map();

// ── Wildcards (the guide's * and ?), for the Playbook list filtered here ─────────────────────
function wild(want, anchored) {
    const body = want.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(anchored ? '^(?:' + body + ')$' : body, 'i');
}

// The guide's logical operators and system aliases ("And", "Or" and "Not" Logical Operators,
// Appendix "RMT Aliases"): | or, & and, ! not, left to right; words split by spaces are "and".
// Same rules as RmtQuery.Eval on the server, for the Playbook Tool, which filters here.
const ALIASES = { DCMETRO: 'IAD | DCA | BWI', NYMETRO: 'LGA | JFK | EWR | PHL', WAS: 'IAD | DCA | BWI', CHI: 'ORD | MDW' };
function rmtTerms(want) {
    const out = []; let op = '&', cur = '';
    const flush = next => {
        const words = cur.split(/\s+/).filter(Boolean);
        words.forEach((w, i) => out.push([i ? '&' : op, w]));
        cur = ''; op = !words.length && op === '!' ? op : next;
    };
    for (const c of want) { if ('|&!'.includes(c)) flush(c); else cur += c; }
    flush('&');
    return out;
}
function rmtMatch(want, value, anchored, depth = 0) {
    if (!want || !want.trim()) return true;
    let r = null;
    for (const [op, t] of rmtTerms(want)) {
        const al = depth < 4 && ALIASES[t.toUpperCase()];
        const m = al ? rmtMatch(al, value, anchored, depth + 1) : wild(t, anchored).test(value || '');
        r = r === null ? (op === '!' ? !m : m) : op === '|' ? r || m : op === '!' ? r && !m : r && m;
    }
    return r ?? true;
}

// ── Menus ────────────────────────────────────────────────────────────────────────────────────
// File / Settings / Modifications / Reports / Window / Help, the main window's menu bar in the
// guide's figures. Modifications and Reports edit or report on the route databases as an
// administrator: grayed.
const MENUS = () => [
    ['File', [
        ['Save to File...', saveToFile], ['Copy to Clipboard', copyRows],
        ['Print...', null], '-',
        ['Quit', () => { if (window.WsHost) window.WsHost.close(window); else location.href = '/'; }],
    ]],
    ['Settings', [
        ['Fonts', [['Small Font', () => setFont('small'), () => ui.font === 'small'], ['Medium Font', () => setFont('medium'), () => ui.font === 'medium'],
            ['Large Font', () => setFont('large'), () => ui.font === 'large']]],
        ['Display Options...', null], ['Save Settings', null],
    ]],
    ['Modifications', [['Local Modification History...', null], ['Global Modifications...', null]]],
    ['Reports', [['Changes for Next Cycle', null], ['Traversed Center Changes', null], ['Route Code Changes', null], ['Warnings', null]]],
    ['Window', [
        ['CDR Tool', () => pick('cdr')], ['NFDC Tool', () => pick('nfdc')], ['PLAYBOOK Tool', () => pick('pb')],
        ['ROG Tool', null], ['AD HOC Tool', null], '-',
        ['RMT Map', openMap], '-',
        ['TabFrame Display Layout', null, () => true], ['Tab Display Layout', null],
    ]],
    ['Help', [['User\'s Guide', null], ['Database Summary', openSummary], ['About...', openAbout]]],
];
let openMenu = null;
function closeMenus() { openMenu?.remove(); openMenu = null; document.querySelectorAll('.mb > button.on').forEach(b => b.classList.remove('on')); }
function showMenu(items, x, y) {
    const m = document.createElement('div'); m.className = 'menu';
    for (const it of items) {
        if (it === '-') { m.appendChild(document.createElement('hr')); continue; }
        const [label, act, check] = it;
        const b = document.createElement('button'); b.type = 'button';
        b.innerHTML = `<span class="chk">${check && check() ? '✓' : ''}</span>${esc(label)}${Array.isArray(act) ? '<span class="sub">▸</span>' : ''}`;
        if (!act) b.disabled = true;
        else if (Array.isArray(act)) b.onclick = e => { e.stopPropagation(); const r = b.getBoundingClientRect(); const parent = openMenu; showSub(act, r.right, r.top, parent); };
        else b.onclick = () => { closeMenus(); act(); };
        m.appendChild(b);
    }
    m.style.left = x + 'px'; m.style.top = y + 'px';
    document.body.appendChild(m); return m;
}
function showSub(items, x, y, parent) {
    parent.querySelectorAll('.menu').forEach(s => s.remove());
    const s = showMenu(items, x, y); parent.appendChild(s);
    const r = parent.getBoundingClientRect(); s.style.left = (x - r.left) + 'px'; s.style.top = (y - r.top) + 'px'; s.style.position = 'absolute';
}
function buildMenubar() {
    const mb = $('mb'); mb.innerHTML = '';
    for (const [name, items] of MENUS()) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = name;
        b.onclick = e => {
            e.stopPropagation();
            const was = b.classList.contains('on'); closeMenus(); if (was) return;
            b.classList.add('on'); const r = b.getBoundingClientRect(); openMenu = showMenu(items, r.left, r.bottom);
        };
        mb.appendChild(b);
    }
}
document.addEventListener('click', e => { if (openMenu && !openMenu.contains(e.target)) closeMenus(); });
function setFont(f) { ui.font = f; saveUi(); document.body.classList.remove('f-small', 'f-large'); if (f !== 'medium') document.body.classList.add('f-' + f); }

// ── Tool tabs and panels ─────────────────────────────────────────────────────────────────────
function buildTabs() {
    const t = $('tabs'); t.innerHTML = '';
    for (const [k, d] of Object.entries(TOOLS)) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = d.tab; b.role = 'tab';
        if (d.off) { b.disabled = true; b.title = 'Needs the TFMS hub (ROG) or an ad hoc group (AD HOC): not available here'; }
        else b.onclick = () => pick(k);
        b.classList.toggle('on', k === ui.tool);
        t.appendChild(b);
    }
}
function pick(k) { if (TOOLS[k]?.off) return; ui.tool = k; saveUi(); buildTabs(); render(); }
const fmtLoaded = iso => {
    if (!iso) return '';
    const d = new Date(iso);
    return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z <b>${d.getUTCDate()} ${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${d.getUTCFullYear()}</b>`;
};

function render() {
    const k = ui.tool, d = def(k), st = stFor(stKey(k)), tool = $('tool');
    const fields = d.fields.map(([lbl, p]) => p
        ? `<label>${esc(lbl)}<input type="text" data-q="${p}" value="${esc(st.q[p] || '')}" spellcheck="false" autocomplete="off"></label>`
        : `<label class="off" title="${k === 'nfdc' && d.table ? 'Not in the NASR files' : 'Not in the published FAA file'}">${esc(lbl)}<input type="text" disabled></label>`).join('');
    const tables = k === 'nfdc' ? `<fieldset class="tables"><legend>NFDC Tables</legend>
        ${NFDC_TABLES.map(([n, key]) => key
        ? `<label><input type="radio" name="nt" value="${key}" ${key === (ui.nfdc || 'pref') ? 'checked' : ''}> ${n}</label>`
        : `<label class="off" title="No NASR source for airway intersections"><input type="radio" name="nt" disabled> ${n}</label>`).join('')}</fieldset>` : '';
    tool.innerHTML = `
      <div class="banner"><span class="nm">${d.name}</span>
        <span class="eff">${st.cycle ? 'NASR CYCLE ' + esc(st.cycle) : st.updated ? 'LOADED ' + fmtLoaded(st.updated) : '&nbsp;'}</span><span class="nm">${d.name}</span></div>
      <div class="top">
        ${tables}
        <fieldset class="q"><legend>Query Fields: ${d.name} Operational</legend>
          <div class="qgrid">${fields}</div>
          <div class="btnband"><button type="button" class="mbtn" id="bQ">Query</button><button type="button" class="mbtn" id="bC">Clear</button>
            <button type="button" class="mbtn" id="bX">Cancel</button><span class="gap"></span>
            ${k === 'pb' ? '<button type="button" class="mbtn" id="bV">View Play</button>' : ''}</div>
        </fieldset>
        <fieldset class="db"><legend>Database</legend>
          <label><input type="radio" name="db" checked> ${d.name} Operational</label>
          <label class="off" title="The FAA publishes only the current cycle"><input type="radio" name="db" disabled> ${d.name} Staging</label>
        </fieldset>
      </div>
      <fieldset class="res"><legend>Query Results: ${d.name} Operational</legend>
        <div class="tw" id="tw"></div>
        <div class="resfoot"><span class="cnt" id="cnt"></span><span class="note" id="msg"></span><span class="gap"></span>
          ${d.map ? '<button type="button" class="mbtn" id="bM">Send to Map</button>' : ''}
          <button type="button" class="mbtn" id="bSA">Select All</button><button type="button" class="mbtn" id="bDA">Deselect All</button></div>
      </fieldset>`;
    tool.querySelectorAll('[data-q]').forEach(i => {
        i.oninput = () => { st.q[i.dataset.q] = i.value.trim(); };
        i.onkeydown = e => { if (e.key === 'Enter') query(); };
    });
    tool.querySelectorAll('input[name=nt]').forEach(r => r.onchange = () => { ui.nfdc = r.value; saveUi(); render(); });
    $('bQ').onclick = query;
    $('bC').onclick = () => { st.q = {}; st.rows = []; st.sel.clear(); st.matched = null; render(); };
    $('bX').onclick = () => { abort?.abort(); abort = null; msg('Search cancelled.'); };
    if ($('bV')) $('bV').onclick = () => { const r = selected()[0]; if (r) viewPlay(r); else msg('Select a Play first.'); };
    if ($('bM')) $('bM').onclick = sendToMap;
    $('bSA').onclick = () => { st.rows.forEach((_, i) => st.sel.add(i)); drawTable(); };
    $('bDA').onclick = () => { st.sel.clear(); drawTable(); };
    drawTable();
}
const msg = t => { const e = $('msg'); if (e) e.textContent = t || ''; };

function drawTable() {
    const k = ui.tool, d = def(k), st = stFor(stKey(k));
    const order = st.rows.map((_, i) => i);
    if (st.sortKey) order.sort((a, b) => String(st.rows[a][st.sortKey] ?? '').localeCompare(String(st.rows[b][st.sortKey] ?? ''), 'en', { numeric: true }) * st.sortDir);
    $('tw').innerHTML = `<table class="rt"><tr>${d.cols.map(([h, f]) => `<th data-s="${f}">${esc(h)}${st.sortKey === f ? (st.sortDir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr>
      ${order.map(i => `<tr data-i="${i}" class="${st.sel.has(i) ? 'sel' : ''}">${d.cols.map(([, f, c]) => `<td class="${c || ''}" title="${c ? esc(st.rows[i][f]) : ''}">${esc(st.rows[i][f])}</td>`).join('')}</tr>`).join('')}</table>`;
    const more = st.matched != null && st.matched > st.rows.length ? ` (first ${st.rows.length} of ${st.matched})` : '';
    $('cnt').textContent = `${st.rows.length} records${more}`;
    $('tw').querySelectorAll('th').forEach(th => th.onclick = () => {
        const f = th.dataset.s; if (st.sortKey === f) st.sortDir = -st.sortDir; else { st.sortKey = f; st.sortDir = 1; } drawTable();
    });
    let anchor = null;
    $('tw').querySelectorAll('tr[data-i]').forEach(tr => {
        tr.onclick = e => {
            const i = +tr.dataset.i;
            if (e.shiftKey && anchor != null) {
                const rows = [...$('tw').querySelectorAll('tr[data-i]')].map(x => +x.dataset.i);
                const a = rows.indexOf(anchor), b = rows.indexOf(i);
                rows.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(x => st.sel.add(x));
            } else if (e.ctrlKey || e.metaKey) { if (st.sel.has(i)) st.sel.delete(i); else st.sel.add(i); anchor = i; }
            else { st.sel.clear(); st.sel.add(i); anchor = i; }
            drawTable();
        };
        if (k === 'pb') tr.ondblclick = () => viewPlay(st.rows[+tr.dataset.i]);
    });
}
const selected = () => { const st = stFor(stKey(ui.tool)); return [...st.sel].sort((a, b) => a - b).map(i => st.rows[i]).filter(Boolean); };

// ── Query ────────────────────────────────────────────────────────────────────────────────────
async function query() {
    const k = ui.tool, d = def(k), st = stFor(stKey(k));
    abort?.abort(); abort = new AbortController();
    msg('Searching...');
    try {
        if (k === 'pb') {
            if (!plays) { const r = await fetch(d.url, { signal: abort.signal }).then(r => r.json()); plays = r.plays || []; st.updated = r.updated; }
            st.rows = plays.filter(p => rmtMatch(st.q.name, p.name, true) && rmtMatch(st.q.cat, p.cat, false))
                .map(p => ({ ...p, ...(playCache.get(p.key) ? { impacted: playCache.get(p.key).impacted, facilities: playCache.get(p.key).facilities } : {}) }));
            st.matched = null;
        } else {
            const q = new URLSearchParams({ limit: 2000 });
            if (d.table) q.set('table', d.table);
            for (const [, p] of d.fields) if (p && st.q[p]) q.set(p, st.q[p]);
            const res = await fetch(d.url + '?' + q, { signal: abort.signal });
            const r = await res.json();
            if (!res.ok) { msg(r.error || 'Search failed.'); return; }   // the guide's Fig 40 warning
            st.rows = r.rows || []; st.matched = r.matched ?? null; st.updated = r.updated; st.cycle = r.cycle;
            st.missing = r.missing || [];
        }
        st.sel.clear(); st.sortKey = null;
        render();
        if (d.table) msg(st.missing.length ? `Not in this NASR cycle's files: ${st.missing.join(', ')}.` : '');
        else msg(st.updated ? '' : 'The FAA file has not loaded on the server yet.');
    } catch (e) {
        if (e.name !== 'AbortError') msg('Search failed.');
    } finally { abort = null; }
}

// ── RMT Map ──────────────────────────────────────────────────────────────────────────────────
// Routes go to localStorage; the map window (tsd.js, RMT_MAP) redraws on the storage event.
const PALETTE = ['#FFA500', '#8FBC8F', '#20B2AA', '#FF3E96', '#FFFF00', '#FF00FF', '#00FFFF', '#8C8CFF', '#A0FFA0', '#C0C000'];
const BRICK = '#B22222';   // "the default color is brick red" (Query Results in the Playbook Tool)
function pushToMap(list) {
    const cur = store.get(MAP_KEY, []);
    const all = (Array.isArray(cur) ? cur : []).concat(list).slice(-200);
    store.set(MAP_KEY, all);
    openMap();
}
function openMap() {
    if (window.WsHost) { window.WsHost.link(location.origin + '/tfm/rmt/map', window); return; }
    window.open('/tfm/rmt/map', 'rmtmap');
}
async function sendToMap() {
    const rows = selected(), d = def(ui.tool);
    if (!rows.length) { msg('Select records first.'); return; }
    const take = rows.slice(0, 25), out = [], bad = [];
    msg('Resolving routes...');
    const cur = store.get(MAP_KEY, []), base = Array.isArray(cur) ? cur.length : 0;
    for (const r of take) {
        const [o, dst] = d.ends(r);
        const q = new URLSearchParams({ route: r.route, orig: o || '', dest: dst || '' });
        const res = await fetch('/api/tfm/route-resolve?' + q).then(x => x.json()).catch(() => null);
        if (res?.pts?.length >= 2) out.push({ label: d.label(r), pts: res.pts, color: PALETTE[(base + out.length) % PALETTE.length] });
        else bad.push(d.label(r));
    }
    if (out.length) pushToMap(out);
    msg(`${out.length} sent to the map` + (rows.length > take.length ? ` (first ${take.length} of ${rows.length})` : '') + (bad.length ? `; not drawable: ${bad.join(' ')}` : '') + '.');
}

// ── Dialogs ──────────────────────────────────────────────────────────────────────────────────
function dialog(id, title, body, btns) {
    document.getElementById('dlg-' + id)?.remove();
    const w = document.createElement('div'); w.className = 'dlg'; w.id = 'dlg-' + id;
    w.innerHTML = `<div class="wt">${esc(title)}<button type="button" aria-label="Close">×</button></div><div class="db2">${body}</div><div class="btns"></div>`;
    const close = () => w.remove();
    w.querySelector('.wt button').onclick = close;
    for (const [lbl, fn] of btns) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'mbtn'; b.textContent = lbl;
        if (!fn) b.disabled = true; else b.onclick = () => fn(close);
        w.querySelector('.btns').appendChild(b);
    }
    $('dlgs').appendChild(w);
    const r = w.getBoundingClientRect();
    w.style.left = Math.max(8, (innerWidth - r.width) / 2) + 'px'; w.style.top = Math.max(8, (innerHeight - r.height) / 3) + 'px';
    const bar = w.querySelector('.wt');
    bar.onpointerdown = e => {
        if (e.target.tagName === 'BUTTON') return;
        const sx = e.clientX - w.offsetLeft, sy = e.clientY - w.offsetTop; bar.setPointerCapture(e.pointerId);
        bar.onpointermove = m => { w.style.left = (m.clientX - sx) + 'px'; w.style.top = (m.clientY - sy) + 'px'; };
        bar.onpointerup = () => { bar.onpointermove = null; };
    };
    return w;
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { const l = [...document.querySelectorAll('.dlg')].pop(); if (l) l.remove(); else closeMenus(); } });

// View Play ("Query Results in the Playbook Tool"): the play's general information and its
// Play Routing table (Orig, Filters, Route, Dest, Remarks, Start, Color).
async function viewPlay(p) {
    const w = dialog('play', 'View Play', '<div class="note">Loading...</div>', [['Close', c => c()]]);
    let play = playCache.get(p.key);
    if (!play) {
        play = await fetch('/api/tfm/playbook/' + encodeURIComponent(p.key)).then(r => r.ok ? r.json() : null).catch(() => null);
        if (play) {
            playCache.set(p.key, play);
            const st = state.pb; st.rows.forEach(r => { if (r.key === p.key) { r.impacted = play.impacted; r.facilities = play.facilities; } });
            if (ui.tool === 'pb') drawTable();
        }
    }
    if (!play) { w.querySelector('.db2').innerHTML = '<div class="note">This play could not be loaded.</div>'; return; }
    const segs = play.routes || [];
    w.remove();
    dialog('play', 'View Play', `
      <div class="kv"><b>Play Name</b><span>${esc(play.name)}</span><b>Category</b><span>${esc(p.cat || '')}</span>
        <b>Impacted Area or Flow</b><span>${esc(play.impacted || '')}</span><b>Facilities Included</b><span>${esc(play.facilities || '')}</span></div>
      <fieldset><legend>Play Routing</legend><div class="tw" style="max-height:50vh"><table class="rt">
        <tr><th>Orig</th><th>Filters</th><th>Route</th><th>Dest</th><th>Remarks</th><th>Start</th><th>Color</th></tr>
        ${segs.map(s => `<tr><td>${esc(s.orig)}</td><td>${esc(s.filters)}</td><td class="l" title="${esc(s.text)}">${esc(s.text)}</td><td>${esc(s.dest)}</td>
          <td class="l">${esc(s.remarks)}</td><td></td><td><span class="swatch" style="background:${BRICK}"></span></td></tr>`).join('')}
      </table></div></fieldset>`,
    [['Send to Map', c => {
        const list = segs.filter(s => s.pts?.length >= 2).map(s => ({ label: play.name, pts: s.pts, color: BRICK }));
        if (list.length) pushToMap(list); c();
    }], ['Save', () => download(play.name + '.txt', segs.map(s => [s.orig, s.filters, s.text, s.dest, s.remarks].map(csvCell).join(',')).join('\n'))],
    ['Print', null], ['Close', c => c()]]);
}

function openSummary() {
    dialog('sum', 'Database Summary', '<div class="note">Counting...</div>', [['Close', c => c()]]);
    Promise.all([
        fetch('/api/tfm/cdr?limit=1').then(r => r.json()).catch(() => null),
        fetch('/api/tfm/prefroutes?limit=1').then(r => r.json()).catch(() => null),
        fetch('/api/tfm/playbook').then(r => r.json()).catch(() => null),
    ]).then(([c, p, b]) => {
        const row = (n, cnt, at) => `<b>${n}</b><span>${cnt ?? '-'} records${at ? ', loaded ' + esc(at.slice(0, 16).replace('T', ' ')) + 'Z' : ''}</span>`;
        const e = document.querySelector('#dlg-sum .db2');
        if (e) e.innerHTML = `<div class="kv">${row('CDR Operational', c?.total, c?.updated)}${row('NFDC PrefRoutes', p?.total, p?.updated)}${row('PLAYBOOK Operational', b?.plays?.length, b?.updated)}</div>
          <div class="note">From the FAA's published files on fly.faa.gov. Staging databases are not published.</div>`;
    });
}
function openAbout() {
    dialog('about', 'About RMT', `<div>Route Management Tool</div>
      <div class="note">Laid out after the RMT 1.50 User's Guide. CDRs, preferred routes and the National Playbook come from
      the FAA's public files; nothing here edits a route database. Personal use only. Not for operational use.</div>`, [['Close', c => c()]]);
}

// ── File menu ────────────────────────────────────────────────────────────────────────────────
// "Save Search Results": comma-delimited text, and a comma inside a field becomes a period.
const csvCell = v => String(v ?? '').replace(/,/g, '.');
function rowsCsv() {
    const d = def(ui.tool), rows = selected();
    if (!rows.length) { msg('Select records first.'); return null; }
    return [d.cols.map(c => c[0]).join(','), ...rows.map(r => d.cols.map(([, f]) => csvCell(r[f])).join(','))].join('\n');
}
function download(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function saveToFile() { const t = rowsCsv(); if (t) download(`rmt-${TOOLS[ui.tool].name.toLowerCase()}.txt`, t); }
function copyRows() { const t = rowsCsv(); if (t) navigator.clipboard?.writeText(t).then(() => msg('Copied.'), () => msg('Copy failed.')); }

setFont(ui.font);
buildMenubar();
buildTabs();
render();
})();
