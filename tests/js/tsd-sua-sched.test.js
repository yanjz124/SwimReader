'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('./load.js')('tsd/sua-sched.js', 'SuaSched');

const ring = [[-97, 38], [-96, 38], [-96, 39]];
const areas = [{ name: 'COUGAR LOW MOA, KS', type: 'MOA', ring }];
const saas = [
    { name: 'COUGAR L', facility: 'ZKC', status: 'ACTIVE', state: 'ON', lo: '500', hi: '10900', seen: '2026-12-24T15:00:00Z', areas: ['COUGAR LOW MOA, KS'] },
    { name: 'NOWHERE', facility: 'ZDV', status: 'ACTIVE', state: 'ON', lo: '18000', hi: '30000', areas: [] },
];

test('a status takes its type and shape from the area of that name', () => {
    const [a, b] = S.rows(saas, areas);
    assert.deepEqual([a.type, a.floor, a.ceiling, a.shapes.length], ['M', '005', '109', 1]);
    assert.deepEqual([b.type, b.shapes.length], ['', 0]);
    assert.deepEqual(S.block(a), ['COUGAR L', '005-109']);
});

const now = Date.parse('2026-12-24T15:00:00Z');
const slot = (type, a, b) => ({ type, from: `2026-12-${a}:00Z`, to: `2026-12-${b}:00Z` });
const sched = [slot('S', '24T14:00', '24T18:00'), slot('D', '25T14:00', '25T18:00'), slot('S', '26T14:00', '26T18:00')];

test('filters by type, center and altitude, and leaves out what was unchecked', () => {
    const r = S.rows(saas, areas), f = { type: '', artcc: '', lo: 0, hi: 600, hidden: [] };
    const names = g => S.shown(r, { ...f, ...g }, now).map(x => x.name);
    assert.deepEqual(names({}), ['COUGAR L', 'NOWHERE']);
    assert.deepEqual(names({ type: 'M' }), ['COUGAR L']);
    assert.deepEqual(names({ artcc: 'ZDV' }), ['NOWHERE']);
    assert.deepEqual(names({ lo: 200 }), ['NOWHERE']);
    assert.deepEqual(names({ hidden: ['NOWHERE|'] }), ['COUGAR L']);
});

test('a floor ERAM leaves out is the published one', () => {
    const floor = lo => S.rows([{ ...saas[0], lo: null }], [{ ...areas[0], lo }])[0].floor;
    assert.deepEqual(['SFC', 'FL180', '500 AGL', ''].map(floor), ['000', '180', '005', '']);
});

test('look-ahead, schedule type and Show boxes work per scheduled period', () => {
    const r = S.rows([{ ...saas[0], state: 'OFF', schedule: sched }], areas);
    const f = { type: '', artcc: '', lo: 0, hi: 600, hidden: [] };
    const n = g => S.filter(r, { ...f, ...g }, now).map(x => x.schedule.length);
    assert.deepEqual([n({}), n({ ahead: 2 }), n({ sched: 'D' })], [[3], [1], [1]]);
    assert.equal(S.lines(S.filter(r, f, now)).length, 3);
    const s = h => S.shown(r, { ...f, hidden: h }, now).map(x => x.schedule.length);
    assert.deepEqual(s(['COUGAR L|S']), [1]);
    assert.deepEqual(s(['COUGAR L|S', 'COUGAR L|D']), []);
    assert.deepEqual(S.block(r[0]), ['COUGAR L', '24/1400-24/1800 (S)', '25/1400-25/1800 (D)', '...', '005-109']);
});

test('outlined 15 minutes before the start, filled while active', () => {
    const r = { state: 'OFF', schedule: [slot('S', '24T15:10', '24T16:00')] };
    assert.equal(S.phase(r, now), 'soon');
    assert.equal(S.phase(r, now - 600000), null);
    assert.equal(S.phase(r, now + 900000), 'active');
    assert.equal(S.phase(r, now + 3600000), null);
    assert.equal(S.phase({ state: 'ON', schedule: [] }, now), 'active');
});
