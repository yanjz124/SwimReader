/*
 * SwimAutoOffset: the data block auto offset shared by the ERAM, STARS and ASDE-X scopes.
 *
 * None of the three real systems places blocks for the controller this way (ERAM and ASDE-X
 * have nothing; STARS has F7 O E, whose real rule is unpublished), so this is ours, and each
 * scope's ledger says so. The rules, owner's asks of 2026-12-20 and 2026-12-21:
 *   1. Least movement: a block moves only when it is in conflict, takes the first free slot
 *      in the scope's preference order, and then stays put for holdMs.
 *   2. Never cover a target or a history trail if any slot avoids it. Obstacles carry a
 *      weight (targets heaviest, then history dots, then other blocks) that ranks slots when
 *      the screen is saturated and nothing is free.
 *   3. On a crowded screen, two more sweeps let each block that may move this pass take its
 *      cheapest slot against every other block's final place (the greedy pass only sees the
 *      blocks placed before it), so an early block yields to a later one that has no choice.
 *   4. The clearance kept around a block is not fixed: it grows as the scope zooms in (there
 *      is room) and shrinks as the blocks cover more of the screen (there isn't).
 *
 * Pure: no DOM, no map. Each scope measures its own blocks and obstacles and applies the
 * returned moves. A classic script publishing SwimAutoOffset; node tests load it too.
 */
const SwimAutoOffset = (function () {
    'use strict';

    const W_TARGET = 6, W_HIST = 3, W_BLOCK = 2;
    const PAD_MIN = 1, PAD_MAX = 10;
    const CELL = 64;

    /**
     * Clearance in px. `roomPx` is the scope's zoom-based margin (2 when zoomed out, up to
     * PAD_MAX zoomed in); `cover` is the share of the screen the movable blocks would cover.
     * A quarter of the screen covered halves the margin. Never below PAD_MIN.
     */
    function pad(roomPx, blocksArea, screenArea) {
        const room = Math.min(PAD_MAX, Math.max(2, roomPx));
        const cover = screenArea > 0 ? Math.max(0, blocksArea) / screenArea : 0;
        return Math.max(PAD_MIN, Math.round(room / (1 + 4 * cover)));
    }

    /** Zoom-based margin from a Leaflet zoom level: 2 px at `wideZoom`, +1 per level in. */
    function roomForZoom(zoom, wideZoom) {
        return Math.min(PAD_MAX, Math.max(2, 2 + (zoom - wideZoom)));
    }

    // Obstacles bucketed in a coarse grid, so a candidate is tested only against what is near.
    function grid() {
        const cells = new Map();
        const key = (cx, cy) => cx * 100003 + cy;
        const span = (a, b) => [Math.floor(a / CELL), Math.floor(b / CELL)];
        return {
            add(r) {
                const [x0, x1] = span(r.x - PAD_MAX, r.x + r.w + PAD_MAX);
                const [y0, y1] = span(r.y - PAD_MAX, r.y + r.h + PAD_MAX);
                for (let cx = x0; cx <= x1; cx++) {
                    for (let cy = y0; cy <= y1; cy++) {
                        const k = key(cx, cy);
                        let a = cells.get(k);
                        if (!a) cells.set(k, (a = []));
                        a.push(r);
                    }
                }
            },
            near(r) {
                const out = new Set();
                const [x0, x1] = span(r.x, r.x + r.w);
                const [y0, y1] = span(r.y, r.y + r.h);
                for (let cx = x0; cx <= x1; cx++) {
                    for (let cy = y0; cy <= y1; cy++) {
                        const a = cells.get(key(cx, cy));
                        if (a) for (const o of a) out.add(o);
                    }
                }
                return out;
            },
        };
    }

    function overlaps(a, b, p) {
        return a.x - p < b.x + b.w && a.x + a.w + p > b.x && a.y - p < b.y + b.h && a.y + a.h + p > b.y;
    }
    function overlapArea(a, b, p) {
        const w = Math.min(a.x + a.w + p, b.x + b.w) - Math.max(a.x - p, b.x);
        const h = Math.min(a.y + a.h + p, b.y + b.h) - Math.max(a.y - p, b.y);
        return w > 0 && h > 0 ? w * h : 0;
    }

    /**
     * One placement pass.
     * opts.entries   [{id, ...}] movable blocks (anything the callbacks need rides along)
     * opts.obstacles [{x, y, w, h, wt}] targets, history dots, hand-placed blocks
     * opts.rectFor(e, pos) -> {x, y, w, h}: the block's rect at a slot
     * opts.order(e) -> [pos, ...]: slots in preference order
     * opts.state     { pos: Map id->pos, movedAt: Map id->ms }
     * opts.now, opts.holdMs, opts.pad
     * opts.initial(e) -> pos|null: the slot a block sits at when it has no auto choice yet
     *   (null = park it now on the first free slot).
     * Returns [[id, pos], ...] for the blocks whose slot changed.
     */
    function place(opts) {
        const p = opts.pad == null ? 3 : opts.pad;
        const g = grid();
        for (const o of opts.obstacles) g.add(o.wt ? o : Object.assign({}, o, { wt: W_BLOCK }));
        const blocks = [];                      // [{id, r}] blocks placed so far this pass
        const blockHits = (r, self) => blocks.some((b) => b.id !== self && overlaps(r, b.r, p));
        const blockCost = (r, self) => { let a = 0; for (const b of blocks) if (b.id !== self) a += overlapArea(r, b.r, p) * W_BLOCK; return a; };
        const hits = (r, self) => { for (const o of g.near(r)) if (overlaps(r, o, p)) return true; return blockHits(r, self); };
        const cost = (r, self) => { let a = 0; for (const o of g.near(r)) a += overlapArea(r, o, p) * (o.wt || W_BLOCK); return a + blockCost(r, self); };
        const firstFree = (e, order) => {
            for (const pos of order) { const r = opts.rectFor(e, pos); if (!hits(r, e.id)) return { pos, r }; }
            return null;
        };
        const cheapest = (e, order) => {
            let best = null;
            for (const pos of order) {
                const r = opts.rectFor(e, pos), c = cost(r, e.id);
                if (!best || c < best.c) best = { pos, r, c };
            }
            return best;
        };
        const st = opts.state;
        const done = new Map();                 // id -> {e, order, pos, start, free, slot}
        const put = (e, order, pos, r, start, free) => {
            const slot = { id: e.id, r };
            blocks.push(slot);
            done.set(e.id, { e, order, pos, start, free, slot });
        };
        // Deterministic order, so who yields to whom doesn't change as tracks come and go.
        const entries = opts.entries.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        for (const e of entries) {
            const order = opts.order(e);
            if (!order || !order.length) continue;
            let cur = st.pos.get(e.id);
            if (cur == null) {
                const start = opts.initial ? opts.initial(e) : null;
                if (start == null) {
                    const pick = firstFree(e, order) || cheapest(e, order);
                    put(e, order, pick.pos, pick.r, null, true);
                    continue;
                }
                cur = start;
            }
            const curRect = opts.rectFor(e, cur);
            if (!hits(curRect, e.id)) { put(e, order, cur, curRect, cur, false); continue; }   // still clear: leave it
            // Held only after an auto move; a block never moved may move at once.
            const last = st.movedAt.get(e.id);
            if (last != null && opts.now - last < opts.holdMs) { put(e, order, cur, curRect, cur, false); continue; }
            let best = firstFree(e, order);
            if (!best) {
                // Saturated: move only if it measurably lowers the weighted overlap.
                const alt = cheapest(e, order);
                best = alt && alt.c < cost(curRect, e.id) ? alt : { pos: cur, r: curRect };
            }
            put(e, order, best.pos, best.r, cur, true);
        }
        // Crowded screens: the greedy pass places each block against those before it only, so a
        // block placed early may sit on one placed later. Two more sweeps let every block free to
        // move this pass take its cheapest slot against all the others' final places.
        for (let sweep = 0; sweep < 2; sweep++) {
            let changed = false;
            for (const d of done.values()) {
                if (!d.free) continue;
                const now = cost(d.slot.r, d.e.id);
                if (now === 0) continue;
                const alt = cheapest(d.e, d.order);
                if (alt && alt.c < now) { d.pos = alt.pos; d.slot.r = alt.r; changed = true; }
            }
            if (!changed) break;
        }
        const moved = [];
        for (const [id, d] of done) {
            if (d.pos !== d.start) { st.movedAt.set(id, opts.now); moved.push([id, d.pos]); st.pos.set(id, d.pos); }
        }
        return moved;
    }

    /** Ranks slot directions (unit vectors, screen space, y down) by how close they are to
     * abeam a heading of (dx, dy), ties to the right of travel. */
    function abeamOrder(slots, vecOf, dx, dy) {
        const rx = -dy, ry = dx;
        return slots
            .map((s) => { const v = vecOf(s); const dot = v[0] * rx + v[1] * ry; return { s, abeam: Math.abs(dot), right: dot > 0 ? 1 : 0 }; })
            .sort((a, b) => (b.abeam - a.abeam) || (b.right - a.right))
            .map((c) => c.s);
    }

    return { pad, roomForZoom, place, abeamOrder, W_TARGET, W_HIST, W_BLOCK, PAD_MIN, PAD_MAX };
})();
globalThis.SwimAutoOffset = SwimAutoOffset;
