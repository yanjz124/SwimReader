# EDST (`/eram/edst`)

Code: `tools/SwimServer/wwwroot/edst/`, `Routes/EdstRoutes.cs`, `Services/EdstLists.cs`,
`Services/ConflictProbe.cs`.

Source: **101** = TI 6110.101 ERAM RA-Position (D-side) User Manual (Jan 2017). MITRE 05-0769
(URET) for background.

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Toolbar, two rows, order | 101 2.1, Figs 2-1/2-2 | REAL | |
| NOT, GI, UA, STATUS, OUTAGE, FEL | 101 2.1 | GRAYED | No feed carries their data |
| MCA and RA buttons open the D-position's own Message Composition Area and Response Area | 101 1.2.6, 2.1 | REAL | Separate from the R-side's: each position has its own channel and commands are routed between them (101 ch. 14; TI 6110.111 Table D-1). Nothing is shared with the ERAM scope's MCA |
| MCA: Preview Area and Feedback Area, no header; left click picks the view up and the next left click puts it down; middle click opens the view menu (PA LINES, WIDTH 30/50, FONT 1-3, BRIGHT 0-100 in 2s); up to 1500 characters | 101 1.2.6.2, Figs 1-15/1-16 | REAL | |
| MCA and RA boxes drawn exactly like the ERAM scope's (black, gray borders, white text, 14 px, 50 columns) | 100 6.1 (101: the D-side MCA is the same view) | APPROX | Shared CSS with the scope (`shared/eram-style.css`). FONT sizes and the BRIGHT curve (20% at 0 to 100% at 100) come from `EramMca.viewStyle`, the same as the scope; neither is published |
| MCA editing: READY/insert cursor, BUSY lock cleared by CLEAR, RECALL, accept with a green check, reject and error with a red X ending in the entered command | 100 6.1 (101 says the D-side MCA is the same view) | REAL | Shared code with the ERAM scope (`shared/eram-mca.js`). Keys are the scope's: Enter, Esc = CLEAR, Ctrl+R = RECALL, Insert toggles overstrike |
| Typing goes to the MCA wherever the cursor is unless a text box has the keyboard, and raises the MCA | 101 1.3.3 (function keys always route to the MCA and raise it) | APPROX | The manual says this of the 30 hard-labeled function keys; their D-side legends are not in the manual, so every printable key is routed |
| Picking an ACL or DL row while a command is being typed adds its CID | 101 1.3.3 | OURS | Mirrors the scope's pick of a data block into the MCA |
| RA: one message at a time, raised when a message arrives, 4 lines growing to 10 then scrolling, 300 lines at most; menu WIDTH 25/50, FONT, BRIGHT, CLEAR | 101 1.2.6.3, Figs 1-17/1-18 | REAL | Same pick-up move as the MCA (the manual does not say how the RA moves) |
| QF / FR <FLID>: flight plan readout in the RA in the layout of TI 6110.100 Fig 6-5, coral A for non-ADS-B | 101 Fig 1-17, 100 Fig 6-5 | REAL | |
| QF / FR when the FLID matches more than one plan: FLID Duplication list in the RA, preferred plan marked with an arrow | 101 3.3.18, Fig 3-67 | APPROX | The figure's exact wording is not in our extract; the header line `FLID DUPLICATION <flid>` and the columns (CID ACID ORIG DEST, P-time for a departure) are ours. The preferred plan is the first match, ACL before DL. EXP/AOI suffixes are not built |
| WR <station> adds or removes it in WX REPORT; QD <station> in ALTIM SET; WR <station> P (print) rejected | 101 ch. 11-12 | REAL | No printer: `FUNCTION UNAVAILABLE` |
| AM, FP, QQ, QU, QZ and other commands that amend or query ERAM are rejected `FUNCTION UNAVAILABLE` | TI 6110.111 Table D-1 (ERAM's reject for a function it cannot perform) | GRAYED | SWIM is read only. The D-side manual has no typed-command table beyond ch. 16 |
| Unknown command: `INVALID ENTRY`; wrong argument shape: `FORMAT`; FLID not on either list: `FLID NOT FOUND` | none | OURS | The reject wording is in NAS-MD-311/312, which we do not have; `INVALID ENTRY` and `FORMAT` match the ERAM scope |
| UU keyboard shortcuts: UU A, UU <FLID>, UU H <FLID>, UU D, UU G, UU A <FLID>, UU W [alt], UU P, UU O..., UU X, UU R, UU C | 101 ch. 16 (16.1-16.13) | REAL | UU O sort letters read as O[S]{B,T,C,A,D}: S = sector/non-sector, B boundary time, T conflict time, C conflict status, A ACID, D destination (our reading of the 16.9 list). UU [D] scroll (16.10) is not built: its syntax is not clear from the manual |
| //<FLID> in the MCA toggles on-frequency (VCI) for an ACL flight, shared with the scope | 101 3.1.3.1 (on-frequency set at the D-side is shared flight data) | APPROX | The manual sets it with a pick on the entry; the typed // form is the scope's (CRC) |
| MCA and RA start at the bottom left (RA above the MCA) and are kept on the desk when the window is smaller than where they were left | none | OURS | Placement is adaptation; ours keeps them visible on any screen size |
| SIG button coding: yellow with the unacknowledged count, white with a check mark when the view holds entries, gray when shown, yellow background when the data is old | 101 2.1 (p. 41-44) | REAL | The toolbar table on p. 43 says MET; the figures and ch. 10 say SIG, which we use |
| WIND button raises or lowers its view; yellow background when the forecast is past its use period | 101 2.1, 7.1 | REAL | |
| Position id and SIGN OFF at the end of MORE | none | OURS | Dashed border marks them as ours; needed to pick the sector |
| ACL layout, columns, posting areas, Clean Up | 101 ch. 3 | REAL | |
| ACL posting rule | 101 (trajectory model) | APPROX | Ours: ownership / handoff / point out / TFMS entry within 20 min |
| DEP list | 101 ch. 4 | APPROX | Proposed SFDPS flights, 30 min before ETD; removal interval unknown |
| Red / yellow alert boxes | 101 3.1.3.2 | APPROX | Our straight-line probe; ERAM's probe is not on SWIM |
| APR | 101 | APPROX | National Preferred Routes instead of facility APRs |
| GPD | 101 ch. 5 | APPROX | Probe's own projection |
| GPD menu bar: two rows (Plan Options, Hold, Show, Show All, Graphic, Clean Up, Send AM, Send INT, Template, Exit / Recenter, Range, Suppress, Map Options, Tools, Saved Map, Future Time) and the range scale on its own line | 101 5.1.2, Figs 5-2/5-3 | REAL | Layout and labels from the figures ("Range 250", minute above the Future Time slider). Graphic, Send AM, Send INT and Template grayed (read only) |
| GPD Exit loses the map center and range | 101 5.2.5 | REAL | Range returns to 100 NM, the default we chose |
| Range scale: a ruler of a tenth of the range (0-25 at Range 250) with five increment marks, removable from Map Features | 101 5.1.2, Fig 5-3 | REAL | The tenth comes from Fig 5-3 (Range 250 shows 0-25) |
| Future Time Bar: left-drag the slider, left-click steps one minute toward the cursor, middle-click jumps; wider white border while in the future | 101 5.1.2 | REAL | |
| Map Options Menu (Map Features..., AC Display Menu..., Exit) | 101 5.2.5, Fig 5-10 | REAL | |
| Map Features: sector, adjacent center, SAA (and labels), airways, airports, NAVAIDs, waypoints (each with labels), range scale | 101 5.2.5, 5.1.3, Fig 5-4 | APPROX | Symbols per Fig 5-4 (airport box, VOR circle with dot, waypoint plus, SAA solid white). NAVAIDs all draw as VORs: our NASR overlay has no navaid type, so TACAN `*` is not drawn. SAAs are the FAA special use airspace layer, not ERAM's adapted SAA list. Sector and center boundaries carry no labels (5.1.3). Approach control boundaries grayed: no source |
| AC Display Menu: Altitude Filter Limits (`lllBhhh`), Auto Data Block Offset, Route Preview Time | 101 5.2.5 | APPROX | The manual names the items only. Limits hide flights outside them; the offset picks the first free diagonal (NE, NW, SE, SW); route preview draws a line to where the flight will be in that many minutes along its track (ours, the probe's straight-line model). Aircraft List Filter shown on and grayed: the GPD only has Aircraft List flights |
| Tools Menu on the GPD with Save GPD Map / Saved Map, and the Saved Map button | 101 5.2.5, 5.2.6, Fig 5-11 | REAL | "Save GPD Map" shows until the current map is the saved one; then the item reads "Saved Map" (our reading of 5.2.6 e). Kept in this browser per sector |
| Template... on the ACL, DEP, GPD and Plans Display: Amendment Template filled from the selected entry, else the blank Flight Plan Template; Create FP... | 101 3.2.6-3.2.7, Figs 3-44/3-45, Tables 3-3/3-4 | REAL | Fields, order and character limits from the tables; FIX/TIM are the departure airport and P time for a proposed flight. Send grayed (read only). More... (the ICAO More Template) grayed: not built. The TFM-protected segment chevrons are not drawn: SFDPS gives no protected segment |
| Equipment Template (ICAO 2012): SURV, NAV, COMM, APP/SERV tabs with RESET, OK, Cancel; OK grays the EQP box | 101 3.2.8.2, Figs 3-50..3-53, Tables 3-11..3-14 | APPROX | Filled from the flight's ICAO items 10a/10b and NAV/ / DAT/ as SFDPS publishes them, code for code (an "S" in 10a is not expanded). Changes stay in the open template. SUR/ and COM/ and the ADS-B certification boxes are blank: not in our feed. Only the ICAO 2012 version is built (Table 3-6 would pick it for a new-format plan) |
| View title bar: view minimize (-) at the left; minimize and maximize/restore at the right | 101 2.2-2.3, 4.1.1, 5.1.1 | REAL | Both minimize picks close the view; its toolbar button brings it back and raises or lowers it (2.3). The Window Menu's Lower is not built (the toolbar button covers it). The circle used to lower the view; that was ours and is gone |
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
| UU W keyboard entry | 101 7.3, 16.7 | REAL | Snaps to the nearest altitude button |
| View windows move by the title bar and stay at least partly inside the desk; positions are kept per sector | 101 2.3 (views are movable) | OURS | The drag itself is the shared `shared/winmgr.js` used by the other replica pages; how far a view may leave the desk is ours (a 24 px grab strip stays reachable) |
| Station link: with the ERAM scope open in another window of the same browser, the EDST signs on to the scope's sector and follows it when it changes, and the scope follows a sector signed on here | 100 1.4.8 (each position signs on separately) | OURS | A real R and D position share one ERAM host and sign on one by one; two browser windows have nothing in common, so they follow each other (`shared/eram-link.js`, BroadcastChannel) |
| Heading/speed shared with the ERAM scope window: an H/S entered at either position shows at both (EDST Hdg/Spd column scratchpad; FDB line 4 HSF) | 101 3.1.x and 100 ch. 4 (R and D share flight data: altitudes, H/S, on-frequency, point out, UA acknowledgment) | REAL | Carried over the station link (`fdata`). Free text stays at each position. The server's clearance heading/speed is shown by each page from SFDPS, not sent |
| Point out acknowledgment shared with the ERAM scope window | 101 3.1.x, 100 ch. 4 (shared flight data) | REAL | Acknowledging at either position marks it acknowledged at the other (`fdata`). Per flight: the scope keeps one acknowledgment per flight, so one at the scope marks every listed sector acknowledged in the ACL |
| Options Menu: R-Side: Show Trial Plans (the GPD trial drawn dashed on the scope), R-Side: Fix Pick = Direct-To (with the Route Menu open, a click on the scope's map picks the nearest route fix ahead within 12 px as a direct-to trial), R-Side: Follow Flight Picks (QF at the scope selects the row here; a row picked here marks nothing on the scope, owner's call 2026-12-21) | none | OURS | Owner's request (2026-12-21). Not ERAM options: the manuals keep route displays and selections per position. All on by default |
| On-frequency icon shared with the R-side: set on the FDB (VCI) it shows in the ACL and replaces an N; set here it shows on the FDB | 101 3.1.3.1 | REAL | Only that state crosses. Selections, highlights, Show / GPD routes, the scratchpad and free text stay at this position: neither manual links them (101 3.1.3.4, 3.1.3.7, ch. 5) |
| R-SIDE and FULL SCREEN at the end of MORE | none | OURS | Dashed border. R-SIDE opens or brings forward the scope for this sector |
| Polls pause while the window is hidden or its workstation window is minimized (`shared/live.js`) | none | OURS | A window on a second screen is not hidden, so both station windows keep updating |
| GPD data block line 2 with no Mode C: `{cleared}XXXX` | 100 ch. 4 (FDB line 2) | REAL | Line 2 now comes from the scope's own rule (`shared/eram-fmt.js`) |
| Font: DejaVu Sans Mono, not the ERAM font | none | OPEN | 101 names no font; the scope's ERAM font is much wider and breaks the list layout. Not checked against a live EDST |
