# FSM demand, GDP and GS modeler (`/tfm/demand`)

Code: `tools/SwimServer/wwwroot/tfm/demand.*`, `TfmsDemand.cs`, `Services/GsModel.cs`.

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
| Flight List View menu (Rename Window, Add/Remove Columns, Group Flights, Sort Flights, Apply Filter, Clear Filter) | REF | OPEN | Not built; our Flight List has no menu bar |
