// EramCodes: the facility letters ERAM shows for a handoff or a neighboring center (handoff-codes.json,
// edited from the home page's HO CODES editor), shared by the ERAM scope and the EDST.
//
//   EramCodes.load()              fetch once (no-store, so an edit shows on the next page load);
//                                 resolves to the config, or {default:{}} when it cannot be read
//   EramCodes.handoff(view, fac)  the letter for fac as seen from center `view` (its override,
//                                 else the default), or null when none is set
//
// Classic script; also loads in node (globalThis.EramCodes) for tests.
var EramCodes = (function () {
    'use strict';
    let cfg = { default: {} };
    let pending = null;

    function load() {
        if (!pending) {
            pending = fetch('/api/handoff-codes', { cache: 'no-store' })
                .then(r => (r.ok ? r.json() : null))
                .then(j => { if (j && typeof j === 'object') cfg = j; return cfg; })
                .catch(() => cfg);
        }
        return pending;
    }

    function handoff(view, fac) {
        if (!fac) return null;
        const own = view && cfg[view];
        return (own && own[fac]) || (cfg.default && cfg.default[fac]) || null;
    }

    // Tests only: replace the config without a fetch.
    function _set(c) { cfg = c || { default: {} }; pending = Promise.resolve(cfg); }

    return { load, handoff, _set };
})();
globalThis.EramCodes = EramCodes;
