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

test('SwimMetar.ageMin counts from the observation, across a month boundary', () => {
    const now = Date.UTC(2026, 11, 21, 3, 0);
    assert.equal(M.ageMin(M.parse('KDCA 210152Z 22010KT A2989'), now), 68);
    assert.equal(M.ageMin(M.parse('KDCA 302355Z 22010KT A2989'), Date.UTC(2027, 0, 1, 0, 5)), 1450);
    assert.equal(M.ageMin(M.parse('KDCA 22010KT A2989'), now), null);
});

test('SwimMetar.fetchMany makes one request and maps typed ids', async () => {
    const calls = [];
    globalThis.fetch = async (u) => { calls.push(u); return { ok: true, text: async () => 'KDCA 210152Z 22010KT A2989\nPANC 210153Z 00000KT A3001\n' }; };
    const m = await M.fetchMany(['dca', 'ANC', 'XYZ', 'DCA']);
    assert.equal(calls.length, 1);
    assert.equal(m.get('DCA').alt, '989');
    assert.equal(m.get('ANC').icao, 'PANC');
    assert.ok(!m.has('XYZ'));
    delete globalThis.fetch;
});

test('EramFmt.altLine follows the FDB line 2 rule', () => {
    assert.equal(F.altLine({ assigned: 35000, reported: 35000 }), '350C');
    assert.equal(F.altLine({ assigned: 35000, reported: null }), '350XXXX');
    assert.equal(F.altLine({ assigned: 35000, reported: 30000, interim: 11000 }), '110T300');
    assert.equal(F.fl3(5000), '050');
});

const G = require('./load')('shared/geo.js', 'SwimGeo');
const C = require('./load')('shared/eram-codes.js', 'EramCodes');

test('SwimGeo distance, bearing, rings, point in polygon, flat projection', () => {
    assert.ok(Math.abs(G.distNm(38.85, -77.04, 40.64, -73.78) - 184) < 2);   // DCA-JFK
    assert.ok(Math.abs(G.bearing(0, 0, 1, 0)) < 1e-9);
    assert.ok(Math.abs(G.bearing(0, 0, 0, 1) - 90) < 1e-9);
    const sq = [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]];
    assert.equal(G.rings({ type: 'Polygon', coordinates: [sq] }).length, 1);
    assert.equal(G.rings({ type: 'MultiPolygon', coordinates: [[sq], [sq]] }).length, 2);
    assert.deepEqual(G.rings({ type: 'Point', coordinates: [0, 0] }), []);
    assert.ok(G.inPoly([0.5, 0.5], sq));
    assert.ok(!G.inPoly([1.5, 0.5], sq));
    const f = G.flat(39, -77, 2, 400, 300);
    assert.deepEqual(f.P(39, -77), [200, 150]);
    const [la, lo] = f.inv(...f.P(39.5, -76.5));
    assert.ok(Math.abs(la - 39.5) < 1e-9 && Math.abs(lo + 76.5) < 1e-9);
});

test('EramCodes.handoff: center override, then default, else null', () => {
    C._set({ default: { ZNY: 'N', PCT: 'P' }, ZDC: { PCT: 'E' } });
    assert.equal(C.handoff('ZDC', 'PCT'), 'E');
    assert.equal(C.handoff('ZNY', 'PCT'), 'P');
    assert.equal(C.handoff('ZDC', 'ZNY'), 'N');
    assert.equal(C.handoff('ZDC', 'ZOB'), null);
});

const Mca = require('./load')('shared/eram-mca.js', 'EramMca');

test('EramMca: typing, targets, execute with echo on reject, recall, busy lock', async () => {
    let got = null;
    const m = Mca.create({ process: (c) => { got = c; return c.startsWith('X') ? { feedback: [{ type: 'err', text: 'REJECT - BAD' }] } : { feedback: [{ type: 'ok', text: 'ACCEPT' }] }; } });
    m.insertText('QF '); m.insertTarget('123'); m.execute();
    assert.equal(got, 'QF 123');
    assert.deepEqual(Mca.feedbackLines(m.feedback), [{ mark: 'ok', text: 'ACCEPT' }]);
    m.insertText('X1'); m.execute();
    assert.deepEqual(Mca.feedbackLines(m.feedback).map((l) => l.text), ['BAD', 'X1']);
    m.recall(); assert.equal(m.text, 'X1');
    m.clear(); m.insertText('AB'); m.move(0); m.insertChar('Z'); assert.equal(m.text, 'ZB');   // overstrike
    m.toggleMode(); m.insertChar('Y'); assert.equal(m.text, 'ZYB');                             // insert
    let done;
    const slow = Mca.create({ process: () => new Promise((r) => { done = r; }) });
    slow.insertText('QU'); slow.execute(); assert.equal(slow.busy, true);
    slow.insertChar('A'); assert.equal(slow.text, '');                                          // locked
    done({ feedback: [{ type: 'ok', text: 'ACCEPT' }] }); await new Promise((r) => setTimeout(r));
    assert.equal(slow.busy, false);
});

test('EramMca.viewStyle: manual FONT 1-3, WIDTH in characters, BRIGHT curve, PA lines', () => {
    const s = Mca.viewStyle(Mca.VIEW_DEFAULTS.mca);
    assert.equal(s.fontSize, '14px');
    assert.equal(s.width, 'calc(50ch + 14px)');
    assert.equal(s.filter, 'brightness(0.840)');
    assert.equal(s.paMinHeight, 'calc(2.60em + 8px)');
    assert.equal(Mca.viewStyle({ width: 25, font: 3, bright: 100 }).filter, 'brightness(1.000)');
    assert.equal(Mca.viewStyle({ width: 25, font: 3, bright: 100 }).paMinHeight, '');
    assert.equal(Mca.VIEW_DEFAULTS.ra.bright, 76);
});
