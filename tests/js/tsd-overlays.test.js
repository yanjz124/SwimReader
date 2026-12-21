'use strict';
const test = require('node:test');
const assert = require('node:assert');
const O = require('./load')('tsd/overlays.js', 'TsdOverlays');

test('state button cycles show, browse, off', () => {
    assert.strictEqual(O.cycle(false, true), 'on');
    assert.strictEqual(O.cycle('on', true), 'browse');
    assert.strictEqual(O.cycle('browse', true), false);
    assert.strictEqual(O.cycle(false, false), 'on');
    assert.strictEqual(O.cycle('on', false), false);
});

test('old settings migrate to the Map Overlays shape', () => {
    const { ov, lbl } = O.normalize({ vors: true, airports: true, aptClass: 'BC', sectors: ['ZDC'], strata: 'LOW' }, { vors: false, sectors: true });
    assert.deepStrictEqual(ov.nav, { H: 'on', L: 'on', T: false, O: false });
    assert.strictEqual(ov.airports, 'on');
    assert.deepStrictEqual(ov.sec, { LOW: true, HIGH: false, SUPERHIGH: false });
    assert.deepStrictEqual(ov.sectors, ['ZDC']);
    assert.strictEqual(ov.vors, undefined); assert.strictEqual(ov.strata, undefined);
    assert.strictEqual(lbl.navH, false); assert.strictEqual(lbl.secHIGH, true);
    assert.strictEqual(lbl.vors, undefined);
});

test('current settings keep their values and NSA stays off', () => {
    const { ov } = O.normalize({ nav: { T: 'browse' }, sec: { HIGH: true }, sua: { MOA: 'on', NSA: 'on' }, sectors: [] }, {});
    assert.strictEqual(ov.nav.T, 'browse'); assert.strictEqual(ov.nav.H, false);
    assert.strictEqual(ov.sec.HIGH, true);
    assert.strictEqual(ov.sua.MOA, 'on'); assert.strictEqual(ov.sua.NSA, false);
});

test('grid step and labels', () => {
    assert.strictEqual(O.gridStep(100), 1);
    assert.strictEqual(O.gridStep(20), 5);
    assert.strictEqual(O.gridStep(1), 30);
    assert.strictEqual(O.gridLabel(35, true), '35N');
    assert.strictEqual(O.gridLabel(-100, false), '100W');
    assert.strictEqual(O.gridLabel(0, true), '0');
});

test('inside', () => {
    const sq = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    assert.ok(O.inside(5, 5, sq)); assert.ok(!O.inside(15, 5, sq));
});
