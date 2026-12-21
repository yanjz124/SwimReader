'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('./load')('tdls/pdc-parse.js', 'TdlsPdc');

const PDC = '001 ASA1158 3607 PHNL B712/G P0540 450 210 PHNL PALAY3 LNY VECKI9 PHKO\n' +
    'CLEARED PALAY3 DEPARTURE LNY TRSN TURN RIGHT HDG 155 MAINTAIN 5000FT EXP 210 10 MIN AFT DP.' +
    'DPFRQ 118.3 CTC GND CONTROL 121.9';

test('parse reads the PDC header and clearance', () => {
    const r = P.parse(PDC);
    assert.equal(r.kind, 'PDC');
    assert.equal(r.acid, 'ASA1158');
    assert.equal(r.beacon, '3607');
    assert.equal(r.ptime, '0540');
    assert.equal(r.sid, 'PALAY3');
    assert.equal(r.trans, 'LNY');
    assert.equal(r.maintain, '5000');
    assert.equal(r.depFreq, '118.3');
});

test('compose writes back what parse read', () => {
    const r = P.parse(PDC);
    const again = P.parse(P.compose(r));
    for (const k of ['acid', 'beacon', 'ptime', 'sid', 'trans', 'maintain', 'depFreq'])
        assert.equal(again[k], r[k], k);
});
