// Decides, before the page is drawn, whether it takes the GNOME desktop look (shared/gtk.css):
// a desktop browser does, a mobile browser or a narrow screen keeps the old dark style (the
// owner's rule, 2026-12-21: the old style stays for mobile only). Same test as desktop/phone.js,
// which sends phones from the desktop home page to the card page. Classic script: sets
// window.SwimGtk.mobile and adds class "gtk" to <html> when the desktop look applies.
(function () {
    'use strict';
    var ua = navigator.userAgent || '';
    var mobile = /Mobi|Android|iPhone|iPad|iPod/i.test(ua)
        || (window.matchMedia && window.matchMedia('(max-width: 760px), (max-height: 480px)').matches);
    window.SwimGtk = { mobile: !!mobile };
    if (!mobile) document.documentElement.classList.add('gtk');
})();
