# The home page (`/`) lists entry points, not every page

## Since 2026-12-21: `/` is a GNOME-style desktop (`wwwroot/desktop/`)

The user moved the site off the old dark card theme to the look of the TMU workstation's GNOME
desktop (`/tfm/ws`). What `/` is now, and the rules the user set:

- **No login screen on arrival** (user, 12-21): a visitor lands on the desktop as guest; the
  login screen opens from System > Log In... or the "guest" label on the panel. It is the real operator sign-in (the "backdoor", `LaddService`): Other...
  posts `{user, pass}` to `POST /api/session`, the same check as `/login`, which sets the same
  `laddKey`/`sv` cookies. Guest enters the public desktop. Build line and the AI/not-for-operational
  footnote sit under it and in System > About. No FAA, Oracle or Red Hat logos. No feed/status
  indicator on the panel (user: useless; Server Status is under System > Administration, operator only).
- **Desktop icons** (`ON_DESKTOP`, `ON_DESKTOP_RIGHT`, `FOLDERS` in `desktop.js`): the products and
  main pages down the left edge. On the right (user, 12-21: misc tools and research as icons too,
  "the more random ones" in a folder) the research pages, Route
  Finder, and the **Other Tools** folder: a file-manager window (`openFolder`, one per folder) of
  launchers for Scratchpads, Incident Archive, Sectors, Heatmap, TDLS Clearances, ITWS and the API
  Reference. `'|'` in an icon list starts a new column. The TDLS clearance delivery simulator has its
  own icon after FDIO (user 12-22); icon labels drop a menu item's trailing `...`. Every app on the desktop and in
  Other Tools has its own drawing (`svg:` in `desktop.js`, `desktop/icons/*.svg`, user 12-22), made to
  look like the app. The TMU Workstation folder's tools do too (user 12-23): `tmu-{key}.svg`, picked up from
  the tool's key by `TMU()`, so a new tool there needs a file. Programs are a screen, reports a sheet of paper.
- The desktop's top panel carries the title in the middle, "SwimReader" with the subtitle "System Wide Information
  Management", and "NOT FOR OPERATIONAL USE" in red caps beside the clock (user, 12-22; it was centered before).
  Narrow windows drop the subtitle, then the title, never the warning. The login screen keeps the warning centered.
- Each virtual Firefox window has an **Open in New Tab** button after the location bar (user, 12-21): the page moves to a real tab and the window closes.
- **Products open in a new browser tab** (`window.open(path, name)`, no features string), one tab
  per product: ERAM `eram-rside`, EDST `eram-dside` (the eram-link pair), `stars-{fac}`,
  `asdex-{apt}`, `fdio`, `tdls-{apt}`, `dsp-{apt}`. Everything else opens as a virtual Firefox
  window on the desktop.
- **The TMU workstation runs on this desktop** (user 12-21: "integrate TMU workstation better into
  our now GNOME GUI"; until then it was a second desktop in a `tfmws` tab). `desktop/index.html`
  loads `tfmws/ws.js` after `desktop.js`; seeing `SwimDesktop.hostsWs` it adds the workstation's
  windows to the same `#desk` and window list and leaves the panels, clock and login to the
  desktop. Both window managers draw from one stacking counter (`SwimDesktop.z`) and drop each
  other's focus (`SwimDesktop.blur` / `TfmWs.blur`); ws.js's `TfmWs` bridge passes calls about a
  desktop window to the desktop's own bridge. The TMU Workstation icon is a folder of every workstation tool (user 12-22), built from the Applications > Traffic Management list so a tool added there shows up in it too: the Thin Client Webtop, the X tools and the TFM web reports; the TFM
  tools in Applications > Traffic Management open as windows here with their replica looks.
  System > TMU Workstation carries the workstation's Preferences, Shared Setups and Log Out
  (closes its windows). The saved session (`tfmws.v1`, shared with `/tfm/ws`) comes back
  minimized in the window list, so a maximized TSD from an earlier visit does not cover the
  desktop. From a workstation window a product link opens its tab and a plain page opens in the
  desktop's Firefox. `/tfm/ws` alone is unchanged and is still in the menu as "TMU Workstation in
  Its Own Tab". Facility pickers (`/eram`, `/stars`, `/asdex`, `/tdls`) open as plain X windows in
  the GTK look; their launch links go through `shared/launch.js` so the product still gets a tab.
- **Mobile keeps the old style.** `desktop/phone.js` sends a mobile browser or a narrow/short
  viewport (≤760 px wide or ≤480 px high) to `/cards`, the old card page, unchanged
  (`?desktop` overrides). `shared/gtk.js` adds `html.gtk` only off mobile, and `shared/gtk.css`
  restyles only under that class, so the old theme CSS stays and must not be deleted.
- **The desktop works by touch** (user, 12-22). A phone with "Desktop site" on, or an iPad, reports a
  desktop browser and gets this page, and its icons used to open only on `dblclick`, which touch
  browsers don't reliably send. One tap opens an icon; a mouse still double-clicks. Window drags also
  end on `pointercancel`, or the drag shield stays up and blocks every tap. New controls here must not
  depend on hover or double-click alone.
- **Scrollbars follow the theme** (user, 12-23): `shared/common.css` paints them dark for the old style, and
  `shared/gtk-theme.css` recolors them on every themed page, on `html` too, which carries the page's own
  scrollbar. The always-light pages (FSM, RT-FSA, Preferred Route Check, advisories, POET, Diversion
  Recovery) set light ones in their own CSS.
- **The ERAM and STARS selectors fit a phone** (user, 12-23): both had no viewport tag, so a phone drew them
  at desktop width with tiny text. At 760 px and under the center list is a slim column and the buttons
  are finger-sized; a narrow desktop window gets the same. The ERAM button bar is a row, not an overlay.
- The tab icon of `/` and `/cards` is a radar scope, `icons/favicon.svg` (user, 12-23), in the colors of the
  installed app's icon but with heavier lines, to read at 16 px.
- **Dark theme** (user, 12-21): System > Dark Theme, kept per browser in localStorage
  `swim.gtkDark`. `shared/gtk.js` sets `html.gtk-dark`; the palette lives in
  `shared/gtk-theme.css` (light and dark variables). Every GTK rule (`shared/gtk.css`, each
  `<page>.gtk.css`) uses those variables, never a literal color, so a rebuilt page gets both
  themes. The desktop's own dark rules are at the end of `desktop/desktop.css`; the TMU
  workstation (`tfmws/ws.css`) keeps its real light look.
- Rebuilt data pages carry `<html data-gtk-page>` and load `gtk.js`, `gtk-theme.css`,
  `gtk.css` and their own `<page>.gtk.css` (Track loads only the theme and its own file).
  Setup (`/setup`, local edition) loads `setup/setup.gtk.css`. The API reference (Swagger UI)
  gets `gtk.js` and `shared/swagger.gtk.css` injected in `Services/ApiDocs.cs`: Swagger's own
  light page under the light theme, the old inverted dark page (`swagger-dark.css`) under the
  dark theme and on phones. `offline.html` is left alone: it is the installed app's (phone)
  fallback and is the only file the service worker caches, so it could not load the GTK files.
  Our TFM web pages (`/tfm/review` on the TBFM boards' `tbfm.gtk.css`; `/tfm` flight list, `/tfm/aptc`, `/tfm/flow`, `/tfm/route`) share
  `tfm/tfm.gtk.css`. Not converted, as replicas: demand, advisories, RT-FSA compliance, POET, PRD
  (built on the demand look) and Diversion Recovery (the DRT web page's white table).
  NAS Map and Heatmap load `shared/ws-embed.js`, so in a desktop window their HOME button hides
  and links go to the desktop like on every frame.js page.
  Research pages (Airline Research list and carrier, Airport Research list and airport, Aircraft
  DB) are built on `flight-table.css`, so they load `flight-table/flight-table.gtk.css` and one
  shared `shared/research.gtk.css` for their inline styles. Their maps stay dark.
  Done: Track, EDCT, Incident Archive, Route Finder, Scratchpads, Sectors, Flight Table. Maps (`/nas`, `/heatmap`) keep their dark map and take GTK panes from their own `*.gtk.css` without `data-gtk-page`.
  Boards (step 4): TAIS directory and facility, TDLS airport, TFDM directory, TBFM directory,
  arrival board and metering report (one shared `tbfm/tbfm.gtk.css`), the dSTARS feed directory,
  ITWS and Airport Ops. Airport Ops follows System > Dark Theme instead of its own DAY/NIGHT
  button (`ops.js` sets `data-theme` day or night and hides the button); its rose and trend keep
  the board's own palette. The TFDM airport board (`/tfdm/{apt}`) is not converted: it wears the
  real Surface Manager palette, so it counts as a replica. `shared/gtk.css` styles the airport tab
  strip (`shared/aptnav.js`) as a GTK notebook for every page that has one.
- **Server Monitor** (`/sysmon`, user 12-21: a real task manager instead of the old card link):
  System > Administration on the desktop (operator only), an X window with Processes, Resources
  (CPU and memory sampled every 3 s since the window opened; feed throughput from `/api/feed`'s
  10-minute history), Feeds and File Systems tabs. It reads the same operator-only endpoints as the
  SYSTEM cards on `/cards`, which stay for phones.
- **First-visit disclaimer** (`shared/disclaimer.js`): version 2 of the text (12-21) names the five
  feeds, says the displays are simulations, and carries the AI-assisted note. Its cookie value is the
  version, so raising `VERSION` shows it once more to every browser. On a desktop browser it is a
  GTK dialog in the light or dark palette.
- `/preview/webtop` (the prototype) redirects to `/`. Pages are being moved to the GTK look group
  by group (Flights, maps, airport boards, research, TFM web pages, setup/API docs). Replicas keep
  their real-world looks.

## The card page (`/cards`)

Cleaned up 2026-12-20 at the user's request ("so much stuff and duplicate things"). Groups:
SCOPES (ERAM, EDST, STARS, ASDE-X, TMU WORKSTATION), FLIGHTS, AIRPORTS & WEATHER, RESEARCH, and the
operator-only SYSTEM group. **The TMU workstation is the one card for every TFM tool**: TSD,
FSM/demand, NAS Monitor, TBFM, TFDM, RMT, advisories, RT-FSA, metering report, PRD, POET
and diversion recovery all open from its menus, so they have no home card (the user's call). Pages
whose data a realistic tool already shows (`/tfm`, `/tfm/flow`, `/tfm/aptc`, `/edct`)
are hidden too. FDIO and IDS have their own cards under AIRPORTS & WEATHER, and EDST (an ERAM position tool, not TFM) is in SCOPES after ASDE-X and before the TMU workstation (user, 2026-12-21). `/sectors` was hidden as a duplicate of the NAS Monitor and is back under FLIGHTS: the user says it is not one (2026-12-21). The DSP card was dropped as repetitive; DSP opens from the workstation. A new non-TFM replica gets a card in the fitting group. Every route still answers; the list is a comment in `home/index.html`. A new TFM
tool goes in the workstation's `apps` and Applications menu (`tfmws/ws.js`), not on the home page.

**Each card shows when its page last changed.** `data-src` names the page's files relative to
wwwroot, a directory (`eram`) or a file stem (`tfm/advisories` = `tfm/advisories.*`);
`GET /api/pages/updated?keys=` answers from one `git log --name-only` over wwwroot, cached 10 min
(`PageUpdates`), falling back to file mtimes without git. Commit time, not mtime, because a fresh
clone gives every file the same mtime. Replica pages carry no stamp of their own: it would break
the immersion the user asked for. `PageUpdatesTests` checks every card's `data-src` exists.

The home page is now served through `AssetVersion.Stamp`, like `/stars` and `/airport`.

**Loading windows (12-21).** Windows on the desktop are painted in the GTK window color with a
"Loading..." note until their page fires `load` (`.xbody.loading` in `desktop.css`). They used to
inherit `tfmws/ws.css`'s black scope background, so a slow picker or Server Monitor looked like a
black screen. The STARS picker now starts its four per-ARTCC requests together and shows the
ARTCC list without waiting for `/api/replay/range`.

**System > Full Screen** (user 12-24, for an iPad) toggles the browser's full screen on the whole
desktop, with the webkit-prefixed API as a fallback for older iPadOS Safari. iPhone Safari has no
element full screen, so the item is grayed there (phones get the card page anyway). Products that
open in a new tab leave full screen, since a new tab is a new page.

On an iPad in full screen, Safari draws its clock and close button over the top of the page, and
without `viewport-fit=cover` it left bands of desktop color above and below the panels (user 12-24).
The home page now sets `viewport-fit=cover`, and `tfmws/ws.css` grows both panels by
`env(safe-area-inset-top/bottom)`. Their color now reaches the screen edges, and the menus sit
below the clock. The insets are 0 everywhere else, so nothing changes on a computer. ASDE-X got the
same treatment on its top DCB and status bar.

The safe-area inset reads 0 in element full screen, so the iPad status bar then covered the panel
(user 12-24). `shared/fs-inset.js` sets `--fs-top: 32px` on `<html>` while an iPad (touch plus a
Safari "Macintosh" or iPad user agent) is in full screen. The top panel and ASDE-X's top DCB grow
by the larger of that and the inset. A page can't hide the status bar itself.
