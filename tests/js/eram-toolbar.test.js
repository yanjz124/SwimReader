'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./load')('eram/toolbar-model.js', 'EramTb');

test('altitude limits parse and format as dddBddd', () => {
    assert.deepEqual(T.parseLimit('100B230'), { lo: 100, hi: 230 });
    assert.deepEqual(T.parseLimit(' 0b999 '), { lo: 0, hi: 999 });
    assert.equal(T.parseLimit('230B100'), null);
    assert.equal(T.parseLimit('100-230'), null);
    assert.equal(T.fmtLimit(0, 999), '000B999');
    assert.equal(T.fmtLimit(50, 230), '050B230');
});

test('ALT LIM reads XXXXXXX when the Targets and LDB limits differ', () => {
    assert.equal(T.altLimLabel({ lo: 0, hi: 999 }, { lo: 0, hi: 999 }), '000B999');
    assert.equal(T.altLimLabel({ lo: 0, hi: 999 }, { lo: 100, hi: 230 }), 'XXXXXXX');
});

test('a limit tests reported altitude in hundreds; no Mode C always passes', () => {
    assert.ok(T.inLimit(23000, 100, 230));
    assert.ok(!T.inLimit(23100, 100, 230));
    assert.ok(T.inLimit(null, 100, 230));
});

test('range values clamp and a typed range must be in limits', () => {
    assert.equal(T.clampRange(2), T.RANGE_MIN);
    assert.equal(T.clampRange(99999), T.RANGE_MAX);
    assert.equal(T.parseRange('120'), 120);
    assert.equal(T.parseRange('1'), null);
    assert.equal(T.parseRange('12a'), null);
    // One zoom level halves the range.
    assert.equal(T.zoomForRange(8, 200, 100), 9);
});

test('LINE 4 font offset reads = for none', () => {
    assert.equal(T.line4Label(0), '=');
    assert.equal(T.line4Label(2), '+2');
    assert.equal(T.line4Label(-1), '-1');
});

test('text annotations keep 5 lines of 20 characters, upper case', () => {
    const t = T.clipText('abcdefghijklmnopqrstuvwxyz\n2\n3\n4\n5\n6');
    assert.equal(t.split('\n').length, 5);
    assert.equal(t.split('\n')[0], 'ABCDEFGHIJKLMNOPQRST');
});

test('pref set names are 2-10 letters or digits', () => {
    assert.ok(T.validPrefName('JY'));
    assert.ok(T.validPrefName('NIGHT2'));
    assert.ok(!T.validPrefName('J'));
    assert.ok(!T.validPrefName('TOOLONGNAME1'));
    assert.ok(!T.validPrefName('A B'));
});
