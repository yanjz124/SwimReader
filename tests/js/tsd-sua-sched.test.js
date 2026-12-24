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

test('filters by type, center and altitude, and leaves out what was unchecked', () => {
    const r = S.rows(saas, areas), f = { type: '', artcc: '', lo: 0, hi: 600, hidden: [] };
    const names = g => S.shown(r, { ...f, ...g }).map(x => x.name);
    assert.deepEqual(names({}), ['COUGAR L', 'NOWHERE']);
    assert.deepEqual(names({ type: 'M' }), ['COUGAR L']);
    assert.deepEqual(names({ artcc: 'ZDV' }), ['NOWHERE']);
    assert.deepEqual(names({ lo: 200 }), ['NOWHERE']);
    assert.deepEqual(names({ hidden: ['NOWHERE'] }), ['COUGAR L']);
});

test('outlined 15 minutes before the start, filled while active', () => {
    const at = Date.parse('2026-12-24T15:00:00Z');
    const r = { from: '2026-12-24T15:10:00Z', to: '2026-12-24T16:00:00Z' };
    assert.equal(S.phase(r, at), 'soon');
    assert.equal(S.phase(r, at - 600000), null);
    assert.equal(S.phase(r, at + 900000), 'active');
    assert.equal(S.phase(r, at + 3600000), null);
    assert.equal(S.phase({ state: 'ON' }, at), 'active');
    assert.equal(S.phase({ state: 'OFF' }, at), null);
});
