# ASDE-X Display (SwimServer)

The ASDE-X feature adds live airport surface traffic to SwimServer. It connects a second Solace session to STDDS (SMES topics), maintains per-airport track state, and broadcasts real-time updates to browser clients via WebSocket.

## Architecture

```
STDDS Solace queue → topic filter (SMES/*) → ProcessSmes() → AsdexTrack.MergeFrom()
                                                                     ↓
                                                         _dirty set (per airport)
                                                                     ↓
                          ┌──────────┐         AsdexBridge.FlushDirty() (1s timer)
                          │ /asdex   │◀────────── batch WS message → WsClient queue
                          │ /asdex/  │
                          │ {airport}│         AsdexBridge.PurgeStaleTracks() (10s timer)
                          └──────────┘◀────────── remove WS message → WsClient queue
```

**Key class:** `AsdexBridge` in `tools/SwimServer/AsdexBridge.cs` — fully self-contained; Program.cs creates one instance and calls `Start()` plus the two timer callbacks.

## AsdexBridge Internals

```csharp
class AsdexBridge {
    // airport → trackId → AsdexTrack
    ConcurrentDictionary<string, ConcurrentDictionary<string, AsdexTrack>> _state;
    // airport → clientId → WsClient
    ConcurrentDictionary<string, ConcurrentDictionary<string, WsClient>> _clients;
    // airports modified since last FlushDirty()
    ConcurrentDictionary<string, byte> _dirty;
}
```

- `Start()` — launches background `StddsReceiver` thread with 90s silence watchdog + auto-reconnect
- `FlushDirty()` — called every 1s; sends `{type:"batch", data:[...tracks]}` to all clients of dirty airports
- `PurgeStaleTracks()` — called every 10s; removes tracks not seen in 45s, sends `{type:"remove", data:{airport,trackId}}` to clients
- `AddClient(airport, wsClient)` — registers client, sends immediate full `snapshot`, returns clientId
- `RemoveClient(airport, clientId)` — unregisters client
- `GetDirectory()` — returns `[{airport, count, lat, lon}]` sorted by track count
- `GetSnapshot(airport)` — returns `{airport, tracks:[...]}`

## AsdexTrack

```csharp
class AsdexTrack {
    string Airport, TrackId;
    string? Callsign, Squawk, AircraftType, TargetType;  // "aircraft"/"vehicle"/"unknown"
    double Latitude, Longitude;
    double? AltitudeFeet, HeadingDegrees;
    int? SpeedKts;
    string? EramGufi;
    DateTime LastSeen;
    void MergeFrom(double lat, double lon, string? callsign, string? squawk,
                   string? acType, string? tgtType, double? alt, int? speed,
                   double? heading, string? eramGufi);  // only overwrites non-null
    object ToJson();  // trackId, callsign, squawk, acType, tgtType, lat, lon,
                      // altFt, spdKts, hdg, eramGufi, ageSec
}
```

**Merge semantics:** Position (lat/lon) always updated. All other fields only overwrite when incoming value is non-null. This handles partial `positionReport full="false"` updates that carry only position without identity.

## WebSocket Protocol (`/asdex/ws/{airport}`)

All messages are JSON. `{airport}` in the URL is case-insensitive (normalized to uppercase).

| Message type | Direction | Shape |
|---|---|---|
| `snapshot` | server → client | `{type:"snapshot", data:{airport, tracks:[...AsdexTrack.ToJson()]}}` |
| `batch` | server → client | `{type:"batch", data:[...AsdexTrack.ToJson()]}` — all current tracks for dirty airports |
| `remove` | server → client | `{type:"remove", data:{airport, trackId}}` — track purged (45s timeout) |

- `snapshot` sent immediately on WebSocket connect (no waiting for next dirty flush)
- `batch` sent every 1s for airports with any position update; contains ALL current tracks (not just changed ones)
- Client reconnects every 5s on disconnect

**Route registration order matters:** `/asdex/ws/{airport}` must be registered in Program.cs BEFORE `/asdex/{airport}` so ASP.NET Core's literal-over-parameter preference gives "ws" to the WebSocket handler.

## Solace SDK Init (critical)

`ContextFactory.Instance.Init()` must be called exactly once before any Solace session is created. It is called at top-level in Program.cs before both the FDPS thread and AsdexBridge.Start(), so there is no race condition. The Init block was deliberately moved out of the solaceThread lambda when AsdexBridge was added.

## Target Rendering (`asdex-airport.html`)

Uses Leaflet `L.divIcon` with inline SVG. The icon size is `[200, 18]`, `iconAnchor: [9, 9]` (center of 18×18 symbol).

**Target categories (function `targetCategory(t)`):**
1. `unknown` — `tgtType === 'unknown'` OR no callsign and no squawk
2. `vehicle` — `tgtType === 'vehicle'`
3. `heavy` — has callsign, aircraft type matches heavy prefixes or B757 codes
4. `aircraft` — everything else with a callsign

**SVG paths (viewBox -9 -9 18 18, nose/top at 0,0):**
```javascript
// Aircraft (nose up = heading 0°/north)
PLANE_PATH = 'M 0 -8 L 1.3 -5 L 1.3 -1 L 8 2 L 7.5 3 L 1.8 1.5 L 1.8 5 L 4 7 L 0 6 L -4 7 ...'
// Unknown (kite — smaller than aircraft, pointy bottom)
DIAMOND_PATH = 'M 0 3.5 L 2.5 0.5 L 0 -4.5 L -2.5 0.5 Z'
// Vehicle (square)
VEHICLE_PATH = 'M -4 -4 L 4 -4 L 4 4 L -4 4 Z'
```

**Colors:**
- Aircraft: white `#ffffff`
- Heavy/B757: orange `#ff8c00`
- Unknown: cyan `#00ffff`
- Vehicle: cyan `#00cccc` at 75% opacity
(Shapes are now the manual's; see "Target shapes follow the ASDE-X manual" below.)

**Rotation:** Aircraft SVG is rotated via `<g transform="rotate(${hdg})">` inline — not CSS, so it works across all browsers and doesn't require marker re-creation.

**Map rotation (ROT input):** `applyRotation()` rotates the whole `#map` element via CSS `transform: rotate()`. Data blocks must stay **upright** (readable) regardless of map heading, so each `.db` is counter-rotated by the inverse angle. This counter-rotation is baked into `makeIcon()` (using the current `mapRotation`), **not only** applied in `applyRotation()` — because markers rebuild via `setIcon()` on ~1s position updates, and a fresh `.db` created after a rotation would otherwise inherit the map's rotation until the next slider input. `applyRotation()` still updates already-rendered blocks so the slider feels live.

**Rotation is the one setting under which nothing else can be trusted, because at ROT 360 every
correction below is the identity** — the default case cannot reveal any of them, and each one of
these shipped and sat there.

- **The element has to be bigger than the screen.** A viewport-sized rectangle, rotated, no longer
  covers the viewport: the screen's corners fall outside it and `.leaflet-container` clips hard at
  its own edge, so those corners simply have **no map drawn in them**. `sizeMapForRotation()` sizes
  `#map` to the rectangle that still covers the screen at the current angle — a `w x h` viewport
  needs `w|cos| + h|sin|` by `w|sin| + h|cos|` — keeps it centered with negative margins, and calls
  `invalidateSize()` (whose default `pan: true` holds the geographic center at the container's
  center, which is the screen's center, so growing the box reveals the corners instead of shifting
  the view). The exact box rather than the diagonal square that would cover every angle at once,
  because every extra pixel is renderer surface and ORD/ATL run several hundred markers.
- **A screen delta is not a map delta.** `screenToMap()` rotates one into the container's frame.
  The right-drag pan fed `panBy` raw `clientX/Y` deltas, so a rotated scope slid off at an angle to
  the cursor; the data-block drag did convert, but by `-mapRotation` instead of `+mapRotation`, so
  the octant it snapped to was reflected (identical at ROT 180, which is the sort of thing that
  makes a sign error survive a spot check).
- **`getBoundingClientRect()` of a rotated icon is a bounding box, not the icon.** The marker is
  `200x18` with its anchor at `(9, 9)`, so `rect.left + 9` is the target's position only while the
  page is north-up; at ROT 090 the two are **~128 px apart**. That one expression backed the hover
  halo, both drag origins, the tap hit-test and the click hit-test — i.e. every way of picking a
  target was off by that much. `iconAnchorOnScreen()` measures from the box's center instead, which
  is always the image of the icon's own center whatever the rotation.

Measured at KJFK, ROT 330, 1584x805 viewport: `#map` goes 1584x805 -> **1775x1490**, and the
taxiways, aprons and runway ends the old build cut off along the right edge and the top
corners are drawn. ASDE-X is the only scope with a ROT control (`grep mapRotation` finds
nothing elsewhere).

**Heavy type detection (client-side, ICAO type code):**
```javascript
const HEAVY_PREFIXES = ['B74','B77','B78','A33','A34','A35','A38','A30',
                        'A22','C17','C5M','IL7','AN1','DC8','L101'];
const B757_CODES = ['B752','B753','B757'];
```

**Data block (`.db` div, NE offset from target center):**
- Line 1 (`.db-line1`, ERAM yellow): `{callsign || squawk || '????'}  {altFt/100 padded to 3 digits}`
- Line 2 (`.db-line2`, gray `#aaa`): `{acType}  {spdKts/10 padded to 2 digits}`
- Omitted for `unknown` and `vehicle` targets (only line 1 with callsign/squawk)

**Data block positions (8 compass points):** Leader lines radiate from target center (9,9) to the data block. N/S lines are vertical (lx=9), E/W are horizontal (ly=9), diagonals go to corners. Data block wrap position (`wl`, `wt`) places the text div relative to icon anchor. Default position is NE. Left-click target symbol toggles data block visibility; drag data block to snap to nearest octant.

**Leader line:** SVG line from target center to data block position, `#00cc00` at 60% opacity. Hidden for unknown targets.

**Font size:** Adjustable via FONT input in status bar (8-20px, default 13). Changes invalidate all track hashes so icons rebuild on next batch.

**Change detection:** `trackHash(t)` hashes `lat, lon, callsign, altFt, spdKts, hdg, tgtType, acType, wake`. Only calls `setIcon()` (expensive) when hash changes; otherwise just `setLatLng()`.

**Auto-center:** On first snapshot, map centers on centroid of all tracks. Subsequent updates do not reposition the map.

## Auto Offset (`OFFSET` button, optional, OFF by default)

Not an ASDE-X feature — real controllers place blocks by hand. Same idea as the ERAM scope's auto
offset, in `autoOffsetPass()` in `asdex/scope.js`, toggled by `#ao-toggle` in the status bar and
persisted in `localStorage['asdex-auto-offset']`. Since 2026-12-21 the placement itself is the shared
engine `shared/auto-offset.js` (with ERAM and STARS): DCB HISTORY dots are obstacles too, and the clearance
is 2 px at zoom 14 plus 1 px per level in, scaled down by screen coverage.

- Candidate compass points are ranked by how close they are to **abeam the target's own heading**
  (from `t.hdg`, so its left/right, not the screen's), ties going right. Headings are map-relative and
  the icon rotates with the map, so map rotation needs no correction.
- **Unlike ERAM, stationary targets are placed too**, using a fixed fallback order
  (`AUTO_OFF_NO_HDG`). ERAM leaves vectorless tracks alone, but on the surface most traffic is parked
  and a gate apron is exactly where blocks pile up worst — skipping them would miss the point.
- **Sticky**: a placed block only moves when its current position is actually in conflict, then it is
  held for `AUTO_OFF_HOLD_MS` (10s). It does not re-orient as the aircraft turns.
- Hand-placed blocks (`dbPositions`, set by drag/touch/numpad) are immovable obstacles; auto choices
  live in `autoDbPositions` and `effDbPos()` resolves manual → auto → NE default.
- Every **target symbol** is an obstacle, tagged or not, so a block is never parked on another return.
- **Saturation**: when no slot is free, `leastOverlap()` picks the smallest total overlap, and an
  already-placed block only relocates if that is *strictly* better — otherwise it stays, since
  swapping one bad slot for an equally bad one is pure churn.
- Runs on a rAF-coalesced `scheduleAutoOffset()` after each WS batch/snapshot and on map
  `moveend`/`zoomend` (a pan or zoom changes which blocks collide with no track having moved).
  Skipped above `AUTO_OFF_MAX` (300) targets — a CPU guard, not a display policy.
- Moves are written straight to the DOM by `applyDbPos()` rather than through `setIcon()`, which would
  drop the hover halo and cost a full icon rebuild.

Measured at KORD with live traffic: overlapping block pairs 17 → 3, blocks sitting on a target 17 → 9.

## Target shapes follow the ASDE-X manual; colors stay CRC's

`asdex/targets.js` (`window.AsdexTargets`, pure, loads in node) holds the symbols traced from
the FAA ASDE-X EUIE report (ACT-530, 2001, Figs 2-4; not in the repo): an aircraft silhouette,
a heavy as the same silhouette with a ring and see-through dot, an unknown as a kite, a vehicle
as a house whose roof points along its heading. **Colors are CRC's, day and night alike**
(user's decision, 2026-12-20, after trying the manual's): aircraft white `#ffffff`, heavy/B757
orange `#ff8c00`, unknown cyan `#00ffff`, vehicle `#00cccc` at 75% opacity. Map and data block
colors are vNAS/CRC too.

An aircraft track not heard from for `COAST_SEC` (15 s) coasts as CRC describes: it keeps its
own target symbol (CRC has no coast symbol; the prototype's numbered gray circle was dropped
2026-12-20 as too big), field E reads `CST`, it gets a coast number (300-999, reused once
released), and it is listed in the COAST/SUSPEND list (`window.CsList`, top right under the DCB: 5 per page,
click the header to expand, middle-click it to move). **The list's header is the clock** (date
and HHMM/SS), as in CRC; `#zulu-clock` is kept for the replay wiring but hidden.
The server still purges at 45 s. Unknowns and vehicles never coast (CRC coasts aircraft). 15 s,
not 1-2 scans, because this process may see only a share of the STDDS queue.

## Display Control Bar, history trails and vectors

`asdex/dcb.js` (`window.AsdexDcb`) draws the DCB as CRC documents the fielded ASDE-X one
(`docs/crc-asdex-reference.md`, `docs/img/asdex/dcb/`; colors measured off `main.png`), not the
2001 prototype's: 14 columns of
two rows, with TOOLS, BRITE, CHAR SIZE and DB EDIT submenus. It owns only the buttons and the
editing state; everything it changes is in `scope.js` behind `window.AsdexScope`. A value button
(RANGE, ROTATE, VECTOR, LDR LNG, HISTORY, brightness, sizes) is selected by a click, then the wheel
or typed digits change it, Enter or a click accepts and Esc puts the old value back. Buttons SWIM
cannot back (SAFETY LOGIC, TEMP DATA, LOCAL, DB AREA, TRK SUSP, INIT/TERM CNTL, OPER MODE, PREF,
window buttons) are drawn in CRC's lighter "not simulated" gray and do nothing. Keys: F6 DB,
F8 MAP RPOS, F9 UNDO, F10 DAY/NITE, Ctrl+Home DEFAULT, `/` LDR LNG. The wheel zooms about the
center, Alt+wheel about the cursor, Shift+wheel rotates. Menus are rebuilt every render, so the
cell being edited is matched by `key`, never by identity.

- **RANGE is the screen width in hundreds of feet**, computed from the map scale, so DEFAULT (fit
  the surface) can read above 300.
- **VECTOR is read as seconds of travel**: CRC gives the 1-20 range and no unit.
- History dots and vectors are drawn in the target's own color (manual), on one canvas
  (`TrailLayer`, pane `trails`). A history point is recorded only when the target moved 3 m.
- Settings live in `localStorage['asdex-dcb']`, so SHARE carries them. The status bar's FONT, ROT
  and ALT..VEL controls are hidden (`.dcb-dup`) but kept, because SHARE reads FONT and ROT.
- Brightness 95 is full; above that changes nothing. It works by opacity/filter per element class
  (`--br-*` variables), and BAKGND scales the background color.

## Directory Page (`asdex.html`)

- Polls `GET /api/asdex` every 5 seconds
- CSS grid of airport cards, sorted by track count descending
- Each card: ICAO code (22px, `#cccc44`), known airport name lookup, track count
- Click → `/asdex/{icao.toLowerCase()}`
- `AIRPORT_NAMES` dict for ~41 known airports; unknown airports show blank name
- ERAM dark style: `#111` background, `#cccc44` text, ERAM font

## `UNKN` is not a callsign, and treating it as one deleted unknown targets

**ASDE-X labels a target it has not identified `UNKN`**, transiently, and every path here that
matches tracks by callsign took that at face value. The one that did the damage is the AT/AD
merge in `ProcessSmesXml`: when a track gains a callsign it "absorbs" any other track with that
callsign as a redundant ADS-B copy and **deletes it**. So each target labelled `UNKN` deleted
whichever target had the label before it, and that one was re-created on its next report a
second later. Measured at KDFW off the live socket: one `UNKN` at a time, each previous one
absent from the next batch. Found by a 24 h removal monitor, not by looking at the scope.

`RealCallsign` maps `UNKN` (and blank) to null where both AT and AD callsigns are parsed, so no
matching path can see it. The batch dedupe (`DeduplicateByCallsign`) also skips non-flight ids
and keeps the shown track id for as long as that track exists, drawing it at the freshest
member's position (`AsdexTrack.DrawnAt`), because swapping track ids is the same flicker for
two tracks of one flight.
`AsdexDedupeTests` pins both, including through `ProcessSmesXml`.

## AT and AD are two numbering spaces, and sharing one dictionary made KORD flicker

The 24 h monitor caught KORD targets vanishing and returning: 2,069 in a day, 1,303 missing
from one or two batches and 766 purged at 45 s and back within minutes, mostly untagged
targets and vehicles. Three causes, all in how an ADS-B (AD) report finds its surface (AT)
track:

- **AD and AT track numbers are separate, and both were stored by bare number.** An AD report
  merging into its AT track removed "its standalone copy" with `TryRemove(adNumber)`, which
  deleted whatever AT track had that number. It came back on its next report. Standalone AD
  tracks are keyed `AD:{n}` now (`AdKey`, `AsdexTrack.IsAd`).
- **The AD link was not remembered.** Only full AD reports carry the callsign, so each one
  merged into the AT track and removed the standalone, and the next partial report created it
  again with no callsign. Live: UAL2620's AD track went absent and came back blank, same
  GUFI, same spot. `_adLink` keeps AD number to AT track for the life of the AT track.
- **AT reports were redirected to any track within 20 m** that was untagged or shared the
  squawk. A tug at a parked aircraft's nose took the aircraft's reports (or the reverse); the
  other track stopped updating, was purged 45 s later, and reappeared once they separated. An
  AT report now always lands on its own track number, and only a standalone AD track can be
  folded into a new one (`FindAdTwin`).

After that deploy, all 43 airports together showed 25 blinks in 10 minutes (KORD 18 in 9
minutes before, 2 after; 29 airports had none). Eleven of the 25 were the case the removed 20 m
merge had been hiding: **ASDE-X itself sends several AT track numbers for one aircraft**, with
its callsign and squawk, at the same spot (five for RPA4409 at KDCA, three for DAL1716 at
KORD). The callsign dedupe showed one and, with a 10 s hold, handed the face to whichever had
reported last as they took turns. The face now keeps its id until that track is purged and is
drawn at the freshest member's position, the same face/position split the NAS dedupe uses.
A lone track is remembered as the face as well, so a second track of the same flight that
appears later (and is fresher, having just reported) does not take the face from the one
already on the scope; entries for callsigns no longer at the airport are dropped each batch.

**The shown id outlives its track.** ASDE-X also starts a new track number for an aircraft it
already tracks; the new one picks up the callsign, and the old one goes quiet and is purged 45 s
later. With the face held, that purge was when the id switched (11 of 28 blinks in one 10-minute
capture). Now the flight keeps the id it was shown under, at the live track's position, until
ASDE-X reuses that number for another target, and the purge sends no `remove` for it. One
consequence: a flight's shown `trackId` need not be any track ASDE-X currently reports; nothing
looks a track up by it. `FlushDirty` and `PurgeStaleTracks` also share a lock now: on separate
timer threads, a batch built just before a purge arrived after its `remove` and redrew the
target for a second.

`AsdexDedupeTests` pins all of it; each new test fails on the old code.

## Track Purge Timing

| Timer | Interval | Action |
|---|---|---|
| `FlushDirty` | 1s | Broadcast all tracks for dirty airports |
| `PurgeStaleTracks` | 10s | Remove tracks with `LastSeen > 45s ago`, notify clients |

Client-side purge: none implemented (server handles it authoritatively via `remove` messages).
