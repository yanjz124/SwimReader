/* Install support: the web manifest link (added if the page has none) and the
 * service worker registration. Loaded by frame.js and directly by the pages that
 * do not use the frame. See /sw.js for why the worker caches nothing but the
 * offline page. */
(function () {
    if (!document.querySelector('link[rel="manifest"]')) {
        var m = document.createElement('link');
        m.rel = 'manifest'; m.href = '/manifest.webmanifest';
        document.head.appendChild(m);
    }
    if (!document.querySelector('meta[name="theme-color"]')) {
        var t = document.createElement('meta');
        t.name = 'theme-color'; t.content = '#0b0d10';
        document.head.appendChild(t);
    }
    if (!document.querySelector('link[rel="apple-touch-icon"]')) {
        var a = document.createElement('link');
        a.rel = 'apple-touch-icon'; a.href = '/icons/apple-touch-icon.png';
        document.head.appendChild(a);
    }
    // The bottom tab bar, when this runs as an installed app (see appnav.js).
    var n = document.createElement('script');
    n.src = '/shared/appnav.js'; n.defer = true;
    document.head.appendChild(n);
    if ('serviceWorker' in navigator && window.isSecureContext) {
        window.addEventListener('load', function () {
            navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
        });
    }
})();
