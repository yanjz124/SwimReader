# FSM demand, GDP and GS modeler (`/tfm/demand`)

Code: `tools/SwimServer/wwwroot/tfm/demand.*`, `tfm/fsm-flightlist.js`, `TfmsDemand.cs`, `Services/GsModel.cs`.

Sources: **ALG** = FSM v8.4 Algorithms (App. C RBS++, C.5.7 ground stop, C.6 airborne holding);
**ADL** = ADL File Specification v14.1; **REF** = March 2012 FSM refresher and FSM/ESM 13 deck
(screenshots); **ADV** = Advisories and General Messages v1.3; **E13** = FSM/ESM 13 Changes and Modeling deck
(2018 screenshots of the FSM, Bar Graph, GDT Setup, Time Line and Open Data Set windows);
**AFB** = Spring Training 2020 "Using FSM to find Arrival Fix Balancing Candidates".

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Bar graph window, 15/30/60, tabs, legend, colors | REF | REAL | |
| Status colors (Arrived, Active, EDCT, Irregular, Departing, Past Dept) | REF | REAL | EDCT from SFDPS; Irregular from TFMS diversion flag only |
| "Arr/Dep Status" tab, between Status and Aircraft Category | REF, E13 | REAL | Enabled on live data; FSM grays it in GDT mode, and our model is drawn in its own graph |
| "Arr/Dep Status" tab content | | OURS | No source shows the tab open. Ours splits demand by firmness (landed or departed, airborne, filed, schedule only) |
| User Category tab | REF, E13 | REMOVED | In no screenshot; the tab set is the eight above. User category stays an ADL field (Flight Detail "User") |
| Rate line from AAR/ADR | FSM | APPROX | TFMS aptc, TFDM, TBFM; TFDM forecast dots are ours |
| ETD/ETA prefixes | ADL items 7, 10 | APPROX | Only A/P/S/E/C derived; L/T/N/R/M never produced |
| GDP modeler | ALG App. C | APPROX | No compression, substitutions or existing EDCTs |
| GS modeler | ALG C.5.7 | APPROX | No arrival fix / type / carrier filters |
| Proposed advisory draft | ADV | REAL | Marked as a model |
| Bar Graph menu bar File / View / Bar Graph / Display / Help | REF, E13 | REAL | Menu titles only; no source opens these menus |
| View > ADL AAR Line (show or hide the rate line) | AFB p. 2 | REAL | Rate from TFMS, TFDM or TBFM as above |
| Menu items (Open Element, Refresh, Save, Print, Rates, tab and bin items) | | OURS | Item lists of the Bar Graph menus are not in any source; ours repeat the window's own controls |
| Toolbar save and print icons | REF, E13 | APPROX | Save writes the shown graphs as an SVG file; what FSM saves is not documented |
| Toolbar 15 / 30 / 60 | REF, E13 | REAL | |
| Toolbar graph-type icons (two after 60) and the third icon | REF, E13 | REMOVED | Their function is not documented; not drawn rather than guessed |
| Arrivals / departures / both | | OURS | One page shows both graphs; the real toolbar has no such control, so it is in the View menu only |
| Window title "Bar Graph: EWR 2011/Dec/27 1700", graph title "EWR 12/27/2011 17:00Z ETA", axes "Demand" and "Time in 60-Minute Increments", values on both sides | REF, E13 | REAL | |
| FSM main window (Open Data Set, Map, Search By Callsign, GDT Mode, IPM Mode, ECR) and Open Data Set dialog | E13 | OPEN | Not built: the workstation opens the Bar Graph directly; Open Element stands in for Open Data Set |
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
| Time Line display | E13, AFB p. 3 | OPEN | Not built |
