'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('./load')('tfm/poet-mapov.js', 'PoetMapOv');

test('overlay filters: space or comma separated, * as a wildcard', () => {
    assert.ok(O.matchAny('ZDC', 'ZTL, ZLA ZDC'));
    assert.ok(!O.matchAny('ZNY', 'ZTL, ZLA ZDC'));
    assert.ok(O.matchAny('ZDC12', 'ZDC*'));
    assert.ok(O.matchAny(['DFW', 'KDFW'], 'kdfw'));
    assert.ok(O.matchAny('ANY', ''), 'a blank filter shows all');
});

test('Show Overlay Elements: + navaid, @ airport, no wildcards', () => {
    assert.deepEqual(O.parseElements('DFW +dca @BWI ZD* +'), [{ kind: 'any', id: 'DFW' }, { kind: 'nav', id: 'DCA' }, { kind: 'apt', id: 'BWI' }]);
    const has = (k, id) => ({ airports: ['DFW', 'BWI'], navaids: ['DFW', 'DCA'], centers: ['ZDC'] }[k] || []).includes(id);
    assert.deepEqual(O.elementFilters(O.parseElements('DFW @BWI ZDC'), has), { airports: ['DFW', 'BWI'], navaids: ['DFW'], centers: ['ZDC'] });
    assert.deepEqual(O.elementFilters(O.parseElements('@DFW'), has), { airports: ['DFW'] });
});

test('range ring points lie the given distance from the center', () => {
    const p = O.ringPts(40, -90, 100, 36);
    assert.equal(p.length, 37);
    const R = 3440.065, r = Math.PI / 180;
    for (const [la, lo] of p) {
        const d = R * Math.acos(Math.sin(40 * r) * Math.sin(la * r) + Math.cos(40 * r) * Math.cos(la * r) * Math.cos((lo + 90) * r));
        assert.ok(Math.abs(d - 100) < 0.01, String(d));
    }
    assert.ok(p[0][0] > 41 && Math.abs(p[0][1] + 90) < 1e-9, 'starts due north');
});

test('grid lines follow Figure 162 defaults', () => {
    const g = O.gridLines(O.defGrid());
    assert.equal(g.lat[0], 0); assert.equal(g.lat[g.lat.length - 1], 80); assert.equal(g.lat.length, 21);
    assert.equal(g.lon[0], -180); assert.equal(g.lon[g.lon.length - 1], -52);
    assert.deepEqual(O.gridLines({ la0: 0, la1: 10, las: 0, lo0: 0, lo1: 1, los: 1 }).lat, []);
});

test('map settings round-trip and reject other files', () => {
    const mk = () => ({
        layers: { airports: false, rings: false }, labels: { airports: false }, filters: { airports: { on: false, text: '' } },
        style: { airports: O.defStyle('airports') }, grid: O.defGrid(), etms: { all: true, slice: 20 }, rings: [],
        sel: { cdr: [], playbooks: [], fca: [] }, route: { flown: { show: true, width: 1, color: '#000000' }, filed: { show: true, width: 2, color: '#048204' } }, view: null,
    });
    const a = mk();
    a.layers.airports = true; a.filters.airports = { on: true, text: 'DFW' }; a.style.airports.color = '#ffff00';
    a.rings.push({ lat: 40, lon: -90, nm: 100, n: 3 }); a.view = { cx: 1, cy: 2, s: 3 };
    const b = mk();
    assert.ok(O.loadSettings(b, JSON.parse(JSON.stringify(O.saveSettings(a)))));
    assert.equal(b.layers.airports, true);
    assert.deepEqual(b.filters.airports, { on: true, text: 'DFW' });
    assert.equal(b.style.airports.color, '#ffff00');
    assert.deepEqual(b.rings, [{ lat: 40, lon: -90, nm: 100, n: 3 }]);
    assert.deepEqual(b.view, { cx: 1, cy: 2, s: 3 });
    assert.equal(O.loadSettings(mk(), { layers: {} }), false);
    const c = mk();
    O.loadSettings(c, { poetMapSettings: 1, layers: { airports: 'yes', bogus: true }, rings: [{ lat: 'x' }] });
    assert.equal(c.layers.airports, false); assert.ok(!('bogus' in c.layers)); assert.deepEqual(c.rings, []);
});

test('airports default to maroon (guide p 153)', () => {
    assert.equal(O.defStyle('airports').color, '#800000');
    assert.equal(O.swatches().length, 9);
    assert.equal(O.swatches()[0].length, 31);
});
