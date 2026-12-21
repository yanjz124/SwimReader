'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('./load')('tfm/poet-map.js', 'PoetMap');

test('project and unproject round-trip across the NAS', () => {
    for (const [la, lo] of [[38.85, -77.04], [47.45, -122.31], [25.79, -80.29], [61.17, -150.0], [21.32, -157.92]]) {
        const [x, y] = P.project(la, lo);
        const [a, b] = P.unproject(x, y);
        assert.ok(Math.abs(a - la) < 1e-9 && Math.abs(b - lo) < 1e-9, `${la},${lo} -> ${a},${b}`);
    }
});

test('north is up and east is right on the map', () => {
    const [x0, y0] = P.project(39, -96), [x1] = P.project(39, -90), [, y1] = P.project(45, -96);
    assert.ok(x1 > x0);
    assert.ok(y1 > y0);
});

test('the home view holds the contiguous US', () => {
    const W = 800, H = 500, v = P.homeView(W, H);
    for (const [la, lo] of [[47.6, -122.3], [25.8, -80.2], [44.8, -68.8], [32.7, -117.2]]) {
        const [x, y] = P.toScreen(v, W, H, ...P.project(la, lo));
        assert.ok(x > 0 && x < W && y > 0 && y < H, `${la},${lo} at ${x},${y}`);
    }
});

test('a box dragged down-right zooms in on it, up-left zooms out', () => {
    const W = 800, H = 400, v = P.homeView(W, H);
    const zin = P.zoomRect(v, W, H, 100, 100, 300, 200);
    assert.ok(zin.s > v.s * 3.9 && zin.s < v.s * 4.1);
    const c = P.fromScreen(v, W, H, 200, 150);
    assert.ok(Math.abs(zin.cx - c[0]) < 1e-9 && Math.abs(zin.cy - c[1]) < 1e-9);
    // Zoom out: the whole old view lands inside the box drawn.
    const zout = P.zoomRect(v, W, H, 300, 200, 100, 100);
    assert.ok(zout.s < v.s);
    const corner = P.toScreen(zout, W, H, ...P.fromScreen(v, W, H, 0, 0));
    const corner2 = P.toScreen(zout, W, H, ...P.fromScreen(v, W, H, W, H));
    assert.ok(corner[0] >= 99.9 && corner[1] >= 99.9 && corner2[0] <= 300.1 && corner2[1] <= 200.1, JSON.stringify([corner, corner2]));
    assert.equal(P.zoomRect(v, W, H, 10, 10, 12, 11), null);
});

test('tracksBox spans every point, and the overlay list follows Figure 147', () => {
    const bb = P.tracksBox([{ p: [3885000, -7704000, 0, 4745000, -12231000, 350] }]);
    const [x0, y0] = P.project(38.85, -77.04), [x1, y1] = P.project(47.45, -122.31);
    assert.deepEqual(bb, [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]);
    assert.equal(P.tracksBox([]), null);
    assert.equal(P.OVERLAYS.length, 25);
    assert.deepEqual(P.OVERLAYS.filter(o => o.on).map(o => o.t), ['Centers', 'Country Map', 'Latitude Longitude Grid', 'Routes']);
    assert.ok(Math.abs(P.segDist(5, 5, 0, 0, 10, 0) - 5) < 1e-9);
});
