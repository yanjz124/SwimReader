'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('./load')('tfm/gif.js', 'PoetGif');

function img(w, h, f) {
    const a = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) { const [r, g, b] = f(i % w, Math.floor(i / w)); a.set([r, g, b, 255], i * 4); }
    return a;
}
function roundTrip(w, h, f) {
    const px = img(w, h, f), q = G.quantize(px), gif = G.encode(w, h, px), d = G.decodeIndexes(gif);
    assert.equal(String.fromCharCode(...gif.slice(0, 6)), 'GIF89a');
    assert.equal(d.w, w); assert.equal(d.h, h);
    assert.deepEqual(d.idx.slice(0, w * h), Array.from(q.idx));
    assert.equal(gif[gif.length - 1], 0x3b);
}

test('a flat map image keeps its exact colors', () => {
    roundTrip(37, 23, (x, y) => (x + y) % 7 === 0 ? [0, 0, 0] : y < 10 ? [148, 202, 252] : [196, 194, 196]);
    const q = G.quantize(img(4, 1, () => [1, 2, 3]));
    assert.equal(q.pal.length, 1);
});

test('long runs fill the 4096-code table and clear it', () => {
    let s = 1;
    const rnd = () => { s = (s * 16807) % 2147483647; return s; };
    roundTrip(200, 120, () => { const v = rnd() % 64; return [v * 4, 255 - v * 4, (v * 37) % 256]; });
});

test('more than 256 colors fall back to a color cube', () => {
    roundTrip(64, 64, (x, y) => [x * 4, y * 4, (x * y) % 256]);
    assert.equal(G.quantize(img(64, 64, (x, y) => [x * 4, y * 4, 0])).pal.length, 252);
});
