// Decides, before the page is drawn, whether it takes the GNOME desktop look (shared/gtk.css):
// a desktop browser does, a mobile browser or a narrow screen keeps the old dark style (the
// owner's rule, 2026-12-21: the old style stays for mobile only). Same test as desktop/phone.js,
// which sends phones from the desktop home page to the card page. Classic script: sets
// window.SwimGtk.mobile and adds class "gtk" to <html> when the desktop look applies, and
// "gtk-dark" when the desktop's System > Dark Theme is on (localStorage 'swim.gtkDark').
(function () {
    'use strict';
    var ua = navigator.userAgent || '';
    // A window on the desktop can be resized small; its page still belongs to the desktop.
    var onDesktop = false;
    try { onDesktop = window.parent !== window && !!window.parent.SwimDesktop; } catch (e) { onDesktop = false; }
    var mobile = /Mobi|Android|iPhone|iPad|iPod/i.test(ua)
        || (!onDesktop && window.matchMedia && window.matchMedia('(max-width: 760px), (max-height: 480px)').matches);
    var KEY = 'swim.gtkDark';
    var root = document.documentElement;
    function dark() { try { return localStorage.getItem(KEY) === '1'; } catch (e) { return false; } }
    function apply() { root.classList.toggle('gtk-dark', !mobile && dark()); }
    window.SwimGtk = {
        mobile: !!mobile,
        dark: dark,
        // System > Dark Theme on the desktop. Other open pages follow through the storage event.
        setDark: function (on) {
            try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch (e) { /* private mode */ }
            apply();
            // Pages framed in this one (desktop windows) share its storage but get no storage event.
            var fr = document.querySelectorAll('iframe');
            for (var i = 0; i < fr.length; i++) {
                try { var g = fr[i].contentWindow.SwimGtk; if (g && g.refresh) g.refresh(); } catch (e) { /* other origin */ }
            }
        },
        refresh: apply,
    };
    if (!mobile) root.classList.add('gtk');
    apply();
    window.addEventListener('storage', function (e) { if (e.key === KEY || e.key === null) apply(); });
})();
