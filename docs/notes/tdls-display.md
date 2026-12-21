# TDLS Display (SwimServer)

The TDLS feature displays CPDLC (Controller-Pilot Data Link Communications) clearances and tower departure events from the TDES (Tower Departure Event Service) STDDS feed. It shares the STDDS Solace session with AsdexBridge via the `OnOtherMessage` callback — Solace queues deliver each message to one consumer, so a shared session is required.

## Architecture

```
STDDS Solace queue → AsdexBridge (SMES/* → ASDE-X processing)
                   → OnOtherMessage callback (non-SMES topics)
                         ↓
                   TdlsBridge (TDES/* → TDLS processing)
                         ↓
               ┌─ TDLSCSPMessage → CPDLC clearance (PDC/DCL)
               ├─ TowerDepartureEventMessage → gate/taxi/takeoff
               └─ DATISData → DatisStore (D-ATIS, airport-level; see below)
                         ↓
                   _pending bag (per airport)
                         ↓
               FlushDirty() (1s timer) → "new" WS message → clients
```

## Key Class: `TdlsBridge` (`tools/SwimServer/TdlsBridge.cs`)

**State:** `ConcurrentDictionary<string, ConcurrentDictionary<string, TdlsAircraft>>` — airport → aircraftId → aircraft with message list.

**Data models:**
- `TdlsMessage` — one CPDLC or departure event: type, time, airport, aircraftId, beaconCode, aircraftType, CID, destination, dataHeader/dataBody (CPDLC), gate/runway/OOOI times (departure), eramGufi
- `TdlsAircraft` — per-aircraft container: aircraftId, latest acType/destination/beacon, ordered message list, lastSeen timestamp

## TDES Message Types

| Root Element | Type | Key Fields |
|---|---|---|
| `TDLSCSPMessage` | `CPDLC` | time (MMddyyyyHHmmss), airportID, aircraftID, dataHeader, dataBody (clearance text), enhancedData |
| `TowerDepartureEventMessage` | `DEPART` | eventTime (ISO), departureAirport, aircraftID, parkingGate, clearanceDeliveryTime, taxiStartTime, takeoffTime, takeoffRunway |
| `DATISData` | — | D-ATIS broadcast, handed to `DatisStore` (see D-ATIS below) |

## CPDLC `dataBody` Format

Each TDLSCSPMessage has its own dataBody starting with a 3-digit sequence number:
```
001 ASA1158 3607 PHNL B712/G P0540 450 210 PHNL PALAY3 LNY VECKI9 PHKO
@PBN/A1B1C1D1O1S1 NA V/Z1Z*** CLEARED PALAY3 DEPARTURE LNY TRSN TURN RIGHT HDG
155 MAINTAIN 5000FT EXP 210 10 MIN AFT DP.DPFRQ 118.3 CTC GND CONTROL 121.9
ADVISE ATIS AND BCN CODE
```
The sequence number (e.g., `001`) is only at the very beginning of each message body. 3-digit numbers mid-text (like `155` for heading, `210` for altitude, `450` for CID) are data values, not sequence delimiters. The client-side parser strips the leading sequence number and identifies pilot responses vs clearance text.

## WebSocket Protocol (`/tdls/ws/{airport}`)

| Message type | Direction | Shape |
|---|---|---|
| `snapshot` | server → client | `{type:"snapshot", data:{airport, aircraft:[...TdlsAircraft.ToJson()]}}` |
| `new` | server → client | `{type:"new", data:[...TdlsMessage.ToJson()]}` — new messages since last flush |

## Frontend Pages

**`tdls.html`** — Directory page at `/tdls`:
- Polls `GET /api/tdls` every 5s
- Airport cards with aircraft count and message count
- Click → `/tdls/{airport}`

**`tdls-airport.html`** — Airport detail at `/tdls/{airport}`:
- Two-panel layout: aircraft list (left) + message history (right)
- Aircraft sorted by most recent message (newest on top); flash animation on new messages
- Active/historical divider: aircraft not seen in 2+ hours shown below a `HISTORICAL` separator with dimmed styling
- Left panel shows callsign, message count badge, acType/destination, and most recent message timestamp (green)
- CPDLC messages: single message body with leading sequence number stripped; pilot responses (green) and clearance text (white)
- Departure events: gate, runway, OOOI timeline (CLR → TAXI → T/O)
- WebSocket real-time updates, 5s reconnect on disconnect
- Black background, white text, ERAM monospace font (embedded as base64 data URI)

## Timers

| Timer | Interval | Action |
|---|---|---|
| `FlushDirty` | 1s | Send new messages to WebSocket clients |
| `PurgeStale` | 60s | No-op — all aircraft and messages retained indefinitely |
