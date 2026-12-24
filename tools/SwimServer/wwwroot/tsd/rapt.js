// RAPT (Route Availability Planning Tool): the departure route blockage table.
//
// One row per departure route, one column per five-minute departure time out to 30 minutes, each
// cell colored by the blockage a flight leaving then would meet. Colors and their meanings, and the
// number and location shown on yellow and red cells only, follow the FAA's IDRP training deck
// ("Integrated Departure Route Planning for CDM Training", slides 8 and 9) and MIT Lincoln
// Laboratory's RAPT tech note. PIG is the post-impact green timer.
(function (root) {
    'use strict';
    // Feed value -> [label, color, meaning in the deck's words].
    const STATUS = {
        GREEN: ['Green', '#00d000', 'No weather impacts are anticipated on the route'],
        DARK_GREEN: ['Dark Green', '#007000', 'Weather is anticipated but is expected to be benign and not block the route'],
        YELLOW: ['Yellow', '#ffff00', 'Partially blocked by convection: use judgment'],
        RED: ['Red', '#ff0000', 'Blocked by significant convective weather'],
    };
    /** Feed status to a key of STATUS, or null when it names none (the cell is then left blank). */
    function status(s) {
        const k = String(s || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
        return k === 'LIGHT_GREEN' ? 'GREEN' : STATUS[k] ? k : null;
    }
    const isBlocked = k => k === 'YELLOW' || k === 'RED';

    /** Text of a cell: echo top and phase, on yellow and red only. */
    function cellText(c) {
        if (!isBlocked(status(c.status))) return '';
        return [c.echoTop, c.phase].filter(v => v != null && v !== '').join(' ');
    }
    /** Departure times over the routes given, in order: the table's columns. The feed writes them as
     *  "23:55", so the bin's sequence number orders them, not the text, which wraps at midnight. */
    function columns(routes) {
        const at = new Map();
        for (const r of routes) for (const c of r.cells || []) if (c.time && !(at.get(c.time) <= c.seq)) at.set(c.time, c.seq);
        return [...at].sort((a, b) => a[1] - b[1]).map(e => e[0]);
    }
    const metroplexes = routes => [...new Set(routes.map(r => r.metroplex).filter(Boolean))].sort();
    /** Worst status over a route's bins, null when it has none. */
    function worst(route) {
        const order = ['GREEN', 'DARK_GREEN', 'YELLOW', 'RED'];
        let w = -1;
        for (const c of route.cells || []) w = Math.max(w, order.indexOf(status(c.status)));
        return w < 0 ? null : order[w];
    }
    root.TsdRapt = { STATUS, status, cellText, columns, metroplexes, worst };
})(typeof window !== 'undefined' ? window : globalThis);
