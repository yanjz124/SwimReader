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

test('runway use as real broadcasts phrase it', () => {
    const kind = s => D.parseAtis('X ATIS INFO K 2252Z. ' + s + '.')[1].kind;
    for (const s of ['SIMULTANEOUS APCHS IN USE VIS 26R, VIS 27L, VIS 28', 'DEPG RWY17L, RWY25',
        'ARRIVALS EXPECT CVFP MTV 1', 'ILS RWY 22L, RNAV RWY 18', 'SIMUL APCHS IN USE']) assert.equal(kind(s), 'runways', s);
    for (const s of ['ALL TAXIING DEPG ACFT REMAIN ON GROUND CONTROL FREQ', 'CALL FOR RLS FOR ACFT LNDG ONT',
        'ILS RWY 28 OTS', 'RNAV RWY 4 NOT AVBL']) assert.equal(kind(s), 'notam', s);
});
