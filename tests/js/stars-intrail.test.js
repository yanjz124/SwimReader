'use strict';
const test = require('node:test');
const assert = require('node:assert');
const load = require('./load');
const I = load('stars/intrail.js', 'StarsIntrail');

const vol = (id, o = {}) => ({ VolumeId: id, Active: true, TwoPointFiveEnabled: false, TwoPointFiveActive: false, ...o });

test('INTRAIL ON alone when no volume is disabled (409 Rev 30 field M2)', () => {
  const r = I.lines({ Active: true, Volumes: [vol('I01R'), vol('I01C'), vol('B33L')] });
  assert.deepStrictEqual(r, { lines: ['INTRAIL ON'], off: false });
});

test('INTRAIL OFF lists only the disabled volumes', () => {
  const r = I.lines({ Active: true, Volumes: [vol('RG1', { Active: false }), vol('RG2'), vol('RG3', { Active: false })] });
  assert.deepStrictEqual(r.lines, ['INTRAIL OFF: RG1 RG3']);
});

test('INTRAIL 2.5 ON lists enabled volumes with 2.5 nm active', () => {
  const r = I.lines({ Active: true, Volumes: [
    vol('RG5', { TwoPointFiveEnabled: true, TwoPointFiveActive: true }),
    vol('RG6', { TwoPointFiveEnabled: true, TwoPointFiveActive: true }),
    vol('RG7', { Active: false, TwoPointFiveEnabled: true, TwoPointFiveActive: true }),
    vol('RG8', { TwoPointFiveEnabled: true }),
  ] });
  assert.deepStrictEqual(r.lines, ['INTRAIL OFF: RG7', 'INTRAIL 2.5 ON: RG5 RG6']);
});

test('ATPA inhibited system-wide: no lines, INTRAIL on the OFF line; not adapted: nothing', () => {
  assert.deepStrictEqual(I.lines({ Active: false, Volumes: [vol('A')] }), { lines: [], off: true });
  assert.deepStrictEqual(I.lines({ Active: true, Volumes: [] }), { lines: [], off: false });
  assert.deepStrictEqual(I.lines(undefined), { lines: [], off: false });
});

test('a plus sign when the volumes do not fit', () => {
  const ids = ['I01R', 'I01C', 'I01L', 'I19L', 'I19C', 'I19R', 'DCA01'];
  const s = I.fit('INTRAIL 2.5 ON:', ids);
  assert.ok(s.length <= I.MAX_CHARS, s);
  assert.strictEqual(s, 'INTRAIL 2.5 ON: I01R I01C I01L +');
  assert.strictEqual(I.fit('INTRAIL OFF:', ['RG1', 'RG2', 'RG3', 'RG4']), 'INTRAIL OFF: RG1 RG2 RG3 RG4');
});
