// ─────────────────────────────────────────────────────────────────────────────
// Predicted sector and center load, in the shape of a Monitor Alert table.
//
// Rows are sectors (or centers), columns quarter hours from now. A cell is the
// number of flights TFMS predicts in that sector at any moment of the quarter
// hour (or the most in it at once, or how many enter). Spans come from TFMS's
// predicted crossing times: a flight is in a sector from its entry until it
// enters the next one, and in the last one until its ETA (see SectorLoad).
//
// MAP values are not in the SWIM feed. One typed in the bar applies to every
// row; one set in a sector's detail panel overrides it for that sector and is
// kept in this browser. Without one, cells are shaded by count only and nothing
// is flagged.
// ─────────────────────────────────────────────────────────────────────────────
(() => {
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const hhmm = t => new Date(t).toISOString().slice(11, 16).replace(':', '');
    const SVGNS = 'http://www.w3.org/2000/svg';
    const MAP_KEY = 'tfm.sectorMap';
    const AIR = '#4fb86a', PLAN = '#4a8fd6';

    const params = new URLSearchParams(location.search);
    let data = null, detail = null, sel = params.get('sel') || null, pickBin = null;
    let sortKey = 'in', sortDir = 1;

    for (const id of ['level', 'hours', 'metric', 'sort', 'map', 'q'])
        if (params.get(id)) $(id).value = params.get(id);
    if (params.get('over') === '1') $('onlyOver').checked = true;
    let wantArtcc = (params.get('artcc') || '').toUpperCase();

    // ── per-sector MAP overrides ─────────────────────────────────────────────
    function readMaps() {
        try { return JSON.parse(localStorage.getItem(MAP_KEY) || '{}') || {}; } catch { return {}; }
    }
    function writeMaps(m) { try { localStorage.setItem(MAP_KEY, JSON.stringify(m)); } catch { /* private window */ } }
    let maps = readMaps();
    const globalMap = () => { const v = +$('map').value; return v > 0 ? v : null; };
    const mapFor = name => (maps[name] > 0 ? maps[name] : globalMap());

    function saveUrl() {
        const p = new URLSearchParams();
        if ($('level').value !== 'center') p.set('level', $('level').value);
        if ($('artcc').value) p.set('artcc', $('artcc').value);
        if ($('hours').value !== '4') p.set('hours', $('hours').value);
        if ($('metric').value !== 'n') p.set('metric', $('metric').value);
        if ($('sort').value !== 'name') p.set('sort', $('sort').value);
        if ($('map').value) p.set('map', $('map').value);
        if ($('q').value.trim()) p.set('q', $('q').value.trim().toUpperCase());
        if ($('onlyOver').checked) p.set('over', '1');
        if (sel) p.set('sel', sel);
        const qs = p.toString();
        history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
    }

    // ── helpers ──────────────────────────────────────────────────────────────
    const metric = () => $('metric').value;
    const series = r => (metric() === 'peak' ? r.peak : metric() === 'ent' ? r.ent : r.n);
    const binTime = i => new Date(Date.parse(data.from) + i * data.bin * 60000);
    function nowIndex(d) {
        return Math.floor((Date.parse(d.ts) - Date.parse(d.from)) / (d.bin * 60000));
    }
    function wildcard(q) {
        if (!q) return null;
        const parts = q.toUpperCase().split(/[\s,]+/).filter(Boolean).map(p =>
            new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') +
                       (p.includes('*') || p.includes('?') ? '$' : '')));
        return parts.length ? name => parts.some(r => r.test(name)) : null;
    }
    // Shade: with a MAP, at or over it is red, within 80% amber; without one,
    // only green, scaled to the busiest cell shown, so nothing is flagged.
    function level(v, map, max) {
        if (!v) return 'z';
        if (map) return v >= map ? 'lv4' : v >= 0.8 * map ? 'lv3' : v >= 0.5 * map ? 'lv2' : 'lv1';
        return v >= 0.6 * max ? 'lv2' : 'lv1';
    }
    const overCount = (r, from) => {
        const m = mapFor(r.name);
        if (!m) return 0;
        return series(r).slice(Math.max(0, from)).filter(v => v >= m).length;
    };

    // ── matrix ───────────────────────────────────────────────────────────────
    function renderMatrix() {
        if (!data) return;
        const ni = nowIndex(data);
        const match = wildcard($('q').value.trim());
        let rows = data.rows.filter(r => !match || match(r.name));
        if ($('onlyOver').checked) rows = rows.filter(r => overCount(r, ni) > 0);
        const s = $('sort').value;
        const peakOf = r => Math.max(0, ...series(r).slice(Math.max(0, ni)));
        if (s === 'peak') rows.sort((a, b) => peakOf(b) - peakOf(a) || a.name.localeCompare(b.name));
        else if (s === 'over') rows.sort((a, b) => overCount(b, ni) - overCount(a, ni) || peakOf(b) - peakOf(a));
        const max = Math.max(1, ...rows.map(r => Math.max(...series(r))));

        let h = '<thead><tr><th class="nm">' + (data.level === 'center' ? 'CENTER' : 'SECTOR') + '</th>';
        for (let i = 0; i < data.bins; i++)
            h += `<th class="${i === ni ? 'now' : ''}">${hhmm(binTime(i))}</th>`;
        h += '</tr></thead><tbody>';
        let grp = null;
        const grouped = s === 'name' && data.level === 'sector' && !data.artcc;
        for (const r of rows) {
            if (grouped && r.artcc !== grp) {
                grp = r.artcc;
                h += `<tr class="grp"><td colspan="${data.bins + 1}">${esc(grp)}</td></tr>`;
            }
            const m = mapFor(r.name);
            const short = data.level === 'sector' && r.name.startsWith(r.artcc) && r.artcc !== 'OTHER'
                ? `${esc(r.artcc)}<b>${esc(r.name.slice(3))}</b>` : `<b>${esc(r.name)}</b>`;
            h += `<tr class="row${r.name === sel ? ' pick' : ''}" data-n="${esc(r.name)}">` +
                 `<td class="nm">${short}${maps[r.name] ? `<span class="ov" title="MAP set for this sector">/${maps[r.name]}</span>` : ''}</td>`;
            const v = series(r);
            for (let i = 0; i < data.bins; i++) {
                const cls = ['c', level(v[i], m, max)];
                if (i < ni) cls.push('past');
                if (i === ni) cls.push('now');
                if (r.name === sel && i === pickBin) cls.push('pick');
                h += `<td class="${cls.join(' ')}" data-i="${i}" title="${esc(r.name)} ${hhmm(binTime(i))}Z: ` +
                     `${r.n[i]} in sector (${r.air[i]} airborne), peak ${r.peak[i]}, ${r.ent[i]} entering">${v[i] || '·'}</td>`;
            }
            h += '</tr>';
        }
        h += '</tbody>';
        $('mx').innerHTML = h;
        $('empty').hidden = rows.length > 0;
        if (!rows.length) $('empty').textContent = data.rows.length
            ? 'No rows match the filter.' : 'No predicted traffic for this selection.';
        $('status').textContent = `${rows.length} ${data.level === 'center' ? 'centers' : 'sectors'} · updated ${hhmm(data.ts)}Z`;
    }

    $('mx').addEventListener('click', e => {
        const tr = e.target.closest('tr.row');
        if (!tr) return;
        const td = e.target.closest('td.c');
        const name = tr.dataset.n;
        if (td) pickBin = +td.dataset.i;
        else if (name !== sel) pickBin = null;
        if (!td && name === sel && data.level === 'center') {
            // Second click on a center drills into its sectors.
            $('level').value = 'sector'; wantArtcc = name; sel = null; pickBin = null;
            load(); return;
        }
        sel = name;
        saveUrl();
        renderMatrix();
        loadDetail();
    });

    // ── legend ───────────────────────────────────────────────────────────────
    function renderLegend() {
        const g = globalMap();
        const nOver = Object.keys(maps).length;
        $('legend').innerHTML = (g || nOver)
            ? `<span><i style="background:#0f2a17"></i>under half MAP</span><span><i style="background:#1f4a2a"></i>half to 80%</span>` +
              `<span><i style="background:#4a4310"></i>80% to MAP</span><span><i style="background:#5a1414"></i>at or over MAP</span>` +
              `<span class="dim">MAP ${g || 'none'} for all${nOver ? `, ${nOver} set per sector` : ''}</span>`
            : `<span><i style="background:#0f2a17"></i><i style="background:#1f4a2a"></i>shaded by count only</span>` +
              `<span class="dim">set a MAP to flag busy bins (thresholds are not in the SWIM feed)</span>`;
    }

    // ── detail ───────────────────────────────────────────────────────────────
    async function loadDetail() {
        if (!sel || !data) { $('detail').hidden = true; return; }
        const q = new URLSearchParams({ level: data.level, hours: $('hours').value });
        try {
            const r = await fetch(`/api/tfms/sector-load/${encodeURIComponent(sel)}?${q}`);
            if (!r.ok) return;
            detail = await r.json();
            renderDetail();
        } catch { /* keep the last one */ }
    }

    function el(name, attrs, text) {
        const e = document.createElementNS(SVGNS, name);
        for (const k in attrs) e.setAttribute(k, attrs[k]);
        if (text != null) e.textContent = text;
        return e;
    }

    function drawChart(host) {
        const d = detail, m = mapFor(d.name);
        const W = Math.max(280, (host.clientWidth || 900) - 16), H = 210, padL = 30, padR = 10, padT = 12, padB = 22;
        const top = Math.max(4, m ? m + 2 : 0, ...d.n, ...d.peak);
        const sy = v => padT + (H - padT - padB) * (1 - v / top);
        const bw = (W - padL - padR) / d.bins;
        const ni = nowIndex(d);
        const svg = el('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
        const step = top > 40 ? 10 : top > 16 ? 5 : 2;
        for (let v = 0; v <= top; v += step) {
            svg.appendChild(el('line', { class: 'grid', x1: padL, x2: W - padR, y1: sy(v), y2: sy(v) }));
            svg.appendChild(el('text', { class: 'ax', x: padL - 4, y: sy(v) + 3, 'text-anchor': 'end' }, v));
        }
        const pts = [];
        for (let i = 0; i < d.bins; i++) {
            const x = padL + i * bw, g = el('g', { class: 'bar' + (i < ni ? ' past' : '') + (i === pickBin ? ' pick' : '') });
            g.appendChild(el('rect', { class: 'hit', x, y: padT, width: bw, height: H - padT - padB }));
            const air = d.air[i], plan = d.n[i] - air;
            const w = Math.max(1, bw - 3);
            if (air) g.appendChild(el('rect', { x: x + 1.5, y: sy(air), width: w, height: sy(0) - sy(air), fill: AIR }));
            if (plan) g.appendChild(el('rect', { x: x + 1.5, y: sy(d.n[i]), width: w, height: sy(air) - sy(d.n[i]), fill: PLAN }));
            if (d.n[i]) g.appendChild(el('text', { class: 'cnt', x: x + bw / 2, y: sy(d.n[i]) - 3, 'text-anchor': 'middle' }, d.n[i]));
            const every = bw < 22 ? 4 : bw < 40 ? 2 : 1;
            if (i % every === 0) g.appendChild(el('text', { class: 'ax', x: x + bw / 2, y: H - 7, 'text-anchor': 'middle' }, hhmm(binTime(i))));
            g.addEventListener('click', () => { pickBin = pickBin === i ? null : i; renderMatrix(); renderDetail(); });
            svg.appendChild(g);
            pts.push([x + bw / 2, sy(d.peak[i])]);
        }
        svg.appendChild(el('polyline', { class: 'pkl', points: pts.map(p => p.join(',')).join(' ') }));
        for (const [x, y] of pts) svg.appendChild(el('circle', { class: 'pk', cx: x, cy: y, r: 2.2 }));
        if (ni >= 0 && ni < d.bins) {
            const x = padL + (ni + (Date.parse(d.ts) - Date.parse(d.from) - ni * d.bin * 60000) / (d.bin * 60000)) * bw;
            svg.appendChild(el('line', { class: 'now', x1: x, x2: x, y1: padT, y2: H - padB }));
        }
        if (m) {
            svg.appendChild(el('line', { class: 'mapl', x1: padL, x2: W - padR, y1: sy(m), y2: sy(m) }));
            svg.appendChild(el('text', { class: 'mapt', x: W - padR - 2, y: sy(m) - 4, 'text-anchor': 'end' }, `MAP ${m}`));
        }
        host.replaceChildren(svg);
    }

    function renderDetail() {
        const d = detail;
        if (!d || d.name !== sel) return;
        const box = $('detail');
        box.hidden = false;
        const ni = Math.max(0, nowIndex(d));
        const peakAhead = Math.max(0, ...d.n.slice(ni));
        const own = maps[d.name] || '';
        const isCenter = d.level === 'center';
        box.innerHTML = `
            <div class="sl-dh">
                <h2>${esc(d.name)}</h2>
                <span class="meta">${isCenter ? 'center' : esc(d.artcc)} · ${d.flights.length} flights in window · busiest bin ${peakAhead}</span>
                <label>MAP <input id="ownMap" type="number" min="1" max="200" value="${own}" placeholder="${globalMap() || 'none'}"></label>
                ${isCenter ? `<button type="button" id="drill">SECTORS</button>` : ''}
                <button type="button" class="x" id="close">CLOSE</button>
            </div>
            <div class="sl-svg" id="chart"></div>
            <div class="sl-dl">
                <span><i style="background:${AIR}"></i>airborne</span><span><i style="background:${PLAN}"></i>not yet departed</span>
                <span><i class="pk"></i>peak at once (per minute)</span><span class="dim">click a bar for its flights</span>
            </div>
            <div class="sl-list" id="list"></div>`;
        drawChart($('chart'));
        renderList();
        $('close').onclick = () => { sel = null; pickBin = null; box.hidden = true; saveUrl(); renderMatrix(); };
        if (isCenter) $('drill').onclick = () => { $('level').value = 'sector'; wantArtcc = d.name; sel = null; pickBin = null; load(); };
        $('ownMap').onchange = e => {
            const v = +e.target.value;
            if (v > 0) maps[d.name] = v; else delete maps[d.name];
            writeMaps(maps);
            renderLegend(); renderMatrix(); drawChart($('chart'));
        };
    }

    const SORTS = {
        cs: f => f.cs || '', type: f => f.type || '', dep: f => f.dep || '', arr: f => f.arr || '',
        alt: f => f.alt || 0, in: f => f.in, out: f => f.out, dwell: f => Date.parse(f.out) - Date.parse(f.in),
    };

    function renderList() {
        const d = detail;
        let fl = d.flights;
        let title = 'ALL FLIGHTS IN WINDOW';
        if (pickBin != null) {
            const a = Date.parse(d.from) + pickBin * d.bin * 60000, b = a + d.bin * 60000;
            fl = fl.filter(f => Date.parse(f.in) < b && Date.parse(f.out) > a || Date.parse(f.in) === a);
            title = `IN SECTOR ${hhmm(a)}-${hhmm(b)}Z`;
        }
        const key = SORTS[sortKey] || SORTS.in;
        fl = [...fl].sort((x, y) => (key(x) > key(y) ? 1 : key(x) < key(y) ? -1 : 0) * sortDir);
        const alt = a => (a ? (a >= 18000 ? 'FL' + String(Math.round(a / 100)).padStart(3, '0') : a.toLocaleString()) : '');
        const dw = f => Math.round((Date.parse(f.out) - Date.parse(f.in)) / 60000);
        const th = (k, t) => `<th data-k="${k}">${t}${sortKey === k ? (sortDir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
        $('list').innerHTML = `<div class="lh">${title} <span>${fl.length}</span></div><div class="sl-tw"><table><thead><tr>` +
            th('cs', 'CALLSIGN') + th('type', 'TYPE') + th('dep', 'DEP') + th('arr', 'ARR') + th('alt', 'ALT') +
            th('in', 'IN') + th('out', 'OUT') + th('dwell', 'MIN') + '<th>STATUS</th></tr></thead><tbody>' +
            fl.map(f => `<tr><td class="cs">${f.cs ? `<a href="/track/${encodeURIComponent(f.cs)}">${esc(f.cs)}</a>` : '?'}</td>` +
                `<td>${esc(f.type)}</td><td>${esc(f.dep)}</td><td>${esc(f.arr)}</td><td>${alt(f.alt)}</td>` +
                `<td>${hhmm(f.in)}</td><td>${hhmm(f.out)}</td><td>${dw(f)}</td>` +
                `<td><i style="background:${f.air ? AIR : PLAN}"></i>${esc(f.status || (f.air ? 'airborne' : ''))}</td></tr>`).join('') +
            '</tbody></table></div>';
        $('list').querySelectorAll('th[data-k]').forEach(t => t.onclick = () => {
            if (sortKey === t.dataset.k) sortDir = -sortDir; else { sortKey = t.dataset.k; sortDir = 1; }
            renderList();
        });
    }

    // ── load ─────────────────────────────────────────────────────────────────
    async function load() {
        const q = new URLSearchParams({ level: $('level').value, hours: $('hours').value });
        const artcc = wantArtcc || $('artcc').value;
        if (artcc) q.set('artcc', artcc);
        try {
            const r = await fetch('/api/tfms/sector-load?' + q);
            if (!r.ok) { $('status').textContent = 'load failed'; return; }
            data = await r.json();
        } catch { $('status').textContent = 'load failed'; return; }
        const s = $('artcc');
        s.innerHTML = '<option value="">ALL</option>' + data.artccs.map(a =>
            `<option value="${esc(a.id)}">${esc(a.id)} (${a.sectors})</option>`).join('');
        s.value = data.artcc || '';
        wantArtcc = '';
        if (sel && !data.rows.some(r => r.name === sel)) { sel = null; pickBin = null; $('detail').hidden = true; }
        saveUrl();
        renderLegend();
        renderMatrix();
        if (sel) loadDetail();
    }

    for (const id of ['level', 'artcc', 'hours'])
        $(id).addEventListener('change', () => { if (id !== 'hours') { sel = null; pickBin = null; $('detail').hidden = true; } load(); });
    for (const id of ['metric', 'sort', 'onlyOver'])
        $(id).addEventListener('change', () => { saveUrl(); renderMatrix(); });
    $('q').addEventListener('input', () => { saveUrl(); renderMatrix(); });
    $('map').addEventListener('input', () => { saveUrl(); renderLegend(); renderMatrix(); if (detail && sel) renderDetail(); });
    window.addEventListener('resize', () => { if (detail && sel && !$('detail').hidden) drawChart($('chart')); });

    $('note').innerHTML =
        'Counts are TFMS predictions: each flight\'s sector crossing times, relative to its ETD. A flight is in a sector ' +
        'from its entry until it enters the next one, and in its last sector until its ETA. <b>In sector during bin</b> ' +
        'counts every flight there at any moment of the quarter hour; <b>peak at once</b> is the most there at any whole ' +
        'minute; <b>entering</b> counts entries. Cancelled, completed and landed flights are left out. ' +
        'Flights not yet departed are included at their estimated times, so later bins move as departures firm up. ' +
        'MAP thresholds are not published in SWIM; set your own. A center row: click once for its chart, twice for its sectors.';

    load();
    setInterval(load, 60000);
})();
