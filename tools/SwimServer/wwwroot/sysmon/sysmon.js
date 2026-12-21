// Server Monitor (sysmon/index.html): this deployment as a task manager. Four notebook pages:
// Processes (the two services, clients, runtime), Resources (CPU, memory and feed throughput
// graphs), Feeds (every SWIM feed's health, the STDDS neighbor's share) and File Systems (disk
// and data sets). Polls the operator-only endpoints; a 403 shows the sign-in note instead.
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    const num = (v, d = 1) => (v == null || !isFinite(v) ? '\u2014' : Number(v).toFixed(d));
    const every = (fn, ms) => (window.SwimLive ? SwimLive.every(fn, ms) : setInterval(fn, ms));

    // ── Notebook ──────────────────────────────────────────────────────────
    let tab = 'proc';
    try { tab = sessionStorage.getItem('sysmon.tab') || 'proc'; } catch { /* private mode */ }
    function show(t) {
        tab = t;
        document.querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
        document.querySelectorAll('.page').forEach(p => p.classList.toggle('on', p.id === 'p-' + t));
        try { sessionStorage.setItem('sysmon.tab', t); } catch { /* private mode */ }
        if (t === 'res') drawAll();
        if (t === 'fs') loadStorage();
    }
    document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => show(b.dataset.tab)));

    let denied = false;
    function deny() {
        if (denied) return;
        denied = true;
        $('denied').hidden = false;
        $('pages').hidden = true;
    }
    async function get(url) {
        const r = await fetch(url, { cache: 'no-store' });
        if (r.status === 401 || r.status === 403) { deny(); return null; }
        if (!r.ok) throw new Error(url + ' ' + r.status);
        return r.json();
    }

    // ── Samples kept in the page for the graphs ──────────────────────────
    const CPU_N = 120;               // 120 samples at 3 s = 6 minutes
    const cpu = [], mem = [];
    let sys = null, feed = null, stdds = null, storage = null;

    async function loadSystem() {
        try { sys = await get('/api/system'); } catch { sys = null; }
        if (!sys) { renderProc(); return; }
        cpu.push(sys.cpuPercent); if (cpu.length > CPU_N) cpu.shift();
        mem.push([sys.memWorkingSetMB, sys.gcHeapMB]); if (mem.length > CPU_N) mem.shift();
        renderProc();
        if (tab === 'res') { drawCpu(); drawMem(); }
        $('sbHost').textContent = (sys.machine || '') + ' \u00b7 ' + sys.cores + ' cores \u00b7 .NET ' + (sys.dotnet || '?');
        $('sbTime').textContent = 'Updated ' + new Date().toLocaleTimeString();
    }
    async function loadFeed() {
        try { feed = await get('/api/feed'); } catch { feed = null; }
        try { stdds = await get('/api/feed/stdds'); } catch { stdds = null; }
        renderFeeds();
        renderProc();
        if (tab === 'res') drawNet();
    }
    async function loadStorage() {
        try { storage = await get('/api/storage'); } catch { storage = null; }
        renderStorage();
    }

    // ── Processes ─────────────────────────────────────────────────────────
    function meter(pct) {
        const p = Math.max(0, Math.min(100, pct || 0));
        return '<span class="meter"><i style="width:' + p.toFixed(0) + '%"></i></span>';
    }
    function dur(sec) {
        if (sec == null) return '\u2014';
        const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
        return (d ? d + 'd ' : '') + (d || h ? h + 'h ' : '') + m + 'm';
    }
    function mb(v) { return v == null ? '\u2014' : (v >= 1024 ? (v / 1024).toFixed(2) + ' GiB' : v + ' MiB'); }
    function renderProc() {
        const rows = [];
        if (sys) {
            rows.push('<tr><td><b>SwimServer</b> <span class="dim">(sfdps-eram, :5001)</span></td>'
                + '<td><span class="st ok">Running</span></td>'
                + '<td class="n">' + meter(sys.cpuPercent) + num(sys.cpuPercent) + '</td>'
                + '<td class="n">' + mb(sys.memWorkingSetMB) + '</td><td class="n">' + mb(sys.gcHeapMB) + '</td>'
                + '<td class="n">' + esc(sys.threads) + '</td><td class="n">' + esc(sys.pid) + '</td><td>' + esc(sys.uptime || dur(sys.uptimeSec)) + '</td></tr>');
        }
        if (stdds) {
            const up = stdds.reachable !== false;
            rows.push('<tr><td><b>SwimReader.Server</b> <span class="dim">(swimreader-stdds, :5000)</span></td>'
                + '<td>' + (up ? (stdds.connected ? '<span class="st ok">Running</span>' : '<span class="st warn">Not connected</span>')
                    : '<span class="st bad">Unreachable</span>') + '</td>'
                + '<td class="n dim">\u2014</td><td class="n dim">\u2014</td><td class="n dim">\u2014</td><td class="n dim">\u2014</td><td class="n dim">\u2014</td>'
                + '<td>' + (up ? dur(stdds.uptimeSec) : '\u2014') + '</td></tr>');
        }
        $('procTable').tBodies[0].innerHTML = rows.join('') || '<tr><td colspan="8" class="dim">Loading\u2026</td></tr>';
        if (!sys) return;
        const cl = (sys.wsByFeed || []).map(f => '<tr><td>' + esc(f.feed) + '</td><td class="n">' + esc(f.count) + '</td></tr>');
        cl.push('<tr><td><b>Total</b></td><td class="n"><b>' + esc(sys.wsClients) + '</b></td></tr>');
        $('clientTable').tBodies[0].innerHTML = cl.join('');
        const kv = [
            ['Host', sys.machine], ['Processor cores', sys.cores], ['.NET', sys.dotnet],
            ['Flights tracked', sys.flights != null ? Number(sys.flights).toLocaleString() : null],
            ['Garbage collections', 'gen0 ' + sys.gen0 + ' \u00b7 gen1 ' + sys.gen1 + ' \u00b7 gen2 ' + sys.gen2],
            ['Disk free', sys.diskFreeGB != null ? sys.diskFreeGB + ' of ' + sys.diskTotalGB + ' GB' : null],
            ['Feed host', feed ? (feed.feedHost || '(no guard)') + (feed.liveFeed ? '' : ' \u00b7 feed off') : null],
        ];
        $('rtTable').tBodies[0].innerHTML = kv.map(([k, v]) => '<tr><td>' + esc(k) + '</td><td>' + esc(v == null ? '\u2014' : v) + '</td></tr>').join('');
    }

    // ── Feeds ─────────────────────────────────────────────────────────────
    const STATE = {
        ok: ['ok', 'OK'], idle: ['off', 'Idle'], gated: ['off', 'Gated'], lagging: ['warn', 'Lagging'],
        saturated: ['warn', 'Saturated'], silent: ['warn', 'Silent'], loss: ['bad', 'Data loss'],
    };
    function state(s) {
        const [cls, label] = STATE[s] || ['off', s || '\u2014'];
        return '<span class="st ' + cls + '">' + esc(label) + '</span>';
    }
    function age(s) { return s == null ? '\u2014' : s < 60 ? num(s) + ' s ago' : dur(s) + ' ago'; }
    function renderFeeds() {
        const feeds = (feed && feed.feeds) || [];
        $('feedHost').textContent = feed ? 'on ' + (feed.host || '?') + (feed.liveFeed ? '' : ' \u00b7 feed consumers off: ' + (feed.feedBlocked || '')) : '';
        $('feedTable').tBodies[0].innerHTML = feeds.map(f => '<tr><td><b>' + esc(f.feed) + '</b></td><td>' + state(f.state) + '</td>'
            + '<td class="n">' + num(f.msgsPerSec) + '</td><td class="n">' + num(f.kbPerSec) + '</td>'
            + '<td class="n">' + meter(f.busyPct) + num(f.busyPct, 0) + '</td><td class="n">' + num(f.waitPct, 0) + '</td>'
            + '<td class="n">' + num(f.lagSec) + '</td><td class="n">' + num(f.lagFloorSec) + '</td>'
            + '<td class="n">' + esc(f.flows ?? '\u2014') + '</td><td class="n">' + esc(f.reconnects ?? 0) + '</td>'
            + '<td class="n">' + (f.discardEvents ? '<b class="bad">' + esc(f.discardEvents) + '</b>' : '0') + '</td>'
            + '<td class="n">' + age(f.lastMsgAgeSec) + '</td></tr>').join('')
            || '<tr><td colspan="12" class="dim">No feed figures.</td></tr>';

        if (stdds && stdds.reachable !== false && Array.isArray(stdds.services)) {
            $('stddsSub').textContent = (feed && feed.stddsOwnQueue ? 'its own STDDS queue' : 'shares the STDDS queue with this process')
                + ' \u00b7 ' + (stdds.flows || 1) + ' flow' + (stdds.flows === 1 ? '' : 's');
            $('stddsTable').tBodies[0].innerHTML = stdds.services.map(s => '<tr' + (s.feed === 'TOTAL' ? '' : ' class="sub"') + '><td>'
                + (s.feed === 'TOTAL' ? '<b>Total</b>' : esc(s.feed)) + '</td><td class="n">' + num(s.msgsPerSec) + '</td><td class="n">' + num(s.kbPerSec)
                + '</td><td class="n">' + num(s.lagSec) + '</td><td class="n">' + esc(s.discardEvents ?? 0) + '</td><td class="n">'
                + (s.feed === 'TOTAL' ? esc(stdds.inboundDropped ?? 0) : '') + '</td></tr>').join('');
        } else {
            $('stddsSub').textContent = stdds && stdds.reachable === false ? 'unreachable' : '';
            $('stddsTable').tBodies[0].innerHTML = '<tr><td colspan="6" class="dim">'
                + (stdds && stdds.reachable === false ? 'The service on port 5000 did not answer.' : 'Loading\u2026') + '</td></tr>';
        }

        const loss = feeds.filter(f => f.state === 'loss'), watch = feeds.filter(f => ['lagging', 'saturated', 'silent'].includes(f.state));
        $('verdict').innerHTML = !feeds.length ? ''
            : loss.length ? '<span class="bad">Data loss on ' + esc(loss.map(f => f.feed).join(', ')) + '.</span> The broker discarded messages before delivery.'
            : watch.length ? '<span class="warn">Watch ' + esc(watch.map(f => f.feed + ' (' + (STATE[f.state] || [0, f.state])[1].toLowerCase() + ')').join(', ')) + '.</span>'
            : '<span class="ok">All feeds healthy.</span>';
    }

    // ── File Systems ──────────────────────────────────────────────────────
    function bytes(n) {
        if (n == null) return '\u2014';
        const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let i = 0;
        while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
        return (i ? n.toFixed(1) : n) + ' ' + u[i];
    }
    function renderStorage() {
        const s = storage;
        if (!s) return;
        const used = s.diskTotalBytes != null ? s.diskTotalBytes - s.diskFreeBytes : null;
        const pct = used != null && s.diskTotalBytes ? used / s.diskTotalBytes * 100 : 0;
        $('diskBar').style.width = pct.toFixed(1) + '%';
        $('diskTxt').textContent = used != null ? bytes(used) + ' used of ' + bytes(s.diskTotalBytes) + ' (' + pct.toFixed(0) + '%) \u00b7 ' + bytes(s.diskFreeBytes) + ' free' : 'Unknown';
        const caps = new Map((s.buckets || []).map(b => [b.bucket, b]));
        const day = v => (v ? String(v).slice(0, 16).replace('T', ' ') + 'Z' : '\u2014');
        $('fsTable').tBodies[0].innerHTML = (s.datasets || []).map(d => {
            const b = d.bucket && caps.get(d.bucket);
            return '<tr><td>' + esc(d.name) + '</td><td class="dim">' + esc(d.group) + '</td><td class="n">' + bytes(d.bytes) + '</td><td class="n">'
                + Number(d.files || 0).toLocaleString() + '</td><td>' + day(d.oldest) + '</td><td>' + day(d.newest) + '</td><td class="n">'
                + (d.spanDays != null ? num(d.spanDays) + ' d' : '\u2014') + '</td><td>'
                + (b && b.capBytes ? meter(b.usedBytes / b.capBytes * 100) + bytes(b.usedBytes) + ' / ' + bytes(b.capBytes) : '<span class="dim">no cap</span>')
                + '</td></tr>';
        }).join('') || '<tr><td colspan="8" class="dim">No data sets.</td></tr>';
    }

    // ── Graphs ────────────────────────────────────────────────────────────
    // Series colors, readable on both the light and dark tree-view base.
    const COLORS = ['#e06c3c', '#4a90d9', '#5aac44', '#b061c9', '#d4a72c', '#2bb3a6', '#d9534f', '#7f8c8d', '#8e6c3a', '#c2185b'];
    const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    function canvas(id) {
        const c = $(id), r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
        if (!r.width) return null;
        c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
        const g = c.getContext('2d'); g.scale(dpr, dpr);
        return { g, w: r.width, h: r.height };
    }
    // series: [{ name, color, data: [numbers] }]; n = slots on the x axis, newest at the right.
    function plot(id, series, n, max, unit) {
        const cv = canvas(id); if (!cv) return;
        const { g, w, h } = cv, L = 40, R = 6, T = 6, B = 16;
        g.fillStyle = css('--g-base'); g.fillRect(0, 0, w, h);
        g.strokeStyle = css('--g-line'); g.fillStyle = css('--g-fg2'); g.lineWidth = 1;
        g.font = '10px DejaVu Sans, Verdana, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle';
        for (let i = 0; i <= 4; i++) {
            const y = Math.round(T + (h - T - B) * i / 4) + 0.5;
            g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke();
            g.fillText(fmtAxis(max * (1 - i / 4)) + unit, L - 4, y);
        }
        for (let i = 0; i <= 6; i++) {
            const x = Math.round(L + (w - L - R) * i / 6) + 0.5;
            g.beginPath(); g.moveTo(x, T); g.lineTo(x, h - B); g.stroke();
        }
        for (const s of series) {
            g.strokeStyle = s.color; g.lineWidth = 1.6; g.beginPath();
            let started = false;
            s.data.forEach((v, i) => {
                if (v == null || v < 0) { started = false; return; }
                const x = L + (w - L - R) * (n - s.data.length + i) / Math.max(1, n - 1);
                const y = T + (h - T - B) * (1 - Math.min(v, max) / max);
                if (started) g.lineTo(x, y); else { g.moveTo(x, y); started = true; }
            });
            g.stroke();
            // A lone first sample still shows as a point.
            const last = s.data[s.data.length - 1];
            if (last != null && last >= 0) {
                g.fillStyle = s.color; g.beginPath();
                g.arc(w - R, T + (h - T - B) * (1 - Math.min(last, max) / max), 2.5, 0, 7); g.fill();
            }
        }
    }
    function fmtAxis(v) { return v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'k' : v >= 10 ? v.toFixed(0) : v.toFixed(1); }
    function niceMax(v) {
        if (!(v > 0)) return 1;
        const p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p;
        return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
    }
    function legend(id, items) {
        $(id).innerHTML = items.map(it => '<span><i style="background:' + it.color + '"></i>' + esc(it.name) + ' <b>' + esc(it.value) + '</b></span>').join('');
    }
    function drawCpu() {
        plot('gCpu', [{ color: COLORS[0], data: cpu }], CPU_N, 100, '%');
        const last = cpu[cpu.length - 1];
        legend('lCpu', [{ name: 'SwimServer', color: COLORS[0], value: num(last) + '%' }]);
        $('cpuSub').textContent = sys ? 'share of all ' + sys.cores + ' cores, every 3 s since this window opened (up to 6 min)' : '';
    }
    function drawMem() {
        const ws = mem.map(m => m[0]), heap = mem.map(m => m[1]);
        const max = niceMax(Math.max(1, ...ws, ...heap) * 1.1);
        plot('gMem', [{ color: COLORS[1], data: ws }, { color: COLORS[3], data: heap }], CPU_N, max, '');
        const l = mem[mem.length - 1] || [];
        legend('lMem', [{ name: 'Working set', color: COLORS[1], value: mb(l[0]) }, { name: 'GC heap', color: COLORS[3], value: mb(l[1]) }]);
    }
    function drawNet() {
        const feeds = ((feed && feed.feeds) || []).filter(f => f.history && f.history.length);
        const series = feeds.map((f, i) => ({ name: f.feed, color: COLORS[(i + 2) % COLORS.length], data: f.history.map(h => h.rate) }));
        const n = Math.max(2, ...series.map(s => s.data.length));
        const max = niceMax(Math.max(1, ...series.flatMap(s => s.data)) * 1.1);
        plot('gNet', series, n, max, '');
        legend('lNet', series.map((s, i) => ({ name: s.name, color: s.color, value: num(feeds[i].msgsPerSec) + '/s' })));
    }
    function drawAll() { drawCpu(); drawMem(); drawNet(); }
    window.addEventListener('resize', () => { if (tab === 'res') drawAll(); });
    // The desktop's System > Dark Theme changes the palette under a drawn graph.
    new MutationObserver(() => { if (tab === 'res') drawAll(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    show(tab);
    loadSystem(); loadFeed();
    every(loadSystem, 3000);
    every(loadFeed, 10000);
    every(() => { if (tab === 'fs') loadStorage(); }, 60000);
})();
