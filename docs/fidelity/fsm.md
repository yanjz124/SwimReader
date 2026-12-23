# FSM demand, GDP and GS modeler (`/tfm/demand`)

Code: `tools/SwimServer/wwwroot/tfm/demand.*`, `tfm/fsm-flightlist.js`, `tfm/fsm-timeline.js`, `TfmsDemand.cs`, `Services/GdpModel.cs`, `Services/GsModel.cs`, `Services/AfpModel.cs`, `TfmsAfp.cs`.

Sources: **ALG** = FSM v8.4 Algorithms (App. C RBS++, C.5.7 ground stop, C.6 airborne holding);
**ADL** = ADL File Specification v14.1; **REF** = March 2012 FSM refresher and FSM/ESM 13 deck
(screenshots); **ADV** = Advisories and General Messages v1.3; **E13** = FSM/ESM 13 Changes and Modeling deck
(2018 screenshots of the FSM, Bar Graph, GDT Setup, Time Line and Open Data Set windows);
**AFB** = Spring Training 2020 "Using FSM to find Arrival Fix Balancing Candidates".

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Bar graph window, 15/30/60, tabs, legend, colors | REF | REAL | |
| Status colors (Arrived, Active, EDCT, Irregular, Departing, Past Dept) | REF | REAL | EDCT from SFDPS; Irregular from TFMS diversion flag only (AIRBORN_NOCTL / GROUND_NOCTL, read as the ADL DVREC A / G) |
| "Arr/Dep Status" tab, between Status and Aircraft Category | REF, E13 | REAL | Enabled on live data; FSM grays it in GDT mode, and our model is drawn in its own graph |
| "Arr/Dep Status" tab content | | OURS | No source shows the tab open. Ours splits demand by firmness (landed or departed, airborne, filed, schedule only) |
| User Category tab | REF, E13 | REMOVED | In no screenshot; the tab set is the eight above. User category stays an ADL field (Flight Detail "User") |
| Rate line from AAR/ADR | FSM | APPROX | TFMS aptc, TFDM, TBFM; TFDM forecast dots are ours |
| ETD/ETA prefixes | ADL items 7, 10 | APPROX | A/P/S/E/M from TFMS's time type (M = METERED), else A/P/S/E/C derived; L/T/N/R never produced |
| GDP modeler | ALG App. C | APPROX | No compression, substitutions, purge flags or GAAP/UDP; see the rows below |
| GDP revision: a flight holding an EDCT is previously controlled (included if ETA after start, exempt test on CTD, old CTA as schedule, Q2 by old slot ahead of Q3) | ALG C.3 Steps 1c-ii, 2b, 2g, 3c | REAL | |
| Earliest arrival and delay of a controlled flight from its base departure | ALG C.3 Step 3c, 8b-i (BETD, BETA) | APPROX | Base departure is TFMS original departure when earlier than the ETD; the feed has no BETD |
| Control element of an existing EDCT: an AFP's goes in Q3 | ALG C.3 Step 3c-b | APPROX | SFDPS does not say which program issued an EDCT. On a TFMS FCA flight list it is taken as that AFP's, otherwise as this airport's |
| GDT Setup "Include Only Options": Arrival Fix list (ALL, then fixes), Aircraft Type ALL / Jet Only / Prop Only, Carrier (Major) field | REF p. 10, ALG C.3 d-f, C.5.7 b-d | REAL | Fixes listed busiest first from the data set; ours, the real order is not shown |
| Excluded flight that would be exempt holds its slot and the slot is discarded | ALG C.3 Steps 1e, 8a-i | REAL | |
| Carrier (Major) matched to a major carrier | ALG C.3 f | APPROX | Matched to the TFMS airline or callsign prefix; no regional-to-major table, so a regional flying for a major is not caught |
| Jet Only / Prop Only | REF p. 10 | APPROX | TFMS engine class J is jet, T and P are prop; a flight with no class fits neither |
| Advisory FLT INCL lines for carrier, jet/prop and arrival fix | ADV GDP 10a-d, GS 7a-c | REAL | The spec prints "FLI INCL" on some lines; read as a typo, we write FLT INCL |
| GS modeler | ALG C.5.7 | APPROX | Include Only Options as for the GDP; no user-category filter, specific exemptions or purge |
| GS double-penalty test uses a controlled flight's CTA as its schedule | ALG C.5.7 aa | REAL | |
| Proposed advisory draft | ADV | REAL | Marked as a model |
| AFP modeler: the GDP algorithm on FCA entry times (ENTRY for ETA, IENTRY for wheel arrival, ETE = ENTRY - ETD) | ALG C.4 | APPROX | Same omissions as the GDP modeler (no compression, substitutions, purge, GAAP/UDP) |
| AFP inputs: no arrival fix, aircraft type and carrier only, departure centers, exempt arrival airports | ALG C.4 inputs d-e, m, n | REAL | No specific flight or departure airport exemptions |
| AFP: a flight controlled by an airport GDP or another FCA's AFP is exempt by control element and its slot removed | ALG C.4 Steps 2n, 2o, 7a | APPROX | Control element read from TFMS FCA flight lists: on this FCA's it is this program's, another's is that AFP's, none is taken as an airport GDP's. Override AFP not offered |
| AFP entry time | ALG C.4 (ENTRY) | APPROX | TFMS's entry time when the area has a TFMS flight list; otherwise the first crossing of the TFMS route traversal into the polygon or across the line, interpolated between timed waypoints. Live, no area has both a list and a shape, so it is always the crossing |
| AFP altitude band | ADV AFP line 4 | APPROX | Printed in the advisory; not applied to the flights, since the TFMS traversal has no altitudes |
| AFP rate with none entered | | OURS | An FCA has no published capacity; the model runs at the demand's own hourly average and says so |
| AFP chosen in GDT Setup (Program Type AFP - DAS, then an FCA list) | ALG C.4 | APPROX | FSM opens the FCA as its own data set; ours picks it in the GDT window over the airport data set. The list is TFMS FEAs and FCAs whose window has not ended |
| AFP flight list adds DEST and shows ENTRY for ETA | | OURS | No source shows an AFP flight list |
| Proposed AFP advisory: header, CTL ELEMENT, ELEMENT TYPE, ALTITUDES INCLUDED, ADL TIME, DELAY ASSIGNMENT MODE, ENTRY ESTIMATED FOR, program period, rate, pop-up, FLT INCL dynamic list, DEP SCOPE ALL or MANUAL, EXEMPT ARR FACILITIES, DELAY LIMIT, max and average delay | ADV "AFP Advisory - Proposed" lines 1-24 | REAL | Lines 7, 14, 15, 17 and 23 left out (no override, facility or Canadian data, no user update time). Marked as a model in COMMENTS |
| Bar Graph menu bar File / View / Bar Graph / Display / Help | REF, E13 | REAL | Menu titles only; no source opens these menus |
| View > ADL AAR Line (show or hide the rate line) | AFB p. 2 | REAL | Rate from TFMS, TFDM or TBFM as above |
| Menu items (Open Data Set, Refresh, Save, Print, Rates, tab and bin items) | | OURS | Item lists of the Bar Graph menus are not in any source; ours repeat the window's own controls |
| Toolbar save and print icons | REF, E13 | APPROX | Save writes the shown graphs as an SVG file; what FSM saves is not documented |
| Toolbar 15 / 30 / 60 | REF, E13 | REAL | |
| Toolbar graph-type icons (two after 60) and the third icon | REF, E13 | REMOVED | Their function is not documented; not drawn rather than guessed |
| Arrivals / departures / both | | OURS | One page shows both graphs; the real toolbar has no such control, so it is in the View menu only |
| Window title "Bar Graph: EWR 2011/Dec/27 1700", graph title "EWR 12/27/2011 17:00Z ETA", axes "Demand" and "Time in 60-Minute Increments", values on both sides | REF, E13 | REAL | |
| FSM main window: title "FSM", menu bar File / View / Reports / Alerts / Utilities / Window / Help, toolbar Open Data Set, Map, Search By Callsign, GDT Mode, IPM Mode, Update, ECR, and the "Connected Servers" line | E13 | REAL | Drawn at the top of the page, above the Bar Graph; the server names in the status line are ours (SWIM feeds) |
| Search By Callsign, GDT Mode and Update grayed until a data set is open | E13 | REAL | |
| Map, IPM Mode and ECR | E13 | GRAYED | No map data, IPM or ECR model on this feed |
| Main window File and View items (Open Data Set, Update; Bar Graph, Time Line, GDT Setup) | | OURS | No source opens these menus; ours repeat the toolbar and the windows on the page |
| Reports, Alerts, Utilities, Window menus | E13 | GRAYED | Titles shown; no source opens them, so each shows "(not documented)" |
| Element buttons "SFO/E" and "SFO/G", active one highlighted, and "Data Set: SFO 2018/Apr/06 GDT" in the status line | E13 | APPROX | E is the live data set and G appears once GDT Setup is opened; LIVE written where the screenshot shows a data-set type, since no source shows the live wording |
| Search By Callsign dialog: Callsign, Origin Airport, OK / Cancel | E13 | REAL | What FSM shows for a match is not documented; ours opens a Flight List with the flight, or says it is not in the data set |
| Open Data Set dialog | E13 | APPROX | Title as FSM's; its fields (airport, hours ahead and behind) are ours, as the real dialog lists ADL data sets we do not have |
| Flight List window: title "Flight List: DFW 24/1627 LIVE", menu bar File / View / Flight List / Help, save and print icons, element/date/time heading, Current Info (Data, Filter(s)), "Total flights: N" | AFB pp. 3-5, REF slide 15 | REAL | Title date written as on the Bar Graph (2026/Dec/21); the File items are ours (Save writes CSV, Print, Close) |
| Flight List and Help menus | AFB | GRAYED | Titles shown; no source opens them, so each shows "(not documented)" |
| View menu: Rename Window, Add/Remove Columns, Group Flights, Sort Flights, Apply Filter, Clear Filter, Flight Info, Flight Detail, with Ctrl+W/G/R/L | AFB p. 4, REF slide 15 | REAL | Apply Filter, Clear Filter, Flight Info and Flight Detail grayed (no source shows their dialogs). Only Ctrl+G is bound: Ctrl+W, R and L are the browser's |
| Group Flights dialog: Group By / Then By / Then By, Ascending / Descending, 15/30/60 for times, Clear All / Help / Apply / OK / Cancel; a level opens once the one above is set | AFB p. 4 | REAL | Help grayed |
| Grouped list: tree "*ALL* (108)" with a folder and count per value, the group fields stepped above it, double-click to expand, select a folder to list its flights | AFB p. 5 | REAL | |
| Add/Remove Columns dialog: By Field (NAME / FIELD DESCRIPTION), Fields Displayed, < > and Up / Down, Current Default, Set / Clear Global Default | REF slide 16 | REAL | Field names and descriptions from ADL v14.1; only the fields our feed fills are offered. Global default is kept in this browser |
| Add/Remove Columns: By Group tree and FSM Calculated selects | REF slide 16 | GRAYED | The ADL field groups and calculated fields are not published |
| Sort Flights dialog | AFB p. 4 (menu item) | APPROX | No source shows it; ours is the Group Flights dialog without the time bins |
| Rename Window dialog | AFB p. 4 (menu item) | APPROX | No source shows it; ours is one text field |
| Column header click sorts (again reverses), arrows on sorted columns | AFB p. 3 (ETA arrow) | APPROX | The arrow is in the screenshot; that a header click sets it is assumed |
| Default columns ACID TYPE ETD ETA DCENTR ORIG AFIX DFIX DEST, then CTD and Status | AFB p. 3 | REAL | CTD (EDCT from SFDPS) and Status (our legend status) are added after the screenshot's columns |
| Shift-click a second bar to list every bin between the two | AFB p. 3 | APPROX | The brief selects a range with click then shift-click in the Time Line display, not on the Bar Graph |
| Time Line display: one gray column per hour headed "DD/HH00" over two numbers, one row per minute labeled every 5 minutes with "-" between, a small aircraft icon per flight in the minute of its ETA, in Status colors | AFB p. 3 | REAL | Departures use ETD when the View menu shows departures only |
| Time Line header second line read as rate / flights in the hour | AFB p. 3 | APPROX | The screenshot shows "114/33"; what the two numbers are is not labeled. Ours is the AAR (or ADR) in use and the flight count |
| Time Line selection: click the start minute, Shift+click the end, the rows are boxed and a Flight List opens with those flights | AFB p. 3, FSM 9.00/R5 Miscellaneous Enhancements slides 13-14 | REAL | |
| Time Line icon shape, window title "Time Line: DCA 2026/Dec/21 0105 ETA", opening it from View > Time Line, "+N" past seven flights in a minute | | OURS | No source shows how it is opened or its title; the icon is our own outline |
| Light scrollbars | none | OURS | The page used the site's dark ones on gray windows; no source shows FSM's |
