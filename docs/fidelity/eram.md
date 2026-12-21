# ERAM scope (`/eram`)

Code: `tools/SwimServer/wwwroot/eram/` (`eram.js`, `views.js`, `stca.js`).

Sources:

- **100**: TI 6110.100 ERAM R-Position User Manual.
- **CRC**: `docs/crc-eram-reference.md`; governs where 100 is silent.
- **eATS**: `docs/eats-computer-commands.md`, command forms only, below CRC.
- **Photos** (owner's folder, `Real World Materials\Pictures`, not in the repo): a center radar scope (`2016-09-02 01.57.07`) and ERAM Data Comm training slides (`IMG_1552`, `IMG_1553`: CPDLC indicators in the data block). Visual reference only. Checked 2026-12-21: column 0 (R on line 3, VCI on line 2), line 4 destination as filed (EGLL, KLGA), the WX and ALTIM SET views and the CFR view agree with the scope after the CFR changes below. The Data Comm portal indicators (line 0 C, the eligibility marks) are not built: SFDPS carries no Data Comm session state.

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| FDB lines 0-4, field E priority | 100 ch. 4; CRC | REAL | |
| FDB leader: NE ends at line 1 (between lines 1 and 2), SE and SW the same; length 0-3; LDB east or west only | 100 §4.14, Figs 4-26 to 4-28 | REAL | N, E, W and NW have no manual figure and keep CRC's anchor. A call sign shorter than the altitude line in the W or SW position takes the leader to line 1, ending at the end of the call sign (§4.14 note, Fig 4-28) |
| CODE / SPEED / VRI toggles | 100 ch. 4 | REAL | VRI rate is a client Mode C slope (SFDPS publishes no rate) |
| Non-RVSM box, non-ADS-B "A" | 100 ch. 4 | REAL | Null (never flagged) when the plan has no codes |
| V symbol for 1200, H for holding | 100 ch. 4 | APPROX | Holding is radar-derived (ArrivalWatch), not ERAM hold data |
| Radar filter (ALL LDBS, PR/UNP LDB, NON MODE-C) | 100 4.15, Table 4-6 | APPROX | No Beacon Code Selection List on SWIM |
| ALL PRIM, SELECT BEACON, PERM ECHO, STROBE, WX1-3, NX strata | 100 4.15 | GRAYED | No such data |
| Brightness LINE 4, DWELL | 100 4.16 | REAL | |
| Font RDB | 100 4.17 | REAL | LINE 4 / LDB / TOOLBAR / OUTAGE grayed (one character grid) |
| Character face | CRC ERAMv110.ttf (pixel font) | OURS | Owner's choice (2026-12-21): the scope draws text in the EDST's hinted monospace (DejaVu Sans Mono, else Cascadia Mono / Consolas) because ERAMv110 is a pixel font on a ~15.7 px grid and smears at the scope's 8-14 px sizes. Settings > Face "ERAM pixel" restores it. Sizes are unchanged. The overlay canvas also draws at device pixels so its labels are as sharp |
| STA / DELAY RDB | NASA FIM study figs; ERAM slide | APPROX | TBFM by callsign; DELAY FORMAT meaning undocumented |
| HOLD, DEPT, INBND, MRP, CA, CFR views | 100 ch. 8, 11.2, 12, 13.3-13.5 | APPROX | Stand-ins listed in CLAUDE.md (no EFC, no hold fix, no coordination fix) |
| CFR RTE/RMK prints the NAS route text as stored (`KORD./.ORD091022..SLT..FQM.FQM3.KEWR/0600`) | center scope photo | REAL | Origin and destination were added a second time before; they are added only to a fix-list fallback route |
| CFR SHOW FIELDS, boxed * and boxed R, DELETE pop-up on a middle-clicked CID/ACID | 100 ch. 8 pp. 8-3, Figs 8-3, 8-4 | REAL | SHOW FIELDS grayed when no field is suppressed or the view is empty |
| AUTO HO INHIB, CPDLC views, FLIGHT EVENT, GROUP SUP, SAA FILTER, UA | 100 | GRAYED | No data |
| Conflict alert (STCA) | 100 4.3.10, 11.2; CRC | APPROX | Adaptation numbers ours (3,000 ft floor, VFR 2 NM, no LOA criteria) |
| Mode C intruder CDBs, E-MSAW | 100 | GRAYED | No uncorrelated targets in SFDPS; no public MIA data |
| NEXRAD colors (blue / cyan checker / cyan) | CRC | CRC | |
| MCA commands | CRC; eATS | CRC | List in CLAUDE.md |
| MCA feedback layout: green check + ACCEPT and its summary on one line; red X + reason, continuation lines indented, the entered command echoed last; preview cleared; BUSY hourglass while a command is processing, CLEAR unlocks | 100 §1.4.2-1.4.4, §6.1.1-6.1.2, Figs 6-3, 6-4 | REAL | Layout only; the wording is the next row |
| MCA and RA box look: black, gray 1 px borders, white 14 px text, 50 columns, Preview Area 2 lines, RA 4 to 10 lines then scrolls | 100 6.1 and Figs 6-3 to 6-5 (look); 101 1.2.6.3 (RA lines) | APPROX | Same CSS as the EDST (`shared/eram-style.css` .eram-mca-pa/.eram-mca-fb/.eram-ra-body), owner's ask 2026-12-21. Column width and pixel size are ours; the manuals give no measurements. The RA was 56 columns, the MCA 400 px, and the Preview Area one line |
| MCA and RA view menus: middle-click either view; PA LINES (MCA), WIDTH 30/50 (MCA) or 25/50 (RA), FONT 1-3 and BRIGHT 0-100 in steps of 2 (left-click down, middle-click up), CLEAR (RA) | 100 6.1.1, Fig 6-2; 6.2, Fig 6-6 | REAL | Defaults from the figures (FONT 2, BRIGHT 80 MCA / 76 RA); WIDTH 50 default is ours. FONT pixel sizes (12/14/17) and the brightness curve (20% at 0 to 100% at 100) are not published and are shared with the EDST (`EramMca.viewStyle`). Settings kept in this browser |
| MCA feedback wording (ACCEPT / REJECT text per command) | 100 §1.4, Figs 6-3, 6-4 give only the format and two examples | CRC | The per-command host message text is in NAS-MD-311/312, not available; our wording is CRC-derived or ours |
| Implied QF: middle click Field A of an FDB, E-LDB or paired LDB with an empty MCA | 100 §4.6 | REAL | Readout goes to the CFR view when it is open, else the RA |
| Function keys (F1 QF, F5 QZ ... per CLAUDE.md) | CRC; 100 lists RNG BRG on F1 LA, F3 LB, F5 LC, F7 LD, F9 LE | OURS | Owner kept the CRC keys (2026-12-21), as for STARS (G25) |
| QF flight plan readout in the RA | 100 §6.2, Fig 6-5 | REAL | Time line, coral A for non-ADS-B, CID, ACID, type/equipment, beacon, filed TAS, coordination fix with E/P time, altitude, route. P vs E prefix rule is ours; the cyan pending-reroute T is not drawn (no per-flight reroute data); no owning sector, as in the manual (CRC adds one) |
| Auto VCI, auto offset | none | OURS | Owner-requested aftermarket aids, off by default, labeled as not ERAM |
| Sector boundaries | vNAS FAVs (CRC's own airspace data) | CRC | FAV is the default (`eram.js`, `boundarySource`): one volume per sector, altitude slabs with numeric floor/ceiling |
| KML boundary source (`?bnd=kml`, BND SRC) | none | OURS | Kept as an option only because it covers Approach Control, which the FAVs do not |
| Master toolbar buttons and order | 100 2.2 Table 2-3; CRC master toolbar image | REAL | DRAW, ATC TOOLS, RANGE, CURSOR, BRIGHT, FONT, DB FIELDS, VECTOR / VIEWS, CHECK LISTS, COMMAND MENUS, map, ALT LIM, RADAR FILTER, PREFSET, DELETE TEAROFF. An "AB SETTING" button that is in neither source was removed |
| Toolbar button marks | 100 p. 4-14 (CODE button cut corner); Table 2-3; CRC toolbar images | REAL | Only momentary buttons carry a triangle, the cut corner at the upper right. A ▼ we drew at the bottom right of every menu button is in neither source and was removed |
| DB FIELDS: BCAST FLID, NON-ADS-B, SAT COMM, TFM REROUTE | 100 4.9; CRC | GRAYED | The buttons toggled but drew nothing: no broadcast flight id, per-flight equipment indicator, satellite comm or pending-reroute data reaches the scope. Grayed 2026-12-21 |
| DELAY FORMAT shows minutes only while held down, like CODE, SPEED and VRI | 100 4.9 (held-down DB Fields buttons) | REAL | Was a latched toggle saved in settings until 2026-12-21 |
| CURSOR SIZE 1-5 changes the cursor size and is saved; SPEED and VOLUME grayed | 100 5.4 | APPROX | Size 1 is 16 px, each step adds 4 px (pixel sizes ours). The browser owns pointer speed, and the scope makes no sounds |
| HISTORY 0-5 | 100 4.19 | REAL | Was 0-10 |
| Brightness and MAP BRIGHT step by 2 | 100 3.2, 4.16 | REAL | Were steps of 1 or 10 |
| RANGE zooms by map zoom level | 100 3.1 (Range View: plus or minus 25 NM, slider by 1 NM, presets, RETURN, typed value) | APPROX | The Range View is not built yet |
| ALT LIM left-click puts QD in the MCA, middle-click clears | 100 2.2 Table 2-3; CRC (Altitude Limits view with Targets and LDB boxes) | APPROX | The Altitude Limits view is not built yet |
| VECTOR and NX LVL wrap past the last value | 100 4.18, 3.4 (increment and decrement only) | OURS | Kept |
| DRAW, COMMAND MENUS, PREFSET | 100 2.2, 5.1-5.2 | GRAYED | The manual's Draw, Command and Preference Set menus are not built (CRC: not simulated) |
| GeoMap button label | 100 Table 2-3 (shows the map in use, e.g. 12 NORTH) | APPROX | Reads MAP: the scope has no adapted ERAM GeoMaps to name; its menu toggles boundary and airway layers instead |
| ATC TOOLS: CRR FIX, SPEED ADVSRY, WX | 100 2.2; CRC | REAL | CRR FIX draws each CRR group's fix (triangle and label in the group color; the symbol is ours, neither source shows it). SPEED ADVSRY grayed: no GIM-S speeds on any feed |
| WX REPORT and ALTIM SET views: station, observation time, METAR body or the last three altimeter digits (underlined below 29.92), -M- when missing | CRC ERAM Fig. 17 | APPROX | METAR text, not ERAM's report format. Time underlined past 65 min and -M- past 120 min, counted from the observation time (before 2026-12-21 they counted from when the page fetched it, so they never fired); the thresholds' source was not recorded. Reports come from one batched request shared with the EDST views (shared/metar.js) |
| Weather menu: NX LVL; NX ddd ddd, WX1-3 | 100 2.2 | GRAYED | NX LVL works; altitude strata and WX1-3 grayed (composite image, no radar-processor weather) |
| Station link: an EDST open in another window of the same browser follows this scope's sector (the lowest selected sector), and this scope follows a sector signed on there; "Open D-side (EDST)" in YOUR POSITION opens it | 100 1.4.8 (each position signs on separately) | OURS | Two browser windows share nothing, so they follow each other (`shared/eram-link.js`). Off in replay |
| Heading/speed shared with the EDST window: an H/S entered at either position shows at both (EDST Hdg/Spd column scratchpad; FDB line 4 HSF) | 101 3.1.x and 100 ch. 4 (R and D share flight data: altitudes, H/S, on-frequency, point out, UA acknowledgment) | REAL | Carried over the station link (`fdata`). Free text stays at each position. The server's clearance heading/speed is shown by each page from SFDPS, not sent |
| Point out acknowledgment shared with the EDST window | 101 3.1.x, 100 ch. 4 (shared flight data) | REAL | Acknowledging at either position marks it acknowledged at the other (`fdata`). Per flight: the scope keeps one acknowledgment per flight, so one at the scope marks every listed sector acknowledged in the ACL |
| D-side trial plan drawn dashed on the scope, labeled with its trial id; a plain map click (nothing being typed) is offered to the EDST as a direct-to pick; QF sends the flight to the EDST, and a flight picked in the EDST is dwell-locked here (the FDB box a Field A click locks; the previous D-side pick is released) | none | OURS | Owner's request (2026-12-21); it replaced CRC's blinking .find marker at the owner's ask. The manuals keep route displays and selections per position; each link is switched in EDST's Options Menu and is on by default |
| On-frequency (VCI) shared with the D-side ACL, both ways, including Auto VCI changes | 101 3.1.3.1 | REAL | Only that state crosses; selections, QU routes and highlights stay at this position (neither manual links them) |
| No HOME link in the sidebar | owner's rule (no site frame on replicas) | OURS | Removed 2026-12-21 |
| TBFM, holding and NEXRAD polls pause while the window is hidden (`shared/live.js`) | none | OURS | |
