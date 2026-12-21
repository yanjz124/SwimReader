'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('./load')('shared/util.js', 'SwimUtil');

test('esc escapes the five HTML characters and blanks null', () => {
    assert.equal(U.esc(`<a href="x">Tom's & co</a>`), '&lt;a href=&quot;x&quot;&gt;Tom&#39;s &amp; co&lt;/a&gt;');
    assert.equal(U.esc(null), '');
    assert.equal(U.esc(undefined), '');
    assert.equal(U.esc(0), '0');
});

test('lid drops only a leading K of a four-letter id', () => {
    assert.equal(U.lid('KDCA'), 'DCA');
    assert.equal(U.lid('kdca'), 'DCA');
    assert.equal(U.lid('PANC'), 'PANC');
    assert.equal(U.lid('PHNL'), 'PHNL');
    assert.equal(U.lid('CYYZ'), 'CYYZ');
    assert.equal(U.lid('DCA'), 'DCA');
    assert.equal(U.lid(''), '');
});

test('icao adds K only to a three-letter alphabetic id', () => {
    assert.equal(U.icao('DCA'), 'KDCA');
    assert.equal(U.icao('KDCA'), 'KDCA');
    assert.equal(U.icao('1N7'), '1N7');
    assert.equal(U.icao('PANC'), 'PANC');
});

test('hhmm and zulu are UTC and blank for bad input', () => {
    assert.equal(U.hhmm('2026-12-21T04:07:59Z'), '0407');
    assert.equal(U.hhmm(Date.UTC(2026, 11, 21, 23, 5)), '2305');
    assert.equal(U.zulu(new Date(Date.UTC(2026, 0, 1, 14, 32))), '1432Z');
    assert.equal(U.hhmm('nope'), '');
    assert.equal(U.zulu(null), '');
});
