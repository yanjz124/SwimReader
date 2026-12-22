'use strict';
const test = require('node:test');
const assert = require('node:assert');
const load = require('./load.js');
const A = load('shared/auto-offset.js', 'SwimAutoOffset');

// A 40x20 block at pos 'E' sits right of the point, 'W' left, 'N' above, 'S' below.
const rectFor = (e, pos) => {
    const d = { E: [10, -10], W: [-50, -10], N: [-20, -40], S: [-20, 20] }[pos];
    return { x: e.x + d[0], y: e.y + d[1], w: 40, h: 20 };
};
const fresh = () => ({ pos: new Map(), movedAt: new Map() });
const run = (entries, obstacles, state, now = 0) => A.place({
    entries, obstacles, rectFor, order: () => ['E', 'W', 'N', 'S'], state, now, holdMs: 10000, pad: 2,
});

test('parks a new block on the first free slot', () => {
    const st = fresh();
    assert.deepStrictEqual(run([{ id: 'a', x: 100, y: 100 }], [], st), [['a', 'E']]);
});

test('a history dot under the preferred slot sends the block elsewhere', () => {
    const st = fresh();
    const dot = { x: 125, y: 98, w: 4, h: 4, wt: A.W_HIST };
    assert.deepStrictEqual(run([{ id: 'a', x: 100, y: 100 }], [dot], st), [['a', 'W']]);
});

test('saturated: the slot covering a target loses to one covering only a block', () => {
    const st = fresh();
    const tgt = { x: 115, y: 95, w: 10, h: 10, wt: A.W_TARGET };      // under E
    const tgtN = { x: 85, y: 65, w: 10, h: 10, wt: A.W_TARGET };      // under N
    const tgtS = { x: 85, y: 125, w: 10, h: 10, wt: A.W_TARGET };     // under S
    const blkWa = { x: 55, y: 95, w: 10, h: 10, wt: A.W_BLOCK };       // under W
    const moved = run([{ id: 'a', x: 100, y: 100 }], [tgt, tgtN, tgtS, blkWa], st);
    assert.deepStrictEqual(moved, [['a', 'W']]);
});

test('a placed block stays put while clear and is held after a move', () => {
    const st = fresh();
    run([{ id: 'a', x: 100, y: 100 }], [], st, 0);
    const dot = { x: 125, y: 98, w: 4, h: 4, wt: A.W_HIST };
    assert.deepStrictEqual(run([{ id: 'a', x: 100, y: 100 }], [dot], st, 5000), []);       // held
    assert.deepStrictEqual(run([{ id: 'a', x: 100, y: 100 }], [dot], st, 20000), [['a', 'W']]);
});

test('margin grows with zoom and shrinks with density', () => {
    assert.strictEqual(A.pad(A.roomForZoom(6, 6), 0, 1e6), 2);
    assert.strictEqual(A.pad(A.roomForZoom(12, 6), 0, 1e6), 8);
    assert.strictEqual(A.pad(A.roomForZoom(12, 6), 250000, 1e6), 4);
    assert.strictEqual(A.pad(A.roomForZoom(20, 6), 0, 1e6), 10);
    assert.ok(A.pad(2, 1e6, 1e6) >= 1);
});

test('abeam order ranks the sides of travel first, right before left', () => {
    const vec = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
    assert.deepStrictEqual(A.abeamOrder(['N', 'E', 'S', 'W'], (s) => vec[s], 0, -1), ['E', 'W', 'N', 'S']);
});

test('a block at its initial slot is not held before its first move', () => {
    const st = fresh();
    const dot = { x: 125, y: 98, w: 4, h: 4, wt: A.W_HIST };
    const moved = A.place({ entries: [{ id: 'a', x: 100, y: 100 }], obstacles: [dot], rectFor, order: () => ['E', 'W'],
        initial: () => 'E', state: st, now: 50, holdMs: 10000, pad: 2 });
    assert.deepStrictEqual(moved, [['a', 'W']]);
});

test('a crowded pass lets an earlier block yield to one placed after it', () => {
    const st = fresh();
    // 'a' is placed first and takes E; 'b' can only go W, onto a's E. The sweep moves 'a' to W.
    const moved = A.place({ entries: [{ id: 'a', x: 100, y: 100 }, { id: 'b', x: 150, y: 100 }], obstacles: [], rectFor,
        order: (e) => (e.id === 'a' ? ['E', 'W'] : ['W']), state: st, now: 0, holdMs: 10000, pad: 2 });
    assert.deepStrictEqual(moved.sort(), [['a', 'W'], ['b', 'W']]);
});
