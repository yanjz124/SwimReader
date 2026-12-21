// ─────────────────────────────────────────────────────────────────────────────
// The rules behind the TGUI timeline's aircraft tags, kept apart from the drawing so each one can
// be checked on its own (they all render as a plausible tag when wrong).
//
// Source for every rule here: the TBFM/TMA training material's "Aircraft Tags", "Timelines" and
// "Freeze Horizons" sheets and TI 6480.10 (TBFM System Reference Manual) ch. 4. Behavior only;
// no code or artwork came from them.
// ─────────────────────────────────────────────────────────────────────────────
(function (root) {
    'use strict';

    // ── size symbol ─────────────────────────────────────────────────────────
    //
    // The symbol between the callsign and the leader line is the aircraft's wake class:
    //   small  filled bar        large  >  (chevron)
    //   heavy  filled triangle   B757   hollow triangle
    // On the STA side the same symbols point the other way, toward the timeline.
    //
    // TBFM MIS carries no wake class, only the type ("A321/L", sometimes "H/B763/L") and an engine
    // class (JET / TURBO_PROP / PISTON). So: an H or J (super) prefix is taken as given, then the
    // type, then the engine. TBFM's small is "41,000 lb or less", which is most props and the
    // light business jets; the large props and the small jets are listed.

    // Prefixes only where every type under them is heavy; anything shorter is a whole code, so
    // C17 does not swallow the C172.
    const HEAVY_PREFIX = ['B74', 'B76', 'B77', 'B78', 'A33', 'A34', 'A35', 'A38', 'IL7', 'IL8', 'DC8'];
    const HEAVY = ['A306', 'A30B', 'A310', 'MD11', 'DC10', 'L101', 'C17', 'C5', 'C5M', 'C135', 'K35R',
        'KC10', 'KC46', 'E3TF', 'E3CF', 'E6', 'B52', 'AN12', 'AN22', 'A124', 'A225', 'A400', 'BLCF',
        'B703', 'VC10'];
    const B757 = ['B752', 'B753', 'B757'];
    const LARGE_PROPS = ['AT43', 'AT44', 'AT45', 'AT46', 'AT72', 'AT73', 'AT75', 'AT76', 'DH8C', 'DH8D',
        'C130', 'C30J', 'P3', 'E2', 'CN35', 'C295', 'F50', 'SB20', 'L188', 'DHC7', 'J328', 'AN26', 'AN32'];
    const SMALL_JETS = ['C500', 'C501', 'C510', 'C525', 'C25A', 'C25B', 'C25C', 'C25M', 'C550', 'C551',
        'C55B', 'C560', 'C56X', 'C650', 'C680', 'C68A', 'C750', 'E50P', 'E55P', 'E545', 'E550', 'LJ23',
        'LJ24', 'LJ25', 'LJ28', 'LJ31', 'LJ35', 'LJ40', 'LJ45', 'LJ55', 'LJ60', 'LJ70', 'LJ75', 'PC24',
        'HDJT', 'SF50', 'EA50', 'PRM1', 'BE40', 'H25A', 'H25B', 'H25C', 'CL30', 'CL35', 'G150', 'G280',
        'GALX', 'ASTR', 'WW24', 'FA10', 'FA20', 'FA50', 'MU30', 'SBR1', 'D328'];

    function acType(typ) {
        return String(typ || '').toUpperCase().split('/').find(p => p.length > 1) || '';
    }

    /** 'small' | 'large' | 'heavy' | 'b757'. Super is drawn as heavy: no TGUI glyph for it is published. */
    function sizeClass(typ, eng) {
        const parts = String(typ || '').toUpperCase().split('/');
        if (parts.length > 1 && (parts[0] === 'H' || parts[0] === 'J')) return 'heavy';
        const t = acType(typ);
        if (B757.includes(t)) return 'b757';
        if (HEAVY.includes(t) || HEAVY_PREFIX.some(p => t.startsWith(p))) return 'heavy';
        if (SMALL_JETS.includes(t)) return 'small';
        const e = String(eng || '').toUpperCase();
        if (e === 'PISTON') return 'small';
        if (e === 'TURBO_PROP' || e === 'TURBOPROP') return LARGE_PROPS.some(p => t.startsWith(p)) ? 'large' : 'small';
        return 'large';
    }

    /** Jets and props have separate freeze horizons (stream classes are split that way). */
    function isProp(eng) {
        const e = String(eng || '').toUpperCase();
        return e === 'PISTON' || e === 'TURBO_PROP' || e === 'TURBOPROP';
    }

    // ── delay notation ──────────────────────────────────────────────────────
    //
    // Shown after an STA tag, minutes of delay (STA minus ETA) at that timeline's reference point:
    //   red 15 or more, orange 11-14, yellow 6-10, green 0.5-5,
    //   gray -1 to -9 (ahead of schedule), gray "x" for -10 or more ahead,
    //   "++" over 99, nothing for no delay.
    // Rounded to the nearest minute (the real rule is adaptation; nearest is the default shown).

    /** { text, cls } or null when there is nothing to show. */
    function delayNote(min) {
        if (min == null || !isFinite(min)) return null;
        if (min >= 0.5) {
            const r = Math.round(min);
            if (r > 99) return { text: '++', cls: 'd-red' };
            const cls = r >= 15 ? 'd-red' : r >= 11 ? 'd-orange' : r >= 6 ? 'd-yellow' : 'd-green';
            return { text: String(r).padStart(2, '0'), cls };
        }
        const r = Math.round(min);
        if (r <= -10) return { text: 'x', cls: 'd-gray' };
        if (r <= -1) return { text: String(r), cls: 'd-gray' };
        return null;
    }

    // ── freeze horizon ──────────────────────────────────────────────────────
    //
    // An STA freezes (yellow to blue) when the ETA crosses the freeze horizon of the aircraft's
    // stream class. The horizon itself is site adaptation set on the TGUI and is NOT in TBFM MIS,
    // so it is estimated from what the feed does say: which tags on this timeline are frozen.
    // A frozen flight's ETA is inside the horizon and an unfrozen one's is outside it, so the
    // horizon is the lead time that best separates the two. Manual freezes and flights frozen by
    // other means break that rule now and then, which is why the split minimizes misclassified
    // flights instead of taking a max or a min, and why too messy a split returns nothing.

    /**
     * samples: [{ lead: minutes from now to the ETA, frozen: bool }]. Returns the horizon in
     * minutes from now, or null when there is too little or too contradictory evidence.
     */
    function estimateHorizon(samples, opts) {
        const o = Object.assign({ minEach: 2, maxErr: 0.15 }, opts || {});
        const s = samples.filter(x => isFinite(x.lead) && x.lead >= 0).sort((a, b) => a.lead - b.lead);
        const nF = s.filter(x => x.frozen).length, nU = s.length - nF;
        if (nF < o.minEach || nU < o.minEach) return null;
        // Candidate split between each pair of neighboring distinct lead times; frozen are the
        // ones below it. errors = unfrozen below + frozen above. Ties keep the earlier split,
        // so the horizon sits just past the last frozen flight.
        let best = null, bestErr = Infinity, uBelow = 0, fBelow = 0;
        for (let i = 0; i < s.length; i++) {
            if (s[i].frozen) fBelow++; else uBelow++;
            const next = s[i + 1];
            if (!next || next.lead === s[i].lead) continue;
            const err = uBelow + (nF - fBelow);
            if (err < bestErr) { bestErr = err; best = (s[i].lead + next.lead) / 2; }
        }
        if (best == null || bestErr > o.maxErr * s.length) return null;
        return best;
    }

    // ── tag stacking ────────────────────────────────────────────────────────
    //
    // Tags on one side are stacked bottom-up (earliest first, time runs up). A tag that would sit
    // on the one below is pushed up, and its leader line still lands on its true time, so a pushed
    // tag never misstates when the flight arrives.

    function placeTags(list, yOf, tagH) {
        const placed = [];
        let prev = Infinity;
        for (const it of list.slice().sort((a, b) => a.t - b.t)) {
            const y = yOf(it.t);
            const py = Math.min(y, prev - tagH);
            placed.push({ it, y, py });
            prev = py;
        }
        return placed;
    }

    // ── load graphs (TI 6480.10G 2.3.25-2.3.26.1) ───────────────────────────
    //
    // A plot counts the flights crossing a reference point in a traffic count window of 1-20
    // minutes. Bar graphs count fixed blocks, starting either at the top of the hour ("Fixed
    // Hourly") or at the current minute ("Sliding"); a line graph is always sliding and its point
    // at minute m counts [m - w/2, m + w/2). times are epoch ms; t0/t1/now are epoch ms.

    const MIN = 60000;
    function loadSeries(times, o) {
        const w = Math.max(1, Math.min(20, Math.round(o.win || 1))) * MIN;
        const ts = times.filter(t => isFinite(t)).sort((a, b) => a - b);
        const count = (a, b) => {
            let lo = 0, hi = ts.length;
            while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] < a) lo = m + 1; else hi = m; }
            let n = 0;
            for (let i = lo; i < ts.length && ts[i] < b; i++) n++;
            return n;
        };
        if (o.type === 'line') {
            const out = [];
            for (let m = Math.ceil(o.t0 / MIN) * MIN; m <= o.t1; m += MIN) out.push({ t: m, n: count(m - w / 2, m + w / 2) });
            return out;
        }
        // Blocks: anchored at the top of the hour, or at the current minute.
        const anchor = o.start === 'fixed'
            ? Math.floor(o.now / (60 * MIN)) * 60 * MIN
            : Math.floor(o.now / MIN) * MIN;
        const k0 = Math.floor((o.t0 - anchor) / w), k1 = Math.ceil((o.t1 - anchor) / w);
        const out = [];
        for (let k = k0; k < k1; k++) {
            const a = anchor + k * w, b = a + w;
            out.push({ a, b, n: count(a, b) });
        }
        return out;
    }

    // ── Traffic Count (TI 6480.10G 2.3.62-2.3.63) ────────────────────────────
    //
    // "The number of aircraft estimated or scheduled to pass through an MFX or THD during certain
    // intervals", by aircraft category. items: [{ t: epoch ms, key: reference point, cat }].
    // Intervals are n blocks of `step` minutes from t0 (the page anchors t0 to the clock).
    // Returns { bins: [start ms], rows: [{ key, n: [count], cats: { cat: [count] } }], total }.

    function countBins(items, o) {
        const step = Math.max(1, Math.round(o.step || 15)) * MIN, n = Math.max(1, Math.round(o.n || 4));
        const bins = Array.from({ length: n }, (_, i) => o.t0 + i * step);
        const rows = new Map();
        const blank = () => ({ n: new Array(n).fill(0), cats: {} });
        const total = Object.assign({ key: 'ALL' }, blank());
        for (const it of items) {
            if (!isFinite(it.t)) continue;
            const i = Math.floor((it.t - o.t0) / step);
            if (i < 0 || i >= n) continue;
            const key = it.key || '?';
            if (!rows.has(key)) rows.set(key, Object.assign({ key }, blank()));
            for (const r of [rows.get(key), total]) {
                r.n[i]++;
                const c = it.cat || 'large';
                (r.cats[c] = r.cats[c] || new Array(n).fill(0))[i]++;
            }
        }
        return { bins, rows: [...rows.values()].sort((a, b) => a.key.localeCompare(b.key)), total };
    }

    // ── Delay Reporting (TI 6480.10G 2.3.15; TI 6480.4 Table A-13) ───────────
    //
    // A delay period starts when a flight's delay exceeds the reportable threshold, and closes
    // `closeout` minutes after the last delayed aircraft crosses the meter fix. A flight that
    // becomes reportable before the period closes extends it.
    // rows: [{ aid, start: epoch ms it became reportable, cross: epoch ms at the meter fix,
    //          delay: minutes, ... }]. Returns periods oldest first:
    //   { start, lastCross, end, open, flights, total, max, avg }.

    function delayPeriods(rows, o) {
        const thr = Math.max(0, +o.threshold || 0), close = Math.max(0, +o.closeout || 0) * MIN;
        const rep = rows.filter(r => r.delay != null && r.delay > thr && isFinite(r.start) && isFinite(r.cross))
            .sort((a, b) => a.start - b.start);
        const out = [];
        let p = null;
        for (const r of rep) {
            if (p && r.start <= p.lastCross + close) {
                p.flights.push(r);
                p.lastCross = Math.max(p.lastCross, r.cross);
            } else {
                p = { start: r.start, lastCross: r.cross, flights: [r] };
                out.push(p);
            }
        }
        for (const q of out) {
            q.end = q.lastCross + close;
            q.open = o.now != null && q.end > o.now;
            q.total = q.flights.reduce((s, f) => s + f.delay, 0);
            q.max = Math.max(...q.flights.map(f => f.delay));
            q.avg = q.total / q.flights.length;
        }
        return out;
    }

    const api = { acType, sizeClass, isProp, delayNote, estimateHorizon, placeTags, loadSeries, countBins, delayPeriods };
    // Node (the unit check) reads it off globalThis; the page off window.
    root.TguiModel = api;
})(typeof window !== 'undefined' ? window : globalThis);
