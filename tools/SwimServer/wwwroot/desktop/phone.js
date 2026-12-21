// The desktop needs a desktop browser. A mobile browser, or a window narrower than the desktop's
// launchers plus one usable window, gets the card page (/cards) in the old style, which the owner
// keeps for mobile (2026-12-21). Runs in <head>, before anything is drawn; the same test as
// shared/gtk.js. ?desktop forces the desktop.
(function () {
    'use strict';
    if (/[?&]desktop\b/.test(location.search)) return;
    var ua = navigator.userAgent || '';
    if (/Mobi|Android|iPhone|iPad|iPod/i.test(ua)
        || (window.matchMedia && window.matchMedia('(max-width: 760px), (max-height: 480px)').matches)) {
        location.replace('/cards' + location.search + location.hash);
    }
})();
