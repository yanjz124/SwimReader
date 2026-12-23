# EDST lists (`/eram/edst`)

The ERAM D-side (RA position) Aircraft List and Departure List, laid out after FAA TI 6110.101
(ERAM RA-Position User Manual, Jan 2017): toolbar, movable views with the cyan focus title bar,
the ACL and DL menu bars, bookkeeping/alert/hotbox columns, PO column, normal/special/manual
posting areas, gray removal entries and Clean Up, Plans Display flight plan readouts.
`GET /api/edst/acl?fac=&sec=&ahead=&add=` and `/api/edst/dep?fac=&apts=&add=`,
`Routes/EdstRoutes.cs` (joins the feeds), `Services/EdstLists.cs` (the rules, pure, pinned by
`EdstListsTests`), `TfmsEdst.cs` (TFMS sector entries), page `wwwroot/edst/`. Per-sector UI
state (checkmarks, free text, scratchpad HDG/SPD, kept entries, view positions) lives in
`localStorage['edst.v1.{FAC}.{SEC}']`; nothing is written back to the server.

**What posts to the ACL is our rule, not ERAM's.** Real ERAM posts from its own trajectory
model, which SWIM does not publish. Here a flight posts when SFDPS says the sector controls it,
a handoff to it is pending (not retracted), a point out names it, or TFMS predicts entry within
the posting horizon (default 20 min); plus anything added by hand. With live AIXM data the
position's combined sectors count as ours. The TFMS entry time is also the BOUNDARY TIME sort.
Alert boxes carry our own conflict probe (below), not ERAM's.

**The DL** is proposed SFDPS flights (no actual departure, no position in the last 10 min)
from airports NASR puts in that center, posted 30 min before TFMS's estimated departure and
kept 120 min past it. The real removal interval is site adaptation and unknown here.

**Conflict probe, APR and GPD (2026-12-20).** ERAM's probe is not on SWIM, so the red and
yellow alert boxes come from `ConflictProbe` (pure, pinned by `ConflictProbeTests`): every
positioned IFR SFDPS track (one per callsign, radar under 60 s, Mode C and track velocity) is
projected straight along its velocity for 20 minutes in 10 s steps, its altitude moving to the
cleared altitude (interim, else assigned) at 2,000 fpm. Red under 5 NM, yellow 5-12 NM (TI
6110.101 3.1.3.2), inside 1,000 ft, or 2,000 ft above FL410 or for a non-RVSM aircraft at FL290
and up; nothing below 3,000 ft, no VFR. A flight that cannot be probed shows the brown X with the
reason. Straight lines are fair for a few minutes and wrong past a turn, and only cleared
altitudes are flown, so muted alerts never occur. Acknowledgement (right-click an alert box) is
local. **APR**: the blue departure fix and the Route Menu's "Apply ATC Preferred Route"
(Eligible / All) use `PrdCheck` over the National Preferred Routes in place of facility APRs;
picking one draws it on the GPD as a trial plan and amends nothing. **GPD** (ch. 5): a canvas
view with the center boundary (bold), the position's sectors from the FAVs, ERAM-style data
blocks (line 0 alert counts, `290T242` interim, `350C` conforming, destination and speed),
Show / Show All (route from `/api/route/{gufi}` and each conflict's start points), Clean Up,
Recenter, Range, Suppress, and the 20 minute Future Time Bar, which projects with the probe's
own model. Not run against live traffic when written.

Choices not verified against a live ERAM: the interim altitude written `110T240`; `J/` for a
super; the Facilities field built from the centers flights are coming from rather than
adapted neighbors; RVSM read as `W` in SFDPS's communication+navigation codes and ADS-B as
B1/B2/U1/U2/V1/V2 in its surveillance code (both null, never flagged, when the plan has none).
**Not run against live data when written** (no .NET in the container that wrote it): check the
ACL for a busy ZDC sector after deploy and compare its count with the sector's traffic.

**Plan Options, trial plans, hold data (TI 6110.101 ch. 3, 6).** Plan Options (ACL and DEP sets)
opens the Altitude, Speed, Route, Previous Route, Stop Probe and Hold Data menus in a movable `pm`
view; Tools > Options holds IAFDOF Manual and Non-RVSM Indicator. Everything that would amend ERAM
is grayed (Amend, INT, Procedure, Apply Previous Route, Send AM...): nothing is written back.
A trial (`ACID.T<n>`, listed under Trial Plans in the Plans Display) runs
`GET /api/edst/trial?gufi=&alt=&spd=&fix=&ias=` (`Services/EdstTrial.cs`, `EdstTrialTests`): the
conflict probe re-run with that flight's altitude, speed (wind kept, IAS to TAS by +2% per
1,000 ft) or a direct-to applied, plus the current plan's counts. Direct-to-Fix lists the route
fixes still ahead (`GET /api/edst/fixes?gufi=`, NASR-resolved, with ETAs). Stop Probe, hold data,
Delete, IAFDOF are local to the browser. Rows also carry `prevRoute` (SFDPS first route),
coordination fix/time, ICAO fields for the readout, `tfm` and `holding` (ArrivalWatch).

**Which reroute a flight is in: SFDPS `TMI_IDS`.** Measured live 2026-12-22 across ZDC/ZNY/ZOB
(1,242 ACL rows): reroute ids look like `RRDCC02401-`, which is `RR` + the advisory's own
`TMI ID: RRDCC024` + two more digits (not decoded). So `tfm` is now `{ tmi, name, route, req }`
for the advisory SFDPS names, with `route`/`req` the advisory's row for the city pair
(`FaaRouteParsers.RouteFor`; an origin and a destination segment are joined at their shared fix).
Before this, `tfm` was any advisory whose traffic included the city pair, which marked flights the
reroute was never sent to. The cyan T, Quick View and TFM Reroute Menu (101 3.2.10-3.2.11) are
built on it; the merge into the route is `edst/reroute.js`.
Not built: the coordination column, Trial Restrictions/Departure, SIG and WIND views.

**Toolbar and the WX / ALTIM SET views (TI 6110.101 2.1, ch. 11-12).** The toolbar is the
manual's two rows in its order: arrow, MORE, ACL, DEP, GPD, PLANS (gray text when empty), WX
REPORT, SIG, NOT, GI, UA, KEEP ALL, then STATUS, OUTAGE, the clock, NON-ADSB and MSG WAIT; MORE
adds WIND, ALTIM SET, MCA, RA and FEL. NOT, GI, UA, STATUS, OUTAGE and FEL are
grayed: no feed carries their data. MCA and RA open the D-position's own Message Composition and
Response Areas (see below). The position id and SIGN OFF are
ours (dashed border) at the end of the MORE row. WX REPORT and ALTIM SET are fed from
`/api/metars` every 2 min: WX shows the station, the time underlined and the METAR body wrapped
at 25 characters (ERAM's own report format is not on any feed), ALTIM SET the station, time and
the last three altimeter digits (Q groups converted), `-M-` when there is no report. Stations are
typed into the view menu or entered as WR / QD in the MCA; WX adds to the top and compacts on
delete, ALTIM SET fills the first blank slot (lines, then columns) and leaves a hole. LINES, COL,
FONT, BRIGHT per the manual's ranges; left click decreases, middle (or Shift) increases.

**SIGMETS view and Wind Grid Display (TI 6110.101 ch. 10 and 7).** Neither is on SWIM, so
`Routes/WxRoutes.cs` fetches them from public APIs (the Pi can reach them, the cloud container
cannot): `/api/wx/sigmets` from the Aviation Weather Center (airsigmet + cwa JSON, cached 2 min) and
`/api/wx/winds` from **Open-Meteo's copy of NOAA's GFS** (CC BY 4.0, free for non-commercial use up to
10,000 weighted calls a day). **The FD winds aloft text it first used was retired in November 2026**
with the NAM model, and the AWC endpoint now only says so. Until 2026-12-22 one request covered 153 points, 3 by 3.5
degrees, 11 pressure levels and 28 hours (about 1 MB), cached 3 h: roughly 500 weighted calls, 4,000
a day at most. The answer takes 6 to 15 s, so `WxRoutes` has its own HttpClient: the shared one's 10 s
limit failed the first load on the Pi. **2026-12-22 (owner: "the arrows are just very sparse"): 2-degree grid, 420 points, fetched in
pieces.** The whole grid in one request would weigh about 1,400 calls and be refused by the 600 a
minute limit, so `StartWindLoop` asks for 60 points (about 200 weighted calls) every 30 s, fills the
grid in about 3.5 min and refreshes it every 6 h (about 5,500 a day). It starts with the first
request and sleeps after 12 h with nobody asking. Until the grid is full the answer carries
`partial: true` and the page asks again each minute. `Services/WxAloft.cs` holds the parsers, pinned by `WxAloftTests`; AWC field names are read
defensively (several spellings, epoch or ISO times, GeoJSON or plain lists) because they were not
checked against a live response from here. SIG lists SIGMETs whose outline touches the center's
boundary and CWAs from its own CWSU; PRINT only acknowledges (no printer). The Wind Grid Display
interpolates between those levels at their standard pressure altitudes; levels within 1,500 ft of the
ground are dropped, since the model fills in values under the terrain. The view carries the `gpd`
class for its canvas, so a `.gpd` rule also hits it: the GPD's stacked menu rows did, until 2026-12-22.
The Altitude Menu's buttons share `.ab` with the ACL's 15 px alert boxes and must set their own width.

**One crosshair for both positions (`shared/eram-cursor.js`, `window.EramCursor`).** The last rule in
edst.css puts the scope's cursor on everything with `!important`, so a `cursor:` on a D-side element
has no effect; a mode that needs another pointer (Wind Grid Recenter's X) sets it inline with
`setProperty('cursor', ..., 'important')`. Size and brightness come from the scope's saved
`eram-settings` and follow it live through the `storage` event.

**One station in two windows (`shared/eram-link.js`, `window.EramLink`).** The scope (R-side) and
the EDST (D-side) open in two windows of one browser talk over a BroadcastChannel
(`eram-station`): each announces its position (`position {fac, sec}`; the scope sends its lowest
selected sector, and saveSettingsToLocalStorage is the hook, so every way of changing sectors
announces), and the other follows; an EDST at the sign-on form sends `hello` and signs on to the
scope's answer. The on-frequency state crosses both ways (`vci`, plus `vcistate` on hello), because
TI 6110.101 3.1.3.1 says the ACL shows the icon the radar controller sets on the FDB. Nothing else
crosses: per both manuals selections, QU / Show routes, highlights, the scratchpad and free text
belong to one position. Following each other's sector is ours (real positions sign on one by one).
"Open D-side (EDST)" in the scope's YOUR POSITION and R-SIDE / FULL SCREEN in the EDST MORE row
open the partner window. Off in replay. Shared with the scope as well: `shared/metar.js`
(`SwimMetar`: METAR time, body, altimeter), `shared/eram-fmt.js` (`EramFmt.altLine`: FDB line 2,
used by the GPD) and `shared/eram-style.css` (ERAM font face and colors). The EDST keeps DejaVu.

## D-side MCA and RA (2026-12-21)

TI 6110.101 1.2.6 gives the D-position its own MCA and RA, separate from the R-side's (one channel
per position, commands routed between them). The MCA model lives in `shared/eram-mca.js`
(`EramMca.create`): editing, overstrike/insert, BUSY lock, RECALL and the accept/reject layout,
used by both the ERAM scope and EDST, each with its own instance. EDST's command processor is
`dsideCommand()` in `edst/edst.js`: the ch. 16 UU shortcuts, QF/FR readouts to the RA (Fig 6-5
layout, FLID Duplication list when a FLID matches more than one plan), WR/QD station toggles.
Anything that would amend ERAM is rejected `FUNCTION UNAVAILABLE`. Keystrokes go to the MCA unless
an input, textarea or focusable element has the keyboard; a list row picked while typing adds its
CID. The ledger rows are in `docs/fidelity/edst.md`.

### Route designators are never placed as airports (2026-12-21)
`/api/edst/fixes` showed "AR22" (an Atlantic Route) as a fix in Arkansas: NASR has no Atlantic
Routes, so the resolver fell through to `LookupPoint`, which matched a private airfield whose LID is
also AR22. `NasrService.IsRouteDesignator` (one or two letters and a number, not a NAVAID or fix)
now keeps such tokens out of both resolvers: an airway NASR knows is expanded, anything else is
reported unresolved. Test: `RouteDesignatorTests`.

### Manual figures (2026-12-21)
The figures of TI 6110.101 are images in the PDF, not text, so the Markdown extract has none. The
PDF is in the private reference library (`sources/TI_6110_101.pdf`); render a page with
`pdftoppm -r 150 -f N -l N` (PDF page N is anchor `#pN`). Figs 5-2/5-3 settled the GPD menu bar
layout, and Fig 5-4 the map symbols.
