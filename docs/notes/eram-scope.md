# ERAM Scope Display (`eram.html`)

## Data Block Format (ERAM 5-line with Line 0)
```
  P                    ← Line 0: Point-out indicator (P=pending, A=accepted, between chars 2-3)
 R  AAL123            ← Line 1: Callsign (Column 0: R = non-owned track)
    360C357            ← Line 2: {assigned FL}{status}{reported FL}
    1234 H33           ← Line 3: CID + Field E (groundspeed OR handoff)
    DCA                ← Line 4: Destination (FAA LID)
```
Line 0 only appears when the flight has an active point-out to/from the selected facility. Point-out data from SFDPS expires after 3 minutes (server-side) since SFDPS sends no explicit clear/acceptance signals.

**Point-out indicator behavior (per ERAM spec):**
- `P` (yellow) = pending point-out for both originator and receiver
- `A` (white) = acknowledged point-out (originator side)
- Point-out indicator requires sector-level match (selected sector must be orig or recv sector)
- No sector selected = no point-outs shown
- Dwell box excludes Line 0; FDB→LDB toggle is blocked persistently after any point-out (`<FLID>` → use `QP <FLID>` to unblock)
- Client-side 3-minute timeout: point-outs auto-expire if user doesn't interact
- Multi-receiver: originator menu shows each receiving sector as a separate row
- **Click P on line 0** → opens pop-up menu showing sector(s); **Click A on line 0** → removes A indicator from FDB
- **Pop-up menu**: shows `P [sector]`, draggable by title bar
  - Closed by left/middle clicking title bar or X; also closed on map pan/zoom
  - **Originator menu**: receiving sector in yellow with yellow box (pending) → white unboxed (acked)
    - Click pending sector → simulate remote ack (P→A on line 0, menu stays open showing white)
    - Click acked sector → clear point-out, close menu
  - **Receiver menu**: initiating sector in cyan with cyan box (pending) → white unboxed (acked)
    - Click sector → acknowledge PO (MCA: "ACCEPT — ACKNOWLEDGE PO"), P removed from line 0, menu closes

**Line 2 altitude display formats:**
- `{afl}C` = conforming (reported within ±200ft of assigned)
- `{ifl}T{rfl}` = interim altitude assigned (from SFDPS interimAltitude)
- `{afl}↑{rfl}` = climbing to assigned altitude (reported below assigned)
- `{afl}↓{rfl}` = descending to assigned altitude (reported above assigned)
- `{ifl}P{rfl}` = procedure altitude assigned (via QQ P command, local only)
- `{afl}XXXX` = no Mode C data at all
- `VFR` or `VFR/{rfl}` = VFR assigned altitude (from SFDPS `<vfr/>`)
- `VFR/{afl}` = VFR-on-top with altitude (from SFDPS `<vfrPlus>`)
- `{floor}B{ceil}` = block altitude (from SFDPS `<block>`, e.g. `180B240`)

**SFDPS `assignedAltitude` sub-types:**
- `<simple>` (98.5%) — numeric altitude in feet
- `<vfr/>` (0.3%) — VFR flag, no altitude value
- `<vfrPlus>` (1.2%) — VFR-on-top with altitude
- `<block><above>/<below>` (0.04%) — block altitude range; `above` = floor, `below` = ceiling

**HZ `assignedAltitude` = Mode C (radar-reported altitude), NOT controller-assigned.**
HZ heartbeat messages carry the current Mode C reading in the `assignedAltitude` XML field. This causes altitude oscillation if not skipped (e.g., FL240 assigned → 13300 Mode C → FL240 restored by TH). `ProcessFlight()` skips `assignedAltitude` from HZ messages to prevent this.

**Interim altitude** has no sub-types in SFDPS — only `<interimAltitude uom="FEET">value</interimAltitude>`. Procedural/temp/local distinctions (QQ P, QQ L, QQ R) are local ERAM concepts not reflected in the SFDPS feed. Interim is set exclusively by LH messages. Cleared via absence in four full-state-snapshot sources:
1. **LH with `<interimAltitude xsi:nil="true"/>`** — explicit nil clear (note: `xsi:nil` is namespaced, requires XNamespace lookup)
2. **LH, FH, AH, or HU with no `<interimAltitude>` element** — these are full state snapshots (carry `assignedAltitude`, `aircraftDescription`, `route` at 100%). Absence of `interimAltitude` means interim is not active. Investigation of 19K messages confirmed: AH/HU carry 100% of the same fields as FH but NEVER carry `interimAltitude` (0/197 when interim is active). Other sources (TH/OH/HX/HP) are event-specific — absence is incidental, not authoritative.

SFDPS does not always send LH clears during inter-sector handoffs — the clearing FH/AH/HU from the new sector is often the only signal.

**Line 3 Field E (right side after CID, in priority order):**
- `HIJK` = squawk 7500 (hijack)
- `RDOF` = squawk 7600 (radio failure)
- `EMRG` = squawk 7700 (emergency)
- `ADIZ` = squawk 1276 (ADIZ penetration)
- `LLNK` = squawk 7400 (lost link / UAV)
- `AFIO` = squawk 7777 (military intercept)
- `Hxxx` = handoff proposed to sector xxx (flashing H + sector, alternates with GS)
- `HUNK` = handoff proposed, unknown sector
- `Oxxx` = handoff accepted by sector xxx (steady O + sector, alternates with GS)
- `OUNK` = handoff accepted, unknown sector
- `Kxxx` = handoff forced via /OK to sector xxx (from SFDPS AH message)
- Completed handoff: rotates O/K indicator with groundspeed for 60s
- `CST` = coast track (no position update for >24s)
- `####` = received beacon code differs from assigned (shows actual received code)
- `NONE` = no beacon code received but track has an assigned code
- Normal: `{dest_letter}{groundspeed}` (e.g., `W420` where W=DCA destination code)

## Handoff Facility Codes
Defined in `handoff-codes.json`. Default mappings (e.g., ZDC=W, ZNY=N, ZOB=C) with per-facility overrides (e.g., when viewed from ZDC, PCT shows as "E").

## FDB vs LDB Display
- **FDB (Full Data Block)**: diamond overlay + 4-line data block + leader line + velocity vector
- **LDB (Limited Data Block)**: symbol character only (no diamond) + 2-line callsign/altitude, no leader or vector
- **Dwell emphasis**: FDB gets a yellow box border starting after column 0 (`::before` at 1.5ch); LDB gets a full `outline` around the entire block
- `.ac-db` div carries `fdb` or `ldb` CSS class for targeted styling

## Track Symbols
- `◇` hollow diamond — current position (FDB tracks only, not shown for coast tracks)
- `\` — correlated beacon (squawk + flight plan)
- `/` — uncorrelated beacon (squawk, no flight plan)
- `+` — uncorrelated primary (no squawk)
- `◇` — flight plan aided (flight plan, no squawk)
- `#` — coast track (no position update for >2 scan cycles / 24s)
- `•` — reduced separation (at or below FL230)

## Coast Track Behavior
Coast detection uses two sources, primary winning:
1. **ERAM coast indicator** (primary) — `@coastIndicator` attribute on SFDPS `<position>` element. Only present when the track is coasting at the facility level (~0.2% of position messages). Parsed server-side into `FlightState.CoastIndicator`, sent to client as `CoastIndicator: true`.
2. **Time-based fallback** — no position update for >26 seconds (2 SFDPS cycles + 1s batch + jitter). Catches cases where SFDPS stops sending TH messages entirely.

When coasting:
- Position symbol changes to `#` (hash) — rendered as CSS geometry (2H + 2V lines)
- Diamond overlay is hidden (no radar return = no diamond)
- Velocity vector is hidden (stale velocity data)
- Data block stays visible (FDB/LDB as normal)
- History dots continue to decay normally (time-based)
- Recovery: any new position update immediately exits coast mode

## Track Extrapolation (Dead Reckoning)
When position age is 12-26 seconds (missed one radar scan but not yet coasting), `displayPosition(f)` extrapolates the marker position using `trackVelocityX/Y`:
- **posAge ≤ 12s**: actual position (normal)
- **12-26s, not coasting**: velocity-extrapolated position — target keeps moving along trajectory
- **Coasting**: freezes at last known position

This reduces false coast visual artifacts when SFDPS occasionally delays a TH message. Applied to marker placement, velocity vector origin, and DRI halos. History dots use their stored positions (not extrapolated).

## ERAM Position Enrichment
Server-side, each TH/HZ message's `<position>` element provides additional data beyond lat/lon:
- **`targetPosition`** — ERAM Kalman-filter predicted next position (lat/lon). Present in ~98% of position messages.
- **`targetAltitude`** — ERAM-predicted altitude in feet. Skipped when `@invalid="true"` (4 observed). Stored in `FlightState.TargetAltitude`.
- **`coastIndicator`** — boolean attribute, only present when coasting. Stored in `FlightState.CoastIndicator`.
- **`positionTime`** — actual radar fix time (vs message receipt time). Not yet used but documented.
- **`reportSource`** — which sensor reported position (e.g., "SURVEILLANCE"). Not yet used.

## Time-Based History Decay
History symbols age out based on wall-clock time, like real radar:
- Each history point carries a timestamp (`performance.now()` when recorded)
- Render cutoff: `MAX_HISTORY × SCAN_INTERVAL` (e.g., history count 5 × 12s = 60s window)
- Points older than the cutoff are not drawn, regardless of count
- Server snapshots include `Age` (seconds since position) so history reconstructs properly on refresh

## DROPPED Flight Grace Period
DROPPED flights remain visible for 1 minute after the last update, then disappear from the scope. This handles handoff transitions where the old center drops the track before the new center sends position. Server retains flight data for 60 minutes for API queries and event logs.

## Settings (no sidebar since 2026-12-21)
The owner had the settings sidebar removed: the toolbar covers most of it. Its form controls are
still in `scope.html`, hidden (`#sidebar-wrapper { display: none }`), because the toolbar
(`getSelectVal('sel-vector')`, `setRangeVal('rng-bnd-hi', ...)`) and `saveSettingsToLocalStorage`
use them as state. Do not delete one without moving its state to a variable first.
- Options with no toolbar button are under SCOPE OPTIONS on `/eram` (`eram/index.html` `OPT_DEFS`).
  They write `eram-settings` (or the `eram.bndSource` / `eram.bndAltFollow` keys); an open scope
  applies them at once from the `storage` event (`applyScopeOptions` sets the hidden control and
  fires its own handler). A new option needs a row in both lists.
- Station actions are MCA commands: `XX EDST`, `XX RESTORE`, `XX TMU ON|OFF`, `XX SHARE`,
  `XX FULL`, `XX REPLAY`, `XX FAC`, `XX SEC`, `XX VCI`, `XX OFFSET`.
- The toolbar's Up/Down arrow moves the toolbar to the top or bottom edge (`setToolbarBottom`,
  saved as `tbBottom`).

## Callsign Deduplication
When a facility is selected, the same physical aircraft may exist as multiple GUFIs (one per ARTCC tracking it). The render loop deduplicates by callsign — for each callsign, only the GUFI whose controlling/reporting facility matches the selected facility is shown. This prevents stacked duplicate targets. Dedup applies to markers, history symbols, and velocity vectors. When "All" is selected (no facility), no dedup is applied.

## Rendering Architecture
- Leaflet markers use `L.divIcon` with custom HTML for position symbol + data block
- Canvas overlay (separate pane, z-index 440) draws history symbols + velocity vectors (vectors FDB only)
- History symbols rendered via `drawSymbolGeometry()` on canvas (CSS geometry, not font)
- Font size adjustable at runtime; `updateFontSize()` sets CHAR_W and LINE_H (`charW()`, `rowH()`: rows 1.46 capital heights apart in the ERAM face, 1.25 of the size in the others)
- **Text must sit on whole pixels.** vEDST's ERAMv300 is unhinted and its grid only lands evenly near 18 px, so at 10 px
  its strokes smeared, and the 0.5 px letter-spacing, 12.5 px rows, 1.5ch column 0 and 28.28 px leader each added a
  fraction. Now `tools/fonts/fit_eram_font.py` builds `ERAMv300-fit.ttf`: one cut per size on the `opsz` axis, which the
  browser sets to the CSS px size. Its advances are the `CUTS` table; `charW()` must agree with it. Use
  `letter-spacing: var(--eram-ls)` (0 for this face) and round any offset a data block hangs from, but only when `fontFace === 'eram'`:
  the owner wants ERAM pixel left exactly as it was.
- Leader lines are inline SVGs within the marker div

## NEXRAD Weather Radar
- Data source: Iowa State Mesonet WMS (n0q composite, 5-min updates)
- Tiles fetched as canvas, pixel colors remapped from NWS palette to ERAM-style:
  - Moderate (greens/yellows in NWS → solid blue `#0044ff`)
  - Heavy (oranges/reds → checkered cyan `#00ccff` and black, alternating pixels)
  - Extreme (dark reds/magentas/purples → solid cyan `#00ccff`)
- NX LVL: OFF (hidden), 3 (extreme only), 23 (heavy+extreme), 123 (all levels)
- Brightness slider controls tile layer opacity (0-100%)
- Custom Leaflet GridLayer in 'nexrad' pane (z-index 250, below boundaries)
- Auto-refreshes every 5 minutes; CORS-enabled canvas pixel manipulation

## MCA Commands (Message Composition Area)
| Command | Action |
|---------|--------|
| `<1-9> <FLID>` | Position data block (numpad layout) |
| `<1-9>/<0-3> <FLID>` | Position data block AND set leader length in one command |
| `// <FLID>` | Toggle VCI (Visual Communications Indicator) |
| `/<0-3> <FLID>` | Set leader line length |
| `QU [min] <FLID...>` | Route display (default 20 min, `/M` = full route) |
| `QU <FLID>` | Clear route for flight (toggle) |
| `QU` | Clear all route displays |
| `QF <FLID>` | Query flight plan → show in Response Area |
| `QD` | Clear Response Area |
| `QL [sector...]` | Quick Look sectors (force FDB); `QL` alone clears |
| `QZ <alt> <FLID>` | Set assigned altitude (e.g. `QZ 350 UAL123`) |
| `QZ VFR[/<alt>] <FLID>` | Set VFR or VFR-with-altitude; `QZ OTP <FLID>` for on-top |
| `QZ <floor>B<ceil> <FLID>` | Set block altitude (e.g. `QZ 180B240 UAL123`) |
| `QQ <alt> <FLID...>` | Set interim altitude; multiple FLIDs: `QQ 110 JBU123/429` |
| `QQ P<alt> <FLID>` | Set procedure altitude |
| `QQ L<alt> <FLID>` | Set local interim altitude |
| `QQ R<alt> <FLID>` | Set interim + reported altitude |
| `QQ <FLID>` | Clear interim/procedure altitude |
| `QR <alt> <FLID>` | Set controller-entered reported altitude |
| `QS <heading> <FLID>` | Set heading (3-digit, 001-360) |
| `QS /<speed> <FLID>` | Set speed |
| `QS \`<text> <FLID>` | Set free text (backtick prefix) |
| `QS * <FLID>` | Clear all HSF data; `*/` = heading only, `/*` = speed only |
| `QS <FLID>` | Toggle HSF display on line 4 |
| `QP A [sector] <FLID>` | Acknowledge point-out (receiver: removes P; originator: P→A) |
| `QP <FLID>` | Clear point-out indicator + FDB→LDB |
| `QX <FLID>` | Drop a track from display (instant timeout — one-way, no restore) |
| `XX VCI ON\|OFF` | Auto VCI on/off (bare `XX VCI` reports state) — same switch as SCOPE OPTIONS on /eram |
| `XX OFFSET ON\|OFF` | Auto data block offset on/off (bare `XX OFFSET` reports state) |
| `WR R <station>` | Display METAR for station in Response Area (e.g. `WR R DCA` or `WR R KDCA`) |
| `LA <loc1> <loc2> [/<spd>\|T/<spd>\|T]` | Range/bearing between two locations; T = true bearing |
| `LB <fix>[/<spd>] <loc>` | Range/bearing from fix to location |
| `LC <fix>/<time> <track>` | Required speed to reach fix at HHMM zulu time |
| `<FLID>` | Toggle FDB/LDB for flight (blocked during active point-out) |

FLIDs can be callsign, CID, or squawk (beacon code). Per CRC spec: "Aircraft IDs, assigned beacon codes, and CIDs are all FLIDs." Resolution priority: CID (facility-matched) > callsign > squawk, preferring visible flights. When multiple flights share the same CID (e.g., recycled CIDs from dropped flights not yet purged), `findFlight` prefers visible, non-dedup-hidden flights over stale/hidden ones.

**F-key shortcuts:** F1=QF, F2=QP, F4=QX, F5=QZ, F6=QU, F7=QL, F8=QQ, F9=QB; Shift+F2=QD, Shift+F7=WR, Shift+F8=QR. Each clears MCA and inserts the command prefix.

## Aftermarket Automation (not real ERAM, opt-in)
Both are under SCOPE OPTIONS on /eram, default OFF, persisted in localStorage, and toggleable from the MCA via `XX VCI ON|OFF` / `XX OFFSET ON|OFF`.

**Auto VCI** — checks a track in on frequency (VCI) `AUTO_VCI_ON_DELAY_MS` (2.5 min) after your sector takes control, and removes it `AUTO_VCI_OFF_DELAY_MS` (1 min) after control transfers away. Only VCI it set itself is auto-managed (`vciAutoManaged`), so a manual `//` toggle is never overridden.

Keyed on `iControl(f)` — whether the controlling unit is one of our sectors — **not** on the `classifyTrack()` display class. `classifyTrack()` returns `'ho'` the moment any handoff involves us, including an outgoing one we've only *proposed* while still working the aircraft, which would start the removal clock at handoff initiation instead of completion. Control only moves when the receiver accepts, so keying on `iControl` drops VCI a minute after the handoff completes. It also stops an emergency (class `'emrg'`) on our own frequency from losing its VCI.

The on-clock is seeded from the server's `controlAgeSec`, **not** from when the page first saw the track — so opening a sector mid-session (or reloading) immediately checks in everything already established on that frequency instead of restarting a 2.5 min timer on each.

`controlAgeSec` comes from `FlightState.ControlSince`, stamped in `ProcessFlight()` whenever `<controllingUnit>` changes (the moment the handoff is taken). It's persisted in the flight cache and emitted by `ToSummary()` as an age in seconds, like `PosAge`.

**Auto offset** (engine since 2026-12-21: `shared/auto-offset.js`, shared with STARS and ASDE-X; target symbols and shown history dots are weighted obstacles, and the clearance is `SwimAutoOffset.pad`, 2 px at zoom 6 plus 1 px per level in, scaled down by the share of the screen the blocks cover) — parks full data blocks **abeam the aircraft's own direction of travel** and keeps them from overlapping each other. Runs once per render after markers exist (block sizes measured from the DOM), in `autoOffsetPass()`:
- Candidate octants are ranked by how close they are to abeam the track vector (from `trackVelocityX/Y`, so the aircraft's left/right, not the screen's) — blocks off a wingtip read much better than ones fore/aft. Right side wins ties. For a northbound track the order is `6 (E), 4 (W), 9 (NE), 3 (SE), 7 (NW), 1 (SW), 8 (N), 2 (S)`.
- **First sight**: a track with a usable vector is placed abeam immediately (first free slot in that order), so the standing arrangement is wingtip blocks rather than everything stacked at the NE default. A track with no vector yet (stationary, velocity not reported) is left at the default and placed once it's moving.
- **After that it's sticky**: a placed block only moves when its current position is actually in conflict, then it's held for `AUTO_OFF_HOLD_MS` (10s) before it may move again. It does **not** re-orient as the aircraft turns. Entries are processed in gufi order so placement is deterministic.
- Manually placed blocks (`dbPositions`) are immovable obstacles — auto blocks work around them, never the reverse. Auto choices live in a separate `autoDbPositions` map; `effDbPos()` resolves manual → auto → default NE.
- **Saturation** (zoomed out, small screen, heavy traffic — overlap physically unavoidable): `firstFree()` finds nothing, so `leastOverlap()` picks the slot with the smallest total overlap area, ties going to the more-preferred (abeam) slot. An already-placed block only relocates if the alternative is *strictly* better, so a saturated screen doesn't churn. Overlap is never fully eliminated — nothing can — but blocks don't pile onto one side.
- **Hard cap**: the whole pass is skipped above `AUTO_OFF_MAX` (250) **on-screen tracks** (FDB + LDB — the cost scales with both, since every target is an obstacle). Above that, blocks keep whatever position they last had, which may be stale from a different zoom level. This is a CPU guard, not a display policy — at that density the real answer is TMU mode, which hides data blocks entirely.

## Data block rules from FAA TI 6110.100 (R-position manual, ch. 4)
The user wants the real manual to win over CRC. Implemented from it:
- **CODE** (held) shows the *reported* beacon code in Field E of every FDB and on LDB line 3, special
  codes as HIJK/RDOF/EMRG, four blanks when no code, no timesharing. **SPEED** (held) shows ground
  speed in Field E of all FDBs, no timesharing. **VRI** (held) appends `+18`/`-18` (hundreds of fpm)
  after the reported altitude; under 100 fpm shows nothing. The rate is a client-side slope over the
  last ~60 s of Mode C samples (`vertRateFpm`), since SFDPS publishes no vertical rate.
- **Non-RVSM indicator**: a coral box around the last character of Field B for a flight whose
  ICAO item 10a lacks `W` (`rvsm:false` from `EdstLists.IsRvsm`) assigned FL290-FL410. **NON-RVSM**
  toggle. **Non-ADS-B "A"** (coral) in the RDB when item 10b has no B1/B2/U1/U2/V1/V2, behind
  **NONADSB**. Both are null (never flagged) when the plan has no codes.
- **V** target symbol for code 1200. **H** position symbol while `ArrivalWatch` sees the flight
  holding (`GET /api/arrivals/holding`, polled 30 s, live only): a radar-derived hold, not ERAM's
  hold data, which SWIM does not carry.
- **FDB LDR** sets the default leader length (0-3); **E-LDB**: clicking an LDB's altitude line
  toggles it to the enhanced LDB (altitude line with VRI).
- **Radar filter** (4.15, Table 4-6): ALL LDBS (default on), PR LDB / UNP LDB (paired = has a
  flight plan; SWIM has no Beacon Code Selection List, so every code counts as listed, which makes
  them "paired / unpaired LDBs" when ALL LDBS is off), NON MODE-C (off hides non-FDB targets with
  no Mode C). ALL PRIM, SELECT BEACON, PERM ECHO, STROBE LINES, WX1-3 and the NX altitude strata
  are grayed: the feed has no such data.
- **Brightness** (4.16, Table 4-7): LINE 4 (line 4 + FDB VRI, 50 = FDB color) and DWELL (50 =
  full yellow) are live. **Font** (4.17): RDB is live; LINE 4 / LDB stay on the FDB character
  grid (the block layout is computed from one CHAR_W), TOOLBAR and OUTAGE are fixed, all grayed.
Not done, on purpose: X correlated-primary (missing squawk is a data gap, not a primary return),
the exceptional-vertical-rate X (its threshold is adaptation), BCAST FLID (no unpaired targets).

## R-side list views (TI 6110.100 ch. 8, 11.2, 12, 13.3-13.5)
`eram/views.js` (`window.EramViews`) draws the HOLD, DEPT, INBND, MRP, CONFLICT ALERT and CFR
views from the VIEWS toolbar: gray header with M (view menu) and `-`, gold tear-off bar per sublist
(click the heading to suppress it), red dot for two flights at one altitude in a sublist, coral box
for non-RVSM. Open views and their prefs persist in `localStorage['eram-views']`. Stand-ins where
SWIM lacks the data, all on purpose:
- **HOLD** is `ArrivalWatch`'s radar-derived holds for flights the selected center controls; the
  sublist is the destination (SWIM has no hold fix) and EFC is blank (no EFC on the feed).
- **DEPT** is `/api/edst/dep` by origin; **INBND** is the ACL's TFMS-predicted entries by the
  facility controlling them now (BOUNDARY TIME gives one time-sorted list).
- **MRP** is `/api/tbfm/eram` records for the selected center, sublist per airport + scheduled
  point, DCT = STA - ETA in SEC or MIN per sublist; title gets `OLD -` when TBFM is over 60 s old.
  Opening it keeps `pollTbfm` running. SPEED and RESEQ are grayed (no TBFM speed advisories).
- **CONFLICT ALERT** lists the scope's own STCA pairs (below) that involve a flight the selected
  center controls (and sector, when sectors are selected); it opens itself on a new pair,
  middle-click toggles the X suppression, which also stops that pair blinking.

## Conflict alert (STCA) on the scope (TI 6110.100 4.3.10, 11.2; CRC ERAM docs)
`eram/stca.js` (`window.EramStca`, pure, loads in node) runs every 5 s over the visible tracks
(position, Mode C and velocity required, coasting skipped), 4 minutes ahead in 5 s steps: 5 NM,
or 3 NM when both are at or below FL230, and 1,000 ft (2,000 above FL410, or at FL290 and above
for a non-RVSM flight). Altitude follows the data block: a climbing or descending track levels at
its interim, else assigned altitude; a level track may be anywhere between its altitude and that
one (CRC's two level-off examples). Only pairs with one flight controlled by the selected center
alert. Alerted FDBs blink bright/dim (text, leader, symbol and vector) every 500 ms.
Ours, because ERAM's adaptation is not published: the 3,000 ft floor, VFR pairs at 2 NM (the
manual's example value), the vertical rate from the client's Mode C slope, the same-aircraft skip
(same callsign / Mode S / co-located squawk), and no LOA transitional criteria. Not built: Mode C
intruder conflict data blocks (SFDPS carries no uncorrelated targets) and E-MSAW (no public
minimum-altitude data).
- **CFR**: while it is open `QF <FLID>` posts the plan there (`QF R <FLID>` still goes to the RA).
  FIX is the origin until departure and TIM is blank: SWIM has no coordination fix/time.
AUTO HO INHIB, CPDLC ADV/HIST/TOC SET, FLIGHT EVENT, GROUP SUP, SSA FILTER and UA are grayed.

## Track Suppression
Middle-clicking a non-owned track's target symbol toggles: LDB ↔ FDB. `QX <FLID>` is a one-way drop (same as timeout). Hidden tracks (via QX) are cleared on facility change or page refresh. Per CRC spec, middle-clicking a target or map location with an MCA command pending appends the FLID/location and immediately executes (equivalent to left-click + Enter). Left-clicking a target or map location with MCA content inserts a FLID/location placeholder without executing. Locations for LA/LB/LC can be entered by clicking a target (inserts FLID), clicking the map (inserts lat/lon), or typing a callsign/CID/fix/navaid/airport.

## HSF (Heading/Speed/Free text) — Line 4
Line 4 shows controller-assigned heading, speed, and free text data. Two sources merged via `getEffectiveHsf()`:
1. **Server clearance data** — from SFDPS `cleared` element (`clearanceHeading`, `clearanceSpeed`, `clearanceText`)
2. **Local QS overrides** — entered via QS commands in the MCA (local wins per-field)

Display normalization: 3-digit numeric headings get `H` prefix (255→H255), speeds get `S`/`M` prefix. Runway headings (15R), codes (PH, VK) pass through unchanged.

When clearance data exists (from either source), line 3 shows a ↴ indicator. Server clearance data always displays on line 4 without requiring manual toggle; local-only QS data requires toggling via ↴ click or `QS <FLID>`. Free text takes priority (fills line 4); otherwise heading and speed are positioned with speed aligned to the ↴ column.

## NASR Route Resolution
On startup, SwimServer downloads FAA NASR 28-Day Subscription data and parses:
- **NAV_BASE.csv** — VOR/VORTAC/NDB navaids (lat/lon by identifier)
- **FIX_BASE.csv** — Named waypoints/fixes
- **APT_BASE.csv** — Airports (FAA LID + ICAO)
- **AWY_BASE.csv** — Airways with ordered fix sequences (AIRWAY_STRING)
- **STAR_\*.csv / DP_\*.csv** — SID/STAR procedures with fix sequences

Route strings from SFDPS `nasRouteText` are tokenized and resolved:
- `DCT` tokens skipped (direct-to)
- Airways (J/V/Q/T + digits) expanded via AIRWAY_STRING fix traversal
- SID/STAR names matched against procedure database, fix sequences expanded
- All other tokens looked up as navaid → fix → airport (disambiguated by proximity)
- Origin/destination airports added from flight plan fields

Data cached in `nasr-data/{AIRAC-date}/`, auto-refreshed every 24 hours.

## Destination Airport Codes
Per-ARTCC single-letter destination codes in `destination-codes.json`. When a facility is selected, normal Field E shows `{letter}{groundspeed}` (e.g., `W420` where W=DCA). Add more ARTCCs by adding entries to the JSON file.


### Redraw cost: isVisible is cached per visibility epoch (2026-12-21)
Profiled live on a full feed (~9,800 flights, ZDC): isVisible ran ~29,000 times per 2-second
redraw (callsign map, marker loop, overlay history and vectors, STCA), about 50 ms of each redraw.
`isVisible` now keeps its answer on the flight (`f._visE`/`f._vis`) for one `_visEpoch`. doRender
starts an epoch right after rebuilding `activeCallsignSet`; `invalidateAllMarkers` starts one for
any display change. Between redraws every caller (overlay, STCA, commands) sees the answer the
markers were drawn from. A new visibility input must either be read after the epoch starts or
call `invalidateAllMarkers()` when it changes.

## Pan performance (2026-12-21)
A drag pan used to force the full marker pass (`doRender`, 55-95 ms at a busy facility) on every
Leaflet `move` event, so every drag frame stalled. Leaflet already translates the marker pane and
the overlay canvas during a pan, so now: `move` redraws only the overlay canvas, at most every
150 ms (to fill the uncovered edge); the 2 s repaint is held between `movestart` and `moveend`
(with a 1 s guard in case a `moveend` is lost); `moveend` forces one repaint. Zoom, viewreset and
resize still force an immediate repaint.

