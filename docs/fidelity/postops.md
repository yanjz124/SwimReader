# POET history (`/tfm/poet`) and Diversion Recovery (`/tfm/diversions`)

Sources: **POET** = POET v2.2 User Guide ("Available FAA Performance Metrics"; page numbers are the guide's own); **FSM** = FSM v8.4
C.3.2 (diversion recovery); a copy of the ATCSCC Diversion Recovery page (column set).

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| POET metrics (OFF/ON/AIR deltas, hold, fix change, EDCT) | POET | APPROX | Plan times from TFMS original times, not ETMS-modeled |
| POET Distance metric | POET | GRAYED | Not computed |
| Main window: title, menu bar (File, Edit, View, Go, Report, Tools, Window, Help), toolbar order and status bar | POET Fig 3 | REAL | Icons are our own drawings |
| A Windows program, not a web page: on the TMU workstation POET opens as its own window with no browser around it, and the window manager's frame is the main window's title bar | POET p 3 (poet.exe, desktop shortcut), Fig 3 | APPROX | Real POET is a Windows client; how a TMU's Red Hat desktop reached it is not documented, so it is drawn as one more application window. POET Home stays a child window inside it (Fig 2: `POET Home - Search1`) |
| Toolbar History, Open, Save, Note, Data Mining, Combine | POET Fig 3 | REAL | Each opens its window or command (rows below) |
| Toolbar Routes, View > Routes, table right-click Routes | POET pp 120-122 | REAL | Opens the Routes window |
| Child windows inside the main window, with Window menu arrangements | POET Fig 8 | REAL | Default: Table across the top half, Charts lower left, Map lower right (Fig 8; the extracted copy of the figure is upside down, which is how Charts-over-Table came about) |
| Map window: own File/View/Settings menu, map, cursor lat/lon readout, title `SearchN: Results - Map` | POET Fig 8, p 120 | REAL | Colors measured from Fig 8 (water #94cafc, land #c4c2c4, state lines #acaeac, centers #049acc). Lambert conformal projection is ours: the guide does not name one |
| Flown tracks (Actual Route), black, width 1 | POET pp 120-121, Fig 134 | APPROX | From the ERAM replay recording (SFDPS positions), one point a minute, not ETMS track data. Reaches back only as far as replay keeps ERAM hours; the readout says where that is |
| Filed routes (green, width 2) | POET pp 120-121 | GRAYED | Filed routes are not recorded with post-ops legs, so there is no geometry to draw |
| Which flights are drawn | POET pp 82-83, 120 | APPROX | Every flight of an opened group plus selected flight rows, deleted flights left out. Selected flights are drawn 2 px wider (ours: the guide does not say how a highlight looks) |
| Clicking a track selects its flight row; Ctrl+click adds | POET p 122 | REAL | |
| Opening a flight window shows its track | POET p 83 | APPROX | Selects the flight so the results Map draws it; the real flight window has its own map (Fig 129) |
| Rubber-band zoom (down-right in, up-left out), Zoom to Fit Tracks, Undo Zoom Ctrl+U, Reset Zoom Ctrl+R, right-click menu | POET pp 135-138, Fig 145-146 | REAL | |
| Auto Zoom to Fit Tracks | POET p 75, Fig 77 | REAL | Set in POET Properties; default No, as Fig 77 shows |
| Routes Legend window (opens with the Map, View > Legend, X closes) | POET pp 124-125, Fig 134-135 | REAL | |
| Routes window: Show Flown Route, Width, Color, Preview, Defaults/OK/Cancel | POET Fig 128, 130-132 | APPROX | Color is a list of named colors plus Rainbow rather than Fig 130's swatch grid. Rainbow colors the Map and Legend only, not the charts. Show Filed Route grayed |
| Show/Hide Overlays (Settings menu, right-click, Ctrl+O): rows, columns, OK/Preview/Cancel | POET pp 138-140, Fig 147 | APPROX | Centers (with labels and the filter, wildcards allowed), Country Map (US states only) and Latitude Longitude Grid draw; Routes is the tracks themselves. Every other row is grayed: no data for it here. Centers are the FAA ARTCC high boundaries |
| Map animation, CCFP/NCWD weather, Playbook routes, Export Map as GIF | POET pp 87, 125-135, 141, 157 | GRAYED | No per-flight timing in the index, no archived weather, no GIF encoder in the browser |
| Re-centering via poetmap.ini | POET p 138 | GRAYED | No settings file; opens on the contiguous US as the guide's default |
| POET Home: blue left nav, Data Currently Available | POET Fig 2 | REAL | Bug Reports stays grayed: it opened the POET program office web site, which no longer exists |
| Airspace-Based Search Builder: Selection Criteria tree, Description, Parameters grid, Flight Groupings and Data Quality tabs, Search box text | POET pp 61-67, Figs 64, 66 | REAL | Parameter names and defaults as Figs 64 and 66; dates default to the newest recorded day, 0000-2359 |
| Flights Flown Through Sector(s) / Center(s) | POET pp 62-63, 66 | APPROX | Read from the ERAM replay recording's flown tracks (one point a minute), not ETMS TZ messages. A flight is "in" a sector or center while ERAM's controlling facility and sector name it, so a sector is the one that worked the flight, not a polygon test. FPA changes (`+ FPA(s) Added`) are not recorded, so result groups do not carry them |
| Flights Flown Through Fix(es): within Threshold miles, And/Or, altitude filter | POET pp 62, 66-67 | APPROX | Distance is to the flown leg between one-minute points, so a fix between two points is not missed; fixes from NASR. An unknown fix is named in the status bar |
| General Area Search: polygon, Route Type, altitude filter | POET pp 62, 65, 67, Figs 66, 68, 69 | APPROX | Route Type is Flown only (Scheduled, Amended-Latest and All grayed: filed, scheduled and amended routes are not recorded). The area is drawn on the POET map by clicking vertices and double-clicking (Fig 68), then Yes or No (Fig 69); Area Coordinates can also be typed as `lat,lon` pairs |
| FCA/FEA General Area Search and Flight List Generator | POET pp 63-64, 66, Fig 70 | GRAYED | FCA/FEA history is not recorded (TFMS areas are held only while live) |
| Airspace search time span | POET p 63 ("may take a long time") | OURS | At most 24 hours per search: each hour reads a whole NAS hour of tracks on the Pi. Hours recorded but not yet indexed are built one per request; the status bar says how many are pending and to run again |
| Results of an airspace search | POET Fig 65 | APPROX | The flights are matched to post-ops legs (callsign, airports, and the leg's OFF-ON window holding the crossing time) and shown in the same Results Table, grouped by the Flight Groupings tab. A flight the post-ops recorder never closed (no departure) is not listed |
| Advanced Charts builder: chart list, Description, Parameters, Run Search / Cancel / Reset | POET pp 30-31, Fig 28 | REAL | Airport Arrivals & Departures (Scheduled) is grayed: scheduled (OAG) times are not recorded |
| Sector Volume, Center Volume: most flights at any one minute of each time bin, line chart, one line per sector | POET pp 31-34, 38-39, Figs 29-31, 37 | APPROX | Same owner rule and 24-hour limit as the airspace searches. Chart look measured from Figs 29 and 37 (gray plot, dashed grid, blue then green lines, `Sector Load` / `Center Load on ...` titles). FPA plus and minus marks (Fig 31) need sector history and are not drawn |
| Airport Arrivals & Departures (Actual, Filed), bar or line | POET pp 35-36, Figs 33-34 | APPROX | Actual = TFMS OFF and ON; Filed = TFMS original departure and arrival times (the same planned times as the metrics). Bar labels `hh:mm:ss to hh:mm:ss`, line labels hhmm, as the figures |
| Top 10 Arrival Airports with Circular Holding; Top 10 Airports with Arrival Fix Changes | POET pp 37-38, Figs 35-36 | APPROX | From the post-ops legs that arrived in the period: radar-derived holding and first versus last TFMS arrival fix |
| Flight-Based search: Selection Criteria fields and layout | POET Fig 38-39 | REAL | Filed departure/arrival center, filed route and filed centers or sectors stay grayed (filed routes are not recorded with post-ops legs). Show Major Airlines/Airports Only grayed: our fields are typed lists, not pick lists |
| Several values in one field (comma list) | POET Fig 38 | REAL | Values in one field are OR, separate fields are AND |
| Arrival Date range | POET Fig 39 | REAL | Kept 90 days, so the range stops there |
| Time Constraints For Each Day (Actual OFF, Actual ON, hhmm From/To) | POET p 46, Fig 39 | REAL | A window past midnight (2200-0200) wraps; the guide does not say |
| Additional Selection Criteria window: And/Or, Expression, Operator, Value(s), Between's And | POET pp 53-54, Fig 53 | APPROX | Only the expressions this recorder fills (air times, OFF/ON filed/actual/difference, holding, fix change, NRP, EDCT, arrival fixes, type). "Filed" is TFMS's original time. And/Or joins left to right; the guide gives no precedence |
| Flight Groupings tree, up to three | POET Fig 54 | APPROX | Only the leaves this data fills: airline, aircraft type, departure, arrival, arrival date, arrival time bin, final arrival fix |
| Subgroupings window (Flight Groupings tab) | POET pp 53-55, Fig 57 | APPROX | Available tree, Selected, Description, Parameters (bin size), Ok/Cancel. Applied to every top-level group as it is opened. Routings, Sector/Center, Route, FCA/FEA and CDR headings grayed (no data). Description wording is ours |
| Data Quality tab: settings Standard, Arrivals Only, Departures Only, Flights that Flew Only, None, Custom, saved ones; Details; Save | POET pp 55-60, Fig 58-62 | APPROX | Standard's rows are Fig 59's. Flights that Flew Only deletes none: every recorded leg departed. Failing flights come back deleted (grayed) and can be reinstated. Saved settings are kept in this browser, not in POET's database. The last setting used is the next default (p 55) |
| Open/Save Template (.sct), Default template fills Reset | POET pp 76-78, Fig 80-83 | APPROX | The browser saves the file to its downloads folder (no My Templates folder); the Default template is also kept in this browser so Reset can use it |
| File > Open Search, Save, Save As (.sch) | POET pp 70-73, Fig 74, 76, 108 | APPROX | The file holds the search and what was done to its results (deleted, reinstated, opened, selected, sub-grouped, combined, note, chart settings), and the search runs again when the file is opened; the real file holds the results. Results that have aged out of the 90-day recorder come back empty |
| Note (toolbar, Edit > Insert Note): yellow NOTE window saved with the search and shown on open | POET p 69, Fig 73 | REAL | |
| History window: searches by name, Results, flight windows; double-click to return | POET pp 78-79, Fig 84 | REAL | This session only, as in POET |
| Executing Search window, Esc or Cancel interrupts | POET pp 68-69, Fig 71 | APPROX | No percentage: the recorder answers in one request |
| No Search Results box ("No flights meet your search requirements.") | POET p 69, Fig 72 | REAL | |
| Edit > POET Properties: General (default minimum instances, default metric, bin size for time data, auto zoom) and Routes (show flown route) | POET pp 73-76, Fig 77-78 | APPROX | Kept in this browser. Search Type, Logging Level, Display Message History, Show Filed Route and Additional Route Settings are grayed (one search type; no log; no message history or filed routes recorded) |
| Summary Reports list | POET pp 23-29 | APPROX | Each opens a preset search in the results windows; the real tool writes an HTML report. Airline Performance Overview and NAS-Wide reports are grayed |
| Results table: tree, columns, Flights Deleted | POET Fig 85-86 | REAL | |
| Drill into a group and its flights | POET Fig 86-87 | APPROX | Newest 2,000 flights of a group are listed |
| Delete and reinstate rows, stats recomputed | POET Fig 88 | REAL | Kept when the search is saved |
| Data Mining window: Subgroup By tree, Description, Parameters, Run; Edit > Remove Subgroupings | POET pp 91-98, Fig 98, 105 | APPROX | Same leaves as Subgroupings; applied to the selected groups. Spatial and sector algorithms (Routings, Sector/Center, Route, FCA/FEA, CDR) are grayed: no filed routes or sector data per flight |
| Combine (toolbar, Data Mining "Combine Selected Rows Into New Flight Group") | POET pp 98-99, Fig 106-107 | REAL | The new group is listed after the others |
| File > Export Table As HTML / As CSV / (raw data only) As CSV, Export Chart As JPEG, Export Instance As HTML | POET pp 87, 99-101, 123, Fig 108 | APPROX | Saved to the browser's downloads. Raw data covers the flights loaded so far (the newest 2,000 of a search plus opened groups) |
| Sort by double-clicking a header | POET | REAL | |
| Flight window: General Information, Performance Metrics | POET Fig 89-90 | REAL | Routing Information and Message History are grayed (not recorded) |
| Performance Metrics dialog | POET Fig 93 | REAL | Distance grayed |
| Charts window: Scatter, Bar and Special tabs, Chart Settings button | POET pp 102-123, Fig 113-126 | APPROX | Our plotting, drawn to the figures. Charts show the selected rows (the whole search when none is selected) |
| Scatter chart: dot colors (one flight red, one group one color, several rows a color each with a legend); Chart Settings Data (Y metric and User Filed/Actual/Actual - User Filed; X a date or a metric) and Axis Scale | POET pp 106-110, Fig 113-118 | APPROX | Distance is grayed in the lists. Rainbow route coloring does not carry to the charts |
| Bar chart: a histogram of flights per bin of the chosen metric; Number of Bins (10), Automatic/Manual bin size and start, Plot Rows As Separate Series, Y Axis Scale | POET pp 111-115, Fig 119-124 | REAL | End bins are open ("...-3.0", "20.0...") as in Fig 119 |
| Chart zoom (drag down-right), reset (drag up-left), pan (right-drag), Delete on a dot, double-click a dot or bar for the flight or a Flight List | POET pp 102-105, Fig 110-112 | REAL | |
| Special charts: Percent Changed Arrival Fix vs Filed Arrival Fix, Percentage Changed Arrival Fix vs Filed Arrival Time Bin, Percent Circular Holding vs Filed Arrival Fix | POET pp 116-118, Fig 125 | APPROX | "Filed arrival fix" is the first arrival fix TFMS sent. ETMS Altitude vs Time, Time vs Ground Speed and the TZ ETA charts are grayed (no per-point times or TZ messages recorded) |
| Search shared by URL | none | OURS | So a search can be linked; the real tool saves search files |
| Diversion Recovery columns | real page copy | REAL | |
| Diversion list rule | FSM C.3.2 | APPROX | DVRSN in SFDPS remarks; DVREC is ADL-only |
| Priority, Comments | real page | APPROX | Browser-local |
