# Route Management Tool (`/tfm/rmt`) and RMT Map (`/tfm/rmt/map`)

Code: `tools/SwimServer/wwwroot/rmt/` (`rmt.js`, `rmt.css`), the map is the TSD page in a
flight-less mode (`tsd/tsd.js`, `RMT_MAP`). Server: `Services/RmtQuery.cs`,
`Services/FaaRouteService.cs`, `Routes/RerouteRoutes.cs`.

Source (private library, never committed; see `docs/real-world-references.md`):

- **RMT**: Route Management Tool (RMT) 1.50 User's Guide (31F1107-013-R0). "The RMT Display"
  (pp. 11-13), "Perform a Search" (pp. 15-18), the query field tables per tool (pp. 19-22),
  "Query Results" (pp. 39-41), "Send Query Results to the RMT Map" and "Save Search Results"
  (p. 47), "Reports" (pp. 49-58), "The RMT Map" (pp. 59-62), "Change Route Records" (p. 103).

Added 2026-12-20, when the owner chose to move Playbook, CDRs, Preferred Routes and Draw Route
off the TSD menu into their own window (the real system keeps them in the RMT, not the TSD).

## Main window

| Feature | Source | Status | Notes |
|---|---|---|---|
| Java Metal window, menu bar File / Settings / Modifications / Reports / Window / Help | RMT, The RMT Display | REAL | Exact Metal shades are ours (APPROX in spirit); the figures are grayscale prints |
| Tool tabs CDR / NFDC / PLAYBOOK / ROG / AD HOC | RMT, The RMT Display | REAL | |
| ROG and AD HOC tabs | RMT | GRAYED | Need the TFMS hub and a user's ad hoc group |
| Tool banner (navy, tool name in cyan) | RMT figures | REAL | |
| "Query Fields" box, pale yellow inputs, Query / Clear / Cancel on a gray band | RMT, Perform a Search | REAL | |
| Database box: Operational / Staging | RMT | GRAYED | Staging is disabled: only the operational (current cycle) files are published. Staging's red outline is not drawn |
| Query fields per tool, in the guide's order | RMT pp. 19-22 | REAL | Fields the published files do not carry (Mod Date/Time, Remarks, Warnings, ModFlag, Route Length, PlayModFlag, ModInit, ModUser; Playbook's route fields) are shown GRAYED |
| Wildcards `*` and `?`, blank matches all, case ignored | RMT, Wildcard Characters | REAL | `RmtQuery`, pinned by `RmtQueryTests` |
| AND / OR / NOT operators (ampersand, pipe, exclamation mark; left to right) | RMT, "And", "Or" and "Not" Logical Operators | REAL | `RmtQuery.Eval` (server) and `rmtMatch` (Playbook, in the page); `&` in a one-value field (code, origin, destination, departure fix, coordination, navigation equipment, route type) answers with a warning instead of results, as in the guide's Figure 40 |
| Words separated only by spaces read as "and" | RMT, Fig 39 and alias `GWELEMENTS: TNV LOA` | APPROX | The guide's examples join with `&`; a bare space is not described for every field |
| System aliases DCMETRO, NYMETRO, WAS, CHI | RMT, Appendix "RMT Aliases" | REAL | NYMETRO follows the Appendix table (LGA, JFK, EWR, PHL); the guide's text lists only the first three |
| User aliases (`rmt_user_aliases.ini`) | RMT, Create an Alias | GRAYED | No per-user file on a web page; not offered |
| Airport typed with or without its K | none | OURS | The files mix both forms; matching either avoids a false "0 records" |
| Origin/Dep Center matches the origin airport or the departure center (likewise destination) | RMT field name | REAL | |
| Query Results table, "N records", Select All / Deselect All, click / Ctrl / Shift selection, column sort | RMT, Query Results | REAL | |
| CDR result columns | RMT p. 39 | REAL | The columns the file lacks (ModTime, ModFlag, Length, Remarks, Warnings, PlayModFlag, ModInit, ModUser) are not shown: the guide lets a user hide columns, and empty ones would only mislead |
| NFDC tool: PrefRoutes table | RMT, Searching in the NFDC Tool | REAL | From `prefroutes_db.csv` |
| NFDC tool: LocID, Fixes, Airways, Navaids, Airports, DPs, STARs tables | RMT, Searching in the NFDC Tool, Query Fields / Query Results in the NFDC Tool (pp. 41-44) | APPROX | Built from the NASR 28-day cycle the server holds (`Services/NfdcTables.cs`, `/api/tfm/nfdc`), not the NFDC database. Column names in NASR have not been checked against a live download, so a column the cycle lacks is reported on the page and left blank |
| NFDC tool: AwyIntxn table | RMT, Searching in the NFDC Tool | GRAYED | NASR publishes no airway intersection table |
| NFDC LocID: FLTWO and Tie-in Facility; Airways: Minimum Altitude | RMT, Query Fields in the NFDC Tool | GRAYED | Not in NASR: field shown disabled, column blank |
| NFDC Fixes: Category (FIX / MIL) | RMT, Query Results in the NFDC Tool | APPROX | Derived from the NASR fix use code (military reporting point or waypoint is MIL); fix use is spelled out |
| NFDC tables: latitude and longitude | RMT, Query Results in the NFDC Tool | APPROX | Decimal degrees, not the guide's degrees-minutes-seconds |
| NFDC tables: banner shows the NASR cycle | RMT, The RMT Display | OURS | The loaded time of a NASR table is its effective date |
| Send to Map from NASR tables | RMT, Send Query Results to the RMT Map | OURS | Offered only for PrefRoutes; the NASR tables are points, not routes |
| PLAYBOOK tool: Play Name and Category search | RMT | APPROX | Filtered in the browser over the play list from fly.faa.gov; the other Playbook fields are grayed |
| View Play: play information and Play Routing table (Orig / Filters / Route / Dest / Remarks / Start / Color) | RMT, View Playbook Plays on the Map | REAL | Default route color brick red, as the guide gives |
| File > Save to File (comma delimited, commas inside a field written as periods) | RMT p. 47 | REAL | Downloads a file |
| File > Copy to Clipboard | RMT, Copy Search Results | REAL | |
| File > Print | RMT | GRAYED | Browser; no printer queue |
| Settings > Fonts (Small / Medium / Large) | RMT | REAL | |
| Settings > Display Options, Save Settings | RMT | GRAYED | Display Options is the map's (see below); settings are kept in the browser automatically |
| Modifications (Local Modification History, Global Modifications) | RMT, Change Route Records | GRAYED | Read only, and the history is not published |
| Reports (Changes for Next Cycle, Traversed Center Changes, Route Code Changes, Warnings) | RMT, Reports | GRAYED | Need the staging database |
| Which menu holds Database Summary, the layouts and the tool list | RMT chapter titles | APPROX | The guide names these functions; their menu placement here is our reading of the figures |
| Help > Database Summary | RMT, Database Summary | APPROX | Shows record counts and the time our copy of each file was loaded, not the chart cycle's effective dates (not in the files) |
| Banner "LOADED hhmmZ" | none | OURS | When our copy of the file was fetched; the real banner shows the database cycle |

## RMT Map

| Feature | Source | Status | Notes |
|---|---|---|---|
| Separate map window (TabFrame layout) | RMT, The RMT Map | REAL | Workstation app `rmtmap`; `/tfm/rmt/map` |
| Map drawing itself | none | APPROX | The TSD scope (Lambert conformal, our TSD colors) with no flights. The RMT map's own projection and colors are not reproduced |
| Send to Map: selected records drawn, each in its own color, labeled | RMT p. 47, p. 59 | REAL | Up to 25 routes per send; routes resolved through NASR (`/api/tfm/route-resolve`) |
| View > Clear Routes | RMT, Remove Routes from the Map | REAL | |
| View > Reset Map, Move/Zoom, Show Map Item | TSD RM | APPROX | Borrowed from the TSD scope |
| Settings > Display Options | RMT, Map Display Options | APPROX | Opens the TSD's Overlays dialog |
| Range Rings | RMT, Adding Range Rings | REAL | |
| Routes kept between sessions | none | OURS | Stored in the browser (`rmt.map.v1`), last 200 |
