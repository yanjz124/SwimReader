'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('./load')('tsd/rapt.js', 'TsdRapt');

test('feed status names map to the four RAPT colors, anything else to none', () => {
    assert.equal(R.status('LIGHT_GREEN'), 'GREEN');
    assert.equal(R.status('dark green'), 'DARK_GREEN');
    assert.equal(R.status('RED'), 'RED');
    assert.equal(R.status('NO_DATA'), null);
    assert.equal(R.status(undefined), null);
});

test('echo top and phase show on yellow and red cells only', () => {
    assert.equal(R.cellText({ status: 'LIGHT_GREEN', echoTop: '20', phase: 'ENR' }), '');
    assert.equal(R.cellText({ status: 'YELLOW', echoTop: '34', phase: 'NEAR' }), '34 NEAR');
    assert.equal(R.cellText({ status: 'RED', phase: 'ENR' }), 'ENR');
});

test('columns are the departure times in time order', () => {
    const rs = [{ cells: [{ seq: 2, time: '00:00' }, { seq: 1, time: '23:55' }] }, { cells: [{ seq: 1, time: '23:55' }] }];
    assert.deepEqual(R.columns(rs), ['23:55', '00:00']);
});

test('worst status over a route', () => {
    assert.equal(R.worst({ cells: [{ status: 'LIGHT_GREEN' }, { status: 'YELLOW' }] }), 'YELLOW');
    assert.equal(R.worst({ cells: [] }), null);
});
