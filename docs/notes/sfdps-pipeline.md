# SFDPS Data Pipeline (SwimServer)

## Message Flow
```
Solace FDPS queue → Raw XML → ProcessFlight() → FlightState (ConcurrentDictionary)
                                                      ↓
                                              BroadcastUpdate() → WebSocket clients
                                                      ↓
                                              eram.html / index.html (browser)
```

## SFDPS Message Types (source attribute)
Discovered from raw NAS FIXM data analysis (500 messages, ~11 seconds, Feb 2026).

**Implemented:**
| Source | Frequency | Description | Key Data |
|--------|-----------|-------------|----------|
| `TH` | ~3247/500 | Track history (batched position updates) | Position, altitude, speed, velocity |
| `OH` | ~97/500 | Ownership/handoff update | Handoff event (INITIATION/ACCEPTANCE/RETRACTION), receiving/transferring units |
| `HZ` | ~63/500 | Heartbeat/position update | Position only (`assignedAltitude` = Mode C, **skipped**) |
| `HP` | ~61/500 | Handoff proposal | Initiates handoff to receiving sector |
| `HX` | ~58/500 | Handoff execution (route transfer) | Route transfer between facilities |
| `AH` | ~40/500 | Assumed/amended handoff (/OK forced) | Forced handoff acceptance, sets HandoffForced flag |
| `LH` | ~18/500 | Local handoff / interim altitude event | Sets/clears interim altitude (`@nil="true"` = clear) |
| `FH` | ~15/500 | Full flight plan update | Canonical state snapshot: aircraft desc, route, altitude |
| `CL` | ~10/500 | Flight plan cancellation/clearance | Flight removal/cleanup |
| `HU` | ~7/500 | Handoff update | Updates handoff state during transition |
| `PT` | ~3/500 | **Point-out** | `<pointout>` with `originatingUnit` + `receivingUnit` (inter-facility) |
| `HT` | ~4/500 | **Handoff transfer with point-out** | `<pointout>` element (intra-facility point-outs) |
| `NP` | rare | New flight plan | New flight entry |
| `BA` | ~1/500 | Beacon code assignment | `<beaconCodeAssignment>` with assigned beacon code |
| `RE` | ~1/500 | Beacon code reassignment | `<beaconCodeAssignment>` with assigned + previous beacon code |

**Discovered but not yet implemented:**
| Source | Frequency | Description | Key Data |
|--------|-----------|-------------|----------|
| `HF` | ~13/500 | Handoff failure | Minimal — callsign, airports, status only |
| `RH` | ~3/500 | Radar handoff (drop) | Flight status = DROPPED |
| `HV` | ~3/500 | Handoff void/complete | Flight status = COMPLETED, actual arrival time |
| `DH` | ~3/500 | Departure handoff | `<coordination>` element with coordinationTime, coordinationTimeHandling |
| `ET` | rare | ETA/time update | Estimated departure/arrival times, `<controlled time>` for CTOP/GDP slots |

**Handoff event attribute values (on `<handoff>` element):**
- `INITIATION` — handoff proposed
- `ACCEPTANCE` — handoff accepted
- `RETRACTION` — handoff retracted
- `UPDATE` — handoff state update
- `FAILURE` — handoff failed
- `EXECUTION` — route transfer execution (used with AH for /OK)

**Point-out XML structure (PT/HT messages):**
```xml
<enRoute>
    <pointout>
        <originatingUnit unitIdentifier="ZDV" sectorIdentifier="32"/>
        <receivingUnit unitIdentifier="ZLC" sectorIdentifier="05"/>
        <!-- May have multiple receivingUnit elements (multi-sector point-out) -->
    </pointout>
</enRoute>
```

**Point-out behavior (investigated 2026-03-03, 1,467 records / 110 flights):**
- `<pointout>` has NO attributes (no event/status/acknowledgment data)
- **HT** = always published by originator's center; **PT** = always published by receiver's center
- Inter-facility POs produce both HT + PT within 0-1000ms (dual publication)
- **SFDPS has no point-out acceptance signal** — `<pointout>` appears ONLY in PT/HT messages; no other source (TH, OH, FH, etc.) ever carries point-out data
- **Mostly one-shot** (94%); 6% repeat with variable interval (38s to ~3.3 min, not a fixed timer)
- **Multi-receiver**: HT can have multiple `<receivingUnit>` elements; server stores comma-separated (e.g., `"ZDV/07,ZDV/34"`)
- Bidirectional POs observed: receiver sector can point the flight back to originator

**Clearance (cleared element) XML structure:**
```xml
<enRoute>
    <cleared clearanceHeading="15R" clearanceSpeed="M75" clearanceText="MEDEVAC"/>
</enRoute>
```
- `NasClearedFlightInformationType` — controller-entered heading, speed, and free text
- Heading values: numeric (255, 160), runway (15R, 10R, 20L), PH (published), VK, BL, BR, OR, SLO, CTRL, 4-digit (0348, 0405)
- Speed values: knots (250, 280), Mach (M79, M75), S-prefix (S270, S290), +/- modifiers (280+, M74-)
- Free text: frequencies (128.35), MEDEVAC, NORDO, route mods (D/SYRAH, STYONRTE, RNV1/54, DR/DPR)
- SFDPS clears individual clearance fields by sending `<cleared>` with only some attributes — absent attributes are cleared to null
- Full clearance wipe (QS *): FH arrives with `<enRoute>` but no `<cleared>` child element. `ProcessFlight()` clears all three fields when `source == "FH"` and `<cleared>` is absent. Other sources (TH/OH/AH) don't carry clearance data, so absence is not meaningful.
- HF without `<enRoute>` = clearance removal signal. Data-driven: HF-no-enRoute targets flights with active clearance at 89% rate (2x the 45% baseline), and 92% of affected flights receive no other clearing message. These lightweight HF messages (arrival/departure times, callsign, status only) indicate clearance data has been removed. `ProcessFlight()` wipes all three clearance fields when `source == "HF"` and `enRoute` is absent.
- Only HF messages carry `<cleared>` — they set values but never clear all three via empty `<cleared/>`
- ~2-3% of flights carry clearance data at any time

**Beacon code assignment (BA/RE messages) XML structure:**
```xml
<enRoute>
    <beaconCodeAssignment>
        <currentBeaconCode>4523</currentBeaconCode>
        <!-- RE messages also include: -->
        <previousBeaconCode>1200</previousBeaconCode>
    </beaconCodeAssignment>
</enRoute>
```
- BA/RE messages set `assignedSquawk` (controller-assigned code) and `squawk` (current code)
- Other messages that carry `<currentBeaconCode>` outside `<beaconCodeAssignment>` only update `squawk` (received/current)
- Field E shows `####` (received code) when squawk differs from assignedSquawk, `NONE` when no squawk received

## DROPPED is SFDPS's word, not ours, and it does not mean "on the ground"
`FlightStatus` is the `fdpsFlightStatus` attribute copied verbatim; nothing here invents a
status. The FIXM US Extension defines **DROPPED** as "data updates terminated before the flight
landed; it is unknown whether the flight is still airborne": a flight that left FAA airspace,
went VFR, or, most often in the air, **a center's record after it handed the flight off** while
the gaining center tracks it under another GUFI (`eram.js` already hides those orphans behind
`activeCallsignSet`). So an airborne aircraft showing DROPPED is usually accurate for that one
record, and the live flight is a sibling row with the same callsign.

**On the live feed it also appears while the flight is plainly being worked.** DAL459
(KSEA-KBOS, FL350): ZLC sent a CL as it released its copy of the flight plan after the handoff,
and from then on every TH from **ZMP, the controlling center (ZMP/23), with a fix every 12 s,
carried DROPPED**. The status in each message is SFDPS's one status for the flight, not the
sending center's view, and nothing re-stated ACTIVE. That is the "airborne but DROPPED" case.

`FlightStatus` keeps the raw value and every server rule reads it. For **display only**,
`DroppedStatus.Display` reports ACTIVE (plus `statusInferred`, flight table `ACTIVE*` with a
tooltip; detail also carries `sfdpsStatus`) while radar positions have kept arriving at least
30 s after we got the drop and the latest is under 30 s old. `GET /api/debug/dropped` lists
current DROPPED records as `orphan` (fresh ACTIVE sibling GUFI), `tracked` (shown ACTIVE),
`fresh` or `stale`.

**Two earlier versions were wrong, both on 2026-12-17.** Writing ACTIVE back into the state after
two fixes flipped straight back, because the next TH carries DROPPED again (771 flips in five
minutes). Those flips were then misread as per-center statuses; one flight's event log (DAL459
above) disproved it. A derived display value cannot flip-flop against the feed; a mutated field
fighting the feed always will.

## A GUFI is a center's copy, not a flight (`FlightGroups`)
Each center's ERAM publishes its own copy of a flight plan under its **own GUFI**, so one airplane
often arrives as two or three records with the same callsign, squawk and departure time and
positions under a mile apart. Measured on a 9,313-record snapshot (2026-12-17): 440 callsigns had
more than one record. 250 of those were the airborne leg plus the **next leg already filed**
(different origin, PROPOSED), which are different flights and stay separate. The real duplicates
(two ACTIVE copies of one leg from ZNY and ZDC, ZOA and ZLA, ...) were ~25-40 flights. Copies
can disagree on the **destination** (ERY69 KMIA vs KMFD: a downstream center stores its part),
so the destination is not part of the key. Keying on the GUFI cannot de-duplicate anything,
because the GUFI is exactly what differs.

`FlightGroups` (every 5 s) joins records with the same callsign and either the same origin
(leading K ignored) and actual departure times within 3 min, or two fresh positions within 5 nm.
Over the snapshot the first rule joined 34 pairs and none were over 20 nm apart. Each record gets
`flightKey` (lowest member GUFI), `flightPrimary` (false on the copies that do not represent the
flight: fresh position first, then the copy of the center controlling it), `lifecycle` and
`flightCopies`. The flight table lists one row per flight by default (ONE ROW PER FLIGHT) and
filters on lifecycle; if the server's pick is missing client-side it falls back to the freshest
copy, so a flight can never end up with no row. The ERAM scope keeps its own per-facility dedup,
which is right for it (CIDs are per facility).

**Lifecycle is the flight's, from SFDPS status and the radar together:**

| lifecycle | rule | what it means |
|---|---|---|
| LANDED | any copy COMPLETED | SFDPS reported the landing |
| AIRBORNE | any copy with a position under 60 s | being tracked, even if SFDPS says DROPPED |
| CANCELLED | every copy CANCELLED | |
| PROPOSED | never positioned, nothing ACTIVE | filed, not departed |
| ARRIVED | positions stopped within 20 nm of the destination, under 3,000 ft above its NASR field elevation | landed; SFDPS never sent COMPLETED |
| LEFT | positions stopped, destination not in NASR (foreign) | left FAA airspace |
| ENDED | positions stopped, SFDPS DROPPED | updates ended en route (oceanic, VFR, lost) |
| NO_RADAR | positions stopped, SFDPS still ACTIVE | radar lost it, or an ACTIVE plan not tracked yet |

**SFDPS often never reports a landing.** Of 458 DROPPED flights whose radar had stopped
(2026-12-17), 237 were last seen within 20 nm of the destination below 6,000 ft, 109 had a
foreign destination, 69 were within 60 nm of the destination but higher, and 30 were high en
route (mostly oceanic: MDPC-KBOS, KLAS-PHNL). ARRIVED and LEFT come from that. Field elevation
matters: SWA2045 last seen at 6,100 ft three miles from Colorado Springs (field 6,187 ft) was on
the ground. Live after the first grouping deploy: 12,254 records were 12,176 flights, 76 of them
with more than one copy. `GET /api/debug/flight-groups` gives the counts and every multi-copy
flight; `GET /api/debug/dropped?kind=stale` the last position and airports of each.
`FlightGroupsTests` pins the rules.

## Primary Targets / Uncorrelated Tracks
SFDPS does **not** contain true primary-only radar returns. Every SFDPS message requires a GUFI and carries an `aircraftIdentification` (callsign). Uncorrelated radar blips that ERAM cannot associate with a flight record are never published to SFDPS — the correlation happens inside ERAM's sensor processing before SFDPS sees the data.

However, SFDPS does contain **~136 "pseudo-primary" controller-created tracks** with position and callsign but no flight plan (no origin/destination/aircraft type):

| Callsign | Description |
|----------|-------------|
| `TFC` | Controller-tagged uncorrelated traffic — radar target manually associated with callsign "TFC" |
| `BLOCK`/`BLK030`/`BLK050` | Airspace block reservations or training scenarios |
| `JUMP` | Skydiving operations (low altitude, VFR) |
| `BALLOON` | Weather/science balloons (very low ground speed, squawk assigned) |
| `AAA`, `DUKKY`, etc. | Generic placeholders or fix-named reference markers |
| N-numbers (no FP) | VFR aircraft correlated by controller via beacon code, no flight plan filed |
| Military patterns | Gov/mil tracks without civilian flight plan (e.g., `P1460`, `MCI4413`) |

**Data completeness (typical snapshot, ~42K flights):**
- 86% have position (radar track); 14% are flight-plan-only (PROPOSED, not yet departed)
- 5% of positioned flights have no aircraft type (only received TH messages, never FH)
- 11% of positioned flights have no squawk (beacon code comes from FH/BA messages)
- 0% have position without callsign — SFDPS never publishes without `aircraftIdentification`

**Where true primary targets exist** (not in SFDPS):
- **STDDS/STARS** — terminal radar data from TRACONs carries track-level data including uncorrelated targets
- **ASDE-X** — surface movement radar captures all targets regardless of transponder status
- **Raw radar feeds** — internal to STARS/ERAM facilities, not published through SWIM

## FlightState Fields
Core fields tracked per flight (by GUFI):
- Identity: `gufi`, `fdpsGufi`, `callsign`, `computerId`, `computerIds` (per-facility CID map)
- Flight plan: `origin`, `destination`, `aircraftType`, `route`, `star`, `remarks`, `flightRules`
- Position: `latitude`, `longitude`, `groundSpeed`, `trackVelocityX/Y`, `targetLatitude`, `targetLongitude`, `coastIndicator`
- Altitude: `assignedAltitude`, `assignedVfr`, `blockFloor`, `blockCeiling`, `interimAltitude`, `reportedAltitude`, `targetAltitude`
- Ownership: `controllingFacility`, `controllingSector`, `reportingFacility`, `controlSince` (UTC of the last controllingUnit change — sent to clients as `controlAgeSec`)
- Handoff: `handoffEvent`, `handoffReceiving`, `handoffTransferring`, `handoffAccepting`
- Point-out: `pointoutOriginatingUnit`, `pointoutReceivingUnit` (comma-separated if multi-receiver, expire after 3 min via `PointoutTimestamp`)
- Aircraft: `registration`, `wakeCategory`, `modeSCode`, `squawk`, `assignedSquawk`, `equipmentQualifier`
- Clearance (HSF): `clearanceHeading`, `clearanceSpeed`, `clearanceText`, `fourthAdaptedField`
- TMI: `tmiIds` (traffic management initiative IDs — ground stops, slot times, etc.)
- Datalink: `dataLinkCode`, `otherDataLink`, `communicationCode`
- Status: `flightStatus` (ACTIVE, DROPPED, CANCELLED)
- Event log: last 50 state-change events with timestamps

## Unprocessed SFDPS Data (TODO)

The following FIXM XML elements are present in SFDPS messages but currently dropped or ignored. Listed by priority for future implementation.

**High priority — useful for display accuracy:**

| Element | Path | Frequency | Description | Status |
|---------|------|-----------|-------------|--------|
| Coast indicator | `position/@coastIndicator` | ~18/10K | ERAM-level coast flag on position reports | **IMPLEMENTED** — parsed into `FlightState.CoastIndicator`, used as primary coast detection in `isCoasting()` |
| Reported altitude | `position/altitude` | ~8,752/10K | Mode C / radar-reported altitude in feet | **IMPLEMENTED** — parsed into `FlightState.ReportedAltitude` (was already done) |
| Target position | `position/targetPosition` | ~8,742/10K | ERAM-predicted next position (lat/lon) | **IMPLEMENTED** — parsed into `FlightState.TargetLatitude/TargetLongitude`, used for dead-reckoning extrapolation in `displayPosition()` |
| Target altitude | `position/targetAltitude` | ~8,742/10K | ERAM-predicted altitude at target position | **IMPLEMENTED** — parsed into `FlightState.TargetAltitude`, `@invalid="true"` skipped |
| Position time | `position/@positionTime` | ~8,760/10K | Actual time of radar position fix | Not yet used — more accurate age calculation than message timestamp |

**Medium priority — enrichment data:**

| Element | Path | Frequency | Description | Use Case |
|---------|------|-----------|-------------|----------|
| altFixAlt | `assignedAltitude/altFixAlt` | ~3/10K | "Cross FIX at altitude" clearance | Controller instruction like "cross BOSCO at FL240 then climb FL360". Has `<pre>` (altitude before fix), `<point fix="BOSCO">`, `<post>` (altitude after fix). Rare but operationally significant. |
| Requested altitude | `flight/requestedAltitude` | ~19/10K | Pilot-requested (filed) altitude | Separate from controller-assigned altitude. Has same sub-types: `<simple>`, `<vfr>`, `<vfrPlus>`. Could show in FDIO/flight detail. |
| Expanded route | `agreed/route/expandedRoute` | ~182/10K | ERAM-resolved route with fix-by-fix ETAs | Pre-resolved waypoint sequence with `estimatedTime` per point. Alternative to our NASR-based route resolution — ERAM has already done the work. Only in FH/HX/AH/HU messages. |
| Estimated elapsed time | `agreed/route/estimatedElapsedTime` | ~498/10K | Time to reach each ARTCC boundary | Duration to cross each FIR (e.g., "38 min to reach KZOB"). Could show sector transit predictions. |
| Adapted arrival route | `agreed/route/nasadaptedArrivalRoute` | ~33/10K | STAR identifier from ERAM adaptation | `@nasRouteIdentifier` = STAR name (e.g., "SHFTY6"). Complements our existing STAR extraction from route text. |
| Adapted departure route | `agreed/route/adaptedDepartureRoute` | ~25/10K | SID identifier from ERAM adaptation | `@nasRouteIdentifier` = SID name. We don't currently extract SID. |
| Flight type | `flight/@flightType` | ~190/10K | SCHEDULED, GENERAL, etc. | Commercial vs GA classification. Only on FH/HU/AH/CL/HX messages. |
| Alternate aerodrome | `arrival/arrivalAerodromeAlternate` | ~63/10K | Filed alternate airport (ICAO code) | Could show in FDIO flight detail. |
| En route alternate | `enRoute/alternateAerodrome` | ~6/10K | En route alternate airport | Very rare, separate from arrival alternate. |
| Controlled time | `departure/runwayTime/controlled` | rare | CTOP/GDP slot time | TMI-assigned departure time (ground stop / ground delay program). Separate from estimated/actual. Seen in ET messages. |

**Low priority — metadata / niche:**

| Element | Path | Frequency | Description |
|---------|------|-----------|-------------|
| Report source | `position/@reportSource` | ~8,760/10K | Which radar system reported position (e.g., "SURVEILLANCE") |
| RNP accuracy | `aircraftDescription/accuracy/cmsFieldType` | ~566/10K | RNP values by phase (arrival/enroute/departure) |
| Originator | `flight/originator/aftnAddress` | ~38/10K | AFTN address of flight plan originator |
| Flight plan revision | nameValue `FLIGHT_PLAN_REV_NO` | ~737/10K | Revision number of current flight plan |
| ADS-B quality metrics | nameValue `ADSB_POS_174A`, `ADSB_ALT_175A`, `ADSB_VEL_176A`, `ADSB_TIME_177A`, `ADSB_02M_52B` | ~20-31K/10K | ADS-B position/altitude/velocity accuracy and Mode S address. Position is lat/lon, velocity is x/y knots, 02M is Mode S hex prefixed with `-`. |

**altFixAlt XML structure (3 observed):**
```xml
<assignedAltitude>
    <altFixAlt>
        <pre uom="FEET">24000.0</pre>
        <point fix="BOSCO" type="DESIGNATED_POINT"/>
        <post uom="FEET">36000.0</post>
    </altFixAlt>
</assignedAltitude>
```
Means: "cross BOSCO at FL240, then climb to FL360." The `pre` altitude applies before the fix, `post` applies after.

**requestedAltitude XML structure (19 observed):**
```xml
<requestedAltitude>
    <simple uom="FEET">35000.0</simple>
</requestedAltitude>
```
Same sub-types as `assignedAltitude`: `<simple>`, `<vfr>`, `<vfrPlus>`. Represents the pilot's filed altitude, which may differ from controller-assigned.

**Expanded route XML structure (182 observed):**
```xml
<agreed>
    <route nasRouteText="KBNA./.CVG285010..JHW.Q82.PONCT.JFUND2.KBOS/2221">
        <expandedRoute>
            <routePoint estimatedTime="2026-02-21T20:45:00Z">
                <point fix="CVG" type="DESIGNATED_POINT"/>
            </routePoint>
            <routePoint estimatedTime="2026-02-21T21:12:00Z">
                <point fix="JHW" type="DESIGNATED_POINT"/>
            </routePoint>
            <!-- ... more routePoints with ETAs ... -->
        </expandedRoute>
    </route>
</agreed>
```
ERAM pre-resolves the route string into fix-by-fix waypoints with estimated times. Some points use radial/distance from a navaid instead of a named fix.

## API Endpoints (SwimServer, port 5001)
| Endpoint | Description |
|----------|-------------|
| `WS /ws` | WebSocket — sends `snapshot`, `update`, `remove`, `stats` messages |
| `GET /api/flights/{gufi}` | Full flight detail + all events (with `index` and `hasXml` per event) |
| `GET /api/event-xml/{index}/{gufi}` | Raw FIXM XML for a specific event (lazy-loaded by FDIO) |
| `GET /api/stats` | Server stats (total messages, rate, flight count) — **public** |
| `GET /api/feed` | Per-feed throughput, parse-thread load, and broker discard counts (see Feed Health) — **operator only** |
| `GET /api/feed/stdds` | The other consumer's share of the STDDS queue (proxied from :5000) — **operator only** |
| `GET /api/storage` | Per-dataset disk use, retention span and bucket caps — **operator only** |
| `GET /api/system` | Process metrics for the home server card — CPU/mem/GC/threads/uptime/disk, plus `wsClients` and `wsByFeed` (see below) — **operator only** |
| `GET /api/airport/{id}` | Airport ops: NASR airport + runways (with TRUE/magnetic alignment and per-end wind components), current METAR, derived weather, 6 h history, APDS RVR |
| `GET /api/rvr`, `GET /api/rvr/{airport}` | APDS runway visual range (see APDS/ISMC section) |
| `GET /api/stdds/status` | ISMC: the FAA's own STDDS link status per site |
| `GET /api/kml` | List available KML boundary files |
| `GET /api/kml/{name}` | Serve a specific KML file from repo root |
| `GET /api/route/{gufi}` | Resolved route waypoints (lat/lon) from NASR data |
| `GET /api/nasr/status` | NASR data load status, counts, effective date |
| `GET /api/debug/elements` | XML element discovery — all unique FIXM element paths (filter with `?filter=`) |
| `GET /api/debug/raw/{source}` | Raw XML sample for a message source type (e.g., TH, FH, OH) |
| `GET /api/debug/xml-search?q=` | Search raw XML samples for a keyword |
| `GET /api/debug/namevalue-keys` | All unique `nameValue` keys seen in supplementalData |
| `GET /api/debug/cpdlc` | CPDLC-capable flights (datalink code contains "J") |
| `GET /api/debug/clearance` | Flights with clearance data (heading/speed/text) |
| `GET /api/asdex` | Airport directory — `[{airport, count, lat, lon}]` sorted by track count |
| `GET /api/asdex/{airport}` | Full snapshot for one airport — `{airport, tracks:[...]}` |
| `WS /asdex/ws/{airport}` | WebSocket — sends `snapshot`, `batch`, `remove` messages (see ASDE-X section) |
| `GET /api/tdls` | TDLS directory — `[{airport, aircraftCount, messageCount}]` sorted by message count |
| `GET /api/tdls/{airport}` | Full TDLS snapshot — `{airport, aircraft:[...with messages]}` |
| `GET /api/tdls/{airport}/{id}` | Single aircraft message history |
| `WS /tdls/ws/{airport}` | WebSocket — sends `snapshot`, `new` messages (see TDLS section) |
| `GET /api/tais` | TAIS directory — `[{facility, trackCount}]` sorted alphabetically |
| `GET /api/tais/{facility}` | Full TAIS snapshot — `{facility, tracks:[...]}` |
| `WS /tais/ws/{facility}` | WebSocket — sends `snapshot`, `batch`, `remove` messages |
| `GET /api/history?q=&date=` | Search flight history JSONL by callsign/CID/origin/dest/registration/aircraftType (indexed) or any other field (full-day scan); max 100 results |
| `GET /api/history/dates` | List available history dates with file sizes |
| `GET /fdio` | FDIO strip printer and terminal (`/api/fdio/terminal`, `/api/fdio/enroute`, `/api/fdio/flight`) |
| `GET /api/tbfm/center/{ctr}/traffic` | A center's metered flights joined to SFDPS positions, for its map |
| `GET /api/tbfm/airport/{apt}/traffic` | Same for an airport's inbounds, plus the field's NASR position |
| `GET /api/nas/stats` | Fused NAS index: entity count, per-class split, per-tier match counts, CPU/allocation per pass (`?payload=1` adds the wire size) — **operator only** |
| `WS /nas/ws` | Viewport-bounded delta stream behind the NAS map — `{cmd:"view", bbox, cap, cls, q}` in; `snapshot`/`delta` out |
| `GET /api/nas/flow` | Per-airport flow restrictions: TBFM arrival metering + TFDM field constraint, joined to a NASR position |
| `GET /api/tfms/fca` | FEA/FCA outlines with floor/ceiling, schedule and flight count — `?all=1`, `?type=FEA\|FCA` |
| `GET /api/tfms/restrictions` | Published MIT / APREQ / ground-stop restrictions against named NAS elements |
| `GET /api/nas/targets` | The fused targets themselves — `?cls=`, `?bbox=s,w,n,e`, `?limit=`, `?delta=1`, `?held=1`, `?dedupe=1`, `?dupes=1` — **operator only** |
| `GET /api/track/{callsign}` | Combined single-callsign snapshot across all sources — `{callsign, found, sfdps, freqs, tfms, edct, handoffHistory, tdls, tais, asdex}` |
| `GET /t`, `GET /t/{callsign}` | **Disabled** — redirects to `/track` / `/track/{callsign}` (see Track a Flight section) |
| `GET /api-docs/` | API reference (Swagger UI) over the generated OpenAPI document at `/api-docs/v1/openapi.json` — see API Reference below |

## Handoff Detection Logic
Server-side in `Program.cs` ProcessFlight():
1. Handoff events (HP, HU, AH, etc.) set `HandoffEvent`, `HandoffReceiving`, `HandoffTransferring`
2. On every message, checks if `ControllingFacility/Sector` matches `HandoffReceiving`
3. When matched → handoff complete → clears all handoff fields
4. Client-side (eram.html) tracks completed handoffs for 60-second O-indicator rotation

## Diversions: the destination follows the route (`RouteDiversion`, `divertedFrom`)
Issue #351: AAL70 KDFW-EDDF on 2026-12-25 declared an emergency and diverted to KORD, and the
site went on showing EDDF with the route `KDFW./.<FRD>..WYNDE.WYNDE3.KORD.EDDF`. Nothing here
wrote that string: the destination was the `arrivalPoint` attribute and the route is
`nasRouteText`, both as sent. The controller amended the route to end at KORD while the plan's
destination stayed EDDF, so ERAM printed the filed destination after the new airport. Later ERAM's
destination did change: the stored record ends KORD, route `KDFW./.PMM087023..BLUTO..KORD`.

**Owner's rule (2027-01-01): the flight is going to the new airport, so that is the destination
for every service.** `FlightState.UpdateDestination` sets `Destination` to the airport the route
ends at when `RouteDiversion.DivertTo` finds one, else to the feed's value. Everything that reads
`Destination` (ERAM line 4, EDST, FDIO strips, ASDE-X data blocks, flight table, Track, Telegram,
demand and arrival logic, history) follows without knowing. The feed's own value is kept in
`SfdpsDestination` (sent on the flight detail only while it differs). This is a deviation from
real ERAM, which shows the plan's field; it has a row in the ERAM, EDST and ASDE-X ledgers. STARS
takes its destination from TAIS and is not touched.

`DivertedFrom` holds the destination a flight had before it changed after departure, by either
path (route or ERAM's own field). A change before departure is a refiled plan and is not marked;
the first destination survives a second change; going back to it clears the mark. Shown as an
orange destination with a tooltip and a "Diverted from" row on the flight table, and on Track and
Telegram. Saved in the flight cache and in history.

`DivertTo` is an inference, so it asks for evidence that the airport is not a waypoint (general
aviation files airport to airport): an arrival procedure into it (`WYNDE3.KORD`), or this record's
first route not going there. Known misses, by choice: a direct diversion first seen on a
downstream center's copy, and three-character airport ids (not separable from navaids without
NASR). It runs only when a message changes the route or the arrival point, not per broadcast.

Not verified against the live feed. The messages from AAL70's diversion were gone by the time it
was identified (history keeps a flight's last 100 events; replay reached back to 12-30), so the
single-dot `KORD.EDDF` form comes from the report alone; the rule accepts one or two dots. Also
unmeasured: whether one GUFI ever alternates between two arrival points (copies of a flight under
different GUFIs do disagree, see `FlightGroups`); if it does, `divertedFrom` would come and go.
