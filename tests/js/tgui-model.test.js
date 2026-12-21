'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./load')('tbfm/tgui-model.js', 'TguiModel');

test('acType skips a one-letter wake prefix and the equipment suffix', () => {
    assert.equal(T.acType('A321/L'), 'A321');
    assert.equal(T.acType('H/B763/L'), 'B763');
    assert.equal(T.acType(''), '');
});

test('sizeClass: wake prefix, B757, props by engine class', () => {
    assert.equal(T.sizeClass('H/B763/L'), 'heavy');
    assert.equal(T.sizeClass('J/A388/L'), 'heavy');
    assert.equal(T.sizeClass('B752/L'), 'b757');
    assert.equal(T.sizeClass('C172/G', 'PISTON'), 'small');
    assert.equal(T.sizeClass('B738/L', 'JET'), 'large');
});

test('delayNote bands follow the TGUI delay notation', () => {
    assert.equal(T.delayNote(null), null);
    assert.equal(T.delayNote(0.2), null);
    assert.deepEqual(T.delayNote(3), { text: '03', cls: 'd-green' });
    assert.deepEqual(T.delayNote(6), { text: '06', cls: 'd-yellow' });
    assert.deepEqual(T.delayNote(11), { text: '11', cls: 'd-orange' });
    assert.deepEqual(T.delayNote(15), { text: '15', cls: 'd-red' });
    assert.deepEqual(T.delayNote(120), { text: '++', cls: 'd-red' });
    assert.deepEqual(T.delayNote(-4), { text: '-4', cls: 'd-gray' });
    assert.deepEqual(T.delayNote(-12), { text: 'x', cls: 'd-gray' });
});

test('isProp is true only for piston and turboprop', () => {
    assert.equal(T.isProp('PISTON'), true);
    assert.equal(T.isProp('TURBO_PROP'), true);
    assert.equal(T.isProp('JET'), false);
});
