'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('./load')('tsd/runway-layout.js', 'TsdRunways');

test('NASR surface codes map to the legend materials', () => {
    assert.equal(R.material('ASPH-G'), 'Asphalt');
    assert.equal(R.material('CONC-TRTD'), 'Concrete');
    assert.equal(R.material('GRAVEL'), 'Gravel');
    assert.equal(R.material('ROOF'), 'Unknown');
    assert.equal(R.color('WATER'), '#0000FF');
    assert.equal(R.LEGEND.length, 12);
});

test('header reads like the manual figure', () => {
    const h = R.header({ lid: 'BOS', name: 'GENERAL EDWARD LAWRENCE LOGAN INTL', city: 'BOSTON', state: 'MA', siteType: 'A', lat: 42.3643, lon: -71.00517 });
    assert.equal(h, "BOS: GENERAL EDWARD LAWRENCE LOGAN INTL (AIRPORT) BOSTON,MA 42\u00B021.86'N 71\u00B00.31'W");
});

test('layout centers the field and points end labels outward', () => {
    const apt = { lat: 40, lon: -100, runways: [{ id: '18/36', widthFt: 150, surface: 'CONC',
        ends: [{ id: '18', lat: 40.01, lon: -100 }, { id: '36', lat: 39.99, lon: -100 }] }, { id: 'H1', ends: [] }] };
    const [r] = R.layout(apt, 400, 400);
    assert.equal(R.layout(apt, 400, 400).length, 1);   // a runway without both ends is skipped
    assert.ok(r.y1 < 200 && r.y2 > 200);
    assert.equal(r.ends[0].dy, -1);   // 18's label sits north of its threshold
    assert.equal(r.color, '#8FBC8F');
});

test('a field too big for the fixed scale shrinks to fit', () => {
    const apt = { lat: 0, lon: 0, runways: [{ id: 'X', ends: [{ id: 'A', lat: 0, lon: -0.5 }, { id: 'B', lat: 0, lon: 0.5 }] }] };
    const [r] = R.layout(apt, 400, 400);
    assert.ok(r.x1 >= 0 && r.x2 <= 400);
});
