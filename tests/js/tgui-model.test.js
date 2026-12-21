'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./load')('tbfm/tgui-model.js', 'TguiModel');

test('acType skips a one-letter wake prefix and the equipment suffix', () => {
    assert.equal(T.acType('A321/L'), 'A321');
    assert.equal(T.acType('H/B763/L'), 'B763');
    assert.equal(T.acType(''), '');
});

test('sizeClass: wake prefix, B757, props by engine class', () => {
    assert.equal(T.sizeClass('H/B763/L'), 'heavy');
    assert.equal(T.sizeClass('J/A388/L'), 'heavy');
    assert.equal(T.sizeClass('B752/L'), 'b757');
    assert.equal(T.sizeClass('C172/G', 'PISTON'), 'small');
    assert.equal(T.sizeClass('B738/L', 'JET'), 'large');
});

test('delayNote bands follow the TGUI delay notation', () => {
    assert.equal(T.delayNote(null), null);
    assert.equal(T.delayNote(0.2), null);
    assert.deepEqual(T.delayNote(3), { text: '03', cls: 'd-green' });
    assert.deepEqual(T.delayNote(6), { text: '06', cls: 'd-yellow' });
    assert.deepEqual(T.delayNote(11), { text: '11', cls: 'd-orange' });
    assert.deepEqual(T.delayNote(15), { text: '15', cls: 'd-red' });
    assert.deepEqual(T.delayNote(120), { text: '++', cls: 'd-red' });
    assert.deepEqual(T.delayNote(-4), { text: '-4', cls: 'd-gray' });
    assert.deepEqual(T.delayNote(-12), { text: 'x', cls: 'd-gray' });
});

test('isProp is true only for piston and turboprop', () => {
    assert.equal(T.isProp('PISTON'), true);
    assert.equal(T.isProp('TURBO_PROP'), true);
    assert.equal(T.isProp('JET'), false);
});

test('countBins counts each reference point per interval, by category, and a total', () => {
    const M = 60000, t0 = 1000 * M;
    const r = T.countBins([
        { t: t0 + 1 * M, key: 'BOJID', cat: 'large' },
        { t: t0 + 14 * M, key: 'BOJID', cat: 'heavy' },
        { t: t0 + 15 * M, key: 'BOJID', cat: 'large' },
        { t: t0 + 20 * M, key: 'ALDAN', cat: 'small' },
        { t: t0 - 1 * M, key: 'ALDAN', cat: 'small' },     // before the first interval
        { t: t0 + 30 * M, key: 'ALDAN', cat: 'small' },     // past the last
    ], { t0, step: 15, n: 2 });
    assert.equal(r.bins.length, 2);
    assert.deepEqual(r.rows.map(x => x.key), ['ALDAN', 'BOJID']);
    assert.deepEqual(r.rows[1].n, [2, 1]);
    assert.deepEqual(r.rows[1].cats.heavy, [1, 0]);
    assert.deepEqual(r.rows[0].n, [0, 1]);
    assert.deepEqual(r.total.n, [2, 2]);
});

test('delayPeriods: above threshold only, closeout after the last meter fix crossing', () => {
    const M = 60000;
    const rows = [
        { aid: 'A', start: 0, cross: 20 * M, delay: 18 },
        { aid: 'B', start: 50 * M, cross: 70 * M, delay: 16 },   // within 20 + 60: same period
        { aid: 'C', start: 60 * M, cross: 80 * M, delay: 15 },   // not over 15
        { aid: 'D', start: 200 * M, cross: 210 * M, delay: 30 }, // after 70 + 60: new period
    ];
    const p = T.delayPeriods(rows, { threshold: 15, closeout: 60, now: 240 * M });
    assert.equal(p.length, 2);
    assert.deepEqual(p[0].flights.map(f => f.aid), ['A', 'B']);
    assert.equal(p[0].end, 130 * M);
    assert.equal(p[0].open, false);
    assert.equal(p[0].total, 34);
    assert.equal(p[0].max, 18);
    assert.equal(p[1].open, true);
    assert.equal(T.delayPeriods(rows, { threshold: 40, closeout: 60 }).length, 0);
});
