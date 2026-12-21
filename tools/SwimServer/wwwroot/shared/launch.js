// Opening a product (a scope or other system of its own) from a picker page. On the home page
// desktop the picker runs in a window there, and the product opens in a browser tab of its own
// (desktop/desktop.js SwimDesktop.openProduct, called inside the click so the tab is allowed).
// Anywhere else the picker is the whole page, and it simply goes to the product.
// Classic script: sets window.SwimLaunch.
(function () {
    'use strict';
    function host() {
        try { return window.parent !== window && window.parent.SwimDesktop ? window.parent.SwimDesktop : null; } catch (e) { return null; }
    }
    window.SwimLaunch = {
        open: function (url) {
            const h = host();
            if (h && h.openProduct(url)) return;
            location.href = url;
        },
    };
})();
