# EDST (`/eram/edst`)

Code: `tools/SwimServer/wwwroot/edst/`, `Routes/EdstRoutes.cs`, `Services/EdstLists.cs`,
`Services/ConflictProbe.cs`.

Source: **101** = TI 6110.101 ERAM RA-Position (D-side) User Manual (Jan 2017). MITRE 05-0769
(URET) for background.

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Toolbar, two rows, order | 101 2.1, Figs 2-1/2-2 | REAL | |
| SIG, NOT, GI, UA, STATUS, OUTAGE, WIND, MCA, RA, FEL | 101 2.1 | GRAYED | No feed carries their data; no MCA on this page |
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
| SIG, WIND views | 101 ch. 9-10 | GRAYED | SIGMET/wind data not fetched yet |
