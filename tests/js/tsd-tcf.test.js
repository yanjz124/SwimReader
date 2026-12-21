'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./load')('tsd/tcf.js', 'TsdTcf');

test('coverage sets the fill: solid, medium, sparse', () => {
    assert.equal(T.fillStep('high'), 0);
    assert.equal(T.fillStep('medium'), 3);
    assert.equal(T.fillStep('sparse'), 6);
    assert.equal(T.fillStep(undefined), 6);
});

test('confidence sets the color: slate blue high, gray low', () => {
    assert.equal(T.color('high'), T.SLATE_BLUE);
    assert.equal(T.color('LOW'), T.GRAY);
});

test('tops print as three digits, >400 as 400', () => {
    assert.equal(T.topsText('>400'), '400');
    assert.equal(T.topsText(390), '390');
    assert.equal(T.topsText(''), '');
});

test('lead hours count from issue', () => {
    assert.deepEqual(T.leadHours('2026-07-15T17:00:00Z', ['2026-07-15T21:00:00Z', '2026-07-15T23:00:00Z', '2026-07-16T01:00:00Z']), [4, 6, 8]);
});

test('areasFor keeps one valid time', () => {
    const p = { valid: ['a', 'b'], areas: [{ valid: 'a' }, { valid: 'b' }, { valid: 'b' }] };
    assert.equal(T.areasFor(p, 1).length, 2);
    assert.deepEqual(T.areasFor(p, 5), []);
});

test('expired after 2.5 hours', () => {
    const issue = '2026-07-15T17:00:00Z', t = Date.parse(issue);
    assert.equal(T.expired(issue, t + 2 * 3600e3), false);
    assert.equal(T.expired(issue, t + 3 * 3600e3), true);
    assert.equal(T.expired(null, t), true);
});

test('inside tests a lon/lat ring', () => {
    const sq = [[-100, 30], [-99, 30], [-99, 31], [-100, 31], [-100, 30]];
    assert.equal(T.inside(sq, -99.5, 30.5), true);
    assert.equal(T.inside(sq, -98.5, 30.5), false);
});
