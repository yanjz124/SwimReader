'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./load');
const Ids = load('ids/ids-model.js', 'IdsModel');
const Asdex = load('asdex/targets.js', 'AsdexTargets');

test('lid strips only a leading K from a four-letter id', () => {
    assert.equal(Ids.lid('KDCA'), 'DCA');
    assert.equal(Ids.lid('PANC'), 'PANC');
    assert.equal(Ids.lid('DCA'), 'DCA');
});

test('hhmm is the UTC hour and minute', () => {
    assert.equal(Ids.hhmm('2026-12-21T14:32:00Z'), '1432');
});

test('coast numbers start at 300, stick to a track and are reused once released', () => {
    const c = new Asdex.CoastNumbers();
    assert.equal(c.get('a'), 300);
    assert.equal(c.get('b'), 301);
    assert.equal(c.get('a'), 300);
    c.release('a');
    assert.equal(c.has('a'), false);
    const n = c.get('c');
    assert.ok(n >= 300 && n <= 999 && n !== 301);
});

const Emerg = load('stars/emergency.js', 'StarsEmergency');

test('emergency airport entry: category 0-4 with optional L, line numbers on Enter', () => {
    assert.deepEqual(Emerg.parse('3L', false), { kind: 'emerg', cat: 3, lit: true });
    assert.deepEqual(Emerg.parse('7', false), { err: 'ILL CATEGORY' });
    assert.deepEqual(Emerg.parse('12', true), { kind: 'hosp', n: 12 });
    assert.deepEqual(Emerg.parse('', false), { kind: 'point' });
});

test('bearing due north reads 360, not 000', () => {
    assert.match(String(Emerg.bearingRange({ lat: 38, lon: -77 }, { lat: 39, lon: -77 })), /^360\//);
});
