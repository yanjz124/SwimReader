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
  tracks request builds up to two such hours (newest first) and returns `pendingHours` for the
  rest. The page re-asks every second while hours are pending.
- **The hour still being recorded is never indexed**, so a leg that landed in it comes back
  `partial` (drawn from what is indexed) and is asked for again every two minutes.
- **Matching**: same callsign, pieces overlapping 20 minutes either side of OFF..ON, and origin and
  destination equal (KJFK = JFK) where both sides have them, so the return leg of the same
  callsign is not drawn on top. Pieces are joined in time order.
- `Trk.FirstMs` is a field, not a property, so it is not serialized and the heatmap
  `CacheVersion` did not need a bump.
- LADD callsigns are stored with no callsign by the reduction, so they have no track; the endpoint
  also refuses a LADD callsign unless revealed, like `/api/tfm/postops`.
