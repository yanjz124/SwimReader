'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Q = require('./load')('tfdm/taxi-seq.js', 'TaxiSeq');

test('angleDiff is the short way round', () => {
    assert.equal(Q.angleDiff(350, 10), 20);
    assert.equal(Q.angleDiff(10, 350), 20);
    assert.equal(Q.angleDiff(0, 180), 180);
});

test('rwyId pads the number and keeps the side', () => {
    assert.equal(Q.rwyId('9L'), '09L');
    assert.equal(Q.rwyId('27'), '27');
});

test('the two ends of one runway are the same runway', () => {
    assert.equal(Q.runwayRelation({ id: '9L' }, { id: '27R' }), 'same');
    assert.equal(Q.runwayRelation({ id: '9L' }, { id: '9L' }), 'same');
    assert.equal(Q.runwayRelation({ id: '9L' }, { id: '27L' }), 'far');
});

test('departures to one fix get the in-trail interval, diverging ones less', () => {
    const same = Q.pairInterval({ fix: 'RESPE', bearing: 90 }, { fix: 'RESPE', bearing: 90 });
    const apart = Q.pairInterval({ fix: 'A', bearing: 0 }, { fix: 'B', bearing: 90 });
    assert.ok(same.sec >= Q.trailSec(), `in trail ${same.sec} < ${Q.trailSec()}`);
    assert.ok(apart.sec < same.sec);
});
