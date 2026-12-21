'use strict';
const test = require('node:test');
const assert = require('node:assert');
const T = require('./load')('edst/templates.js', 'EdstTemplates');

test('type field splits into SAI, type and equipment suffix', () => {
    assert.deepStrictEqual(T.splitType('H/B744/L'), { wake: 'H', type: 'B744', eqp: 'L' });
    assert.deepStrictEqual(T.splitType('B738/L'), { wake: '', type: 'B738', eqp: 'L' });
    assert.deepStrictEqual(T.splitType('C172'), { wake: '', type: 'C172', eqp: '' });
});

test('amendment fields from an active row', () => {
    const f = T.amendFields({ acid: 'AJI194', type: 'LJ24/R', code: '5120', reqSpd: 430, coordFix: 'YOW',
        coordTime: '1400', alt: '350', route: 'FAK.J109.LEONI.J211.HAGUD', orig: 'ILM', dest: 'DTW', remarks: 'TCAS' });
    assert.strictEqual(f.aid, 'AJI194');
    assert.strictEqual(f.typ, 'LJ24');
    assert.strictEqual(f.eqp, 'R');
    assert.strictEqual(f.bcn, '5120');
    assert.strictEqual(f.spd, '430');
    assert.strictEqual(f.fix, 'YOW');
    assert.strictEqual(f.tim, 'E1400');
    assert.strictEqual(f.rte, 'ILM..FAK.J109.LEONI.J211.HAGUD..DTW');
});

test('a proposed flight shows its departure airport and P time', () => {
    const f = T.amendFields({ acid: 'N1', type: 'C172', orig: 'IAD', pTime: '2026-12-21T14:05:00Z', route: 'IAD..BAL' });
    assert.strictEqual(f.fix, 'IAD');
    assert.strictEqual(f.tim, 'P1405');
});

test('the route drops the feed\'s trailing time en route', () => {
    const f = T.amendFields({ acid: 'N13180', type: 'C172/G', orig: 'KMTN', dest: 'KRJD', route: 'KMTN..KRJD/0020' });
    assert.strictEqual(f.rte, 'KMTN..KRJD');
});

test('equipment state from items 10a, 10b and NAV/', () => {
    const e = T.equipState({ com: 'SDE2E3FGHIJ1J3J5M1RWXYZ', sur: 'LB1D1', nav: 'RNVD1E2A1' });
    assert.strictEqual(e.xpdr, 'L');
    assert.deepStrictEqual(e.adsb, ['B1', '', '']);
    assert.strictEqual(e.nav.G, true);
    assert.strictEqual(e.nav.T, false);
    assert.strictEqual(e.rvsm, true);
    assert.strictEqual(e.comm.J1, true);
    assert.strictEqual(e.comm.J2, false);
    assert.strictEqual(e.comm.E3, true);
    assert.strictEqual(e.std, true);
    assert.deepStrictEqual(e.phase, { D: '1', E: '2', A: '1' });
    assert.strictEqual(T.equipState({}).xpdr, 'N');
});
