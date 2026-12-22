'use strict';
const test = require('node:test');
const assert = require('node:assert');
const R = require('./load.js')('edst/reroute.js', 'EdstReroute');

test('ERAM dots: one around airways and procedures, two between fixes', () => {
    assert.strictEqual(R.join(R.elems('DITCH T224 LEEAH ALLEX Q409 CRPLR')), 'DITCH.T224.LEEAH..ALLEX.Q409.CRPLR');
    assert.strictEqual(R.join(R.elems('KHPN./.BIGGY261025..CSN.J48.MOL..FLASK.OZZZI2.KATL/2009')),
        'KHPN./.BIGGY261025..CSN.J48.MOL..FLASK.OZZZI2.KATL');
});

test('the manual\'s example: diverge at TYI, rejoin at PXT (Fig 3-56)', () => {
    const m = R.merge('PBI./.ILM.J40.TYI..HPW.J191.PXT.KORRY3.KLGA', 'TYI GVE COLIN PXT');
    assert.strictEqual(m.route, 'PBI./.ILM.J40.TYI..GVE..COLIN..PXT.KORRY3.KLGA');
    assert.deepStrictEqual(m.seg, ['TYI', 'GVE', 'COLIN', 'PXT']);
    assert.strictEqual(m.div, 'TYI');
    assert.strictEqual(m.conv, 'PXT');
});

test('a reroute with no fix on the route starts after the departure airport', () => {
    const m = R.merge('KPHL..DITCH..BOBBY..KCLT', 'WOOLY Q409 CRPLR');
    assert.strictEqual(m.route, 'KPHL..WOOLY.Q409.CRPLR..KCLT');
    assert.strictEqual(m.div, null);
});

test('conformance to the protected segment', () => {
    assert.ok(R.conforms('KPHL..DITCH.T224.LEEAH..KCLT', 'DITCH T224 LEEAH'));
    assert.ok(!R.conforms('KPHL..LEEAH..DITCH..KCLT', 'DITCH T224 LEEAH'));
    assert.ok(!R.conforms('KPHL..KCLT', null));
    assert.deepStrictEqual(R.protectedSpan(['TYI', 'GVE', 'COLIN', 'PXT'], 'GVE COLIN PXT'), [1, 3]);
});
