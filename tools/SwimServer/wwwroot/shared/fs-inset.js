/* iPad full screen: Safari keeps its status bar (clock, battery) and close button over the top of
 * the page, and a page can neither hide them nor read their height (safe-area-inset-top reads 0
 * in element full screen). So while a touch iPad (Safari calls itself Macintosh) is in full screen, --fs-top on <html> holds
 * room for them, and the top panel (tfmws/ws.css) or ASDE-X's top DCB grows by it in its own
 * color: no gap, nothing underneath. 0 on a computer and outside full screen. User 12-24. */
(function () {
    var ROOM = '32px';
    function apply() {
        var on = !!(document.fullscreenElement || document.webkitFullscreenElement) && navigator.maxTouchPoints > 0 && /Macintosh|iPad/.test(navigator.userAgent);
        document.documentElement.style.setProperty('--fs-top', on ? ROOM : '0px');
    }
    document.addEventListener('fullscreenchange', apply);
    document.addEventListener('webkitfullscreenchange', apply);
    apply();
})();
