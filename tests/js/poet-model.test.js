'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./load')('tfm/poet-model.js', 'PoetModel');

const F = (o = {}) => ({ aid: 'DAL1', dep: 'ATL', arr: 'DFW', type: 'B738', off: '2026-12-20T14:05:00Z', on: '2026-12-20T16:20:00Z',
    planOff: '2026-12-20T14:00:00Z', planOn: '2026-12-20T16:10:00Z', offMin: 5, onMin: 10, airMin: 5, planAir: 130, actAir: 135,
    fixFirst: 'BOOVE', fixLast: 'JEN', fixChanged: true, hold: false, nrp: false, edct: null, ...o });

test('sub-group keys follow the Data Mining leaves', () => {
    const f = F();
    assert.equal(M.subKey(f, 'carrier'), 'DAL');
    assert.equal(M.subKey(f, 'onBin', 60), '1600Z');
    assert.equal(M.subKey(f, 'onBin', 15), '1615Z');
    assert.equal(M.subKey(f, 'offDow'), 'Sunday');
    assert.equal(M.subKey(f, 'fixChg'), 'Changed Arrival Fix: Yes');
    assert.equal(M.subKey(f, 'airDiffBin', 5), '5 To 10');
    assert.equal(M.subKey({ ...f, on: null }, 'onDay'), '(none)');
});

test('subgroup puts the biggest sub-group first', () => {
    const g = M.subgroup([F(), F({ hold: true }), F({ aid: 'DAL2' })], 'hold');
    assert.deepEqual(g.map(([k, l]) => [k, l.length]), [['Circular Holding: No', 2], ['Circular Holding: Yes', 1]]);
});

test('group statistics match the server figures', () => {
    const s = M.statsOf([F(), F({ offMin: 15, hold: true, airMin: null })]);
    assert.equal(s.flights, 2);
    assert.equal(s.avgOff, 10);
    assert.equal(s.avgAir, 5);
    assert.equal(s.nAir, 1);
    assert.equal(s.hold, 1);
});

test('histogram bins cover every value, with open-ended end bins', () => {
    const b = M.histBins([-7, -1, 0, 3, 12, 19], 10);
    assert.ok(b.length >= 1);
    for (const v of [-7, 19]) assert.ok(b.index(v) >= 0 && b.index(v) < b.length);
    const m = M.histBins([1, 2, 30], 4, 5, 0);
    assert.equal(m.length, 4);
    assert.equal(m.index(30), 3);
    assert.equal(m.label(0), '...5.0');
    assert.equal(m.label(1), '5.0 To 10.0');
    assert.equal(m.label(3), '15.0...');
});

test('metric values for charts: planned, actual, difference', () => {
    const f = F();
    assert.equal(M.metricValue(f, 'air', 'plan'), 130);
    assert.equal(M.metricValue(f, 'air', 'diff'), 5);
    assert.equal(M.metricValue(f, 'off', 'act'), 14 * 60 + 5);
    assert.equal(M.metricValue(f, 'hold', 'act'), 0);
});

test('data quality presets use known expressions and operators', () => {
    const keys = new Set(M.EXPR.map(e => e.k));
    for (const [name, d] of Object.entries(M.DQ))
        for (const r of M.dqRules(d.r)) {
            assert.ok(keys.has(r.e), `${name}: ${r.e}`);
            assert.ok(M.opsFor(r.e).includes(r.o), `${name}: ${r.o}`);
        }
    assert.deepEqual(M.opsFor('fixLast'), ['=', '<>', 'contains']);
});

test('CSV quotes cells that need it', () => {
    assert.equal(M.csv([['a', 'b,c'], ['"x"', null]]), 'a,"b,c"\r\n"""x""",\r\n');
});

test('filed routes, filed centers and distance', () => {
    const f = { aid: 'USA1406', filed: 'KCLT PAN5 MERIL DCT RDU..RIC.OTT6 KBWI/0059', ctrs: 'ZTL ZDC', dist: 20, filedNm: 300, flownNm: 320 };
    assert.equal(M.routeText(f.filed), 'KCLT PAN5 MERIL RDU RIC OTT6 KBWI');
    assert.equal(M.subKey(f, 'dctr'), 'ZTL');
    assert.equal(M.subKey(f, 'actr'), 'ZDC');
    assert.equal(M.subKey(f, 'distBin', 10), '20 To 30');
    assert.equal(M.metricValue(f, 'dist', 'plan'), 300);
    const s = M.statsOf([f, { aid: 'X1' }]);
    assert.equal(s.avgDist, 20);
    assert.equal(s.nDist, 1);
    assert.equal(s.avgActDist, 320);
});
