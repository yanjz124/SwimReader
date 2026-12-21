'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./load')('eram/stca.js', 'EramStca');

// Two tracks 20 NM apart on one meridian closing head on at 240 kt each (8 NM/min together).
function headOn(altA, altB, extra) {
    const a = Object.assign({ key: 'A', callsign: 'AAL1', lat: 40, lon: -75, alt: altA, vx: 0, vy: 240 }, extra);
    const b = Object.assign({ key: 'B', callsign: 'DAL2', lat: 40 + 20 / 60, lon: -75, alt: altB, vx: 0, vy: -240 }, extra);
    return [a, b];
}

test('vertical minimum: 1,000 ft, 2,000 above FL410 or for non-RVSM at FL290 and up', () => {
    assert.equal(S.vertMin(35000, false, false), 1000);
    assert.equal(S.vertMin(43000, false, false), 2000);
    assert.equal(S.vertMin(31000, true, false), 2000);
    assert.equal(S.vertMin(25000, true, false), 1000);
});

test('a head-on pair at one altitude alerts, one 2,000 ft apart does not', () => {
    const [a, b] = headOn(25000, 25000);
    const c = S.pair(a, b, S.LOOKAHEAD_SEC);
    assert.ok(c, 'expected a conflict');
    assert.ok(c.startSec > 0 && c.startSec < 240);
    const [x, y] = headOn(25000, 27000);
    assert.equal(S.pair(x, y, S.LOOKAHEAD_SEC), null);
});

test('below the 3,000 ft floor nothing alerts', () => {
    const [a, b] = headOn(2000, 2000);
    assert.equal(S.pair(a, b, S.LOOKAHEAD_SEC), null);
});

test('a climbing track levels at its data block altitude', () => {
    const t = { alt: 20000, dbAlt: 24000, vr: 2000 };
    assert.deepEqual(S.band(t, 60), [22000, 22000]);
    assert.deepEqual(S.band(t, 600), [24000, 24000]);
    const level = { alt: 20000, dbAlt: 24000, vr: 0 };
    assert.deepEqual(S.band(level, 60), [20000, 24000]);
});

test('detect alerts only pairs with an owned track, and skips the same aircraft', () => {
    const [a, b] = headOn(25000, 25000);
    assert.equal(S.detect([a, b], t => t.key === 'A').length, 1);
    assert.equal(S.detect([a, b], () => false).length, 0);
    const twin = Object.assign({}, b, { callsign: 'AAL1' });
    assert.equal(S.detect([a, twin], () => true).length, 0);
});
