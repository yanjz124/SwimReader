# POET history (`/tfm/poet`) and Diversion Recovery (`/tfm/diversions`)

Sources: **POET** = POET v2.2 User Guide ("Available FAA Performance Metrics"); **FSM** = FSM v8.4
C.3.2 (diversion recovery); a copy of the ATCSCC Diversion Recovery page (column set).

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| POET metrics (OFF/ON/AIR deltas, hold, fix change, EDCT) | POET | APPROX | Plan times from TFMS original times, not ETMS-modeled |
| POET Distance metric | POET | GRAYED | Not computed |
| Main window: title, menu bar (File, Edit, View, Go, Report, Tools, Window, Help), toolbar order and status bar | POET Fig 3 | REAL | Icons are our own drawings |
| Toolbar History, Open, Save, Note, Data Mining, Combine, Routes | POET Fig 3 | GRAYED | No saved searches, notes, data mining or route data here |
| Child windows inside the main window, with Window menu arrangements | POET Fig 8 | REAL | Default arrangement is Charts over Table, since there is no Map |
| Map window | POET Fig 8 | GRAYED | Not built: no flown tracks are recorded |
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
