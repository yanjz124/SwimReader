# SwimReader

Real-time FAA SWIM (System Wide Information Management) data platform. Ingests live data from **five**
FAA SCDS feeds over Solace messaging — **SFDPS** (en-route flight data), **STDDS** (terminal: TAIS/STARS,
TDES/TDLS, SMES/ASDE-X), **TFMS** (traffic flow), **ITWS** (terminal weather), and **TFDM** (terminal
surface / departure management) — parses/normalizes them, and serves the result through a suite of
ATC-style displays, data explorers, a route/dispatch finder, a cross-source "track a flight" aggregator,
and a Telegram bot.

**Deployment note:** the public deployment is intentionally minimal and **login-gated** (personal use, not
public redistribution — see the FAA LADD/TOS discussion in memory). Env-driven host-scoped HTTP Basic Auth
(`SWIM_GATE_HOST`/`USER`/`PASS` in Program.cs) gates one public hostname; unset = open (local use). All
frontends share the ERAM-yellow dark theme; the home page carries a cover title, not "FAA SWIM".

## IMPORTANT: Reference Documentation

**Before implementing any ERAM display feature, command, or behavior, ALWAYS read `docs/crc-eram-reference.md` first.** This is the authoritative CRC/vNAS ERAM specification with screenshots. It covers targets, tracks, data blocks, commands, toolbars, NEXRAD, GeoMaps, and all display elements. Images are saved locally in `docs/img/eram/`. This reference should be consulted even after context resets or memory loss — the file is always available in the repository.

**Before implementing any ASDE-X display feature, command, or behavior, ALWAYS read `docs/crc-asdex-reference.md` first.** This is the authoritative CRC/vNAS ASDE-X specification with screenshots. It covers targets, data blocks, safety logic, display control bar, commands, and all ASDE-X display elements. Images are saved locally in `docs/img/asdex/`.

**Before implementing any STARS display feature, command, color, or behavior, ALWAYS read `docs/crc-stars-reference.md` first.** This is a curated local capture of the authoritative CRC/vNAS STARS docs (https://docs.virtualnas.net/crc/stars/) — covers target/position symbols, data blocks (LDB/PDB/FDB), ownership colors, STCA/CA logic, special purpose codes, handoffs, and point outs. Match it exactly; if a detail is missing, fetch the live page and add it. This complements the DGScope WPF source in `../scope/` — use the source for rendering/algorithm details, the docs for user-facing behavior and appearance.

**Real FAA manuals behind each replica: `docs/real-world-references.md`.** It lists which FAA manual and section each simulated tool follows (STARS, ERAM, EDST, ASDE-X, FDIO, TGUI/PGUI/IDST, FSM, advisories, TSD, RT-FSA, POET, TFDM, the TMU workstation) and where the private searchable reference library lives: `/mnt/project-files/reference-library` (project files, private, not in the repo; also on the user's PC at `D:\Downloads\TMU\_Reference Library`). Start at `INDEX.md` or run `python search.py "query"`. Per the user's standing rule, real manuals win over CRC/vatflow where they differ. **Never commit any of that folder's content** (manuals, extracts, screenshots) to this repo; cite by document title and section.

**Every replica feature is traced in `docs/fidelity/`** (one ledger per replica, indexed in its README; FDIO's is `docs/fdio/REFERENCES.md`). Each row names the real source by title and section, or gives the reason it deviates: CRC is newer, the owner chose, the feed lacks the data (gray the real control out rather than hide it), or it is ours. Owner's rule (2026-12-20): nothing invented without a documented reason. **Any change to a replica updates its ledger in the same PR**, and a new replica page (`<html data-sim>` or a scope) needs a ledger row in the index or `FidelityLedgerTests` fails.

**Supplementary ERAM command reference: `docs/eats-computer-commands.md`** (text extraction of `docs/eats-computer-commands.pdf`, the eATS simulator manual). Less authoritative than the CRC reference — CRC governs when they disagree — but very good coverage of classic NAS/ERAM CRD command formats (FP, AM field amendments, QF/QU/QL/QQ/QZ/QP/QD/CO/SR, quick-action keys, field-10 route amendments). Ignore its eATS-only simulation commands (`XX …`). Useful for command forms CRC doesn't document, e.g. `QL <airport>` (Quick Look by destination, additive up to 5) and `QD dddBddd` altitude limits.

## Topic notes (`docs/notes/`)

**This file is the index; the detail lives in `docs/notes/`, one file per subject.** Before working
on a subject, read its note: each records what was measured, what broke and why, and the rules a
change must keep. **New findings go in the subject's note, not here.** Add a row below when you
start a new note. (Split out of this file on 2026-12-21, when it had grown to 459 KB; the text was
moved, not rewritten, so `git log -p docs/notes/<file>` and the history of this file before that
date hold the same material.)

| Subject | Note |
|---|---|
| One session can't drain SFDPS — run several (`SFDPS_FLOWS`) | [`feed-flows-and-lag.md`](docs/notes/feed-flows-and-lag.md) |
| What SWIM sends that we do not use, and one-minute weather | [`swim-coverage.md`](docs/notes/swim-coverage.md) |
| Feed Health (`GET /api/feed`) | [`feed-health.md`](docs/notes/feed-health.md) |
| SFDPS Data Pipeline (SwimServer) | [`sfdps-pipeline.md`](docs/notes/sfdps-pipeline.md) |
| ERAM Scope Display (`eram.html`) | [`eram-scope.md`](docs/notes/eram-scope.md) |
| ASDE-X Display (SwimServer) | [`asdex-scope.md`](docs/notes/asdex-scope.md) |
| TDLS Display (SwimServer) | [`tdls-display.md`](docs/notes/tdls-display.md) |
| NEXRAD in replay — two scopes, two sources, no stored weather | [`nexrad-replay.md`](docs/notes/nexrad-replay.md) |
| vNAS adaptation: video maps, and surviving a rename | [`vnas-adaptation-and-stars.md`](docs/notes/vnas-adaptation-and-stars.md) |
| The scratchpad collector (`/scratchpads`) kept only the latest value | [`scratchpads.md`](docs/notes/scratchpads.md) |
| The fused NAS index — one airplane once, across SFDPS + STARS + ASDE-X | [`nas-fusion.md`](docs/notes/nas-fusion.md) |
| The NAS map (`/nas`) | [`nas-map.md`](docs/notes/nas-map.md) |
| Traffic heatmap (`/heatmap`) | [`heatmap.md`](docs/notes/heatmap.md) |
| The home page rate was a lifetime average | [`home-page-rate.md`](docs/notes/home-page-rate.md) |
| Handing a flight to SimBrief / VATSIM | [`simbrief-vatsim.md`](docs/notes/simbrief-vatsim.md) |
| TDLS clearance delivery position (`/tdls/{airport}/position`) | [`tdls-position.md`](docs/notes/tdls-position.md) |
| Tower information display (`/ids/{airport}`), shelved (page off, code kept) | [`ids.md`](docs/notes/ids.md) |
| TDLS History Search (all days, by callsign) | [`tdls-history-search.md`](docs/notes/tdls-history-search.md) |
| FDIO Display (SwimServer) — no longer served; `/fdio` is now the strip printer | [`fdio-old-viewer.md`](docs/notes/fdio-old-viewer.md) |
| Track a Flight (SwimServer) | [`track-a-flight.md`](docs/notes/track-a-flight.md) |
| STDDS Data Pipeline (SwimReader.Server) | [`stdds-pipeline.md`](docs/notes/stdds-pipeline.md) |
| ERAM sectorization: vNAS Fixed Airspace Volumes beat the KML | [`eram-sectorization-favs.md`](docs/notes/eram-sectorization-favs.md) |
| KML Sector Boundaries (legacy — see FAVs above) | [`kml-sectors.md`](docs/notes/kml-sectors.md) |
| TBFM metering → ERAM STA / DELAY RDBs (needs its own subscription) | [`tbfm.md`](docs/notes/tbfm.md) |
| Airport demand vs capacity (`/tfm/demand`) | [`tfm-demand-fsm.md`](docs/notes/tfm-demand-fsm.md) |
| Demand vs. capacity after the fact (`/tfm/review`) | [`demand-review.md`](docs/notes/demand-review.md) |
| Sector load (`/tfm/sectors`) | [`sector-load.md`](docs/notes/sector-load.md) |
| ATCSCC advisories (`/tfm/advisories`) | [`atcscc-advisories.md`](docs/notes/atcscc-advisories.md) |
| EDST lists (`/eram/edst`) | [`edst.md`](docs/notes/edst.md) |
| FDIO strip printer and terminal (`/fdio`) | [`fdio.md`](docs/notes/fdio.md) |
| Departure queue / Surface Manager (`/tfdm/{apt}/queue`) | [`tfdm-surface-manager.md`](docs/notes/tfdm-surface-manager.md) |
| D-ATIS (`DatisStore`, `/api/datis`) | [`datis.md`](docs/notes/datis.md) |
| APDS runway visual range and ISMC link status | [`apds-rvr-ismc.md`](docs/notes/apds-rvr-ismc.md) |
| ITWS: only PHL has the alerting products (queue subscription, not a bug) | [`itws.md`](docs/notes/itws.md) |
| NOTAMs from SWIM (`NotamBridge`, `/api/notams`, EDST NOTAMS view) | [`notams.md`](docs/notes/notams.md) |
| Airline intel: per-fleet utilization, destinations and routes | [`airline-intel.md`](docs/notes/airline-intel.md) |
| Airport research (`/airports`) | [`airport-research.md`](docs/notes/airport-research.md) |
| POET Map flown tracks, from the ERAM replay recording | [`poet-map.md`](docs/notes/poet-map.md) |
| Flight history search — what's indexed decides what's findable | [`flight-history-search.md`](docs/notes/flight-history-search.md) |
| Airport Operations board (`/airport/{id}`) | [`airport-ops-board.md`](docs/notes/airport-ops-board.md) |
| The ERAM scope's opening snapshot (why it used to take forever) | [`eram-snapshot-size.md`](docs/notes/eram-snapshot-size.md) |
| The SYSTEM group is operator-only (`LaddService.OperatorView`) | [`operator-only-system-group.md`](docs/notes/operator-only-system-group.md) |
| The home page (`/`) lists entry points, not every page | [`home-page.md`](docs/notes/home-page.md) |
| Live Client Count (`/api/system`) | [`live-client-count.md`](docs/notes/live-client-count.md) |
| API Reference (`/api-docs`) | [`api-reference.md`](docs/notes/api-reference.md) |
| Installable app: PWA + Android shell (`mobile/`) | [`pwa-android.md`](docs/notes/pwa-android.md) |
| Deployment on the Raspberry Pi: host, services, auto-deploy, logging, Cloudflare | [`deployment-pi.md`](docs/notes/deployment-pi.md) |
| Moving to the PC server: checklist, and why no x64 build is needed | [`server-move.md`](docs/notes/server-move.md) |
| Replay recording and playback: storage, crash safety, seek, pacing, the replay clock | [`replay.md`](docs/notes/replay.md) |

## Architecture Overview

```
                    ┌─────────────────────────────────┐
                    │     FAA SWIM (Solace Broker)     │
                    │  STDDS VPN        FDPS VPN       │
                    │  (TAIS,TDES,      (SFDPS FIXM    │
                    │   SMES,APDS,       en route       │
                    │   ISMC)            flight data)   │
                    └───────┬───────────────┬───────────┘
                            │               │
              ┌─────────────▼──┐    ┌───────▼──────────────────┐
              │  SwimReader     │    │  SwimServer               │
              │  Server         │    │  (standalone, self-      │
              │  (STDDS pipe)   │    │   contained Solace →     │
              │                 │    │   WebSocket bridge)      │
              │  SCDS → Parse → │    │                          │
              │  EventBus →     │    │  Parses FIXM XML inline  │
              │  Adapters →     │    │  FlightState management  │
              │  WebSocket      │    │  WebSocket broadcast     │
              └──┬──────────┬──┘    └──┬────────────────┬──────┘
                 │          │          │                │
           ┌─────▼───┐  ┌──▼────┐  ┌──▼─────┐   ┌─────▼──────┐
           │ DGScope  │  │ Future│  │ ERAM   │   │ Flight     │
           │ /dstars  │  │ FIDO  │  │ Scope  │   │ Table      │
           │ clients  │  │ Strips│  │eram.html   │index.html  │
           │ :5000    │  │       │  │ :5001  │   │ :5001      │
           └──────────┘  └───────┘  ├────────┤   └────────────┘
                                    │ ASDE-X │
                                    │ TDLS   │
                                    │ :5001  │
                                    └────────┘
```

### Data Sources (Parsers)
- **SFDPS** — En route flight data (FIXM XML) — parsed inline in `SwimServer/Program.cs`
- **STDDS** — Terminal automation data (TAIS, TDES, SMES, APDS, ISMC) — `SwimReader.Parsers` (DGScope path) and inline bridges (`AsdexBridge`/`TdlsBridge`/`TaisBridge`) in SwimServer
- **TFMS** — Traffic Flow Management data (flights, TMIs, FCAs, airport configs) — `TfmsBridge`
- **ITWS** — Integrated Terminal Weather System (winds, microbursts, storms, lightning) — `ItwsBridge`
- **TFDM** — Terminal Flight Data Manager (**ems3** / VPN `TFDM`): surface/departure management — per-flight
  off-block/TOBT, TSAT, runway, ramp spot, taxi estimates, dep sequence, APREQ, reportable delay; airport
  info (queues, demand, active runway config, AAR/ADR rates, closures); terminal TMRs — `TfdmBridge`.
  Surface-only (no route/type — links to SFDPS by callsign). SMP/Operational-Metrics services exist but
  aren't subscribed on the current queue.

### Frontends / API Services
- **NAS Map** (`/nas`) — the whole country as one fused picture: SFDPS + STARS + ASDE-X, one entity
  per airframe, viewport-bounded delta stream, per-class symbols, color by class/altitude/energy,
  ARTCC and ERAM sector boundaries, NEXRAD, and TBFM/TFDM flow restrictions
- **ERAM Scope** (`eram.html`) — Leaflet + Canvas radar display with ERAM-style data blocks
- **Flight Table** (`/flight-table`) — Tabular real-time flight explorer with filtering, pinning, detail panel; the panel carries ICAO FPL, SimBrief (with an airframe/type/variant picker), VATSIM prefile, FlightAware and TDLS history
- **DGScope Server** (`/dstars/{facility}/updates`) — HTTP streaming + WebSocket for DGScope radar clients
- **ASDE-X Directory** (`/asdex`) — Airport grid with live track counts, click-through to scope
- **ASDE-X Scope** (`/asdex/{airport}`) — Leaflet map with live surface targets, data blocks, 1s updates; `OFFSET` in the status bar auto-places data blocks so they stop overlapping (see Auto Offset below)
- **TDLS Directory** (`/tdls`) — Airport grid with CPDLC clearance/departure message counts
- **TDLS Detail** (`/tdls/{airport}`) — Aircraft list + CPDLC message history with timestamps
- **FDIO** (`/fdio`) — Flight strip printer, strip bays and FDIO terminal for a tower, TRACON or ERAM sector (see FDIO strip printer below). The two-panel flight plan viewer described under "FDIO Display" below is no longer served at this path.
- **TAIS Directory** (`/tais`) — Facility grid with live track counts, click-through to detail
- **TAIS Detail** (`/tais/{facility}`) — Terminal radar track table with search, sort, frozen filter, expandable detail
- **Track a Flight** (`/track`, `/track/{callsign}`) — Mobile-first single-callsign aggregator across every source (SFDPS, TFMS, EDCT, TDLS, TAIS/STARS, ASDE-X); polls `/api/track/{callsign}`
- **TFDM Boards** (`/tfdm`, `/tfdm/{airport}`, `/tfdm/{airport}/queue`) — Terminal surface/departure boards: per-airport live board (WS) with off-block/TSAT/runway/spot/taxi/sequence/delay, proposed-vs-active state, sortable columns + wildcard filter, and an info strip (config/AAR-ADR/closures/queues/gridlock/demand/TMRs). Directory sorted alphabetically.
- **TBFM Boards** (`/tbfm`, `/tbfm/{airport}`, `/tbfm/center/{ctr}`) — time-based metering: a
  directory of metered airports and the 20 center TBFM systems, one airport's arrival board (hold
  assigned, runway/point STA vs ETA, the per-center metering chain behind each flight, AAR), and one
  center's meter points with its adaptation drawn on a map (meter fixes as points, MFA/OMA/OOA arcs
  as real arc segments).
- **Departure Spacing Program** (`/dsp/{apt}`) — period replica of the retired PHL DSP tower screen (2017 photos): flight list with CAF / R01 clearance status from TDLS, runway lists from TFDM, and the flight information dialog with its pit strip (amended route in red). Read only: Advance, Insert, Swap, Gate Hold and Edit Rwy are grayed. Ledger `docs/fidelity/dsp.md`.
- **Airport Operations** (`/airport`, `/airport/{id}`) — Tower-style field board: wind on a compass rose with NASR runways to scale, head/crosswind per runway end, altimeter/density altitude/RH/ceiling/visibility, 6-hour trend, raw METAR, and the D-ATIS split into weather / runways / NOTAMs
- **Route Finder / Dispatch** (`/dispatch`) — Search persisted flight history by route/airline/aircraft type → real callsign, filed route, cruise, airframe, gate; deep-links each into **SimBrief** (airframe/type/variant picker), **VATSIM prefile** and **FlightAware**. `/api/dispatch/search`.
- **Airport Research** (`/airports`, `/airports/{code}`) — the airline research index turned around: one airport, every carrier's flying in and out of it. Directory grouped by hub size; per airport a route map, airline and fleet-type filters that apply to every tab, carrier share, fleet mix, and an hour-of-day bank chart in local time. `/api/airports/research[/{code}]`. See Airport research below.
- **Telegram bot** (`TelegramBridge`, `@swimffbot`) — Follow a flight over inflight "free-messaging" wifi: send a callsign for the same cross-source status the Track page shows; `/sub` pushes updates on meaningful state change. Enabled when `TELEGRAM_BOT_TOKEN` is set. Its TFMS lines (route fallback, status/ETD/ETA, NAS entry fix, centers ahead) are what an inbound international leg shows before SFDPS has it at all — see the Track a Flight section. `GET /api/debug/telegram/{callsign}` returns the exact text the bot would send, so it can be checked without a token.
- Future: strips, etc.

## Project Structure

```
src/
  SwimReader.Core/            Domain models, events, IEventBus (channel-based fan-out)
  SwimReader.Parsers/         STDDS XML parsers (TAIS, TDES, SMES, APDS, ISMC)
  SwimReader.Scds/            Solace SWIM SCDS connection manager (hosted service)
  SwimReader.Server/          ASP.NET Core server — DGScope adapter, adsb.fi enrichment
    Adapters/                   DgScopeAdapter, TrackStateManager, Dstars JSON models
    AdsbFi/                     adsb.fi integration (callsign enrichment, military injection)
    Controllers/                DstarsController (HTTP stream + WebSocket)
    Streaming/                  ClientConnectionManager (facility-scoped broadcast)
tools/
  SwimReader.SfdpsExplorer/           Console tool — raw SFDPS FIXM message inspection
  SwimServer/                          Standalone web server — SFDPS+STDDS → WebSocket → ERAM/ASDE-X
    Program.cs                          All server logic: Solace (FDPS+STDDS), FIXM parsing, WebSocket, REST
    AsdexBridge.cs                      STDDS/SMES ingestion, AsdexTrack state, WS broadcast (ASDE-X)
    TdlsBridge.cs                       STDDS/TDES ingestion, CPDLC + departure state, WS broadcast (TDLS)
    wwwroot/
      eram.html                         ERAM radar scope (single-file: HTML + CSS + JS)
      index.html                        Flight data table (single-file: HTML + CSS + JS)
      asdex.html                        ASDE-X airport directory (single-file: HTML + CSS + JS)
      asdex-airport.html                ASDE-X airport scope / Leaflet map (single-file: HTML + CSS + JS)
      tdls.html                         TDLS clearance directory (single-file: HTML + CSS + JS)
      tdls-airport.html                 TDLS airport detail — aircraft list + CPDLC messages
      fdio.html                          FDIO flight plan viewer — accordion rows + revision history
      handoff-codes.json                Facility handoff display code mappings (H/O/K suffixes)
      destination-codes.json            Per-ARTCC single-letter destination airport codes
      ERAMv110.ttf                      ERAM font for authentic ATC display
  SwimReader.MessageCapture/          Console tool — captures raw STDDS XML to files
deploy/
  deploy.sh                           Smart deploy — only restarts on backend changes
  check-deploy.sh                     Git polling script for auto-deploy timer
tests/
  SwimReader.Core.Tests/              xUnit tests for core domain
  SwimServer.Tests/                   xUnit tests for SwimServer (TBFM parser so far); InternalsVisibleTo
```

## Tech Stack

- .NET 10, ASP.NET Core
- Solace messaging (`SolaceSystems.Solclient.Messaging` 10.28.3) — connects to FAA SWIM broker
- Leaflet.js + HTML5 Canvas — radar map display
- ERAM font (`ERAMv110.ttf`) — authentic ATC typography
- WebSocket — real-time browser streaming
- System.Threading.Channels — async backpressure (bounded, drop-oldest)
- System.Xml.Linq — STDDS/FIXM XML parsing
- System.Text.Json — JSON serialization

## Running

### Setup credentials (one-time)
```bash
# Copy .env.example to .env at repo root and fill in your credentials
cp .env.example .env
# Edit .env with your SFDPS, STDDS, and optional ADS-B API keys
```

### SFDPS ERAM (radar display + flight table)
```bash
cd tools/SwimServer
dotnet run
# ERAM scope:   http://localhost:5001/eram.html
# Flight table: http://localhost:5001/index.html
```

### SwimReader Server (STDDS mode, for DGScope)
```bash
cd src/SwimReader.Server
dotnet run
# DGScope connects to http://localhost:5000/dstars/{facility}/updates
```

## Environment Variables

### SFDPS (SwimServer)
| Variable | Description | Default |
|----------|-------------|---------|
| `SFDPS_HOST` | Solace broker URL | `tcps://ems2.swim.faa.gov:55443` |
| `SFDPS_VPN` | Solace VPN name | `FDPS` |
| `SFDPS_USER` | SWIM subscription username | (required) |
| `SFDPS_PASS` | SWIM subscription password | (required) |
| `SFDPS_QUEUE` | Solace queue name | (required) |
| `SWIM_FEED_HOST` | Host that may consume the live SWIM queues (see below) | (unset = no guard) |
| `SWIM_ALLOW_SHARED_QUEUE` | `1` overrides the guard for a deliberate local live session | (unset) |

### STDDS (SwimReader.Server AND SwimServer)
Both services read these variables. SwimReader.Server also accepts them via `appsettings.json` section `ScdsConnection`.
| Variable | Description | Default |
|----------|-------------|---------|
| `SCDSCONNECTION__HOST` | Solace broker URL | `tcps://ems2.swim.faa.gov:55443` |
| `SCDSCONNECTION__MESSAGEVPN` | Solace VPN | `STDDS` |
| `SCDSCONNECTION__USERNAME` | SWIM username | (required) |
| `SCDSCONNECTION__PASSWORD` | SWIM password | (required) |
| `SCDSCONNECTION__QUEUENAME` | Solace queue | (required) |

| `SWIMSERVER_STDDS_QUEUE` | A second STDDS queue for SwimServer alone (`_USER`/`_PASS`/`_HOST`/`_VPN` optional, default to the above; set `_HOST` when the second subscription is on another broker) | (unset = share the queue above) |

**Note:** SwimServer uses `SCDSCONNECTION__*` vars for its `AsdexBridge` STDDS connection (separate Solace session from the FDPS session). If `SCDSCONNECTION__USERNAME` is empty, ASDE-X is silently disabled.

All services search upward for a `.env` file, so a single `.env` at the repo root covers everything. See `.env.example`.

## Only One Instance May Consume The Feed (`SWIM_FEED_HOST`)

**SCDS delivers over Solace queues, which are point-to-point: each message goes to exactly ONE
consumer.** Two instances bound to the same queue therefore *split* the stream rather than each
receiving all of it, and nothing reports an error — the deployed site just looks starved while the
laptop looks perfect. This bit us: a dev instance left running on a laptop halved the Pi's feed.

Measured on the Pi, 90-second windows, with and without a laptop instance on the same queue:

| | laptop off | laptop on | off again |
|---|---|---|---|
| position updates | 255.6/s | **146.8/s** | 247.5/s |
| refresh per flight | 9.6s | **16.1s** | 9.5s |
| median position age | 5s | **12s** | 7s |
| tracks past the scope's 26s coast threshold | 13.4% | **31.0%** | 14.2% |

At 16.1s the refresh is past the 12s radar cycle, so scans get missed: history dots go sparse and
tracks flip to coast. (The 13–14% baseline is not real coasting — those are flights still flagged
ACTIVE inside the 60-minute retention window, median age 33 min. Genuinely-just-quiet tracks are
~0.4%.)

**The guard:** `SWIM_FEED_HOST` names the host that owns the feed. Anywhere else the Solace
consumers don't start — pages, APIs, the flight cache and replay all still work, which is what local
UI work needs. It is fail-safe: unset means no guard, so a deployment that never sets it behaves
exactly as before. `SWIM_ALLOW_SHARED_QUEUE=1` overrides for a deliberate live session.

- `tools/SwimServer/Services/FeedGuard.cs` — canonical implementation and rationale; gates the SFDPS
  thread plus the ASDE-X/TFMS/TFDM/ITWS bridges. `stars.Start()` stays outside it: vNAS adaptation is
  an HTTPS poll, not a queue.
- `src/SwimReader.Scds/ScdsHostedService.cs` — same rule and env vars for the STDDS queue, so the
  DGScope/STARS service can't do it either.
- Visible in `GET /api/stats` as `liveFeed` / `feedBlocked`, and the home page shows **FEED OFF**
  (with the reason on hover) instead of a misleading "OFFLINE".

## Important Conventions

- Altitudes in SFDPS/STDDS are in **feet**; displayed as flight levels (FL360 = 36,000 ft)
- Altitude filter uses FL notation: Low FL 180, High FL 360 = 18,000-36,000 ft
- ICAO airport codes converted to FAA LIDs (KDCA → DCA) in server adapter
- Track colors: `#cccc44` (ERAM yellow), `#ff4444` (emergency red), `#555555` (boundary gray)
- SFDPS data rate: ~240 msg/sec, updating ~4000-7000 active flights at any time
- Each flight updates roughly every 12 seconds
- CID (Computer ID) is per-facility — each ARTCC assigns its own; stored in `computerIds` map, keyed
  by the publishing center (the **`centre`** attribute on `<flight>` — see below). `getCid()` only
  returns the selected facility's CID; foreign facility CIDs are never shown (matches real ERAM behavior)

### FIXM spells it `centre`, and renaming it silently deletes every CID
The attribute on the wire is literally `centre="ZID"`. FIXM is an international standard; that is
**their** contract, not our prose, and it is the one place in this repo where the house
American-spelling rule must not be applied. `AsdexBridge.cs` has the same exception for an AIXM key.

An American-spelling sweep (`6fa43a6`) renamed `flight.Attribute("centre")` to `"center"` and
rewrote the comment that warned against it, so the warning erased itself. `XElement.Attribute`
returns null for a name that isn't there, the code coalesced to `""`, and `state.ComputerIds[center]`
was never written for any flight. Measured on the live feed: **6,882 of 6,882 flights had
`computerIds: null`, and 100% of in-facility flights at every ARTCC sampled had no CID.**

**Nothing threw, and the scalar `ComputerId` kept working** — so the "All" view looked perfectly
normal and only a selected facility (the normal way to use the scope) was broken. That asymmetry is
what made it read as a display bug rather than a parse failure, and it is why the collision logic
below was the first suspect and the wrong one. `FixmContractTests` now fails in CI if either the
attribute spelling or the `ComputerIds[center]` keying changes.

The diagnostic that settled it in one step: dump a live WS snapshot and count
`computerIds` keys. All-null across every flight means the map was never populated (parse side);
a populated map with blanks means arbitration (the section below).

### CIDs collide, and presence breaks the tie
`computerIds` is a permanent per-flight **history**: an entry is kept for the life of the record
(60 min), so a flight that crossed ZDC an hour ago still carries ZDC's number long after ERAM
recycled it to someone else. At ~6K flights × up to 7 ARTCC CIDs there are **50-77 colliding CIDs per
center** at any instant — not an anomaly, the steady state.

So when two records claim one CID, `_buildCidCache()` gives it to whoever **this ARTCC is working**
(`controllingFacility`) or **still publishing** (`reportingFacility`); a record that has moved on
can't take the number off one that is here. Ties (two at-facility records, i.e. a stale sibling) fall
back to freshest `posAge`, and `_cidEligible()` keeps ghost records — cancelled, position-less, long
stale — from claiming anything at all.

**Don't arbitrate this by freshness.** `posAge` was the original rule and it cannot work: both records
are getting position updates every few seconds from their *current* centers, so the winner is
arbitrary and the loser's CID is blanked — which is exactly how live, in-facility targets ended up
with no CID (4-31 per center, ~153 total across 8 centers; 0 after the change).

A leftover entry nobody at the facility holds is left on display — it is simply this ARTCC's last CID
for that aircraft, in use by no one. The per-callsign union fallback (which rescues a CID living on a
sibling GUFI after a handoff) spans the same history, so `_cidHeldByOther()` vets it: a sibling GUFI
of the same callsign is the same airplane and still a legitimate rescue, a different aircraft is not.
- Frontends have no build step or framework: HTML plus classic scripts that share one global scope.
  A page's main script lives beside it as a `.js` file loaded with a **rooted** `src`
  (`<script src="/itws/itws.js">`), not inline: a rooted path still resolves when the route is
  `/aircraft` with no trailing slash, `AssetVersion` stamps it, and ESLint and the node tests can
  see it. Older pages still carry inline blocks; move one out when the page is next touched.
- **Shared helpers live in `shared/util.js` (`SwimUtil`)**: `esc`, `lid` (drops a leading K
  from a four-letter id only, so PANC stays PANC), `icao`, `hhmm`, `zulu`. About 40 pages still
  carry their own copies; switch a page over when it is next touched rather than copying again.
- **Movable windows use `shared/winmgr.js` (`WinMgr.makeMovable(el, {handle, key})`)**: drag by
  the title bar, kept on screen, raised on press, position remembered per key. Behavior only; a
  replica's look stays its own. About 18 pages still have their own drag code.
- **Network polls use `SwimLive.every(fn, ms)`** (`shared/live.js`, a drop-in for `setInterval`
  that returns a normal interval id). It skips ticks while the tab is hidden **or its TMU
  workstation window is minimized** (a minimized window is still a visible document, so plain
  visibility checks miss it; `TfmWs.isMinimized` answers, and the workstation calls
  `SwimLive._recheck()` on minimize/restore), then runs one catch-up tick when the page is seen
  again. A page using it loads `/shared/live.js` in its `<head>`. Clocks and render loops stay on
  `setInterval`. ERAM and EDST pages are not converted yet.

## Building

```bash
dotnet build SwimReader.sln
dotnet test
```

Individual projects:
```bash
dotnet build src/SwimReader.Server
dotnet build tools/SwimServer
```

Frontend module tests (node 20+, no dependencies): `npm run test:js` runs `tests/js/*.test.js`
with node's own runner, also in CI. They cover the pure modules that load in node
(`eram/stca.js`, `tbfm/tgui-model.js`, `tfdm/taxi-seq.js`, `shared/datis-parse.js`,
`tdls/pdc-parse.js`, `shared/auto-offset.js`, `ids/ids-model.js`, `eram/toolbar-model.js`, `asdex/targets.js`, `stars/emergency.js`, `stars/intrail.js`, `stars/history.js`, `stars/maps.js`, `tsd/tcf.js`, `tsd/rapt.js`, `tsd/sua-sched.js`,
`tsd/runway-layout.js`, `edst/templates.js`, `edst/reroute.js`, `tsd/overlays.js`, `tfm/poet-map.js`, `tfm/poet-mapov.js`, `tfm/poet-model.js`, `tfm/gif.js`);
`tests/js/load.js` loads one the way a page does and returns its global. A new pure module
gets a test file there.

## Deployment (Raspberry Pi), in brief

Full detail: [`docs/notes/deployment-pi.md`](docs/notes/deployment-pi.md).

- **Pi**: `ssh JY@JY5`, Debian 12 ARM64, 4 cores (CPU is the scarce resource), repo at
  `/home/JY/SwimReader`, credentials in its `.env`.
- **Services**: `sfdps-eram` (SwimServer, :5001, `tools/SwimServer`) and `swimreader-stdds`
  (SwimReader.Server, :5000). `sudo systemctl restart <unit>`, `journalctl -u <unit> -f`.
- **Auto-deploy**: `swimreader-deploy.timer` polls `origin/master` every 60 s and runs
  `deploy/deploy.sh`, which installs CI's Release build from the `pi-builds` release (falls back to
  building on the Pi) and restarts only when backend files changed. Frontend changes are live at
  once. Roll back with `deploy/rollback.sh swimserver|stdds`.
- **Public**: Cloudflare tunnel, `swim.vncrcc.org` to `127.0.0.1:5001`.
