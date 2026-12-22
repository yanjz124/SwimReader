/* First-launch data-source & use disclaimer.
 *
 * Shows once per browser (remembered with a cookie). Acknowledge → dismiss and
 * continue; Decline → leave for the FAA SWIM Portal. Self-contained: no deps,
 * injects its own styles. Include on any page with:
 *   <script src="/shared/disclaimer.js?v=1"></script>
 *
 * VERSION is the cookie's value: raise it when the text changes in substance, and every
 * browser sees the notice once more. 2 (2026-12-21): the five feeds, the simulated displays,
 * recordings, AI-assisted development. On a desktop browser (html.gtk, shared/gtk.js) it is
 * drawn as a GTK dialog in the desktop's light or dark palette; phones keep the old look.
 * On a phone the text is taller than the screen: the overlay scrolls and the two buttons stay
 * pinned to the bottom (user 12-22: the button was off screen and could only be hit zoomed out).
 */
(function () {
    var COOKIE = 'swimAck';
    var VERSION = '2';
    var PORTAL = 'https://portal.swim.faa.gov/';

    function hasAck() {
        return document.cookie.split(';').some(function (c) {
            return c.trim() === COOKIE + '=' + VERSION;
        });
    }
    function setAck() {
        var d = new Date();
        d.setFullYear(d.getFullYear() + 1);
        document.cookie = COOKIE + '=' + VERSION + '; path=/; expires=' + d.toUTCString() + '; SameSite=Lax';
    }

    function build() {
        var style = document.createElement('style');
        style.textContent =
            '#swim-dsc-ov{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.88);' +
            'display:flex;padding:20px;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;' +
            "font-family:ui-monospace,'Consolas','Cascadia Mono',monospace;-webkit-font-smoothing:antialiased;}" +
            '#swim-dsc{margin:auto;max-width:560px;width:100%;box-sizing:border-box;background:#0e0e0e;border:1px solid #cccc44;border-radius:12px;' +
            'box-shadow:0 12px 48px rgba(0,0,0,.6);color:#d8d8b0;padding:22px 22px 18px;}' +
            '#swim-dsc h2{margin:0 0 12px;font-size:16px;letter-spacing:1px;color:#cccc44;font-weight:bold;}' +
            '#swim-dsc p{margin:0 0 11px;font-size:13.5px;line-height:1.6;}' +
            '#swim-dsc a{color:#6cc0ff;}' +
            '#swim-dsc .warn{color:#ff8c00;font-weight:bold;}' +
            '#swim-dsc .fine{color:#888;font-size:12px;}' +
            '#swim-dsc .btns{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px;}' +
            // Phones: the text is taller than the screen, so the overlay scrolls (margin:auto keeps it
            // centered when it fits) and the buttons stay pinned to the bottom edge while reading.
            '@media (max-width:600px),(max-height:560px){#swim-dsc-ov{padding:10px;}' +
            '#swim-dsc{padding:16px 16px 0;}#swim-dsc h2{font-size:15px;margin-bottom:8px;}' +
            '#swim-dsc p{font-size:12.5px;line-height:1.45;margin-bottom:8px;}' +
            '#swim-dsc .btns{position:sticky;bottom:-10px;flex-wrap:nowrap;background:#0e0e0e;margin:10px -16px 0;padding:10px 16px calc(12px + env(safe-area-inset-bottom));' +
            'border-top:1px solid #333;border-radius:0 0 12px 12px;}#swim-dsc .btns button{flex:1 1 0;min-width:0;padding:12px 8px;}}' +
            '#swim-dsc button{flex:1;min-width:150px;font:inherit;font-size:13px;font-weight:bold;' +
            'padding:11px 14px;border-radius:8px;cursor:pointer;letter-spacing:.5px;}' +
            '#swim-dsc .ack{background:#1e2e1e;color:#bfe6bf;border:1px solid #3a5a3a;}' +
            '#swim-dsc .ack:hover{background:#294029;}' +
            '#swim-dsc .dec{background:#241414;color:#e0a0a0;border:1px solid #5a2a2a;}' +
            '#swim-dsc .dec:hover{background:#3a1c1c;}' +
            '#swim-dsc .xbar{display:none;}' +
            // GTK dialog on the desktop look (colors from shared/gtk-theme.css)
            'html.gtk #swim-dsc-ov{background:rgba(0,0,0,.45);font:12px \'DejaVu Sans\',\'Bitstream Vera Sans\',Verdana,sans-serif;}' +
            'html.gtk #swim-dsc{max-width:540px;padding:0;border-radius:0;border:1px solid #141414;background:var(--g-bg);color:var(--g-fg);' +
            'box-shadow:2px 2px 10px rgba(0,0,0,.5);}' +
            'html.gtk #swim-dsc .xbar{display:block;padding:3px 8px;line-height:15px;text-align:center;color:#fff;font-weight:bold;font-size:11px;' +
            'background:linear-gradient(#346ca4 0,#346ca4 1px,#5494d4 2px,#4c8ccc 50%,#4688c8 85%,#2c5c8c 100%);}' +
            'html.gtk.gtk-dark #swim-dsc .xbar{background:linear-gradient(#24476e 0,#24476e 1px,#3a6aa0 2px,#335f93 50%,#2f5a8c 85%,#1c3a5c 100%);}' +
            'html.gtk #swim-dsc .dbody{padding:14px 16px 12px;}' +
            'html.gtk #swim-dsc h2{color:var(--g-fg);font-size:14px;letter-spacing:0;}' +
            'html.gtk #swim-dsc p{font-size:12px;line-height:1.55;}' +
            'html.gtk #swim-dsc a{color:var(--g-link);}' +
            'html.gtk #swim-dsc .warn{color:var(--g-bad);}' +
            'html.gtk #swim-dsc .fine{color:var(--g-fg2);font-size:11px;}' +
            'html.gtk #swim-dsc .btns{justify-content:flex-end;}' +
            'html.gtk #swim-dsc button{flex:none;min-width:110px;font-size:12px;padding:4px 12px;border-radius:3px;letter-spacing:0;' +
            'color:var(--g-fg);background:var(--g-btn);border:1px solid var(--g-dark);cursor:default;}' +
            'html.gtk #swim-dsc button:hover{background:var(--g-btn-hi);}' +
            'html.gtk #swim-dsc .ack{order:2;font-weight:bold !important;border-color:var(--g-sel-edge);}' +
            'html.gtk #swim-dsc .dec{order:1;font-weight:normal;}';
        document.head.appendChild(style);

        var ov = document.createElement('div');
        ov.id = 'swim-dsc-ov';
        ov.setAttribute('role', 'dialog');
        ov.setAttribute('aria-modal', 'true');
        var gtk = document.documentElement.classList.contains('gtk');
        ov.innerHTML =
            '<div id="swim-dsc">' +
              '<div class="xbar">Data Source and Use</div><div class="dbody">' +
              '<h2>' + (gtk ? 'Before you continue' : 'DATA SOURCE &amp; USE') + '</h2>' +
              '<p>Everything here comes from public FAA data on the <b>SWIM Portal</b> ' +
                '(<a href="https://portal.swim.faa.gov/" target="_blank" rel="noopener">portal.swim.faa.gov</a>), ' +
                'released for public use by the <b>NAS Data Release Board (NDRB)</b>: the SFDPS, STDDS, TFMS, ' +
                'ITWS and TFDM feeds of the SWIM Cloud Distribution Service (SCDS).</p>' +
              '<p class="warn">NOT FOR OPERATIONAL USE. Data obtained through SCDS is not for operational use.</p>' +
              '<p>This is an unofficial tool for <b>personal use only</b>. It is not FAA data and is not ' +
                'affiliated with, or endorsed by, the FAA. The ERAM, EDST, STARS, ASDE-X, TMU and other ' +
                'displays are <b>simulations</b> built from public documentation; they are not the real ' +
                'systems and may not show or behave as they do. Feeds can lag, drop out or be recorded and replayed.</p>' +
              '<p>Parts of this program were built with AI-assisted development, so functionality may be incorrect.</p>' +
              '<p>In accordance with the FAA <b>LADD</b> program (Limiting Aircraft Data Displayed), ' +
                'aircraft whose owners have requested privacy have their identity withheld and shown ' +
                'as &ldquo;<b>LADD</b>&rdquo;.</p>' +
              '<p class="fine">Acknowledging continues to the tool. Declining returns you to the FAA SWIM Portal.</p>' +
              '<div class="btns">' +
                '<button class="ack" type="button">' + (gtk ? 'I Acknowledge' : 'I ACKNOWLEDGE') + '</button>' +
                '<button class="dec" type="button">' + (gtk ? 'Decline and Exit' : 'DECLINE &amp; EXIT') + '</button>' +
              '</div>' +
            '</div></div>';
        document.body.appendChild(ov);

        var prevOverflow = document.documentElement.style.overflow;
        document.documentElement.style.overflow = 'hidden';

        ov.querySelector('.ack').addEventListener('click', function () {
            setAck();
            ov.remove();
            style.remove();
            document.documentElement.style.overflow = prevOverflow;
        });
        ov.querySelector('.dec').addEventListener('click', function () {
            window.location.href = PORTAL;
        });
    }

    function ready() {
        if (hasAck()) return;
        // Inside the TMU workstation the workstation page itself shows the notice once.
        try { if (window.parent !== window && window.parent.TfmWs) return; } catch (e) { /* other origin */ }
        build();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', ready);
    } else {
        ready();
    }
})();
