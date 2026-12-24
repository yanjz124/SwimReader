# TSD (`/tfm/tsd`, `/tfm/tsd/{apt}`) and NAS Monitor (`/tfm/sectors`)

Code: `tools/SwimServer/wwwroot/tsd/` (`tsd.js`, `monitor.js`, `tsd.css`).

Sources (private library, never committed; see `docs/real-world-references.md`):

- **RM**: TSD-C Reference Manual, TSD Version 9.6, Quick Guide Release 11 (CSC/TFMM-14/1900).
  Ch. 4 menu structures (PDF pp. 63-73), ch. 5 functions, ch. 7 quick keys (pp. 449-458).
- **TCQS**: Thin Client Quick Start Guide (how a TSD runs inside Secure Global Desktop).
- **SCR**: a real TSD screenshot in the owner's folder (colors, menubar order). Not in the repo.
- **vTSD**: github.com/Virtual-Traffic-Situation-Display/vtsd, CC BY-NC-SA 4.0. Read for
  behavior only, never code. Used only where the RM is silent.

Audit: menus and quick keys checked line by line against RM ch. 4 and ch. 7 on 2026-12-20.
Dialog contents are not yet checked line by line (rows marked OPEN).

## Scope and visuals

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Black scope, Lambert conformal conic, parallels 33/45 | RM ch. 4 Projection (default view) | REAL | |
| Menubar order Display, Maps, Flights, Alerts, Weather, RAPT, Reroute, FEA/FCA, CTOP, Tools, Help | SCR; RM ch. 4 | REAL | |
| Menubar color light goldenrod yellow `#FAFAD2` | SCR | REAL | |
| State lines chartreuse, ARTCC `#D60000`, airports blue, FCA steel blue with dot stipple, reroute color cycle | SCR (X11 named colors) | REAL | |
| Boxed RVSM indicator after Tools on the menubar | SCR; RM 5-19 "RVSM Status Icon" | APPROX | It is the RVSM Status icon, which opens the RVSM options. Drawn in its all-off state; the RM does not give its colors per option |
| Beige dialog windows with OK / Apply / Cancel | RM ch. 5 dialog figures | REAL | Exact widget look approximated in CSS |
| Nothing drawn until asked (data blocks, routes, leads, history off) | RM ch. 5 Customize Flight Display defaults | REAL | |
| Flight icon (airplane outline) | RM ch. 5 flight icons | APPROX | Our own outline drawn to the RM's shape; vTSD assets not used (license) |
| Surface traffic (under 40 kt) hidden, 10 s hold | none | OURS | The TSD is an en route picture; landed arrivals otherwise pile up on the field. Hold prevents blinking (see CLAUDE.md) |
| Flight positions from fused SFDPS + STARS + ASDE-X | RM: TSD positions come from TFMS (ETMS) | APPROX | TFMS track data is not separable on our feed; the fused index is fresher |
| Data block content and layout | RM glossary "data block", "minutes to arrival" | APPROX | Fields per the glossary: call sign; type and altitude; minutes to arrival and ground speed; destination (or origin and destination). Arrangement is ours (the RM shows it only in figures). Minutes to arrival is great-circle distance to the destination at current ground speed, because TFMS's ETA is not on the traffic stream |
| Status bar (feed state, flights displayed, clock) | none in RM | OURS | The only place a lost or stale feed shows; the real TSD's time display is the Times box (Display > Show Times), which is built too |

## Display menu (RM p. 63)

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| Minimize | RM | REAL | Works inside the workstation; grayed in a bare browser tab (a page cannot minimize its tab) |
| Show/Hide Times | RM 5-4/5-5 | APPROX | Draggable Times box: Current, then Flights, Alerts and the weather layer when each is shown, red and flashing once out of date. Expiry limits are ours (flights 1 min, alerts 10 min, weather 15 min); the RM does not give them |
| Adapt > Recall / Save / Delete | RM | GRAYED | Adaptation files are host side; our settings save automatically in the browser |
| Adapt > Initialize | RM | REAL | Resets colors and fonts |
| Adapt > Change Colors and Fonts | RM | REAL | |
| Filters (Save / Save As / Load) | vTSD Display menu | OURS | Not in the RM (the real TSD saves through each dialog's File menu). vTSD has it on its Display menu; owner chose to keep it 2026-12-20. Saves Select Flights, flight display, altitude filter, overlays and the view in the browser |
| Redraw (D) | RM | REAL | |
| Legend | RM | REAL | |
| RVSM | RM 5-18/5-19 Select RVSM Display Options | GRAYED | Dialog built with the RM's three options (Non-Conformant indicators, RVSM Counts, RVSM Sector Alerts), all grayed: they need per-flight RVSM equipment and conformance, which the traffic stream does not carry |
| Quit | RM | REAL | Closes the workstation window; in a bare tab returns to `/` |
| Profiles (Save / Save As / Load) | vTSD Display menu | OURS | Not in the RM. vTSD has it beside Filters; restored 2026-12-20 at the owner's choice. A profile is every TSD setting, kept in the browser |

## Maps menu (RM p. 64-65)

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| Move/Zoom | RM | REAL | |
| Views (CONUS, Northeast, ...) | vatflow presets | OURS | Not in the RM. OPEN decision: remove, or keep as a stand-in for Display > Adapt > Recall of saved views |
| Show Map Item (#) | RM | APPROX | No File Recall/Save/Delete inside the dialog |
| Range Rings (Select Range Ring dialog) | RM 5-29..5-33 | REAL | Rows of Show, Label, Color, Location, Number (1-200, default 5), Distance (1-3000 NM, default 20); row selection with Shift and Ctrl; File (Save, Recall, Delete) and Functions (Add, Copy, Delete, Delete All, Undo Delete, Defaults) menus; OK / Apply / Cancel; Error dialog for an unknown location. Saved sets live in the browser |
| Range ring locations | RM 5-30 | APPROX | Airport, fix, navaid, lat/lon (3545/14059, north and west) and fix-radial-distance (DCA360010). The radial is taken as true: no magnetic variation is held for fixes |
| Map Overlays dialog | RM ch. 5 Map Overlays and its figure | REAL | Laid out as the figure: Airports, NAVAIDs, Fixes, Airways, Misc on the left; ARTCCs, Sectors, TRACONs, Sector Overlays Drawn, SUAs on the right; a state button (check = Show, arrow = Show on Browse, empty = Deselected) and a Label box per row; OK / Apply / Cancel. Help not built |
| Show on Browse | RM ch. 5 | APPROX | Offered for airports, NAVAIDs, fixes and SUAs: points within 40 px of the pointer, or the SUAs under it with their name. Airway and sector browse are two-state here (no browse); the 40 px reach is ours |
| Airports: All | RM ch. 5 | APPROX | NASR public airports. At wide ranges they thin by airspace class (B always, C, D, then the rest as you zoom in) so CONUS stays readable; the thresholds are ours. The old B/C/D class picker was removed for the real row |
| Airports: Pacing | RM ch. 5, quick key P | GRAYED | No pacing airport list on our feeds; key unbound |
| NAVAIDs: High / Low / Terminal / Other | RM ch. 5, quick keys F4-F7 | APPROX | Class from NASR NAV_BASE ALT_CODE (H and VH = High, L and VL = Low, T = Terminal, the rest such as NDBs = Other; fan markers, VOTs and marine beacons left out). The RM does not define the classes; this is the NASR service volume. Drawn past a zoom threshold (ours) |
| Fixes: Departure / Arrival / Enroute | RM ch. 5, quick keys F3 / F2 / F8 | APPROX | Class from NASR FIX_BASE CHARTS: SID and DP charts = Departure, STAR = Arrival, ENROUTE LOW/HIGH = Enroute (a fix can be several). Triangles in the Fixes color, only when zoomed in (ours) |
| Lat/Long Grid | RM ch. 5, quick key [L | APPROX | Spacing of 1, 2, 5, 10, 15 or 30 degrees picked from the zoom, labels on the center lines, color added to Adapt; the RM gives none of these (ours) |
| Sectors: Low / High / Superhigh | RM ch. 5, quick keys L / H / S | APPROX | vNAS FAVs per stratum (LOW < FL240, HIGH 240-340, SUPERHIGH 350+); several strata can show at once. The ARTCC picker is ours (the real TSD draws its adapted set); with none picked, the ARTCCs in view |
| Sectors: Oceanic | RM ch. 5, quick key O | APPROX | US oceanic control areas (ZAK, ZAP, ZWY, ZMA, ZHN, TJZS) from FAA ADDS Boundary_Airspace, saved as `tsd/oceanic.geojson` (fetched 2026-12-21). These are CTA/FIR outlines, not the TFMS oceanic sectors, which we do not have |
| TRACONs | RM ch. 5, quick key ^ | GRAYED | No TRACON boundary set loaded; key unbound |
| Sector Overlays Drawn: Current / Baseline | RM ch. 5 | GRAYED | Current only; there is no baseline sectorization source |
| SUAs: Alert, MOA, Prohibited, Restricted, Warning | RM ch. 5, quick keys [A [M [P [R [W, [+ all, [' none | APPROX | FAA ADDS Special Use Airspace layer, US only, simplified, through `/api/airspace/sua` (cached a day). Outlines in an SUA color added to Adapt (ours); labels are the area names |
| SUAs: NSA | RM ch. 5 | GRAYED | ADDS has no National Security Areas in that layer |
| Boundaries label | RM ch. 5 | GRAYED | No state or country label set |
| Runway Layout prompt (Airport field) | RM 5-38 and its figure | REAL | Takes an FAA LID or ICAO id; an unknown id gets a message in the prompt. Help button not built |
| Runway Layout Display | RM 5-39 and its BOS figure | APPROX | Runways from NASR (`/api/nasr/runways/{id}`) on green, labeled at each end as painted, with the header line (id, name, site type, city, state, reference point in degrees and minutes). Fixed scale of 50 ft per pixel, shrunk to fit a larger field: the RM gives no scale, and this matches its BOS figure. Stroke width from runway width is ours |
| Runway Legend and surface colors | RM 5-39 Runway Legend figure | APPROX | The twelve materials in the figure's order; colors read from the figure as their nearest X11 names. NASR surface codes are mapped by their first part (ASPH, CONC, TURF, GRVL, WATER, MATS, PSP, TRTD...); others (roof, wood, steel) are Unknown |
| DME, Projection | RM | GRAYED | Not built |

## Flights menu (RM p. 66; RM ch. 7 Flights tables)

TCQS: TSD-C (thin client) users do not get a Flights menu; the full TSD does. We show it.

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| Show Flights (F) | RM | REAL | |
| Select Flights | RM ch. 5 | REAL | Rows of arrival/departure, color, data block, route, Filter |
| Show Flight Count | RM ch. 5 | APPROX | Typed filters from vatflow; Actv/Visib counts; centers and MIL refused (no airport-to-center table, no military flag) |
| Find Flight (@) | RM | REAL | |
| View Departures | RM | GRAYED | Not built |
| Customize > Flight Display | RM ch. 5 | REAL | Data blocks, Org/Dest, route text, draw route, lead lines, history |
| Customize > Altitude Filter | RM | REAL | |
| Customize > Color by TMI Delay | none | REMOVED | Not in the RM or vTSD; removed 2026-12-20 at the owner's choice |
| Restore Hidden Flights | none | OURS | The RM gives Delete Flight Icon (`\`, right-click Delete Aircraft Icon) and no way back short of Initialize; kept so a deleted icon can return without resetting the display |
| Flight icon right-click menu | RM 3-8 | REAL | Toggle Data Block, Toggle Org/Dest, Toggle Route, Toggle Draw Route, History, Last TZ, Delete Aircraft Icon, Lead Lines, in the RM's order. Last TZ is grayed (the fused feed has no separate TZ track message; the icon is already at the last report). Change Color under a separator is ours: one flight colored without a Select Flights row |

## Alerts menu (RM p. 67-68)

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| Show Alerts (%) | RM | REAL | |
| Select Alerts, Examine Alerts | RM ch. 5 | APPROX | MAPs are local adaptation and not on SWIM: user-set MAP On/Off, default 18 |
| Sector alert rule (red airborne peak > MAP On, yellow total peak > MAP On, MAP Off hysteresis) | RM "Alerts" and Monitor Alert | REAL | Counts are TFMS predicted crossings |
| Airport alerts (arrivals and departures separately) | RM "Show Alerts" | APPROX | MAP from the user, else AAR/ADR per 15 min |
| Airport Status window and map overlay | fly.faa.gov (via vatflow) | OURS | Not a TSD function. Kept because it summarizes TBFM holding and ground stops; OPEN decision |
| Alarms | RM (crossed out in the RM's own diagram) | GRAYED | |
| Show / Select Scheduled SUA: orange outline and fill, data block, table with filters and Show boxes | RM ch. 5, pp. 5-57 to 5-72 | APPROX | Areas ERAM reports active on SFDPS, matched by name to the FAA layer's shapes. The feed has sent status but no schedule, so an area is filled while active, the data block has no times and no (D)/(S), and Start, End and Controlling Agency are blank; the 15-minute outline appears only if a start is sent. The Schedule column holds the status as sent. Grayed: Look Ahead, Schedule filter. Not built: File (Save, Recall, Print) and Functions (Customize Columns) menus. An area whose name matches no shape is listed, not drawn |
| Show NAS Monitor > Custom / ARTCC / System Summary | RM | REAL | See NAS Monitor below |
| Show NAS Monitor > Canadian | RM | GRAYED | TFMS sector names do not mark Canadian sectors |
| Preferences | RM | GRAYED | Not built |

## NAS Monitor (`monitor.js`, RM "NAS Monitor", "System Summary")

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Matrix colors, label column, combined rows | RM; vTSD for layout | REAL | |
| Peak at any instant vs MAP | RM "Alerts" | REAL | |
| System Summary tiers | RM | APPROX | Tier table is adjacent centers, ours (FAA adaptation not published) |
| Combine sectors from AIXM position data | none | APPROX | Real NAS Monitor uses the facility's own combination; ours from SWIM AIXM |
| TRACON rows | RM | APPROX | Live STARS counts, not predictions (TFMS has no altitude per crossing) |
| Functions menu (Sector view): Show System Summary, Time in Sector, Bar Chart, Alerts Report, Show/Hide Examined Flights, Turn Green, Close | RM "NAS Monitor Functions Menu" | REAL | Close is disabled on /tfm/sectors, where the monitor is the whole page |
| Time in Sector | RM "NAS Monitor Functions Menu" (Time in Sector) | APPROX | Entry/Active/ACID/Origin/Destination sorts and the 15/1 minute scroll are real; Center and RVSM sorts and the Truncated/Full Route display are grayed (TFMS sector load carries no route or RVSM flag per flight) |
| Bar Chart | RM "NAS Monitor Functions Menu" (Bar Chart) | APPROX | Colors and MAP On/Off lines per RM; active vs proposed is our split of TFMS's airborne peak vs total peak; Show Flights grayed |
| Alerts Report | RM "NAS Monitor Functions Menu" (Alerts Report) | REAL | Airport rows list flights from the demand data |
| Show/Hide Examined Flights | RM "NAS Monitor Functions Menu" | APPROX | One highlight level; no per-row Show Flights checkbox; not available on /tfm/sectors (no TSD map there) |
| Turn Green | RM "NAS Monitor Functions Menu", "Alerted Element Colors" | REAL | Green with a yellow or red stripe; kept in this browser only |
| Customize menu: Show/Hide All Baselines, Relative/Absolute Time Range, Options Panel, Remove Row | RM "NAS Monitor Customize Menu" | REAL | Remove Row only for added airports and TRACONs, as the RM limits it to Select Monitored Elements rows |
| Customize: Select Elements, Move Row Up/Down, Sort By Area/Manual | RM "NAS Monitor Customize Menu" | GRAYED | Elements come from the feed and the option bar; sort is alphanumeric only |
| Right-click row menu (Time in Sector, Show/Hide Baseline, Bar Chart, Alerts Report, Remove Row) | RM "NAS Monitor Right-Click Menu" | REAL | Replaced our earlier right-click flight list and right-click removal |
| System Summary Functions / Customize menus | RM "System Summary" | REAL | Show NAS Monitor Custom and Canadian, and Show Canadian, grayed (no Canadian sector data, no custom monitor) |
| Title bar (center, Relative/Absolute Time Range) | RM "NAS Monitor Functions Menu" | REAL | |
| Functions available to the TSD role | RM Appendix C | REAL | Our replica is the full TSD role, so these are built rather than grayed |

## Weather menu (RM p. 69)

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| Show/Hide Weather (W) | RM | REAL | |
| Select Weather dialog (Legacy) | RM 5-121/5-122 and its figure | APPROX | Laid out as the Legacy dialog: Select (CIWS grayed, not public), NOWRAD, Legend, CCFP section, Other Weather Overlays, OK / Apply / Cancel. Choosing a product turns the weather on |
| NOWRAD (CONUS) | RM 5-123 | APPROX | NOAA MRMS precipitation through Iowa State's mesonet stands in (NOWRAD is not public). The product and opacity rows inside the NOWRAD box are ours. Canadian and San Juan NOWRAD and the six-level NOWRAD legend are GRAYED: no such mosaic or levels here |
| NCWF, Lightning, TOPS, Jet Stream | RM 5-122/5-123 | GRAYED | No feed for any of them |
| CCFP section (forecast, Legend, Data Blocks) | RM 5-124..5-130 | CRC | The CCFP has been replaced by the TFM Convective Forecast (TCF), so the section is the TCF from aviationweather.gov (`/api/wx/tcf`). A newer product, drawn by the manual's CCFP rules. Forecast choices are the TCF's own 4, 6 and 8 hours, not 2, 4, 6 |
| TCF polygons: fill for coverage, color for confidence | RM 5-125 | REAL | Solid, medium and sparse dot fill; slate blue for high confidence, gray for low. The TCF feed only carries sparse and medium coverage and high confidence today |
| TCF data blocks, leader line, right-click Toggle Label, drag | RM 5-127..5-129 | APPROX | Tops as 290/340/390/400 (400 = 40,000 ft and above), leader line unless the block sits inside its polygon. No growth arrow: the TCF has no growth rate. Toggled and moved blocks are not saved |
| TCF speed and direction arrows, lines of convection | RM 5-126, 5-129 | GRAYED | The TCF GeoJSON carries neither movement nor lines, so none are drawn |
| TCF Legend window | RM 5-130 | APPROX | Coverage and confidence swatches and the tops codes; the manual's legend figure is not reproduced exactly |
| Times box TCF Issued / Valid, expired after 2.5 hours | RM 5-125 | REAL | Same rule as the manual gives the CCFP |
| WX Report | RM 5-139..5-141 | REAL | Weather Report Prompts dialog (3- or 4-letter id, LID or KLID), then a report window with the METAR and then the TAF, and Print. From aviationweather.gov (`/api/metar`, `/api/taf`) |
| RVR Report | RM pp. 5-142/5-143 | REAL | Added 2026-12-20, from APDS RVR (`/api/rvr`). `FFF` where the sensor sends a code |

## RAPT, Reroute, FEA/FCA, CTOP (RM p. 70-72)

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| RAPT menu > Departure Routes | SCR; IDRP CDM training deck slides 6-9; MIT Lincoln Laboratory RAPT tech note | APPROX | Built 2026-12-24 from TFMS `raptTimelineMessage`. The menu name is on the real screen, but its items are in no manual we have (the RM grays the menu for TSD-C), so the one item and the window frame are ours. Route rows, five-minute departure columns, the four colors and their meanings, and echo top plus location on yellow and red only follow the deck. PIG and Trend are the feed's own fields. IDRP's demand count, fixes and flight list are not in the feed and are left out |
| Show Reroutes | RM | REAL | No quick key in the RM; the old R key was removed (R is Alerts Report) |
| Select Reroutes | RM | APPROX | Reroutes come from ATCSCC advisories on fly.faa.gov, not TFMS |
| Monitor All Reroutes | RM | APPROX | Renamed from "Examine Reroutes" 2026-12-20. Flight list form not yet compared (OPEN) |
| Create Reroute, Preferences | RM | GRAYED | Read only |
| Playbook, CDRs, Preferred Routes, Draw Route | RMT 1.50 User's Guide | REMOVED | Not TSD menu items. Moved 2026-12-20 to the Route Management Tool window (`/tfm/rmt`, ledger [rmt.md](rmt.md)); its RMT Map is this scope in a flight-less mode |
| Show Restrictions / Restrictions | none | REMOVED | Not in the RM or vTSD; removed 2026-12-20 at the owner's choice. The data stays at `/api/tfm/restrictions-geo` |
| Show / Select / Examine FEA/FCA | RM | REAL | Examine timeline, counts |
| Create FEA/FCA, Recall File, Preferences | RM | GRAYED | Read only |
| CTOP: Show, Select, Create | RM | GRAYED | No CTOP trajectory data on our feed. Create is crossed out in the RM too |

## Tools and Help (RM p. 73)

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| Snapshot > Capture | RM | REAL | Saves a PNG |
| Snapshot > View / Print | RM | GRAYED | |
| Network Utilities, Replay, Database Commands, EDCT Commands, Command Line, Report Manager, Script | RM | GRAYED | Need the TFMS hub; a SWIM consumer has none |
| Version | RM | REAL | Opens About |
| Identifier Lookup | vTSD Tools menu | OURS | Not in the RM's Tools menu. vTSD lists it (grayed there); ours works, from NASR. Kept at the owner's choice 2026-12-20 |
| Help > Keyboard Shortcuts | RM F1 = Help | APPROX | Real Help opens help files; ours lists the quick keys |
| Site links in Help (Home, Demand, Advisories, Metering) | none | REMOVED | Removed 2026-12-20 (site frame on a replica) |

## Quick keys (RM ch. 7, pp. 449-458)

Bound 2026-12-20: A, B, D, E, F, H, I, J, L, M, Q, S, U, V, W, X, Y, Z, %, @, #, `|`, +, &, -,
_, /, \\, Insert, Delete, F1, Ctrl+Insert, and Ctrl + A/J/V/Y/L/H/S for labels. Added 2026-12-21: O, F2-F8, the [ sequences. All REAL to the RM table, with:

| Key | Source | Status | Ours / reason |
|---|---|---|---|
| L was "alerts", R was "reroutes", U was "zoom out", I was "CONUS view" | RM | REMOVED | Fixed 2026-12-20: % is alerts, R unbound, U unzoom, I initialize |
| H / L / S sectors | RM | APPROX | Sector strata from vNAS FAVs (LOW < FL240, HIGH 240-340, SUPERHIGH 350+). Shows the ARTCCs in view when none are chosen |
| Z zoom | RM ("factor of 2", on the pointer) | REAL | |
| Insert / Delete / Ctrl+Insert range rings | RM 7-8 | REAL | Insert puts a set at the pointer with the Range Rings Defaults (5 rings, 20 NM); Delete removes them; Ctrl+Insert toggles the labels |
| Q quit | RM | REAL | Confirm dialog; Ctrl+Q is the browser's |
| O oceanic, Y airports, F2-F8 fixes and NAVAIDs, [ L grid, [ A/M/P/R/W SUAs, [+ and [', Ctrl+ those for labels | RM ch. 7 | REAL | Keys on a three-state row step it like its state button (Show, Browse, off) |
| P pacing, ^ TRACONs, T radar tops, ~ labels | RM | GRAYED | No data loaded for these; keys unbound |
| C, G, R, = (bar chart, turn green, report, examine flights) | RM ch. 7 and "NAS Monitor Functions Menu" pointer rules | REAL | C/G/R act on the NAS Monitor cell or row under the pointer (inside the selection keeps it); G only on an alerted cell; = toggles while the monitor is open |
| \ Delete Flight Icon | RM 7-10 | REAL | Deletes the flight icon under the pointer |
| K recall, ; command line, $ replay, * last TZ, . lat/lon point, N create reroute, " reconnect | RM | GRAYED | Host functions or not built; keys unbound |
