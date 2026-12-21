'use strict';
const test = require('node:test');
const assert = require('node:assert');
const load = require('./load');
const H = load('stars/history.js', 'StarsHistory');

test('no catch-up while the sweep keeps time', () => {
  assert.deepStrictEqual(H.missedSweeps(0, 4500, 4500, 10), []);
  assert.deepStrictEqual(H.missedSweeps(0, 8000, 4500, 10), []);
});

test('a late sweep fills the dots it missed, oldest first', () => {
  // Throttled tab: the sweep ran 30 s after the last dot. Six sweeps fell due (4.5 .. 27 s);
  // the newest of them is this sweep's own dot, so five are filled.
  assert.deepStrictEqual(H.missedSweeps(0, 30000, 4500, 10), [4500, 9000, 13500, 18000, 22500]);
});

test('catch-up is capped at the trail length', () => {
  const m = H.missedSweeps(0, 600000, 4500, 10);
  assert.strictEqual(m.length, 10);
  assert.strictEqual(m[9], 132 * 4500);   // the newest missed sweeps, not the oldest
});

test('position at a missed sweep comes from the last fix before it, extrapolated', () => {
  const fixes = [];
  H.recordFix(fixes, { t: 0, lat: 40, lon: -75, gs: 360, trk: 0 });     // 360 kt north = 0.1 NM/s
  H.recordFix(fixes, { t: 12000, lat: 40.1, lon: -75, gs: 360, trk: 90 });
  const p = H.posAt(fixes, 6000);                                          // 0.6 NM north of fix 1
  assert.ok(Math.abs(p.Latitude - (40 + 0.6 / 60)) < 1e-9);
  assert.strictEqual(p.Longitude, -75);
  const q = H.posAt(fixes, 12000);
  assert.deepStrictEqual(q, { Latitude: 40.1, Longitude: -75 });
  assert.strictEqual(H.posAt(fixes, -1), null);
});

test('old fixes are dropped and out-of-order ones ignored', () => {
  const fixes = [];
  for (let s = 0; s <= 200; s += 10) H.recordFix(fixes, { t: s * 1000, lat: 0, lon: 0, gs: null, trk: null });
  assert.ok(fixes[0].t >= 200000 - H.KEEP_MS);
  const n = fixes.length;
  H.recordFix(fixes, { t: 5000, lat: 1, lon: 1, gs: null, trk: null });
  assert.strictEqual(fixes.length, n);
});
