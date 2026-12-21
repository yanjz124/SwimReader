'use strict';
// POET v2.2 replica: the pure parts of the search results (no DOM). Expressions for Additional
// Selection Criteria and Data Quality, the data quality settings, the sub-grouping tree used by
// the Subgroupings and Data Mining windows, group statistics, histogram bins and CSV. Sources and
// deviations: docs/fidelity/postops.md.
(function (root) {
    // Expressions this recorder can fill (guide pp 53-54, 62-63, Figure 60). Kind: num (minutes),
    // time (hhmm of day), bool (Yes/No), text. The server evaluates the same keys
    // (PostOpsReport.Expressions).
    const EXPR = [
        { k: 'airPlan', t: 'AirTime: User Filed', kind: 'num' },
        { k: 'airAct', t: 'AirTime: Actual', kind: 'num' },
        { k: 'airDiff', t: 'AirTime: Actual - User Filed', kind: 'num' },
        { k: 'offPlan', t: 'Departure Time (OFF): Filed', kind: 'time' },
        { k: 'offAct', t: 'Departure Time (OFF): Actual', kind: 'time' },
        { k: 'offDiff', t: 'Departure Time (OFF): Actual - Filed', kind: 'num' },
        { k: 'onPlan', t: 'Arrival Time (ON): Filed', kind: 'time' },
        { k: 'onAct', t: 'Arrival Time (ON): Actual', kind: 'time' },
        { k: 'onDiff', t: 'Arrival Time (ON): Actual - Filed', kind: 'num' },
        { k: 'hold', t: 'Airborne Delays: Circular Holding', kind: 'bool' },
        { k: 'fixChg', t: 'Fix: Changed ETMS Arrival Fix', kind: 'bool' },
        { k: 'nrp', t: 'Flight: NRP', kind: 'bool' },
        { k: 'edct', t: 'Flight: EDCT Issued', kind: 'bool' },
        { k: 'edctOk', t: 'Flight: EDCT Compliant', kind: 'bool' },
        { k: 'fixFirst', t: 'Fix: ETMS Filed Arrival Fix', kind: 'text' },
        { k: 'fixLast', t: 'Fix: ETMS Final "Actual" Arrival Fix', kind: 'text' },
        { k: 'type', t: 'Flight: Aircraft Type', kind: 'text' },
        { k: 'distPlan', t: 'Distance: User Filed', kind: 'num' },
        { k: 'distAct', t: 'Distance: Actual', kind: 'num' },
        { k: 'distDiff', t: 'Distance: Actual - User Filed', kind: 'num' },
        { k: 'route', t: 'Routings: Filed Route', kind: 'text' },
        { k: 'ctrs', t: 'Center: Filed Centers', kind: 'text' },
    ];
    const OPS = ['>', '>=', '=', '<=', '<', '<>', 'between', 'contains'];
    const OPNAME = { between: 'Between', contains: 'Contains' };
    const opsFor = k => { const e = EXPR.find(x => x.k === k); return !e ? [] : e.kind === 'text' ? ['=', '<>', 'contains'] : OPS.filter(o => o !== 'contains'); };

    // Data quality settings (guide pp 60-62, Figures 58, 59). Standard's rows are Figure 59's.
    const DQ = {
        Standard: {
            d: 'Requires planned and actual departure (OFF) times, planned and actual arrival (ON) times, and planned and actual air times that are not zero. Legs missing either actual time (often international flights) are deleted.',
            r: [['airPlan', '>', '0'], ['airAct', '>', '0'], ['offPlan', '<>', 'Null'], ['offAct', '<>', 'Null'],
                ['onPlan', '<>', 'Null'], ['onAct', '<>', 'Null'], ['airPlan', '<>', 'Null']],
        },
        'Arrivals Only': { d: 'Requires planned and actual arrival (ON) times. Departure and air time statistics may be unreliable.', r: [['onPlan', '<>', 'Null'], ['onAct', '<>', 'Null']] },
        'Departures Only': { d: 'Requires planned and actual departure (OFF) times. Arrival and air time statistics may be unreliable.', r: [['offPlan', '<>', 'Null'], ['offAct', '<>', 'Null']] },
        'Flights that Flew Only': { d: 'Deletes flights with no sign that they flew. Every leg this recorder keeps departed, so this setting deletes none.', r: [] },
        None: { d: 'No data quality filters are applied.', r: [] },
    };
    const dqRules = rows => rows.map(([e, o, v, v2]) => ({ e, o, v, v2 }));

    // Sub-grouping tree (Data Mining window, Figure 98; Subgroupings window, Figure 57). Leaves
    // with p take a parameter (bin minutes). Headings marked off have no data here.
    const SUB = [
        { h: 'Airline', items: [{ k: 'carrier', t: 'Airline' }] },
        { h: 'Flight', items: [{ k: 'type', t: 'Aircraft Type' }, { k: 'aid', t: 'Call Sign' }, { k: 'nrp', t: 'NRP' }, { k: 'edct', t: 'EDCT Issued' }] },
        { h: 'Airborne Delays', items: [{ k: 'hold', t: 'Circular Holding' }] },
        { h: 'Airport', items: [{ k: 'dep', t: 'Departure (actual)' }, { k: 'arr', t: 'Arrival (actual)' }] },
        { h: 'Arrival Date', items: [{ k: 'onDay', t: 'Actual ON' }] },
        { h: 'Arrival Time Bin', items: [{ k: 'onBin', t: 'Actual ON', p: 60 }, { k: 'onPlanBin', t: 'Filed ON', p: 60 }] },
        { h: 'Departure Date', items: [{ k: 'offDay', t: 'Actual OFF' }] },
        { h: 'Departure Time Bin', items: [{ k: 'offBin', t: 'Actual OFF', p: 60 }, { k: 'offPlanBin', t: 'Filed OFF', p: 60 }] },
        { h: 'Airtime Bin', items: [{ k: 'airBin', t: 'Actual', p: 30 }, { k: 'airDiffBin', t: 'Actual - User Filed', p: 5 }] },
        { h: 'Day of Week', items: [{ k: 'offDow', t: 'Departure (actual)' }, { k: 'onDow', t: 'Arrival (actual)' }] },
        { h: 'Fix', items: [{ k: 'fixFirst', t: 'ETMS Filed Arrival Fix' }, { k: 'fixLast', t: 'ETMS Final "Actual" Arrival Fix' }, { k: 'fixChg', t: 'Changed ETMS Arrival Fix' }] },
        { h: 'Routings', items: [{ k: 'route', t: 'Filed Route' }] },
        { h: 'Sector/Center', items: [{ k: 'dctr', t: 'Filed Departure Center' }, { k: 'actr', t: 'Filed Arrival Center' }] },
        { h: 'Distance Bin', items: [{ k: 'distBin', t: 'Actual - User Filed', p: 10 }] },
        { h: 'Route', off: true }, { h: 'FCA/FEA', off: true }, { h: 'CDR', off: true },
    ];
    const SUBLEAF = {};
    for (const g of SUB) for (const i of g.items || []) SUBLEAF[i.k] = { ...i, h: g.h, name: g.h + ': ' + i.t };

    const pad = n => String(n).padStart(2, '0');
    const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    function bin(t, m) {
        if (!t) return '(none)';
        const d = new Date(t), x = Math.floor((d.getUTCHours() * 60 + d.getUTCMinutes()) / m) * m;
        return `${pad(Math.floor(x / 60))}${pad(x % 60)}Z`;
    }
    const day = t => t ? `${String(t).slice(5, 7)}/${String(t).slice(8, 10)}/${String(t).slice(0, 4)}` : '(none)';
    const yn = b => b ? 'Yes' : 'No';
    function numBin(v, m) {
        if (v == null) return '(none)';
        const a = Math.floor(v / m) * m;
        return `${a} To ${a + m}`;
    }
    // The sub-group a flight falls in, for one leaf (p: its bin parameter).
    function subKey(f, k, p) {
        const m = Math.max(1, +p || SUBLEAF[k]?.p || 60);
        switch (k) {
            case 'carrier': return /^[A-Z]{3}\d/.test(f.aid) ? f.aid.slice(0, 3) : '(none)';
            case 'type': return f.type || '(none)';
            case 'aid': return f.aid;
            case 'nrp': return 'NRP: ' + yn(f.nrp);
            case 'edct': return 'EDCT: ' + yn(f.edct);
            case 'hold': return 'Circular Holding: ' + yn(f.hold);
            case 'dep': return f.dep;
            case 'arr': return f.arr;
            case 'onDay': return day(f.on);
            case 'offDay': return day(f.off);
            case 'onBin': return bin(f.on, m);
            case 'onPlanBin': return bin(f.planOn, m);
            case 'offBin': return bin(f.off, m);
            case 'offPlanBin': return bin(f.planOff, m);
            case 'airBin': return numBin(f.actAir, m);
            case 'airDiffBin': return numBin(f.airMin, m);
            case 'offDow': return f.off ? DOW[new Date(f.off).getUTCDay()] : '(none)';
            case 'onDow': return f.on ? DOW[new Date(f.on).getUTCDay()] : '(none)';
            case 'fixFirst': return f.fixFirst || '(none)';
            case 'fixLast': return f.fixLast || '(none)';
            case 'fixChg': return 'Changed Arrival Fix: ' + yn(f.fixFirst && f.fixLast && f.fixChanged);
            case 'route': return routeText(f.filed) || '(none)';
            case 'dctr': return ctrsOf(f)[0] || '(none)';
            case 'actr': { const c = ctrsOf(f); return c[c.length - 1] || '(none)'; }
            case 'distBin': return numBin(f.dist, m);
        }
        return '(none)';
    }
    // A route's elements without DCT, separators or a /time suffix (PostOpsReport.RouteTokens).
    const routeText = r => String(r || '').toUpperCase().split(/[\s.]+/).map(t => t.replace(/\/.*$/, '')).filter(t => t && t !== 'DCT').join(' ');
    const ctrsOf = f => String(f.ctrs || '').split(' ').filter(Boolean);
    // Flights split by one leaf, largest sub-group first (as the server orders groups).
    function subgroup(flights, k, p) {
        const m = new Map();
        for (const f of flights) { const key = subKey(f, k, p); if (!m.has(key)) m.set(key, []); m.get(key).push(f); }
        return [...m.entries()].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
    }

    // Group statistics over flights (the same figures the server sends per group).
    function statsOf(flights) {
        const avg = a => { const x = a.filter(v => v != null); return x.length ? { v: x.reduce((s, y) => s + y, 0) / x.length, n: x.length } : { v: null, n: 0 }; };
        const off = avg(flights.map(f => f.offMin)), on = avg(flights.map(f => f.onMin)), air = avg(flights.map(f => f.airMin));
        const pa = avg(flights.map(f => f.airMin != null ? f.planAir : null)), aa = avg(flights.map(f => f.airMin != null ? f.actAir : null));
        const di = avg(flights.map(f => f.dist)), pd = avg(flights.map(f => f.dist != null ? f.filedNm : null)), ad = avg(flights.map(f => f.dist != null ? f.flownNm : null));
        return { flights: flights.length, avgOff: off.v, nOff: off.n, avgOn: on.v, nOn: on.n, avgAir: air.v, nAir: air.n, avgPlanAir: pa.v, avgActAir: aa.v,
            hold: flights.filter(f => f.hold).length, fixChanged: flights.filter(f => f.fixChanged).length, nrp: flights.filter(f => f.nrp).length,
            edct: flights.filter(f => f.edct).length, edctOk: flights.filter(f => f.edctOk === true).length,
            avgDist: di.v, nDist: di.n, avgPlanDist: pd.v, avgActDist: ad.v };
    }

    // A chart metric's value for a flight: m is air/off/on/hold/fix/nrp/edct, w is plan/act/diff.
    const hhmmMin = t => { if (!t) return null; const d = new Date(t); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
    function metricValue(f, m, w) {
        switch (m) {
            case 'air': return w === 'plan' ? f.planAir ?? null : w === 'act' ? f.actAir ?? null : f.airMin ?? null;
            case 'off': return w === 'plan' ? hhmmMin(f.planOff) : w === 'act' ? hhmmMin(f.off) : f.offMin ?? null;
            case 'on': return w === 'plan' ? hhmmMin(f.planOn) : w === 'act' ? hhmmMin(f.on) : f.onMin ?? null;
            case 'hold': return f.hold ? 1 : 0;
            case 'fix': return f.fixFirst && f.fixLast ? (f.fixChanged ? 1 : 0) : null;
            case 'nrp': return f.nrp ? 1 : 0;
            case 'edct': return f.edct ? 1 : 0;
            case 'dist': return w === 'plan' ? f.filedNm ?? null : w === 'act' ? f.flownNm ?? null : f.dist ?? null;
        }
        return null;
    }

    // A round step for about n divisions of a span.
    function niceStep(span, n) {
        if (!(span > 0)) return 1;
        const raw = span / Math.max(1, n), p = Math.pow(10, Math.floor(Math.log10(raw))), r = raw / p;
        return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * p;
    }
    // Histogram bins (Bar Chart, guide pp 116-118): n bins of size starting at start, or
    // automatic. The first and last bins take everything below and above (labeled "...a" and "b...").
    function histBins(values, n, size, start) {
        const v = values.filter(x => x != null && isFinite(x));
        n = Math.max(1, Math.min(100, Math.round(n) || 10));
        if (!(size > 0) || start == null || !isFinite(start)) {
            if (!v.length) return [];
            const lo = Math.min(...v), hi = Math.max(...v);
            size = niceStep(hi - lo || 1, n);
            start = Math.floor(lo / size) * size;
            n = Math.max(1, Math.min(100, Math.ceil((hi - start) / size + 1e-9) || 1));
        }
        const bins = [];
        for (let i = 0; i < n; i++) bins.push({ lo: start + i * size, hi: start + (i + 1) * size });
        bins.index = x => { if (x == null || !isFinite(x)) return -1; const i = Math.floor((x - start) / size); return Math.max(0, Math.min(n - 1, i)); };
        bins.label = i => {
            const f = x => Number(x.toFixed(1)).toFixed(1);
            return i === 0 && n > 1 ? `...${f(bins[0].hi)}` : i === n - 1 && n > 1 ? `${f(bins[i].lo)}...` : `${f(bins[i].lo)} To ${f(bins[i].hi)}`;
        };
        return bins;
    }

    const csvCell = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csv = rows => rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

    root.PoetModel = { routeText, ctrsOf, EXPR, OPS, OPNAME, opsFor, DQ, dqRules, SUB, SUBLEAF, subKey, subgroup, statsOf, metricValue, niceStep, histBins, csv };
})(typeof window !== 'undefined' ? window : globalThis);
