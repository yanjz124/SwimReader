'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('./load')('shared/winmgr.js', 'WinMgr');

test('clamp leaves a window that fits where it is', () => {
    assert.deepEqual(W.clamp(100, 50, 300, 200, 1600, 900), { x: 100, y: 50 });
});

test('clamp keeps a grab strip on screen on every side', () => {
    assert.deepEqual(W.clamp(-1000, -40, 300, 200, 1600, 900), { x: W.GRAB - 300, y: 0 });
    assert.deepEqual(W.clamp(5000, 5000, 300, 200, 1600, 900), { x: 1600 - W.GRAB, y: 900 - W.GRAB });
});

test('restore puts a window back from storage, clamped', () => {
    const store = {};
    globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
    globalThis.innerWidth = 800; globalThis.innerHeight = 600;
    store['winmgr.v1'] = JSON.stringify({ hold: { x: 120, y: 9999 } });
    const el = { offsetWidth: 200, offsetHeight: 100, style: {} };
    assert.equal(W.restore(el, 'hold'), true);
    assert.equal(el.style.left, '120px');
    assert.equal(el.style.top, (600 - W.GRAB) + 'px');
    assert.equal(W.restore(el, 'missing'), false);
});

test('a window inside an offset container is placed and kept in that container', () => {
    globalThis.innerWidth = 1000; globalThis.innerHeight = 800;
    const desk = { clientLeft: 0, clientTop: 0, clientWidth: 1000, clientHeight: 765,
        getBoundingClientRect: () => ({ left: 0, top: 35 }) };
    const store = {};
    globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
    store['winmgr.v1'] = JSON.stringify({ acl: { x: 50, y: 9999 } });
    const el = { offsetWidth: 200, offsetHeight: 100, offsetParent: desk, style: {} };
    assert.equal(W.restore(el, 'acl'), true);
    assert.equal(el.style.left, '50px');
    assert.equal(el.style.top, (765 - W.GRAB) + 'px');
});
