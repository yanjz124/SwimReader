# STDDS Data Pipeline (SwimReader.Server)

## Message Flow
```
Solace STDDS queue → RawMessageEvent → ChannelEventBus → ParserPipeline
                                                              ↓
                                              Domain events (TrackPosition, FlightPlan, etc.)
                                                              ↓
                                                     ChannelEventBus
                                                              ↓
                                                     DgScopeAdapter
                                                              ↓
                                              ClientConnectionManager → DGScope clients
```

## STDDS Parsers
| Parser | Service | Produces |
|--------|---------|----------|
| `TaisMessageParser` | TAIS | `TrackPositionEvent` + `FlightPlanDataEvent` |
| `TdesMessageParser` | TDES | `DepartureEvent` or `FlightPlanDataEvent` |
| `SmesMessageParser` | SMES | `SurfaceMovementEvent` |
| `ApdsMessageParser` | APDS | Alert/planning events |
| `IsmcMessageParser` | ISMC | Information service events |

## Domain Events
All implement `ISwimEvent` (Timestamp, Source):
- `RawMessageEvent` — pre-parsed XML from SCDS
- `TrackPositionEvent` — position, altitude, speed, squawk, Mode S, facility
- `FlightPlanDataEvent` — callsign, airports, route, scratchpads, owner, handoff
- `DepartureEvent` — gate out, taxi start, takeoff times
- `SurfaceMovementEvent` — ASDE-X surface tracking (Airport, TrackId, Callsign, Squawk, AircraftType, TargetType, Position, AltitudeFeet, GroundSpeedKnots, HeadingDegrees, EramGufi, IsFull)

## SMES Data Pipeline (ASDE-X)

SMES publishes surface movement data from ASDE-X sensors at ~35 major US airports.

**Topic structure:** `SMES/all/false/{type}/{airport}/{tracon}`
| Type | Description | Root element |
|------|-------------|--------------|
| `AT` | All-targets batch | `<asdexMsg>` with `<positionReport>` |
| `AD` | ADS-B delta update | `<asdexMsg>` with `<adsbReport>` |
| `SE` | Surface event (subset) | `<asdexMsg>` with `<positionReport>` |
| `SH` | Safety logic hold bar | `<SafetyLogicHoldBar>` (ignored) |

**`<positionReport full="true">` fields (full reports):**
```xml
<positionReport full="true">
  <seqNum>224</seqNum>
  <time>2026-02-19T23:28:58.000Z</time>
  <track>238</track>           <!-- ASDE-X track number = TrackId -->
  <stid>121633</stid>
  <flightId>
    <aircraftId>UAL521</aircraftId>   <!-- callsign -->
    <mode3ACode>3112</mode3ACode>     <!-- squawk -->
  </flightId>
  <flightInfo>
    <tgtType>aircraft</tgtType>       <!-- aircraft / vehicle / unknown -->
    <acType>B738</acType>
    <wake>F</wake>
  </flightInfo>
  <position>
    <latitude>29.97787</latitude>
    <longitude>-95.17029</longitude>
    <altitude>1943.75</altitude>      <!-- feet MSL -->
  </position>
  <movement>
    <speed>197</speed>                <!-- knots -->
    <heading>270.25</heading>         <!-- degrees true, float precision -->
  </movement>
  <enhancedData>
    <eramGufi>KH757045K8</eramGufi>   <!-- links to SFDPS flight -->
  </enhancedData>
</positionReport>
```

**`<positionReport full="false">`** — only changed fields present; identity fields absent.

**`<adsbReport>` (AD messages)** — ADS-B updates; uses `<lat>`/`<lon>` (not `<latitude>`/`<longitude>`). `full="true"` reports carry rich identity data in `<enhancedData>` and `<descriptor>`:
```xml
<adsbReport full="true">
  <report><basicReport>
    <time>...</time>
    <track>1671</track>
    <position><lat>33.6438</lat><lon>-84.43643</lon></position>
  </basicReport>
  <mode3ACode><code>7275</code></mode3ACode>
  <acAddress>AC9ABC</acAddress></report>
  <descriptor><tot>aircraft</tot></descriptor>
  <enhancedData>
    <eramGufi>KT060616ui</eramGufi>
    <sfdpsGufi>us.fdps.2026-02-20T01:41:01Z.000/19/6ui</sfdpsGufi>
    <callsign>DAL1663</callsign>
    <departureAirport>KATL</departureAirport>
    <destinationAirport>KCHS</destinationAirport>
    <aircraftType>B739</aircraftType>
  </enhancedData>
</adsbReport>
```

AsdexBridge parses from AD messages: `eramGufi`, `callsign`, `aircraftType` (from `enhancedData`), `squawk` (from `mode3ACode/code`), and `tgtType` (from `descriptor/tot`). This enriches tracks that would otherwise appear as identity-less unknowns from partial position-only updates.

**Active ASDE-X airports (observed in SWIM):**
KATL, KBDL, KBOS, KBWI, KCLE, KCLT, KCVG, KDCA, KDEN, KDFW, KDTW, KEWR, KFLL, KHOU, KIAH, KJFK, KLAS, KLAX, KMCO, KMEM, KMIA, KMKE, KMDW, KMSP, KMSY, KORD, KPDX, KPHL, KPHX, KPIT, KPVD, KSAN, KSDF, KSEA, KSFO, KSLC, KSNA, KSTL, KTPA, PANC, PHNL

## Key Classes
- `ChannelEventBus` — bounded channels (10K) per subscriber, drop-oldest backpressure
- `TrackStateManager` — maps (ModeSCode, TrackNumber, Facility) → stable GUID; 5-min stale purge
- `ClientConnectionManager` — facility-scoped WebSocket/HTTP stream broadcast
- `DgScopeAdapter` — converts domain events to Dstars JSON (UpdateType 0/1/2)

## adsb.fi Integration (optional)
Configured in `appsettings.json` under `AdsbFi`:
- `CallsignEnrichmentService` — enriches STDDS tracks with callsigns from adsb.fi
- `MilitaryInjectionService` — polls for military aircraft in configured geofence areas
- Rate-limited with caching (hex: 5min TTL, geo: 30s TTL)
