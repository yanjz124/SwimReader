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
| Boxed RVSM indicator after Tools on the menubar | SCR | OPEN | What it toggles is not in the RM; not drawn |
| Beige dialog windows with OK / Apply / Cancel | RM ch. 5 dialog figures | REAL | Exact widget look approximated in CSS |
| Nothing drawn until asked (data blocks, routes, leads, history off) | RM ch. 5 Customize Flight Display defaults | REAL | |
| Flight icon (airplane outline) | RM ch. 5 flight icons | APPROX | Our own outline drawn to the RM's shape; vTSD assets not used (license) |
| Surface traffic (under 40 kt) hidden, 10 s hold | none | OURS | The TSD is an en route picture; landed arrivals otherwise pile up on the field. Hold prevents blinking (see CLAUDE.md) |
| Flight positions from fused SFDPS + STARS + ASDE-X | RM: TSD positions come from TFMS (ETMS) | APPROX | TFMS track data is not separable on our feed; the fused index is fresher |
| Data block content and layout | RM ch. 5 Flight Display | OPEN | Not yet compared line by line |
| Status bar contents | none in RM | OPEN | |

## Display menu (RM p. 63)

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| Minimize | RM | REAL | Works inside the workstation; grayed in a bare browser tab (a page cannot minimize its tab) |
| Show/Hide Times | RM | GRAYED | Not built yet |
| Adapt > Recall / Save / Delete | RM | GRAYED | Adaptation files are host side; our settings save automatically in the browser |
| Adapt > Initialize | RM | REAL | Resets colors and fonts |
| Adapt > Change Colors and Fonts | RM | REAL | |
| Filters (Save / Save As / Load) | vTSD Display menu | OURS | Not in the RM (the real TSD saves through each dialog's File menu). vTSD has it on its Display menu; owner chose to keep it 2026-12-20. Saves Select Flights, flight display, altitude filter, overlays and the view in the browser |
| Redraw (D) | RM | REAL | |
| Legend | RM | REAL | |
| RVSM | RM | GRAYED | Function not described in the RM |
| Quit | RM | REAL | Closes the workstation window; in a bare tab returns to `/` |
| Profiles (Save / Save As / Load) | vTSD Display menu | OURS | Not in the RM. vTSD has it beside Filters; restored 2026-12-20 at the owner's choice. A profile is every TSD setting, kept in the browser |

## Maps menu (RM p. 64-65)

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| Move/Zoom | RM | REAL | |
| Views (CONUS, Northeast, ...) | vatflow presets | OURS | Not in the RM. OPEN decision: remove, or keep as a stand-in for Display > Adapt > Recall of saved views |
| Show Map Item (#) | RM | APPROX | No File Recall/Save/Delete inside the dialog |
| Range Rings | RM | APPROX | RM dialog has File + Add/Copy/Delete/Delete All/Undo Delete/Defaults; ours has Add / remove / Clear All. OPEN |
| Overlays | RM ch. 5 Map Overlays | APPROX | Have: boundaries, ARTCCs, jet/victor, airports by class, VORs, sectors by stratum (vNAS FAVs), FCA/FEA. Missing: pacing airports, NAVAID classes, fix classes, lat/lon grid, oceanic sectors, TRACONs, SUAs. OPEN |
| Runway Layout, DME, Projection | RM | GRAYED | Not built |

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
| Restore Hidden Flights | RM (Delete Flight Icon `\` has an undo) | OPEN | Check the RM wording |

## Alerts menu (RM p. 67-68)

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| Show Alerts (%) | RM | REAL | |
| Select Alerts, Examine Alerts | RM ch. 5 | APPROX | MAPs are local adaptation and not on SWIM: user-set MAP On/Off, default 18 |
| Sector alert rule (red airborne peak > MAP On, yellow total peak > MAP On, MAP Off hysteresis) | RM "Alerts" and Monitor Alert | REAL | Counts are TFMS predicted crossings |
| Airport alerts (arrivals and departures separately) | RM "Show Alerts" | APPROX | MAP from the user, else AAR/ADR per 15 min |
| Airport Status window and map overlay | fly.faa.gov (via vatflow) | OURS | Not a TSD function. Kept because it summarizes TBFM holding and ground stops; OPEN decision |
| Alarms | RM (crossed out in the RM's own diagram) | GRAYED | |
| Show / Select Scheduled SUA | RM | GRAYED | No SUA schedule feed on our queues |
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
| Select Weather | RM | APPROX | Real: NOWRAD/CCFP/CIWS products. Ours: IEM MRMS composite (the products are not on SWIM) |
| WX Report | RM | APPROX | METAR only. RM shows METAR and TAF. OPEN: add TAF |
| RVR Report | RM pp. 5-142/5-143 | REAL | Added 2026-12-20, from APDS RVR (`/api/rvr`). `FFF` where the sensor sends a code |

## RAPT, Reroute, FEA/FCA, CTOP (RM p. 70-72)

| Item | Source | Status | Ours / reason |
|---|---|---|---|
| RAPT menu | SCR | GRAYED | No RAPT data |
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
_, /, Insert, Delete, F1, and Ctrl + A/J/V/Y/L/H/S for labels. All REAL to the RM table, with:

| Key | Source | Status | Ours / reason |
|---|---|---|---|
| L was "alerts", R was "reroutes", U was "zoom out", I was "CONUS view" | RM | REMOVED | Fixed 2026-12-20: % is alerts, R unbound, U unzoom, I initialize |
| H / L / S sectors | RM | APPROX | Sector strata from vNAS FAVs (LOW < FL240, HIGH 240-340, SUPERHIGH 350+). Shows the ARTCCs in view when none are chosen |
| Z zoom | RM ("factor of 2", on the pointer) | REAL | |
| Insert range rings | RM | APPROX | At the pointer, 10 NM interval to 50 NM (RM does not give the default) |
| Q quit | RM | REAL | Confirm dialog; Ctrl+Q is the browser's |
| O oceanic, P pacing, ^ TRACONs, T radar tops, F2-F8 fixes/NAVAIDs, [ SUA keys, ~ labels | RM | GRAYED | Overlays not built (no data loaded); keys unbound |
| C, G, R, = (bar chart, turn green, report, examine flights) | RM ch. 7 and "NAS Monitor Functions Menu" pointer rules | REAL | C/G/R act on the NAS Monitor cell or row under the pointer (inside the selection keeps it); G only on an alerted cell; = toggles while the monitor is open |
| K recall, ; command line, $ replay, \ delete icon, * last TZ, . lat/lon point, N create reroute, " reconnect | RM | GRAYED | Host functions or not built; keys unbound |
