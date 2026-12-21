# POET Map flown tracks (`/tfm/poet`, `POST /api/tfm/postops/tracks`)

The POET replica's Search Results Map (POET v2.2 User Guide pp. 120-146) draws each listed leg's
flown track. Ledger rows: `docs/fidelity/postops.md`. Drawing: `wwwroot/tfm/poet-map.js`
(`PoetMap`, pure parts tested in `tests/js/poet-map.test.js`); wiring in `tfm/poet.js`.

**Nothing new is recorded.** The positions are the ERAM replay recording's. The heatmap already
reads every closed ERAM hour once (`HeatmapRoutes.BuildHour`); that same pass now also keeps each
flight whole by GUFI (the heatmap splits it by center), one point a minute (ETMS track data is
once a minute too), and writes `flown-tracks/{yyyy-MM-ddTHH}.json.gz`: callsign to that hour's
pieces, each with origin, destination, first/last record time and points. `Services/FlownTracks.cs`.

- **History is replay's.** An index hour is deleted (at most hourly, on a request) once the replay
  budget has trimmed that ERAM hour, so the Map reaches exactly as far back as replay. The page's
  readout says where that is ("Flown tracks recorded ... to ..."), and counts legs that fall
  before it. With no recording at all, nothing is pruned.
- **Older hours are indexed on demand.** An ERAM hour reduced before this existed has heatmap
  caches but no index; `BuildHour` rebuilds it, the overnight preload treats it as unbuilt, and a
  tracks request builds one such hour (newest first), none while a build is running or the
  load average is past one per core, and returns `pendingHours` for the rest. The page re-asks
  every 5 s while hours are pending.
- **The hour still being recorded is never indexed**, so a leg that landed in it comes back
  `partial` (drawn from what is indexed) and is asked for again every two minutes.
- **Matching**: same callsign, pieces overlapping 20 minutes either side of OFF..ON, and origin and
  destination equal (KJFK = JFK) where both sides have them, so the return leg of the same
  callsign is not drawn on top. Pieces are joined in time order.
- `Trk.FirstMs` is a field, not a property, so it is not serialized and the heatmap
  `CacheVersion` did not need a bump.
- LADD callsigns are stored with no callsign by the reduction, so they have no track; the endpoint
  also refuses a LADD callsign unless revealed, like `/api/tfm/postops`.

## "POET is extremely laggy" (12-21, right after the Map went live)

Measured with 1,500 flights listed in one group (mock data, desktop Chromium): **a row click took
208 ms**, of which 135 ms was rebuilding the whole results table and ~25 ms reprojecting every track
point for the map. The table had been rebuilt on every selection change since before the Map;
the Map made each click do more on top. Now a selection only restyles rows (`showSel`), rows share
one delegated listener instead of two each, and each track is projected once (`xyOf`, a WeakMap
on the point array): **39 ms with the Map, 12 ms without**. Server side, the parsed index of the
last six hours is kept in memory (`FlownTracks.Read`), since every opened group asked for the same
hours again and an hour is every flight in the NAS; and on-request indexing dropped from two hours
to one, skipped while the Pi is busy, so an open POET page cannot keep a core reducing recordings.

## Airspace-based searches and volume charts (12-21)

- **Index v2.** `flown-tracks/{hour}.v2.json.gz` adds, per piece, the owner of each point (`Ow`
  list, `Oi` index per point: `ZDC` or `ZDC/32`, ERAM's controlling facility and sector) and the
  seconds from `F` of each point (`T`). Owners and times live on `Trk` only for the whole-flight
  copy (`Ts` is a field, not serialized, so heatmap caches are unchanged).
- **Old hours are rebuilt, not migrated.** A v1 file still draws on the Map (`Read` falls back to
  it), but `Has` answers only for v2, so the overnight preload and on-request builds redo each hour
  once. Sector and center searches skip a v1 hour until it is rebuilt; fix and area searches use
  it, with point times spread evenly from `F` to `L`.
- **`PoetAirspace`** runs the four searches and the volume charts. Sector keys drop leading zeros
  on both sides (`ZOB048` = `ZOB/48`), and an owner sent as `ZOB/ZOB48` is read as `ZOB/48`.
  Volume = for each minute, the number of flights whose point at or before it (within 5 minutes)
  was owned by the airspace; each bin shows its largest minute.
- **24 hours per search or chart**, because each hour parses a whole NAS hour of tracks. The
  `/api/tfm/postops` response's `airspace` block says how many hours were pending or not recorded;
  a response with pending hours is not cached.
- **Results join on post-ops legs**: callsign, airports where both sides have them, and the leg's
  `FlownTracks.Window` holding the first crossing time. Overflights the post-ops recorder never
  closed are not listed.

## FCA/FEA history (`fca-history/`)

TFMS sends FCAs and FEAs only while they are live, and `TfmsBridge` forgets them when they
expire, so POET's FCA/FEA viewer and FCA searches had nothing to read. `Services/FcaHistory.cs`
now appends each changed definition (signature dedupe that ignores the Updated time) to one JSONL
file a day from the TFMS purge timer, kept 90 days. `AsOf(id, at)` gives the definition in force
at a time; the FCA airspace searches turn it into an area spec with its floor and ceiling as the
altitude band, and a flow-constrained line counts a crossing. Nothing before the first recorded
day can be found. `GET /api/tfm/postops/fca?name&from&to` backs the viewer (31 days, 500 rows).

## Filed routes and the Distance metric

Post-ops legs now carry the SFDPS filed route (`OriginalRoute`, else `Route`), the latest amended
route when it differs, the filed and flown lengths in NM, and the centers the filed route passes
through (`ArtccBounds` over `wwwroot/ARTCC_BOUND.geojson`). All of it is computed in the post-ops
join when the leg closes (`PostOpsRoutes` in Program.cs), so it costs one NASR resolve per leg.
Flown distance is accumulated on `FlightState.AccumulateFlown` at every SFDPS position (one
haversine per update); a flight restored from the snapshot after a restart has no first position
and gets no flown distance, and `PostOpsReport.Distance` drops any track under 70% of the filed
length. Legs closed before this change have no routes: the filed-route search fields cannot find
them, but `POST /api/tfm/postops/routes` falls back to flight history (`flight-history/`, same
callsign and airports, nearest after ON) so their Routing Information tab and Map filed route still
draw. The same endpoint returns the flight-history SFDPS messages for the Message History tab.

## Map overlays (`tfm/poet-mapov.js`)

The overlay rows, Display Options, grid, range rings, Show Overlay Elements, the Playbook/CDR/FCA
query windows and Save/Load Map Settings live in `poet-mapov.js`; `poet-map.js` calls
`ov.paint` inside `paintBase`, and `ov.key()` is part of the base image's cache key (it carries a
data version that rises whenever an overlay fetch lands, so a late load redraws). Data is fetched
on first use and shared by every map on the page: NASR airports/fixes/navaids/airways, vNAS FAV
sectors per ARTCC and stratum (only the centers in view, or the ones a filter names), Playbook
plays, CDR rows, preferred routes (only for airports named in the Pref Routes filter), and FCA
history. Route text is resolved through `/api/tfm/route-resolve`, at most six at a time, cached
per orig|route|dest. All of it is today's adaptation, not the one in force on the flights' day.
The map's Ctrl keys stop propagation: POET's main window also listens on window, where Ctrl+O
opens a search and Ctrl+S saves one.
