# POET history (`/tfm/poet`) and Diversion Recovery (`/tfm/diversions`)

Sources: **POET** = POET v2.2 User Guide ("Available FAA Performance Metrics"; page numbers are the guide's own); **FSM** = FSM v8.4
C.3.2 (diversion recovery); a copy of the ATCSCC Diversion Recovery page (column set).

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| POET metrics (OFF/ON/AIR deltas, hold, fix change, EDCT) | POET | APPROX | Plan times from TFMS original times, not ETMS-modeled |
| POET Distance metric | POET | GRAYED | Not computed |
| Main window: title, menu bar (File, Edit, View, Go, Report, Tools, Window, Help), toolbar order and status bar | POET Fig 3 | REAL | Icons are our own drawings |
| A Windows program, not a web page: on the TMU workstation POET opens as its own window with no browser around it, and the window manager's frame is the main window's title bar | POET p 3 (poet.exe, desktop shortcut), Fig 3 | APPROX | Real POET is a Windows client; how a TMU's Red Hat desktop reached it is not documented, so it is drawn as one more application window. POET Home stays a child window inside it (Fig 2: `POET Home - Search1`) |
| Toolbar History, Open, Save, Note, Data Mining, Combine | POET Fig 3 | GRAYED | No saved searches, notes or data mining here |
| Toolbar Routes, View > Routes, table right-click Routes | POET pp 120-122 | REAL | Opens the Routes window |
| Child windows inside the main window, with Window menu arrangements | POET Fig 8 | REAL | Default: Table across the top half, Charts lower left, Map lower right (Fig 8; the extracted copy of the figure is upside down, which is how Charts-over-Table came about) |
| Map window: own File/View/Settings menu, map, cursor lat/lon readout, title `SearchN: Results - Map` | POET Fig 8, p 120 | REAL | Colors measured from Fig 8 (water #94cafc, land #c4c2c4, state lines #acaeac, centers #049acc). Lambert conformal projection is ours: the guide does not name one |
| Flown tracks (Actual Route), black, width 1 | POET pp 120-121, Fig 134 | APPROX | From the ERAM replay recording (SFDPS positions), one point a minute, not ETMS track data. Reaches back only as far as replay keeps ERAM hours; the readout says where that is |
| Filed routes (green, width 2) | POET pp 120-121 | GRAYED | Filed routes are not recorded with post-ops legs, so there is no geometry to draw |
| Which flights are drawn | POET pp 82-83, 120 | APPROX | Every flight of an opened group plus selected flight rows, deleted flights left out. Selected flights are drawn 2 px wider (ours: the guide does not say how a highlight looks) |
| Clicking a track selects its flight row; Ctrl+click adds | POET p 122 | REAL | |
| Opening a flight window shows its track | POET p 83 | APPROX | Selects the flight so the results Map draws it; the real flight window has its own map (Fig 129) |
| Rubber-band zoom (down-right in, up-left out), Zoom to Fit Tracks, Undo Zoom Ctrl+U, Reset Zoom Ctrl+R, right-click menu | POET pp 135-138, Fig 145-146 | REAL | |
| Auto Zoom to Fit Tracks | POET p 75 | APPROX | Always Yes: there is no POET Properties window here, and the guide does not give the default |
| Routes Legend window (opens with the Map, View > Legend, X closes) | POET pp 124-125, Fig 134-135 | REAL | |
| Routes window: Show Flown Route, Width, Color, Preview, Defaults/OK/Cancel | POET Fig 128, 130-132 | APPROX | Color is a list of named colors plus Rainbow rather than Fig 130's swatch grid. Rainbow colors the Map and Legend only, not the charts. Show Filed Route grayed |
| Show/Hide Overlays (Settings menu, right-click, Ctrl+O): rows, columns, OK/Preview/Cancel | POET pp 138-140, Fig 147 | APPROX | Centers (with labels and the filter, wildcards allowed), Country Map (US states only) and Latitude Longitude Grid draw; Routes is the tracks themselves. Every other row is grayed: no data for it here. Centers are the FAA ARTCC high boundaries |
| Map animation, CCFP/NCWD weather, Playbook routes, Export Map as GIF | POET pp 87, 125-135, 141, 157 | GRAYED | No per-flight timing in the index, no archived weather, no GIF encoder in the browser |
| Re-centering via poetmap.ini | POET p 138 | GRAYED | No settings file; opens on the contiguous US as the guide's default |
| POET Home: blue left nav, Data Currently Available | POET Fig 2 | REAL | Airspace-Based, Advanced Charts and Bug Reports are grayed |
| Flight-Based search: Selection Criteria fields and layout | POET Fig 38-39 | REAL | Filed centers, route, sector, time-of-day and Additional Selection Criteria are grayed (not recorded) |
| Several values in one field (comma list) | POET Fig 38 | REAL | Values in one field are OR, separate fields are AND |
| Arrival Date range | POET Fig 39 | REAL | Kept 90 days, so the range stops there |
| Flight Groupings tree, up to three | POET Fig 54 | APPROX | Only the leaves this data fills: airline, aircraft type, departure, arrival, arrival date, arrival hour, final arrival fix. Subgroupings grayed |
| Data Quality tab | POET | GRAYED | No data-quality rules are applied |
| Open/Save Template | POET | GRAYED | Templates are not stored |
| Summary Reports list | POET pp 23-29 | APPROX | Each opens a preset search in the results windows; the real tool writes an HTML report. Airline Performance Overview and NAS-Wide reports are grayed |
| Results table: tree, columns, Flights Deleted | POET Fig 85-86 | REAL | |
| Drill into a group and its flights | POET Fig 86-87 | APPROX | Newest 2,000 flights of a group are listed |
| Delete and reinstate rows, stats recomputed | POET Fig 88 | REAL | Not saved between visits |
| Sort by double-clicking a header | POET | REAL | |
| Flight window: General Information, Performance Metrics | POET Fig 89-90 | REAL | Routing Information and Message History are grayed (not recorded) |
| Performance Metrics dialog | POET Fig 93 | REAL | Distance grayed |
| Charts window: Scatter and Bar | POET | APPROX | Our plotting; Special Chart and Chart Settings grayed |
| Search shared by URL | none | OURS | So a search can be linked; the real tool saves search files |
| Diversion Recovery columns | real page copy | REAL | |
| Diversion list rule | FSM C.3.2 | APPROX | DVRSN in SFDPS remarks; DVREC is ADL-only |
| Priority, Comments | real page | APPROX | Browser-local |
