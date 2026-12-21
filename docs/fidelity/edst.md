# EDST (`/eram/edst`)

Code: `tools/SwimServer/wwwroot/edst/`, `Routes/EdstRoutes.cs`, `Services/EdstLists.cs`,
`Services/ConflictProbe.cs`.

Source: **101** = TI 6110.101 ERAM RA-Position (D-side) User Manual (Jan 2017). MITRE 05-0769
(URET) for background.

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Toolbar, two rows, order | 101 2.1, Figs 2-1/2-2 | REAL | |
| NOT, GI, UA, STATUS, OUTAGE, MCA, RA, FEL | 101 2.1 | GRAYED | No feed carries their data; no MCA on this page |
| SIG button coding: yellow with the unacknowledged count, white with a check mark when the view holds entries, gray when shown, yellow background when the data is old | 101 2.1 (p. 41-44) | REAL | The toolbar table on p. 43 says MET; the figures and ch. 10 say SIG, which we use |
| WIND button raises or lowers its view; yellow background when the forecast is past its use period | 101 2.1, 7.1 | REAL | |
| Position id and SIGN OFF at the end of MORE | none | OURS | Dashed border marks them as ours; needed to pick the sector |
| ACL layout, columns, posting areas, Clean Up | 101 ch. 3 | REAL | |
| ACL posting rule | 101 (trajectory model) | APPROX | Ours: ownership / handoff / point out / TFMS entry within 20 min |
| DEP list | 101 ch. 4 | APPROX | Proposed SFDPS flights, 30 min before ETD; removal interval unknown |
| Red / yellow alert boxes | 101 3.1.3.2 | APPROX | Our straight-line probe; ERAM's probe is not on SWIM |
| APR | 101 | APPROX | National Preferred Routes instead of facility APRs |
| GPD | 101 ch. 5 | APPROX | Probe's own projection |
| WX REPORT, ALTIM SET | 101 ch. 11-12 | APPROX | METAR text, not ERAM's report format |
| Interim altitude written `110T240`, `J/` for super | none | OPEN | Not verified against a live ERAM |
| Plans Display menu and readout line (CID ACID TYPE CODE SPD FIX TIM ALT, route, remarks) | 101 ch. 6, Fig 6-1 | REAL | Send AM, Show INT, Tools, Template grayed: read only |
| ICAO readout lines | 101 ch. 6 | APPROX | Built from SFDPS ICAO fields (wake, 10a/10b, PBN, item 18); registration and code LADD-masked |
| Plan Options menu (ACL and DEP sets) | 101 3.10, 4.x | REAL | Trial Restrictions, Trial Departure grayed |
| Delete (only without red/yellow unless probe stopped) | 101 3.10 | APPROX | Local to the browser; nothing reaches ERAM |
| Altitude Menu (1,000 / 2,000 ft steps, non-RVSM gray at FL290+) | 101 3.11 | REAL | Amend, INT, Procedure, Delete Interim grayed (read only) |
| Speed Menu (IAS / MACH columns, increments) | 101 3.12 | REAL | |
| Route Menu: Direct-to-Fix columns, ATC Intended Route, APR Eligible/All, Previous Route | 101 3.13 | REAL | Fixes ahead from NASR resolution of the SFDPS route; Include PAR, Append, Amend grayed |
| TFM Reroute Menu | 101 3.13 | GRAYED | No reroute assignment per flight on SWIM |
| Previous Route Menu | 101 3.14 | APPROX | Previous route is the first route SFDPS sent for the flight; Apply grayed |
| Trial plans (`ACID.T<n>`) probed for altitude, speed, direct-to | 101 3.11-3.13 | APPROX | `/api/edst/trial`: the straight-line probe with the trial applied; IAS to TAS by +2%/1,000 ft; route trials (APR) drawn, not probed |
| Stop Probe Menu (PP, fixes) and brown S | 101 3.15 | APPROX | Local to the browser; it only suppresses our probe's boxes |
| Hold Data Menu, H column (brown, yellow within 5 min of EFC) | 101 3.16 | APPROX | Hold data local to the browser; a radar-detected hold (ArrivalWatch) pre-fills PP; hold text layout ours |
| T column (TFM reroute) | 101 3.x | APPROX | White T when an ATCSCC ROUTE advisory in force includes the flight's origin/destination; no pending (cyan) state |
| Remarks with TMI id after the clear symbol | 101 3.x | APPROX | TMI id is the advisory reroute name |
| Tools > Options: IAFDOF Manual, Non-RVSM Indicator | 101 3.17 | REAL | IAFDOF cycles white / yellow / mustard on right-click of the altitude; Display Coordination Column, Track Delete Option, Airspace Status, stream filters, restrictions grayed |
| Coordination column (C/F/T/A/B/R/*) | 101 3.x | GRAYED | No coordination data on SWIM |
| SIGMETS view: M menu, title with the sector, PRINT, scroll bar on the left, 80-character entries with a boxed * for the rest, DDHHMM receipt time underlined until acknowledged, suppressed entries gray above a gray line | 101 ch. 10 (p. 239-247) | REAL | |
| SIGMETS view menu: LINES, FONT, BRIGHT, VIEW SUPPRESS / HIDE SUPPRESS, PRINT ALL; SUPPRESS / RESTORE and PRINT pop-ups beside an entry | 101 10.1-10.3 | REAL | Fig 10-1's ROUTING pop-up is not explained in the manual and is not drawn |
| SIGMET and CWA data | none (ERAM weather links) | APPROX | Aviation Weather Center API (airsigmet, cwa). A SIGMET is listed when its outline touches this center's boundary, a CWA when this center's CWSU issued it. MIS is not on that API. WST SIGMET is our header for a convective SIGMET |
| PRINT (entry, view and PRINT ALL) | 101 10.2 | APPROX | No printer: it only acknowledges, which printing also does in ERAM |
| Wind Grid Display: menu bar Recenter / Range / Altitude... / Show Temp-Remove Temp / Exit, the Alt / Date / Time line, scale bar, NO WEATHER DATA | 101 ch. 7 (p. 209-215) | REAL | |
| Wind symbols: dot, short arrow pointing downwind, speed below; Show Temp shows whole degrees C instead | 101 7.1-7.2 | REAL | |
| Wind points and data | none (ERAM weather model grid) | APPROX | Aviation Weather Center FD winds and temperatures aloft, drawn at the FD stations (NASR position), interpolated linearly between FD levels; not a regular grid. Time is the FD valid time, yellow once past its use period |
| Altitude Menu: typed 0-999 rounded to the nearest button (above 590 is 590), buttons 000-410 by 10 and 430-590 by 20, current in reverse video, Exit; closed and reopened with the view | 101 7.3 | REAL | |
| Center boundaries on the GPD and Wind Grid Display | 101 ch. 5, 7.1 | APPROX | FAA ARTCC boundary file (`ARTCC_BOUND.geojson`), the same one the ERAM scope draws, so the R and D positions show the same lines (owner's choice, 2026-12-21; was the vNAS outline). This center's high-stratum outline is bold and also decides which SIGMETs are listed. The manual does not say which map EDST draws |
| Fixes on the Wind Grid Display | 101 7.1 | APPROX | Center and sector boundaries only; ERAM's adapted fix list is not published |
| UU W keyboard entry | 101 7.3 | GRAYED | No MCA on this page |
| View windows move by the title bar and stay at least partly inside the desk; positions are kept per sector | 101 2.3 (views are movable) | OURS | The drag itself is the shared `shared/winmgr.js` used by the other replica pages; how far a view may leave the desk is ours (a 24 px grab strip stays reachable) |
| Station link: with the ERAM scope open in another window of the same browser, the EDST signs on to the scope's sector and follows it when it changes, and the scope follows a sector signed on here | 100 1.4.8 (each position signs on separately) | OURS | A real R and D position share one ERAM host and sign on one by one; two browser windows have nothing in common, so they follow each other (`shared/eram-link.js`, BroadcastChannel) |
| On-frequency icon shared with the R-side: set on the FDB (VCI) it shows in the ACL and replaces an N; set here it shows on the FDB | 101 3.1.3.1 | REAL | Only that state crosses. Selections, highlights, Show / GPD routes, the scratchpad and free text stay at this position: neither manual links them (101 3.1.3.4, 3.1.3.7, ch. 5) |
| R-SIDE and FULL SCREEN at the end of MORE | none | OURS | Dashed border. R-SIDE opens or brings forward the scope for this sector |
| Polls pause while the window is hidden or its workstation window is minimized (`shared/live.js`) | none | OURS | A window on a second screen is not hidden, so both station windows keep updating |
| GPD data block line 2 with no Mode C: `{cleared}XXXX` | 100 ch. 4 (FDB line 2) | REAL | Line 2 now comes from the scope's own rule (`shared/eram-fmt.js`) |
| Font: DejaVu Sans Mono, not the ERAM font | none | OPEN | 101 names no font; the scope's ERAM font is much wider and breaks the list layout. Not checked against a live EDST |
