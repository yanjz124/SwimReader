# FDIO Display (SwimServer) — no longer served; `/fdio` is now the strip printer

The FDIO (Flight Data Input/Output) page provides a two-panel flight data explorer. Left panel: sortable, filterable flight table. Right panel: detail view with two tabs (Flight Plan and Events). Reuses the existing SFDPS WebSocket and REST infrastructure.

## Architecture
- **Data source**: existing `/ws` WebSocket (snapshot + batch + remove + stats)
- **Detail/events**: on-demand `GET /api/flights/{gufi}` when flight is selected (auto-refreshes every 3s)
- **Raw XML**: on-demand `GET /api/event-xml/{eventIndex}/{gufi}` for viewing FIXM XML per event
- **No deduplication**: all GUFIs shown, even duplicate callsigns from different ARTCCs

## Page Layout (`fdio.html`)
- **Top bar**: FDIO title, connection status, flight count + message rate
- **Filter bar**: search box (callsign/CID/airport/type/squawk/route/remarks), status filter, facility dropdown, flight rules filter
- **Left panel**: sortable flight table — callsign, type, dep, arr, altitude, interim, rules, sector, squawk, DL (CPDLC), status
- **Right panel** (440px, collapsed by default): opens on flight click
  - **FLIGHT PLAN tab**: organized sections — Identity, Flight Plan, Route, Altitude, Position, Ownership, Beacon, Clearance, Datalink, Times, TMI/Navigation
  - **EVENTS tab**: all SWIM events newest-first, TH/HZ grouped into collapsed "N position updates" markers, click non-TH event to expand and view syntax-highlighted raw XML (lazy-loaded)

## Event Storage
- **FlightEvent** has `RawXml` property (`[JsonIgnore]` — excluded from cache/WS serialization)
- Raw XML stored for all non-TH/HZ events (TH = 65% of traffic; skipping saves ~175MB RAM)
- **`_allEvents`**: unbounded list per flight (all events since first seen), alongside the existing `_events` ring buffer (50 max)
- **ToDetail()** returns full `_allEvents` with `index` and `hasXml` fields

## Event Log Enhancement
`BuildEventSummary()` for FH (flight plan update) messages generates enriched summaries including aircraft type, origin-destination, altitude, and STAR — e.g., `"FP: B738 KDFW-KJFK FL360 LENDY6"`.

## Event Source Color Coding
| Source | Color | Description |
|--------|-------|-------------|
| FH | white | Flight plan update (enriched summary) |
| OH/HP/AH/HU/HX | blue | Handoff events |
| LH | orange | Interim altitude |
| PT/HT | purple | Point-out events |
| CL | red | Cancellation/clearance |
| TH/HZ | dim gray | Position updates (grouped in UI) |
| BA/RE | gray | Beacon code events |

## Flight History Persistence
When flights are purged from memory (>60 min stale), their complete state + all event summaries are saved to disk:
- **Path**: `flight-history/YYYY-MM-DD.jsonl` (one JSON line per flight)
- **Content**: gufi, callsign, origin, destination, aircraftType, all event summaries (no raw XML on disk)
- **Budget**: 14 GB max (2 GB headroom from 16 GB Pi budget), ~49 MB/day, ~320 days retention
- **Cleanup**: hourly timer deletes oldest daily files when total exceeds budget
- **APIs**: `GET /api/history?q=&date=` (search), `GET /api/history/dates` (list available dates)
