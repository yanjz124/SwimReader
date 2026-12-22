'use strict';
const test = require('node:test');
const assert = require('node:assert');
const load = require('./load');
const M = load('stars/maps.js', 'StarsMaps');

// Shapes and numbers from vNAS's PCT adaptation (2026-12-22), trimmed.
const tcps = [
  { id: 't1S', subset: 1, sectorId: 'S' }, { id: 't1B', subset: 1, sectorId: 'B' },
  { id: 't3M', subset: 3, sectorId: 'M' }, { id: 't1J', subset: 1, sectorId: 'J' },
  { id: 't19', subset: 1, sectorId: '9' }, { id: 't6S', subset: 6, sectorId: 'S' },
];
const groups = [
  { id: 'ches', tcps: ['1S', '1B'], mapIds: [1, 2, 3, 4, 5, 6] },
  { id: 'shen', tcps: ['3M'], mapIds: [22, 23, 24, 25, 3, 26] },
  { id: 'mtv', tcps: ['1J'], mapIds: [37, 38, 39, 40, 4, 3, ...Array.from({ length: 30 }, (_, i) => 100 + i), 707, 708] },
  { id: 'dca', tcps: ['19'], mapIds: [81, 82, 83, 84] },
];
const positions = [
  { areaId: 'A-ches', tcpId: 't1S', starred: true }, { areaId: 'A-ches', tcpId: 't1B', starred: false },
  { areaId: 'A-shen', tcpId: 't3M', starred: true },
  { areaId: 'A-mtv', tcpId: 't1J', starred: true },
  { areaId: 'A-dca', tcpId: 't19', starred: false },
  // Consolidated: the starred position decides, however many others there are.
  { areaId: 'A-cons', tcpId: 't1S', starred: false }, { areaId: 'A-cons', tcpId: 't1B', starred: false },
  { areaId: 'A-cons', tcpId: 't1J', starred: true }, { areaId: 'A-cons', tcpId: 't6S', starred: false },
];
const pick = (areaId, tcp) => {
  const r = M.pickGroup({ groups, tcps, positions, areaId, tcp });
  return [r.group?.id, r.source];
};

test('a signed-on position gets its own map group, whatever area is open', () => {
  assert.deepStrictEqual(pick('A-ches', '3m '), ['shen', 'tcp']);
});

test('an area opened without signing on gets the group its positions use', () => {
  assert.deepStrictEqual(pick('A-ches'), ['ches', 'area']);
  assert.deepStrictEqual(pick('A-mtv'), ['mtv', 'area']);
  assert.deepStrictEqual(pick('A-dca'), ['dca', 'area']);
  assert.deepStrictEqual(pick('A-cons'), ['mtv', 'area']);
});

test('a position with no group falls back to the area, then to the first group', () => {
  assert.deepStrictEqual(pick('A-mtv', '6S'), ['mtv', 'area']);
  assert.deepStrictEqual(pick('A-none', '6S'), ['ches', 'default']);
  assert.deepStrictEqual(M.pickGroup({ groups: [] }), { group: null, source: 'default' });
});

test('signing on picks the area the position works, its starred position first', () => {
  assert.strictEqual(M.areaIdForTcp(tcps, positions, '3M'), 'A-shen');
  assert.strictEqual(M.areaIdForTcp(tcps, positions, '1S'), 'A-ches');
  assert.strictEqual(M.areaIdForTcp(tcps, positions, null), null);
});

test('all 38 slots of a map group reach the DCB', () => {
  const ids = M.slotIds(groups[2]);
  assert.strictEqual(ids.length, M.INLINE_SLOTS + M.SUBMENU_SLOTS);
  assert.deepStrictEqual(ids.slice(-2), [707, 708]);
  assert.strictEqual(M.slotIds(groups[0])[6], null);
});

const half = (n) => Array.from({ length: n }, () => ({ half: true }));
test('the MAPS submenu is one strip right after its button', () => {
  const items = half(36);                                    // DONE, CLR ALL, 32 maps, GEO MAPS, CURRENT
  for (const [bar, length] of [[1920, 1440], [1500, 1100], [1024, 624]]) {
    const l = M.submenuLayout(items, bar, 400);
    assert.deepStrictEqual([l.start, l.length], [400, length], `bar ${bar}`);
    assert.strictEqual(new Set(l.cells.map(c => `${c.along}/${c.second}`)).size, 36);
  }
});

test('a submenu whose button is at the end of the bar slides back', () => {
  const l = M.submenuLayout([...half(17), { half: false }], 1024, 960);     // BRITE at 1024
  assert.deepStrictEqual([l.start, l.length], [224, 800]);
});

test('a full-size button starts its own cell after an odd half button', () => {
  const l = M.submenuLayout([...half(3), { half: false }], 1000, 0);
  assert.deepStrictEqual(l.cells.map(c => [c.along, c.second]), [[0, false], [0, true], [80, false], [160, false]]);
});

test('GEO MAPS lists every map, CURRENT only those on screen', () => {
  const maps = [
    { starsId: 15, shortName: 'MAIN', name: 'A90 MAIN', visible: true },
    { starsId: 3, shortName: 'A90', name: 'A90 BASE', visible: false },
    { starsId: 900, shortName: 'BASE', name: 'ALWAYS ON', visible: false, always: true },
    { starsId: null, shortName: '', name: 'NO NUMBER', visible: false },
  ];
  assert.deepStrictEqual(M.listLines(maps, 'GEO'), [
    'GEOGRAPHIC MAPS', '   3 A90     A90 BASE', '> 15 MAIN    A90 MAIN', '>900 BASE    ALWAYS ON']);
  assert.deepStrictEqual(M.listLines(maps, 'CURRENT'), ['CURRENT MAPS', '> 15 MAIN    A90 MAIN', '>900 BASE    ALWAYS ON']);
  assert.deepStrictEqual(M.listLines(maps, null), []);
});
