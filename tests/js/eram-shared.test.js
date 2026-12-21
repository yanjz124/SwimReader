'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./load')('shared/metar.js', 'SwimMetar');
const F = require('./load')('shared/eram-fmt.js', 'EramFmt');

test('SwimMetar reads time, body and altimeter, A and Q groups', () => {
    const a = M.parse('KDCA 210152Z AUTO 22010KT 10SM CLR 12/M03 A2989 RMK AO2 SLP123', { dropMod: true });
    assert.equal(a.t, '0152');
    assert.equal(a.inHg, '29.89');
    assert.equal(a.alt, '989');
    assert.ok(a.body.startsWith('22010KT'));
    assert.equal(M.parse('EGLL 210150Z 24010KT 9999 FEW030 08/04 Q1013').inHg, '29.91');
    assert.ok(M.matchId('DCA', 'KDCA'));
    assert.ok(M.matchId('ANC', 'PANC'));
});

test('EramFmt.altLine follows the FDB line 2 rule', () => {
    assert.equal(F.altLine({ assigned: 35000, reported: 35000 }), '350C');
    assert.equal(F.altLine({ assigned: 35000, reported: null }), '350XXXX');
    assert.equal(F.altLine({ assigned: 35000, reported: 30000, interim: 11000 }), '110T300');
    assert.equal(F.fl3(5000), '050');
});
