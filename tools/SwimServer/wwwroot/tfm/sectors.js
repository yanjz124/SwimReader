// ─────────────────────────────────────────────────────────────────────────────
// Predicted sector and center load, in the shape of a Monitor Alert table.
//
// Rows are sectors (or centers), columns quarter hours from now. A cell is the
// number of flights TFMS predicts in that sector at any moment of the quarter
// hour (or the most in it at once, or how many enter). Spans come from TFMS's
// predicted crossing times: a flight is in a sector from its entry until it
// enters the next one, and in the last one until its ETA (see SectorLoad).
//
// Alert thresholds (MAP) are not in the SWIM feed. Each has two levels, yellow
// and red. The pair typed in the bar applies to every row; a pair set for a
// center applies to all its sectors; a pair set for one sector overrides both.
// All of it is kept in this browser. Without one, cells are shaded by count
// only and nothing is flagged.
//
// COMBINED rolls each ERAM sector into the position working it, from the AIXM
// position data (server side, SectorLoad.SectorOwners), so a row is what one
// controller is actually working. TRACON rows below the matrix are live STARS
// counts under a ceiling, not predictions.
// ─────────────────────────────────────────────────────────────────────────────
(() => {
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const hhmm = t => new Date(t).toISOString().slice(11, 16).replace(':', '');
    const SVGNS = 'http://www.w3.org/2000/svg';
    const ALERT_KEY = 'tfm.sectorAlert.v1', OLD_MAP_KEY = 'tfm.sectorMap', TRACON_KEY = 'tfm.tracons.v1';
    const AIR = '#4fb86a', PLAN = '#4a8fd6';

    const params = new URLSearchParams(location.search);
    let data = null, detail = null, sel = params.get('sel') || null, pickBin = null;
    let sortKey = 'in', sortDir = 1;

    for (const id of ['level', 'hours', 'metric', 'sort', 'q'])
        if (params.get(id)) $(id).value = params.get(id);
    if (params.get('over') === '1') $('onlyOver').checked = true;
    if (params.get('combine') === '1') $('combine').checked = true;
    let wantArtcc = (params.get('artcc') || '').toUpperCase();

    // ── alert thresholds: all rows, per center, per sector ───────────────────
    const store = {
        get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch { return d; } },
        set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } },
    };
    function readAlerts() {
        const a = store.get(ALERT_KEY, null) || { all: {}, artcc: {}, sector: {} };
        a.all = a.all || {}; a.artcc = a.artcc || {}; a.sector = a.sector || {};
        // The single MAP this page used to keep per sector becomes that sector's red level.
        const old = store.get(OLD_MAP_KEY, null);
        if (old && typeof old === 'object') {
            for (const [k, v] of Object.entries(old)) if (v > 0 && !a.sector[k]) a.sector[k] = { r: v };
            store.set(ALERT_KEY, a);
            try { localStorage.removeItem(OLD_MAP_KEY); } catch { /* ignore */ }
        }
        return a;
    }
    let alerts = readAlerts();
    const pos = v => (+v > 0 ? +v : null);
    // URL y/r (and the old map=) seed the all-rows pair, so a shared link carries it.
    if (params.get('y')) alerts.all.y = pos(params.get('y'));
    if (params.get('r') || params.get('map')) alerts.all.r = pos(params.get('r') || params.get('map'));
    $('ay').value = alerts.all.y || ''; $('ar').value = alerts.all.r || '';
    const saveAlerts = () => store.set(ALERT_KEY, alerts);
    const artccOf = name => (/^Z[A-Z]{2}/.test(name) ? name.slice(0, 3) : 'OTHER');
    // Each level resolves on its own: a sector can set only red and inherit yellow.
    function thresholds(name) {
        const s = alerts.sector[name] || {}, c = data && data.level === 'sector' ? alerts.artcc[artccOf(name)] || {} : {};
        const pick = k => pos(s[k]) || pos(c[k]) || pos(alerts.all[k]);
        return { y: pick('y'), r: pick('r') };
    }
    const anyAlerts = () => !!(alerts.all.y || alerts.all.r || Object.keys(alerts.artcc).length || Object.keys(alerts.sector).length);

    function saveUrl() {
        const p = new URLSearchParams();
        if ($('level').value !== 'center') p.set('level', $('level').value);
        if ($('artcc').value) p.set('artcc', $('artcc').value);
        if ($('hours').value !== '4') p.set('hours', $('hours').value);
        if ($('metric').value !== 'n') p.set('metric', $('metric').value);
        if ($('sort').value !== 'name') p.set('sort', $('sort').value);
        if (alerts.all.y) p.set('y', alerts.all.y);
        if (alerts.all.r) p.set('r', alerts.all.r);
        if ($('combine').checked) p.set('combine', '1');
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
    // Shade: at or over red is red, at or over yellow is yellow; under both,
    // green, scaled to the busiest cell shown, so nothing is flagged.
    function level(v, t, max) {
        if (!v) return 'z';
        if (t.r && v >= t.r) return 'lv4';
        if (t.y && v >= t.y) return 'lv3';
        const ref = t.y || t.r || max;
        return v >= 0.6 * ref ? 'lv2' : 'lv1';
    }
    const lowest = t => Math.min(t.y || Infinity, t.r || Infinity);
    const overCount = (r, from) => {
        const m = lowest(thresholds(r.name));
        if (!isFinite(m)) return 0;
        return series(r).slice(Math.max(0, from)).filter(v => v >= m).length;
    };
    const redCount = (r, from) => {
        const m = thresholds(r.name).r;
        return m ? series(r).slice(Math.max(0, from)).filter(v => v >= m).length : 0;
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
        else if (s === 'over') rows.sort((a, b) => redCount(b, ni) - redCount(a, ni) || overCount(b, ni) - overCount(a, ni) || peakOf(b) - peakOf(a));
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
            const m = thresholds(r.name);
            const short = data.level === 'sector' && r.name.startsWith(r.artcc) && r.artcc !== 'OTHER'
                ? `${esc(r.artcc)}<b>${esc(r.name.slice(3))}</b>` : `<b>${esc(r.name)}</b>`;
            const own = alerts.sector[r.name];
            const ov = own && (own.y || own.r)
                ? `<span class="ov" title="alert levels set for this row">${own.y || '-'}/${own.r || '-'}</span>` : '';
            const others = (r.members || []).filter(x => x !== r.name);
            const comb = r.combined
                ? `<span class="cmb" title="Worked by one position (AIXM): ${esc((r.members || []).join(' '))}">+${others.map(x => esc(x.slice(3))).join(' ')}</span>` : '';
            h += `<tr class="row${r.name === sel ? ' pick' : ''}" data-n="${esc(r.name)}">` +
                 `<td class="nm">${short}${comb}${ov}</td>`;
            const v = series(r);
            for (let i = 0; i < data.bins; i++) {
                const cls = ['c', level(v[i], m, max)];
                if (i < ni) cls.push('past');
                if (i === ni) cls.push('now');
                if (r.name === sel && i === pickBin) cls.push('pick');
                h += `<td class="${cls.join(' ')}" data-i="${i}" title="${esc(r.name)}${r.combined ? ' (combined)' : ''} ${hhmm(binTime(i))}Z: ` +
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
        const nC = Object.keys(alerts.artcc).length, nS = Object.keys(alerts.sector).length;
        let h = anyAlerts()
            ? `<span><i style="background:#0f2a17"></i><i style="background:#1f4a2a"></i>under yellow</span>` +
              `<span><i style="background:#4a4310"></i>at or over yellow</span><span><i style="background:#5a1414"></i>at or over red</span>` +
              `<span class="dim">all rows ${alerts.all.y || '-'}/${alerts.all.r || '-'}` +
              `${nC ? `, ${nC} center${nC > 1 ? 's' : ''}` : ''}${nS ? `, ${nS} row${nS > 1 ? 's' : ''} set` : ''}</span>`
            : `<span><i style="background:#0f2a17"></i><i style="background:#1f4a2a"></i>shaded by count only</span>` +
              `<span class="dim">set yellow/red levels to flag busy bins (thresholds are not in the SWIM feed)</span>`;
        if (data && data.combine) {
            const a = data.aixm || [];
            const age = a.length ? Math.round(Math.max(...a.map(x => Date.parse(data.ts) - Date.parse(x.updatedAt))) / 60000) : null;
            h += a.length
                ? `<span class="dim">combined from AIXM position data for ${a.map(x => esc(x.artcc)).join(' ')}; oldest ${age} min</span>`
                : `<span class="dim">no AIXM position data for this selection, so nothing is combined</span>`;
        }
        $('legend').innerHTML = h;
    }

    // ── detail ───────────────────────────────────────────────────────────────
    async function loadDetail() {
        if (!sel || !data) { $('detail').hidden = true; return; }
        const q = new URLSearchParams({ level: data.level, hours: $('hours').value });
        if (data.combine) q.set('combine', 'true');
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
        const d = detail, t = thresholds(d.name);
        const W = Math.max(280, (host.clientWidth || 900) - 16), H = 210, padL = 30, padR = 10, padT = 12, padB = 22;
        const top = Math.max(4, (t.r || t.y || 0) + 2, ...d.n, ...d.peak);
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
        for (const [k, v] of [['y', t.y], ['r', t.r]]) {
            if (!v) continue;
            svg.appendChild(el('line', { class: 'mapl ' + k, x1: padL, x2: W - padR, y1: sy(v), y2: sy(v) }));
            svg.appendChild(el('text', { class: 'mapt ' + k, x: W - padR - 2, y: sy(v) - 4, 'text-anchor': 'end' }, `${k === 'y' ? 'YELLOW' : 'RED'} ${v}`));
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
        const own = alerts.sector[d.name] || {};
        const isCenter = d.level === 'center';
        const art = isCenter ? null : d.artcc !== 'OTHER' ? d.artcc : null;
        const cen = art ? alerts.artcc[art] || {} : {};
        const inh = thresholds(d.name);
        const inp = (id, v, ph) => `<input id="${id}" type="number" min="1" max="300" value="${v || ''}" placeholder="${ph || '-'}">`;
        const mem = (d.members || []).length > 1
            ? `<div class="sl-mem">Combined: one position works ${d.members.map(esc).join(', ')} (from AIXM position data).</div>` : '';
        box.innerHTML = `
            <div class="sl-dh">
                <h2>${esc(d.name)}</h2>
                <span class="meta">${isCenter ? 'center' : esc(d.artcc)} · ${d.flights.length} flights in window · busiest bin ${peakAhead}</span>
                <label title="This row only">ROW ${inp('ownY', own.y, inh.y)}/${inp('ownR', own.r, inh.r)}</label>
                ${art ? `<label title="Every ${esc(art)} sector without its own levels">${esc(art)} ${inp('cenY', cen.y, alerts.all.y)}/${inp('cenR', cen.r, alerts.all.r)}</label>` : ''}
                ${isCenter ? `<button type="button" id="drill">SECTORS</button>` : ''}
                <button type="button" class="x" id="close">CLOSE</button>
            </div>
            ${mem}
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
        const setPair = (bucket, key, yId, rId) => {
            const v = { y: pos($(yId).value), r: pos($(rId).value) };
            if (v.y || v.r) bucket[key] = v; else delete bucket[key];
            saveAlerts(); renderLegend(); renderMatrix(); drawChart($('chart'));
        };
        $('ownY').onchange = $('ownR').onchange = () => setPair(alerts.sector, d.name, 'ownY', 'ownR');
        if (art) $('cenY').onchange = $('cenR').onchange = () => setPair(alerts.artcc, art, 'cenY', 'cenR');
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
        if ($('combine').checked && $('level').value === 'sector') q.set('combine', 'true');
        $('combine').disabled = $('level').value !== 'sector';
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

    for (const id of ['level', 'artcc', 'hours', 'combine'])
        $(id).addEventListener('change', () => { if (id !== 'hours') { sel = null; pickBin = null; $('detail').hidden = true; } load(); });
    for (const id of ['metric', 'sort', 'onlyOver'])
        $(id).addEventListener('change', () => { saveUrl(); renderMatrix(); });
    $('q').addEventListener('input', () => { saveUrl(); renderMatrix(); });
    for (const id of ['ay', 'ar'])
        $(id).addEventListener('input', () => {
            alerts.all = { y: pos($('ay').value), r: pos($('ar').value) };
            saveAlerts(); saveUrl(); renderLegend(); renderMatrix(); if (detail && sel) renderDetail();
        });
    window.addEventListener('resize', () => { if (detail && sel && !$('detail').hidden) drawChart($('chart')); });

    $('note').innerHTML =
        'Counts are TFMS predictions: each flight\'s sector crossing times, relative to its ETD. A flight is in a sector ' +
        'from its entry until it enters the next one, and in its last sector until its ETA. <b>In sector during bin</b> ' +
        'counts every flight there at any moment of the quarter hour; <b>peak at once</b> is the most there at any whole ' +
        'minute; <b>entering</b> counts entries. Cancelled, completed and landed flights are left out. ' +
        'Flights not yet departed are included at their estimated times, so later bins move as departures firm up. ' +
        'Alert thresholds (MAP) are not published in SWIM; set your own yellow and red levels for every row in the bar, ' +
        'or per center and per row in a row\'s panel. <b>Combined</b> rolls each sector into the position working it now, ' +
        'from the AIXM position data (only numbered ERAM sectors; terminal sectors stay as they are). ' +
        '<b>TRACON</b> counts are live STARS targets at or below the ceiling you set, not predictions: TFMS carries no ' +
        'altitude per sector crossing. A center row: click once for its chart, twice for its sectors.';

    // ── TRACON rows: live STARS counts under a ceiling ───────────────────────
    // Kept per browser: [{fac, ceil (hundreds of feet), y, r}]. The trend is the
    // last ten minutes this page has seen; nothing is stored server side.
    let tracons = store.get(TRACON_KEY, []);
    if (!Array.isArray(tracons)) tracons = [];
    const trend = {};
    const TREND_N = 40;
    function spark(vals, t) {
        if (vals.length < 2) return '';
        const W = 120, H = 22, top = Math.max(4, t.r || 0, ...vals);
        const pts = vals.map((v, i) => `${(i / (TREND_N - 1) * W).toFixed(1)},${(H - 2 - v / top * (H - 4)).toFixed(1)}`).join(' ');
        const line = (v, c) => (v ? `<line class="${c}" x1="0" x2="${W}" y1="${H - 2 - v / top * (H - 4)}" y2="${H - 2 - v / top * (H - 4)}"/>` : '');
        return `<svg class="tr-sp" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${line(t.y, 'y')}${line(t.r, 'r')}<polyline points="${pts}"/></svg>`;
    }
    function renderTracons(res) {
        const rows = res ? res.rows : [];
        const byFac = Object.fromEntries(rows.map(r => [r.fac, r]));
        if (res && res.facilities) $('trFacs').innerHTML = res.facilities.map(f => `<option value="${esc(f)}">`).join('');
        $('trBody').innerHTML = tracons.map((t, i) => {
            const r = byFac[t.fac], th = { y: pos(t.y), r: pos(t.r) };
            const lv = r ? level(r.n, th, Math.max(1, r.n)) : 'z';
            return `<tr data-i="${i}"><td class="nm"><b>${esc(t.fac)}</b></td>` +
                `<td><input class="tr-c" type="number" min="1" max="600" value="${t.ceil}" title="ceiling, hundreds of feet"></td>` +
                `<td class="c ${lv}">${r ? (r.live ? r.n : '<span class="dim" title="no STARS data from this facility">-</span>') : '…'}</td>` +
                `<td>${r && r.live ? r.tagged : ''}</td><td class="dim">${r && r.live ? r.above : ''}</td>` +
                `<td class="dim">${r && r.live ? r.noAlt : ''}</td>` +
                `<td>${spark(trend[t.fac] || [], th)}</td>` +
                `<td><input class="tr-y" type="number" min="1" max="300" value="${t.y || ''}" placeholder="-">/` +
                `<input class="tr-r" type="number" min="1" max="300" value="${t.r || ''}" placeholder="-"></td>` +
                `<td><button type="button" class="tr-x" title="remove">X</button></td></tr>`;
        }).join('');
        $('trEmpty').hidden = tracons.length > 0;
    }
    async function loadTracons() {
        if (!tracons.length) { renderTracons(null); return; }
        const f = tracons.map(t => `${t.fac}:${t.ceil}`).join(',');
        try {
            const r = await fetch('/api/tfms/tracon-load?f=' + encodeURIComponent(f));
            if (!r.ok) return;
            const res = await r.json();
            for (const row of res.rows) {
                if (!row.live) continue;
                const a = trend[row.fac] = trend[row.fac] || [];
                a.push(row.n);
                if (a.length > TREND_N) a.shift();
            }
            renderTracons(res);
            $('trStatus').textContent = `live · ${hhmm(res.ts)}Z`;
        } catch { /* keep the last */ }
    }
    const saveTracons = () => store.set(TRACON_KEY, tracons);
    $('trAdd').addEventListener('click', () => {
        const fac = $('trFac').value.trim().toUpperCase();
        const ceil = Math.min(600, Math.max(1, Math.round(+$('trCeil').value || 170)));
        if (!/^[A-Z0-9]{2,5}$/.test(fac)) return;
        const had = tracons.find(t => t.fac === fac);
        if (had) had.ceil = ceil; else tracons.push({ fac, ceil });
        delete trend[fac];
        $('trFac').value = '';
        saveTracons(); loadTracons();
    });
    $('trFac').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('trAdd').click(); } });
    $('trBody').addEventListener('change', e => {
        const tr = e.target.closest('tr'); if (!tr) return;
        const t = tracons[+tr.dataset.i]; if (!t) return;
        if (e.target.classList.contains('tr-c')) { t.ceil = Math.min(600, Math.max(1, Math.round(+e.target.value || 170))); delete trend[t.fac]; }
        if (e.target.classList.contains('tr-y')) t.y = pos(e.target.value);
        if (e.target.classList.contains('tr-r')) t.r = pos(e.target.value);
        saveTracons(); loadTracons();
    });
    $('trBody').addEventListener('click', e => {
        if (!e.target.classList.contains('tr-x')) return;
        const t = tracons[+e.target.closest('tr').dataset.i];
        tracons = tracons.filter(x => x !== t);
        saveTracons(); loadTracons();
    });

    load();
    setInterval(load, 60000);
    loadTracons();
    setInterval(loadTracons, 15000);
})();
