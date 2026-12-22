// Links the ERAM scope (/eram/scope, the R-side) and the EDST (/eram/edst, the D-side) open in
// two browser windows of one computer, so they work as one sector station.
//
// Ours, not ERAM's: a real station is two consoles on one ERAM host, so the two positions share
// the system's state without anything like this. Here each window is its own page, so they talk
// over a BroadcastChannel (same origin, same browser). What travels is listed in
// docs/fidelity/eram.md and docs/fidelity/edst.md ("Station link" rows).
//
// Messages are { type, from, ...data }:
//   position  { fac, sec }        the sector this window is signed on to
//   hello     {}                  a window opened; the others answer with their position
//   vci       { gufi, callsign, on }  on-frequency set or cleared at one position
//   vcistate  { list: [{ gufi, callsign }] }  the R-side's whole on-frequency list
//   fdata     { gufi, callsign, h, s, poAck, alt }  heading/speed, point-out acknowledgment and
//             (from the R-side) an assigned/interim altitude entered there, as EDST writes it
//   cmd       { id, cmd, fac, sec }  a command typed at the D-side, run by the R-side (the host)
//   cmdreply  { id, feedback, ra }  its MCA feedback and Response Area lines
//             (shared flight data) entered at either position; h and s carry no H/S prefix
//   trial     { id, gufi, pts: [[lat, lon, label]] }  the D-side's trial plan (empty clears)
//   mapclick  { lat, lon, tolNm }  a plain click on the scope's map (D-side direct-to pick)
//   select    { gufi, callsign }  a flight picked at one position
// trial, mapclick and select are the optional links, gated in EDST's Options Menu.
//
// Classic script: sets window.EramLink.
(function () {
    'use strict';
    const NAME = 'eram-station';
    const KEY = 'eram-station.v1';
    const ROLE = /\/eram\/edst/.test(location.pathname) ? 'dside' : 'rside';
    const handlers = {};
    let ch = null;
    let peerAt = 0;     // when a message from the other position last arrived
    try { ch = new BroadcastChannel(NAME); } catch (e) { ch = null; }

    function read() {
        try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; }
    }
    function send(type, data) {
        if (!ch) return;
        try { ch.postMessage(Object.assign({ type, from: ROLE }, data || {})); } catch (e) { /* closed */ }
    }
    function on(type, fn) {
        (handlers[type] = handlers[type] || []).push(fn);
    }
    if (ch) {
        ch.onmessage = (ev) => {
            const m = ev.data;
            if (!m || m.from === ROLE) return;
            peerAt = Date.now();
            for (const fn of handlers[m.type] || []) {
                try { fn(m); } catch (e) { console.warn('[eram-link]', e); }
            }
        };
    }

    // Normalize a sector id: '07' and '7' are one sector.
    const normSec = (s) => String(s || '').trim().toUpperCase().replace(/^0+(?=\d)/, '');

    // Record and announce this window's position. Repeating the same position is a no-op on the
    // wire, so a page can call this from every place its position might change; `force` sends it
    // anyway (the answer to a hello).
    let last = '';
    function announce(fac, sec, force) {
        fac = String(fac || '').toUpperCase();
        sec = normSec(sec);
        if (!/^Z[A-Z]{2}$/.test(fac) || !sec) return;
        const k = fac + '/' + sec;
        try { localStorage.setItem(KEY, JSON.stringify({ fac, sec, at: Date.now() })); } catch (e) { /* private window */ }
        if (k === last && !force) return;
        last = k;
        send('position', { fac, sec });
    }

    // Open (or bring forward) the other position's window. Named windows, so a second click
    // reuses the window rather than opening another.
    function openPartner(fac, sec) {
        fac = String(fac || '').toUpperCase();
        sec = normSec(sec);
        const q = fac && sec ? '?' + new URLSearchParams({ fac, sec }) : '';
        const url = ROLE === 'rside' ? '/eram/edst' + q : '/eram/scope' + q;
        const w = window.open(url, ROLE === 'rside' ? 'eram-dside' : 'eram-rside');
        if (w) try { w.focus(); } catch (e) { /* cross-window focus can be refused */ }
        return w;
    }

    function toggleFullscreen() {
        if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
        else document.exitFullscreen().catch(() => {});
    }

    window.EramLink = {
        role: ROLE, available: !!ch, normSec,
        station: read, announce, send, on, openPartner, toggleFullscreen,
        hello() { send('hello', {}); },
        // Whether the other position has been heard from in this window's life (a window that
        // closed since is only found out when a request to it times out).
        peerSeen: () => peerAt > 0,
    };
})();
