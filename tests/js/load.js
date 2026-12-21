// Loads a wwwroot script the way a page does (a classic script that publishes one global) and
// returns that global. The pure modules all land on globalThis when there is no window.
'use strict';
const path = require('node:path');
const WWWROOT = path.join(__dirname, '..', '..', 'tools', 'SwimServer', 'wwwroot');

module.exports = function load(rel, name) {
    require(path.join(WWWROOT, rel));
    const api = globalThis[name];
    if (!api) throw new Error(`${rel} did not publish ${name}`);
    return api;
};
