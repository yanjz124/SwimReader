/* Bottom tab bar for the installed app. Shown only when the site runs as an app
 * (the Android shell's user agent, or an installed PWA's standalone window) and,
 * through appnav.css, only at phone width. Hidden on the full-screen scopes, which
 * need every pixel and have their own chrome. */
(function () {
    var app = navigator.userAgent.indexOf('SwimReaderApp') >= 0
        || (window.matchMedia && matchMedia('(display-mode: standalone)').matches)
        || navigator.standalone === true;
    if (!app) return;
    try { if (window.parent !== window && window.parent.TfmWs) return; } catch (e) { /* other origin */ }
    var path = location.pathname.replace(/\/+$/, '') || '/';
    if (document.documentElement.hasAttribute('data-sim')) return;
    if (/^\/(eram\/scope|starsv2|stars\/[^/]+\/[^/]+|asdex\/[A-Za-z0-9]{3,4}|heatmap|dscope|tfm\/tsd|tfm\/sectors|tfm\/ws)(\/|$)/i.test(path)) return;

    var css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = '/shared/appnav.css';
    document.head.appendChild(css);
    document.documentElement.classList.add('app-nav');

    var ICON = {
        home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>',
        track: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>',
        map: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l6-6"/>',
        apt: '<path d="M12 3v18"/><path d="M4 9l8-3 8 3"/><path d="M8 21h8"/>'
    };
    var TABS = [
        ['/', 'Home', 'home', /^\/$/],
        ['/track', 'Track', 'track', /^\/track(\/|$)/],
        ['/nas', 'Map', 'map', /^\/nas(\/|$)/],
        ['/airport', 'Airport', 'apt', /^\/airport(\/|$)/]
    ];
    function build() {
        var nav = document.createElement('nav');
        nav.className = 'appnav';
        nav.setAttribute('aria-label', 'App');
        TABS.forEach(function (t) {
            var a = document.createElement('a');
            a.href = t[0];
            if (t[3].test(path)) { a.className = 'on'; a.setAttribute('aria-current', 'page'); }
            a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICON[t[2]] + '</svg>';
            a.appendChild(document.createTextNode(t[1]));
            nav.appendChild(a);
        });
        document.body.appendChild(nav);
    }
    if (document.body) build(); else document.addEventListener('DOMContentLoaded', build);
})();
