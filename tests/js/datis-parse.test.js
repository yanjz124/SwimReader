'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('./load')('shared/datis-parse.js', 'DatisParse');

const ATIS = 'DCA ATIS INFO K 2252Z. 22010KT 10SM FEW050 12/M03 A3012 (THREE ZERO ONE TWO). ' +
    'RWY 1 IN USE. NOTAMS... RWY 15/33 CLSD. TWY J CLSD. BIRD ACTIVITY VICINITY ARPT. ...ADVS YOU HAVE INFO K.';

test('atisInfo reads the letter and time from the header', () => {
    assert.deepEqual(D.atisInfo(ATIS), { letter: 'K', time: '2252Z' });
});

test('parseAtis splits header, weather, runways, NOTAMs and closing', () => {
    const segs = D.parseAtis(ATIS);
    const kinds = segs.map(s => s.kind);
    assert.deepEqual(kinds, ['header', 'weather', 'runways', 'notam', 'notam', 'notam', 'closing']);
    assert.deepEqual(segs.filter(s => s.kind === 'notam').map(s => s.category), ['rwy-closed', 'twy-closed', 'wildlife']);
});
