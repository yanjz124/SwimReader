# TMU workstation (`/tfm/ws`)

Code: `tools/SwimServer/wwwroot/tfmws/`, `shared/ws-embed.js`.

Sources: **RM** = TSD-C Reference Manual 9.6 ch. 2-3; **TCQS** = Thin Client Quick Start Guide
(Secure Global Desktop webtop, X window titles, Red Hat GNOME screenshots).

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Webtop application list with suspend / resume / end | TCQS | REAL | |
| X window titles `... (on lxstn02)`, window menu, min / max / close | TCQS | REAL | Host names ours |
| GNOME panel colors, blue title bar | TCQS screenshots | REAL | Measured |
| Panel Applications menu groups (TFMS, TBFM, TFDM, ERAM, Tower, Internet) | none | OURS | Real panel holds only TFMS; we put the other tools (TDLS, the tower IDS and the period DSP screen under Tower) on the same desktop |
| Non-TFMS tools on the TFMS desktop | none | OURS | Owner asked for one immersive desktop (2026-12-20) |
| Dialogs as their own X windows | TCQS | REAL | |
| Which tools run in Firefox | TCQS, each tool's manual | APPROX | Only web tools (advisories, RT-FSA, reports, PRD, Diversion Recovery) get Firefox chrome. X and Windows programs (TSD, FSM, TBFM, POET...) get a bare window |
| No logos, no login screen | none | OURS | On purpose: no imitation of an FAA sign-on |
| System > Full Screen | none | OURS | Owner asked for it to use the workstation full screen on an iPad (2026-12-24); a browser control, not part of the real desktop |
| Panels grow by the iPad's safe-area insets (viewport-fit=cover) | none | OURS | Owner reported gaps at the top and bottom in iPad full screen (2026-12-24); the panel color reaches the screen edge and the menus clear the clock |
| Window layout saved in the browser | none | OURS | |
| The workstation's windows on the site's home desktop (`/`), beside non-TMU windows | none | OURS | Owner asked to integrate the workstation into the GNOME home desktop (2026-12-21); the real position is one GNOME desktop, so the TFM tools join it instead of a second desktop in a tab. `/tfm/ws` alone is unchanged |
