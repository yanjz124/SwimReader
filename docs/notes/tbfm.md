# TBFM metering → ERAM STA / DELAY RDBs (needs its own subscription)

**None of the five feeds carry TBFM schedules.** STA and meter-fix delay come from the **TBFM
Metering Information Service (TBFM MIS)**, a separate SCDS subscription. `TbfmBridge` consumes it
with `TBFM_HOST`/`TBFM_VPN`/`TBFM_USER`/`TBFM_PASS`/`TBFM_QUEUE` (`TBFM_FLOWS` for receivers, default **10**: TBFM runs 164-550 msg/s, several times SFDPS,
and 3 flows sat at ~12 s lag that never drained), and
stays disabled while `TBFM_USER` is unset. It runs inside the `SWIM_FEED_HOST` guard like the others.

- Message shape (verified live 2026-11-02): `<env envSrce="TMA.ZOB.FAA.GOV">` → `<tma>` →
  `<air aid apt dap gufi tmaId cid airType>`, then `<sta><mfx/><sta_sfx/><sta_dfx/><sta_rwy/></sta>`
  and `<eta><eta_sfx/><eta_dfx/><eta_mfx/><eta_rwy/></eta>`, usually in **separate** messages.
  **There is no `sta_mfx`**: the meter-fix STA is `sta_sfx`/`sta_dfx` (equal in every sample), and
  `eta_mfx` can differ from `eta_sfx` by ~1 min, so delay pairs `sta_sfx` with `eta_sfx`.
  `GET /api/tbfm/debug` keeps 20 raw samples plus a count of every element name seen.
- TBFM's `gufi` is ERAM's short form (`KK756252Wv`). **SFDPS doesn't carry it** (its GUFIs are UUID
  or `us.fdps.*`), so matching to a target is by callsign + destination.
- **One flight, several STAs.** Each ARTCC's TBFM (`envSrce` `TMA.ZLC.FAA.GOV`, exposed as
  `ctr: "ZLC"`) publishes its own record with its own meter point. Extended metering means a DFW
  arrival can be metered by ZLC to `D34S`, ZDV to `ABQ` and ZAB to `CME` at once; ~23% of
  callsigns had more than one record. The scope shows only the record whose `ctr` is the selected
  facility (or the controlling center when none is selected), the same rule as CIDs, and nothing
  when that center isn't metering the flight.
- Updates are partial; fields merge non-null onto a record keyed `envSrce/tmaId` (fallback `aid/apt`).
  Purged 20 min after the last update, or 10 min after the **latest** of its meter-fix and
  runway STAs has passed — not the first of the two, or the record would vanish while the
  runway STA was still ahead of the aircraft (which `EramSnapshot` is willing to show).
- **`mfx` is "the point this center schedules to", not necessarily the airport's meter fix**
  (live: ZLA schedules an MRY arrival to `BSR`). The message names no arc: arcs appear only as
  times (`sta_oma`/`ooa`/`o3a`/`o4a`), exposed as `arcs` in `/api/tbfm/eram`.
- **Scope shows the next point ahead**: `o4a → o3a → ooa → oma → mfx → rwy`, the first whose ETA
  hasn't passed. Real ERAM picks per sector from site adaptation SWIM doesn't publish, so this
  approximates what the sector working the flight would see.
- **Expiry is per time**: each STA (meter point, runway, each arc) is dropped once it is over 60 s
  past and **that STA** hasn't been re-sent since. Not per message (TBFM keeps sending route-only
  `<flt>` updates for schedules long past: GLH3, STA = ETA 40 min ago), and not per record either:
  ASA481's record stayed fresh from meter-fix and runway times while its OMA STA sat 13 min dead
  with the ETA still ahead, and the scope showed a bogus `-15:20`. `ageSec` is also
  time since the last schedule update, and the scope prefers the freshest record per center.
- `GET /api/tbfm/eram` gives the scope its compact records. **LADD callsigns are dropped there**,
  because the scope matches by callsign.
- Scope (`eram.js`): polls every 15 s, and only while STA RDB or DELAY RDB is on. Matching is **by
  callsign**, narrowed to the record whose `ctr` is the selected facility (or, with none selected,
  the controlling center) and to the destination when both sides know it, freshest `ageSec` winning
  a tie. **Not by GUFI** — TBFM's is ERAM's short form and SFDPS doesn't publish it, which is the
  whole reason the match is by callsign. The
  RDB shows the meter-fix STA as `HHMM` (runway STA if there's no meter fix). Delay is `STA − ETA`
  at the same point, rounded to 10 s, as `+02:30` (sign, MM:SS), drawn **white-gray** (not FDB
  yellow, not CRR magenta). Reference: `docs/img/eram/data-blocks/rdb-sta-dct.png`, an ERAM
  STA / DCT / Both slide (`0432`, `-12:20`, `0432 -12:20`, one line below the target). It agrees
  with a NASA 2019 FIM study's MACS ERAM emulation (NTRS 20190000841, Figs. 4–5), which also gives
  the 10 s rounding and "positive = must be delayed". **What DELAY FORMAT really toggles is undocumented**; here OFF (the
  default) is sign + MM:SS (`+03:20`) and ON is whole minutes (`+3`), via `delayFormatMinutes`. It shares the RDB with the CRR distance and follows the same `Ctrl+Shift+O` offset. **Live only**: TBFM isn't recorded, so
  replay and incident views show no metering rather than today's.

## TBFM message kinds and tag glossary

Four kinds arrive on the queue (inventoried from ~900 live messages, 2026-11-02). Each is parsed;
anything under `<tma>` we don't model is counted in `/api/tbfm/debug` → `unknownKinds` (empty so far).

| Kind | Root | Parsed into |
|---|---|---|
| Flight schedule | `env/tma/air` | `TbfmFlight`: times, plus raw `flt` / `mrp` / `sch` leaves |
| Adaptation | `env/tma/adp` | `TbfmCenter`: meter points, airports, gates, stream classes, TRACONs |
| Config | `env/tma/con` | `TbfmCenter.Rates`: `aar` (airport) and `tar` (TRACON) acceptance rates |
| Heartbeat | `mis/hb` (`misSrce`) | `TbfmCenter.LastHeartbeat` |

`<air>` attributes: `aid gufi cid tmaId apt dap`, and `airType` **NEW / AMD / DEL**. **DEL removes
the schedule** (5 in ~900 messages). Meanings below marked *(guess)* are inferred from values, not
from the spec (TBFM MIS JMSDD, NSRR); the raw tag is always what the API returns.

- **`flt`**: `aid` `dap` `apt`; `typ` type/equipment (`B38M/L`); `bcn` beacon; `a10` NAS route
  (field 10); `ara` requested altitude; `ina` *(guess: initial/assigned altitude)*; `spd` filed
  speed (kt or Mach); `eng` JET / TURBO_PROP / PISTON; `cfx`/`ctm` coordination fix/time; `etd`;
  `std` scheduled departure (TBFM release time); `acs` track status TRACKED / PROPOSED / ACTIVE /
  INACTIVE / LOST / **LANDED**; `fps` flight-plan status ACTIVE / PROPOSED / DEPARTED; `tds`
  *(guess: track data source: a center, TRACON, TFM)*; `tcr` fix list `FIX/0000 …` *(guess)*;
  `drw` departure airport_runway (`BUF_23`); `est` FAA; `etm`, `trw` seen empty.
- **`mrp`** (this schedule's meter points): `mfx` meter fix, `sfx` / `dfx` the points the
  `sta_sfx`/`sta_dfx` times refer to, `oma`/`ooa`/`o3a`/`o4a` **arc names** (`MOXEE/T`), `rwy`,
  `gat` gate, `scn` stream class, `tra` TRACON, `cfg` runway config, `cat` ARRIVAL /
  SATELLITE_ARRIVAL / SATELLITE_TO_EXTERNAL / OVERFLIGHT.
- **`sch`** flags YES/NO: `sfz` schedule frozen, `rfz` runway frozen *(guess)*, `sus` suspended,
  `man` manual; plus `mfx`.
- **`eta` / `sta`**: `mfx` plus `{eta,sta}_{sfx,dfx,mfx,oma,ooa,o3a,o4a,rwy}`. Kept raw in `times`.
- **`adp/mrns/mrn`** meter reference point: `nam`, `mrt` type **MFX** fix / **MFA** meter-fix arc /
  **OMA** outer arc / **OOA** outer-outer arc, `gat`, `lat`/`lon` as DDMMSS(N/S)/DDDMMSS(E/W)
  (parsed to decimal), arcs add `rad` radius nm and `lan`/`ran` left/right angles; `mfx`, `oma`,
  `alo`/`ahi` altitude band. Arc names carry a trailing `.` (`HELNS.`) beside the fix `HELNS`.
- **`adp/apns/apn`** airports with `rwns` runways and `cfns` runway configs (`S_28` → 28L/28R);
  `gans` gates; `scns` stream classes (`PDX_HELNS_JETS`); `tra`/`trn` TRACON.
- **`con/aar`** (`apt`, `tra`, `rat`, `tim`) and **`con/tar`** (`tra`, `rat`, `tim`, `tarType`).

**`mfx` is whatever point that center schedules to, arc or fix.** Live: ZLA schedules N650AL
(SAN→OAK) to `PXN`, which is an arc, labeled `<mfx>`. Only the center's adaptation (`mrn/mrt`)
says which, exposed as `pointType` (MFX / MFA / OMA / OOA; null until that center's adaptation has
arrived). Adaptation is published rarely (one center in a ~10-minute capture, none in the first
minutes after a restart), so it is saved to `flight-cache/tbfm-adaptation.json` (on change, from
the 60 s purge timer) and reloaded on startup.

**`point` is the `sfx` point when `mrp` names one, else `mfx`**: `staPoint`/`etaPoint` come
from `sta_sfx`/`eta_sfx`, and `sfx` can differ from `mfx` (live: ZAU AAL1614, mfx `MOTRR`, sfx/dfx
`FYTTEMF`, with `eta_mfx` ≠ `eta_sfx`). The meter fix is kept separately as `meterFix`.
Our JSON therefore names it neutrally: **`point` / `pointType` / `staPoint` / `etaPoint`** (it was
`mfx`/`staMfx`, which read as "meter fix" for every arc). The raw `mrp` block keeps TBFM's tags.

**Tests:** `tests/SwimServer.Tests/TbfmBridgeTests.cs` drives the parser with messages shaped
like live traffic (callsigns/times made up; captured SWIM traffic isn't committed). Run with
`dotnet test tests/SwimServer.Tests -c Release`: Release, because a running local server locks
the Debug output.

**Not persisted on purpose:** TBFM flight schedules, like TFMS/TFDM/ASDE-X/TAIS live state, are
rebuilt from the feed. A restart costs a few minutes of fewer DCTs (measured: ETA pairs back to
66% within ~26k messages) — not worth a shutdown step or SD-card writes. Adaptation, which is
rare, is the part that is saved.

APIs: `GET /api/tbfm/flight/{callsign}` (every center's full record), `GET /api/tbfm/centers`
(heartbeat, schedule count, adaptation size, rates), `GET /api/tbfm/adaptation/{center}` (points
with arc geometry, airports, gates, streams). `/api/tbfm/eram` now also carries `mrp` and `sch`,
and drops schedules whose `acs` is LANDED.

## The /tbfm dashboard — the feed is per-center, the question is per-airport

`/tbfm` (directory, two tabs), `/tbfm/{airport}` (arrival metering board), `/tbfm/center/{ctr}`
(meter points + adaptation map). Projections in `TbfmDashboard.cs` (`partial TbfmBridge`, read-only
over the same state); pages in `wwwroot/tbfm/`.

**A row is an airplane, not a schedule.** TBFM meters a flight once in *every* ARTCC it crosses on
the way in — each center schedules it across its own boundary gate, and only the last link, the one
adjacent to the arrival TRACON, carries a runway STA. Measured live (2026-11-03): **5,612 schedule
records were 2,638 distinct flights**, chains 1-8 centers long, and **PHX arrivals were being
metered by all 20 CONUS centers at once**. So everything groups by `(callsign, destination)` before
it counts anything, and the board's row expands to show the chain nearest-the-field-last.

Exactly **0 or 1** record per flight has a runway STA (verified across the whole snapshot), so "the
terminal schedule" is unambiguous. `mrp/tra` names a real TRACON only on that record; every upstream
one says `EDC` (Extended Metering), with `cat` = `OVERFLIGHT` / `SATELLITE_TO_EXTERNAL`.

### Two delay roll-ups, both correct, don't merge them
Delay is `STA − ETA` at one point.
- **A flight's** delay is the **maximum** over its chain, never the sum. TBFM distributes a hold
  upstream, so once a center has absorbed it the next point downstream reads ~0 — live, AAL1754/PHX
  took **+5.8 min at ZDV/GUP and 0.0 at ZAB/ZDVPHXX** one point later. Summing double-counts.
- **A meter point's** delay is its own record's, because that is what the sector working that point
  sees. `CentersSnapshot` and `CenterBoard` use this; `AirportsSnapshot`/`AirportBoard` use the
  other. `TbfmDashboardTests` pins both.

### Negative delay is real and is not clamped
~4% of records have STA before ETA, which TBFM cannot deliver. It comes out of this bridge's
merge-on-non-null semantics: when a schedule's scheduled point changes (live: DAL348/PHX, `sfx`
moved to PINNG from BRDEY) the older `sta_sfx` survives against the new `eta_sfx`. A big negative is
the *signal* that a record's two times are from different schedules, so it is displayed, not hidden.

### 3600/hr is TBFM's "no restriction" default, not a rate
**53 of 57** published AARs sat at exactly 3600 — including DVT and SDL, fields that could not take
one an hour — with effective times days old, while the only four real ones (**ORD 100, FLL 56,
MIA 40, MDW 28**) had been set that day. Pages show 3600 as "none"; `restricted` is the flag worth
reading. `aac`/`sac`/`scc` carry **no `<rat>` at all** (their payload is stream-class and
scheduling-constraint data `ProcessConfig` doesn't model), so they are counted as
`otherConfigKinds` rather than listed as blank rates.

### The adaptation map
`lat`/`lon` on an arc point is the arc's **center** (the TRACON reference), not a point on it — ZLA's
ACAS and AKIM share 33.933/-118.432, which is the LAX reference. An arc is drawn **clockwise from
`lan` to `ran`** at `rad` nm, wrapping through 360 (ACAS 330°→40° is a 70° span). Points with
`rad` are arcs (MFA/OMA/OOA/O3A/O4A); those without are meter fixes (MFX) and plot as dots —
118 of ZLA's 172 points have a radius, which is exactly its non-MFX count. Adaptation is published
rarely, so a center with no geometry yet is normal and the page says so instead of drawing nothing.

### ARTCC boundaries under it come from vNAS, not the FAVs

`GET /api/airspace/artcc-boundaries` serves vNAS's own `ArtccBoundaries.geojson` verbatim — the URL
is resolved from `configuration.vnas.vatsim.net` (`artccBoundariesUrl`) like the video maps and the
FAVs, not hardcoded. **24 features, one Polygon per ARTCC keyed by `properties.id`, ~32 KB**, cached
to `vnas-airspace/_artcc-boundaries.geojson` on the daily FAV refresh and defended the same way: a
replacement must parse as a non-empty FeatureCollection or the held copy stands.

**This is the right source for "just the high altitude boundaries", and the FAVs are not.** An ARTCC
boundary has **no high/low variants** — vNAS publishes a single lateral outline per center — so
there is no altitude parameter to expose and none is accepted. The FAVs are per-sector,
per-altitude-slab volumes (2,641 nationally) and drawing them here would bury the adaptation the
page exists to show.

On `/tbfm/center/{ctr}` the overlay is fetched **once** into its own layer and its own pane
(z-index 350: above tiles at 200, below overlays at 400). Both halves matter — `layer` holding the
meter points is torn down and rebuilt on every 10 s refresh, so boundaries riding on it would be 24
polygons re-added six times a minute, and the pane pins them *under* the adaptation rather than
trusting add order to survive each rebuild. The center's own boundary draws solid and brighter, its
neighbors dashed and dim; all are `interactive: false` so they can never take a tooltip from a
meter point. The practical payoff is that extended metering becomes visible as points sitting in
somebody else's center.

`LoadCache`'s FAV scan now skips any `_`-prefixed file rather than naming the stamp sidecar
explicitly — no ARTCC id starts with one, so one rule covers anything added later instead of each
new file parsing as a FAV list until someone notices.

### Rates are not persisted, adaptation is
`<con>` is ~1.3% of TBFM traffic, so a center's acceptance rates take up to an hour to repopulate
after a restart and the center board says so rather than showing a bare "No rates published", which
reads like a fault. Adaptation is the part that is cached to disk.

### The maps draw traffic, and TBFM contributes none of the positions

Both the center map and the airport board's "inbound funnel" draw the metered aircraft, not just
the adaptation. **TBFM publishes no position anywhere in the feed** — not on `<air>`, not in
`flt`; the only lat/lon it carries is adaptation geometry, and for an arc that is the arc's
*center*. So every target is a TBFM schedule joined to **SFDPS by callsign**, which is the same
join `TrackSummary` and the arrival board already use and for the same reason: TBFM's `gufi` is
ERAM's short form and SFDPS doesn't publish it, so there is no id to join on.

Measured at ZLA before building it: **215 of 249 metered callsigns (86%) had an SFDPS position,
age p50 6 s / p90 9 s.** All 33 misses were oceanic or international inbounds — HNL, ZSPD, MMGL,
MMMX, PHOG, MPTO, VHHH, RCTP — which TBFM has as `TRACKED` and is already metering while they sit
outside domestic radar. **TFMS fills only 2 of those 33**, so that gap is a coverage boundary, not
something a second source closes; the count travels in the response and the legend says it out
loud rather than quietly drawing fewer targets than it reports scheduled.

`GET /api/tbfm/center/{ctr}/traffic` and `/api/tbfm/airport/{apt}/traffic`, both served by one
`TrafficResponse` helper in the route — **not** inside `TbfmDashboard`, which is documented as
read-only over the TBFM state and holds no SFDPS. They are deliberately **not** a bulk position
dump: only the callsigns being metered, which is why they need no operator gate where
`/api/enrich/aircraft` does. Both sides already drop LADD (the TBFM side via `IsLive`, the SFDPS
side via `LaddService.IsBlocked`), so the two cannot be combined to locate a blocked aircraft.

The two pages differ in exactly one thing, decided server-side: a **center** map shows that
center's own link for each flight, because that is what its controllers are scheduling; an
**airport** map shows the *next* link whichever center owns it, because for a flight six centers
out the answer belongs to a center that is not this airport's at all.

**A stale position is worse than none.** SFDPS keeps a flight 60 minutes past its last update, and
the first live run drew SKW3759 from a **55-minute-old fix** — hundreds of miles from where that
aircraft was, on a map whose entire subject is proximity to a meter fix. Capped at 120 s and
counted as `stale`, separately from `unlocated`: the two look identical on the map and have
nothing to do with each other.

### The velocity vector was 60x too long, which is what a second copy buys you

Reported as "the leader lines are super long". They were not the leaders — they were the velocity
vectors, drawn at sixty times their length. `vx`/`vy` are **knots**, so one minute of travel is
`v/3600` degrees; the code said `v/60`, which is an **hour**. At 450 kt every target grew a 450 nm
spike and the CONUS view became a starburst of several hundred crossing lines with the adaptation
somewhere underneath. **`eram.js` has had the correct formula since forever**
(`* vectorMinutes / 3600`).

Both maps now run off **`wwwroot/tbfm/map.js`**, which holds the geometry that is easy to get
wrong — the point *on* an arc rather than its center, the clockwise span, knots-to-degrees — plus
the boundary layer, the traffic layer and the controls. `center.js` went 532 → 289 lines with no
behavior change. This is the third time this repo has paid for two copies of one rule (the
SimBrief URL builders, `CurrentLegFirst`); the vector bug is what the third copy produced.

`TbfmMap` is published as **`window.TbfmMap`** explicitly. A top-level `const` in a classic script
is not a window property, and `GlobalScopeContractTests` exists because a day was lost to two
objects of the same name being silently different values.

**Lengths are controls, not constants.** `VECTOR` (off / 1 / 2 / 4 / 8 min) and `LEADER`
(off / 20 / 40 / 80 nm / to the point) — a leader to a meter point is legitimately 1,500 nm long,
which is true and unreadable; a clipped one keeps the whole content of the line (which fix, which
direction) and drops the part that only crosses everything else. `EXPAND` and `FULL SCREEN` are
there too, and the thing that makes those more than a CSS class is that **Leaflet caches its
container size** and reuses it for tile layout *and* hit testing — so without `invalidateSize()`
an enlarged map paints its old viewport into the corner and puts every tooltip in the wrong place.
The call runs in a `requestAnimationFrame` (measuring in the same frame as the class change reads
the old height straight back), and is wired to `fullscreenchange` and `resize`, not just the
button.

**`.maplegend i` is the color-swatch rule** — an 18×2px inline-block. An `<i>` used for emphasis
inside legend prose renders as a tiny blank bar with the word floating beside it, which shipped on
both maps. Emphasis is `<em>` there.

### What a flight is metered UNDER (`/track` and the bot)

The ARRIVAL METERING card answered "is it held and by how much" and said nothing about the
structure TBFM is sequencing the flight within. All of it was **already parsed and in the API, and
nothing rendered it**: the arrival gate, the stream class, the TRACON, the runway configuration,
the metering type (ARRIVAL / SATELLITE_ARRIVAL / OVERFLIGHT), and the airport's **meter fix** —
which is *not* always the point a center schedules to, since TBFM schedules to `sfx` and live ZAU
had AAL1614 at sfx FYTTEMF with mfx MOTRR, their ETAs differing. The arcs ahead of the fix are
there too: a flight crosses OMA / OOA / O3A / O4A on their own STAs before it reaches the fix.

The roll-up reads the **terminal link** — the one adjacent to the arrival TRACON, and so the only
one naming a real TRACON or a runway config — falling back to upstream links for the fields they
do carry, so a flight six centers out still says something.

**`RealTracon` drops "EDC".** Every upstream link reports `tra=EDC`, which is *Extended Metering*,
not a facility; rendering it raw tells a reader their flight is worked by a TRACON called EDC. The
raw per-link rows still show what TBFM said, which is where EDC belongs. Pinned by
`TbfmDashboardTests` and verified by mutation: removing the guard fails one test, pointing the
roll-up at the first link instead of the terminal one fails two. **A browser cannot see either** —
a TRACON called EDC renders as a perfectly plausible string.

Both lines live on `TbfmTrack`, the one instance `/track` serializes and the bot reads in C#, so
the page and the bot cannot drift. Verified live across six flights of different shapes (arrival
with a runway schedule, overflight, satellite-to-external, a 49.4 min hold): every structure field
the API reported appeared in the bot's `Metered under:` line, and no EDC leaked into either.

### `oth` carries two different payloads, and a one-slot ring hid that

`KeepUnknownSample` kept **one sample per kind**, so the newest `oth` overwrote the other and
whichever arrived last looked like the whole story. There are at least two:

```xml
<oth><tmg tmgType="NEW"><tra>MCO</tra><tmss>
  <tms><apt>MCO</apt><ctr>ZJX</ctr><mas>NO</mas></tms> …
</tmss></tmg></oth>                                    <!-- metering ON/OFF per airport per center -->

<oth><int><ifn>ZLC</ifn><ift>ERAM</ift><ifs>UP</ifs><ifm>DN</ifm></int></oth>   <!-- interface status -->
```

A parser written from either one alone would have silently ignored the other. The ring is keyed by
kind **and first-child shape** now, so each payload survives to be read *before* anything is
written against it.

**Parsed since 2026-12-24** (`TbfmBridge.ProcessOther`): `mas` is kept per (TRACON, airport, center)
and shown as METERING on the airport board and the directory cards; `int` feeds the PGUI's F8 panel
and a DOWN chip on the center cards. Schedules exist with metering off, so the two are shown
separately rather than one inferred from the other. An older document never overwrites a newer
one. `ifm` is passed on as `mode` and shown nowhere, because its meaning is not documented to us.

### The timeline ("the ladder", `/tbfm/{apt}/tgui`)

A TGUI-style view of the same `/api/tbfm/airport/{apt}` data the board uses: one vertical time
axis per timeline, **time running up from "now" at the bottom**, each flight's ETA on one side and
its STA on the other, so the gap between a flight's two tags is its delay. `tgui.html/js/css`,
linked from the board header as TIMELINE. No server code beyond the route.

Three timeline sources, because TBFM meters one flight at several places at once:

| mode | axis | times |
|---|---|---|
| runways (default) | the terminal link's runway | `staRwy`/`etaRwy` |
| meter fixes | the terminal link's meter fix | that link's `sta`/`eta`, which are at `point` (`sfx`), shown as "scheduled at" when it differs |
| every scheduled point | each center's own point **and its arcs** (OMA/OOA/O3A) | that link's or arc's own times |

Runway mode defaults to the runways of the configuration the schedules say is running
(`activeConfigs[0]` looked up in `configs`); the others default to the busiest few. Selection,
mode, range and which side is ETA live in the URL (`?mode=pt&win=90&tl=27L,28`).

- **A pushed tag keeps its true time.** Overlapping tags on one side are stacked upward rather
  than drawn over each other, and a leader joins each to its real tick on the axis. Without the
  leader a pushed tag would read as a later time.
- **"Now" is the server's clock** (`ts` on the response), not the browser's, and the axis moves
  every 2 s between 10 s refreshes.
- **Tags follow the real TGUI** (TI 6480.10 ch. 4 and the TMA training sheets on tags, timelines
  and freeze horizons; behavior only, nothing copied). ETA tags green; STA tags yellow while
  unfrozen and blue once frozen, with **frozen taken from that timeline's own link** (runway:
  `rwyFrozen || frozen` of the terminal link), not the flight-wide flag, which is true if any center
  froze it. A size symbol between callsign and leader gives the wake class (filled bar small, `>`
  large, filled triangle heavy, hollow triangle B757; super is drawn as heavy). TBFM MIS has no
  wake class, so it comes from an `H/`/`J/` prefix, then type lists, then `eng` (now on
  `/api/tbfm/airport` flights). Leader and symbol go **orange when `acs` is not TRACKED** (the
  TGUI's "no radar track"). Delay notation after the STA in its own column, two digits, colored
  red 15+, orange 11-14, yellow 6-10, green 0.5-5, gray ahead of schedule, `x` for 10+ ahead, `++`
  over 99. Scheduling symbols: `m` manual, `[ ]` suspended, `?` LOST, `NF` no meter fix. Rules are
  in `tbfm/tgui-model.js` (pure, `window.TguiModel`, also loadable in node, where it lands on `globalThis.TguiModel`).
- **Freeze horizons are estimated.** The setting is site adaptation and is not in TBFM MIS. Per
  timeline and per jet/prop, `estimateHorizon` picks the ETA lead time that best separates frozen
  from unfrozen STAs, and draws nothing with under two of either or over 15% misclassified.
- **The look follows TMA_NEW_YORK-style screens**: clock `HHMM:SS` top left, a double rail with the
  two-digit five-minute numbers between the rails (minutes after the hour) and the hour over its
  00, short ticks outside each rail, the reference line at now, and two label rows under it
  (feeding meter fixes either side of the boxed timeline number, then runways and the reference
  type in green: THD / MFX / arc type). Fixed-width font. ETA/STA and the 15/60 min counts sit in a
  thin header row. Exact shades are ours; the roles are documented.
- Not modeled because the feed does not say: priority (`PR`), not broadcast (`!`), EDCT (`e`),
  plum/red/white internal-departure tags.
- **Load graphs** (F2 Graphs, Shift+F2 Graph Setup, TI 6480.10G 2.3.24-2.3.26.1, 2.3.38-39):
  `tbfm/tgui-graph.js` (IIFE, `window.TguiGraph`, reads the page through `window.TguiHost`).
  `TguiModel.loadSeries` follows Tables 2-8/2-9: a line graph counts a centered window each
  minute, a bar graph counts blocks fixed to the hour or sliding from now. Up to 4 graphs of
  4 plots, settings in `localStorage['tgui.graph.v1']`. Reader lines (2.3.26): hold the middle
  button for a vertical line, the right for a horizontal one. The past side undercounts, since TBFM
  drops a flight once it lands. **Timeline offset** (`off=`, 0-30 min) moves the reference line
  up so recent past stays on screen.
- **Type parsing**: TBFM's `typ` is `A321/L`, sometimes wake-prefixed `H/B763/L`; taking the
  first `/` segment shows "H". `acType()` takes the first segment longer than one character.

Every TBFM page now goes through `AssetVersion.Stamp` (the `Page` helper in `TbfmRoutes`), versioned
by the newest mtime in `tbfm/` and `shared/`; they were served with `SendFileAsync` and
hand-kept `?v=` numbers, the stale-cache trap documented for `/stars`.

### Not surfaced yet
`oth` is still unparsed (both payloads above, ~10.5k seen) and the `flt` block carries more than
the pages use — `tcr` (route with per-fix crossing times), `cfx`/`ctm` (coordination fix + time),
`apreq`, `ina`, `est`, `fps`, `drw`/`trw`. They are all already captured raw in `TbfmFlight.Flt`, so
`GET /api/tbfm/flight/{callsign}` returns them today; the board shows `typ`/`acs`/`bcn`/`tds`/`ara`
and the filed route (`a10`).

## The metering report (`/tbfm/report`, `/tbfm/{apt}/report`) and the outcome recorder

TBFM, TFMS and TFDM keep **no history**: TBFM is live state only and TFMS/TFDM drop a flight 30
minutes after its last message. So "how much holding did PHX take last week" had nothing under it.
`FlowOutcomeRecorder` (`Services/FlowOutcomes.cs`) samples every live metered flight once a minute
through `TbfmBridge.OutcomeSamples` (the same `GroupFlights` grouping, liveness and chain-maximum
rule the board uses) and folds it into one accumulator per `(callsign, destination)`: hold at
first sight, peak (with the center and point holding it), last; each center's own largest delay;
when the schedule froze and the runway STA then; runway STA/ETA first and last. A flight is closed
**15 minutes after TBFM stops scheduling it**, joined to TFMS (runway on/off, original times) and
SFDPS (EDCT), and appended as one line to `flow-outcomes/YYYY-MM-DD.jsonl` (UTC day of landing).
In-progress accumulators are saved to `flight-cache/flow-pending.json` every 10 min and on
shutdown. Kept 365 days; a few MB a day. Cost on the Pi: one `GroupFlights` pass a minute (what one
board request costs) and ~3,000 small appends a day. LADD flights never reach it (`IsLive`), and
the report masks callsigns again on the way out in case the list grew since.

`FlowReport` (pure, pinned by `FlowOutcomeTests`) builds `/api/tbfm/report?days=` (airports by hold
hours) and `/api/tbfm/report/{apt}?days=` (by local hour and day, distribution, where the hold sat,
centers asked to hold, gate/runway/config/origin/type, STA accuracy, EDCT compliance, longest
holds). Responses are cached 5 min, since a 30-day window is tens of MB of JSON lines.

Rules that render as a plausible number when wrong:
- **"Metered" is a peak hold of at least 1 minute.** Most schedules carry 0-30 s of sequencing;
  counting those makes every field look ~90% metered.
- **Hold totals sum the peak, which is an upper bound** on delay absorbed. What the flight
  actually flew is not in the feed.
- **"Centers asked to hold" overlaps by design**: a center whose point carried >= 1 min. TBFM moves
  a hold upstream, so one flight can count under several. "Where the hold sat" is the one that
  adds up (one center per flight, the one carrying the peak).
- **Accuracy is actual minus predicted** (+ = landed later), only for flights TFMS still held with
  a runway arrival time when TBFM let go; errors over 2 h are dropped as a wrong-leg join. The page
  says how many it could score.
- **EDCT compliance** is takeoff minus EDCT inside -5/+5 min.
- **A delay over 12 h is a bad timestamp, not a hold** (`TbfmBridge.MaxDelayMin`), dropped live and
  when reading old day files. One PDX flight had put an 11,985,386 min hold and 199,777 hold
  hours in the report.

**Not verified live when written** (no .NET in the container that wrote it): the first day files
appear ~15 min after deploy, and TFMS's `RunwayArrival` coverage decides how much of the accuracy
table fills. Check `flow-outcomes/` and the `withLanding` count after a day.

**The TGUI's Traffic Count history and Delay Reporting read the same files** (2026-12-21), through
`/api/tbfm/history/{apt}?hours=|date=` (`Services/TguiHistory.cs`): one airport's recorded flights,
finished plus still open, cut on the terminal meter fix crossing. No second recorder: the outcome
line already had the hold at first sight and peak, and gained `staMfxLast`/`etaMfxLast` (delay
periods close out after the last delayed aircraft crosses the meter fix). Lines from before that
date have no meter fix times, so the page falls back to the runway STA for them. The period and
count rules live in the page (`TguiModel.delayPeriods`, `countBins`, node-tested), because the
threshold and closeout are each TGUI user's settings.

It is built through `SlowReports` too (2026-12-22): a cold read for DEN outran Cloudflare's 100 s and
came back as a 524, because it parsed every airport's lines and held the request while it did. Now only
the asked airport's lines are parsed, a slow read answers `{building: true}` and the window asks again,
and an answer over 5 minutes old is never served. Checked live the same day: straight after a restart
the first DEN read took about 5 minutes, all of it answered as `building`; ORD, ATL and DEN again
then took under a second each. `/api/tfm/postops` (POET) gave the same 524 on
`arr=DEN&days=1` and now works the same way, its charts included: lines that cannot match the airport or
callsign asked for are not parsed. Opening POET no longer runs a one-day search just to learn which
days are on file (`?info=1`).

## Prediction accuracy (`/tbfm/accuracy`, `/tbfm/{apt}/accuracy`)

How close TBFM's runway STA and ETA and TFMS's ETA came to the actual landing. `PredictionReport`
(`Services/PredictionReport.cs`, pure, pinned by `PredictionReportTests`) builds
`/api/tbfm/accuracy[/{apt}]?days=` (1-30) from the same `flow-outcomes/` files as the metering
report. No second recorder. Our own page, not a replica. `tbfm/report-ui.js` holds the table, panel
and bar chart code both pages use.

- **The landing time is TFMS's `runwayArrival`, and it is an actual.** Checked live 2026-12-22 over
  12,340 TFMS flights: set on 939 of 940 COMPLETED flights and 1 of 4,620 ACTIVE ones, never in the
  future. It is whole minutes. The airline's own on time (`airlineOnTime`) disagrees with it by up to
  7 minutes at the 90th percentile and was not used.
- **TBFM's last runway time is not scored.** TBFM keeps updating a flight through touchdown (at DFW,
  372 of 664 landed flights still had a TBFM schedule after they were down), so the last value is close to an
  observation. The metering report's "runway STA, last" row has that flaw; read it with care.
- **`leads` on the outcome line** (from 2026-12-22): at 120, 90, 60, 45, 30, 20 and 10 minutes to go
  by TBFM's own clock, `[taken, STA, ETA, TFMS ETA]` in seconds after `first`. It is taken within 5
  minutes below the mark or not at all, so a flight first seen 40 minutes out has no 60-minute
  prediction. Older lines have none, and TFMS's ETA was never recorded before it.
- **TBFM and TFMS are scored on the same flights**: a mark counts only when all three times exist.
- Some fields hardly ever freeze a schedule (ORD and JFK 0.2% of flights), so the page falls back to the
  first STA there.
- **TBFM's category is not a filter.** The first version kept only ARRIVAL and SATELLITE_ARRIVAL and
  lost about 3 in 10 landings (ATL 1,370 of 1,982). A TFMS landing there is what counts. The metering
  report's airport list (`FlowReport.Summary`) still filters, so its flight totals are lower.
- **Reports are built in the background (`SlowReports`)**: the first live load of 4 day files took over
  100 s cold and Cloudflare returned a 524 (1.5 s once the files were in memory). A request waits
  20 s, then gets `{building: true}` and the page asks again; an old answer is served while a new one
  builds, one build at a time.
- Errors over 2 hours are dropped as a wrong leg, and the number dropped is shown.

## Holding and landings seen on radar (`ArrivalWatch`, ported from vatflow)

**It never ran on the Pi until 2026-12-22.** Its timer was missing from `allTimers` in Program.cs,
and in Release a top-level `var x = new Timer(...)` that nothing reads again is garbage collected.
Every test passed. The live signs were `watchingSince` of 0001-01-01 and no hold on any post-ops leg.
The TFDM flush, purge and queue sample, the TBFM purge and the pin cleanup were lost the same way
(KORD held 4,048 TFDM flights; TBFM held 32,217 records for 5,895 live ones). `LiveFeedFindingsTests`
now fails if any timer is left out of the list. Before the first pass `watchingSince` is null and
`covered` 0, so "not watched" can't read as "no landings". After a restart, tracks restored from the
flight cache land at their last fix, before the watch began, so the hourly count starts at
`watchingSince` (ATL read 52 landings in 15 watched minutes).

TBFM says how much hold it *assigned*; nothing said what the aircraft *flew*. `ArrivalWatch`
(`Services/ArrivalWatch.cs`, pinned by `ArrivalWatchTests`) runs vatflow's `shared/arrival-track.js`
rules (github.com/djbrombizzle/vatflow, by Matt, used with his permission) server-side over every
positioned SFDPS flight with a destination, every 10 s, so a hold is caught whether or not anyone had
the page open. `GET /api/arrivals` (fields with holding now) and `/api/arrivals/{apt}`; shown on
`/tbfm/{apt}` as HOLDING AND LANDINGS.

- **Holding**: turned through 330 degrees or more, all one way, within 9 minutes, while 25-200 nm
  from the destination (closer in, downwind/base/final is 180-270 degrees). Heading comes from
  SFDPS's track velocity (`vx` east, `vy` north), else from successive positions. It ends after 4
  minutes without turning more than 90 degrees. A fix already seen is ignored, and a gap over 2 min
  clears the turn history, since a gap is not a turn.
- **Landing**: vatflow's "seen slow on the ground" cannot be used, because SFDPS ground speed goes
  stale at touchdown. A landing is a track that stops (no fix for 2 min) within 10 nm and 2,500 ft
  of the field, or one SFDPS marks COMPLETED. Timed at the last fix, counted once per 30 min.
- **Finals load** is aircraft inbound within 40 nm, by 10 nm band.
- LADD flights never enter the watch. State is in memory only: a restart starts over, and the
  response's `watchingSince` and each 15-minute slot's `covered` say how much was seen.

Not checked against live traffic when written (no .NET in the container): after deploy, look at
`/api/arrivals` during a known metering push and compare landings per hour with TFMS demand.

## Preferred route check (`/tfm/prd`, ported from vatflow)

`PrdCheck` (`Services/PrdCheck.cs`, pinned by `PrdCheckTests`) ports vatflow's `shared/prd-check.js`
and the eligibility half of `shared/edst-apr.js` (github.com/djbrombizzle/vatflow, by Matt, used
with his permission). `GET /api/tfm/prd/{apt}?ahead=` checks every proposed departure from the
field (not departed, no position in 10 min, TFMS ETD from 30 min ago to `ahead` minutes out, or no
ETD) against the National Preferred Routes `FaaRouteService` already holds (`prefroutes_db.csv`);
`GET /api/tfm/prd?dep=&arr=&route=...` checks one route by hand. Page `/tfm/prd?apt=`, PRD tab on
the airport strip.

- **Tokens**: airports, DCT, speed/level groups and `/` suffixes dropped, ERAM dots split, a
  procedure's version digit dropped (`OZZZI2` = `OZZZI#`), repeats collapsed. Compared by longest
  common subsequence; a SID first or STAR last that the preferred route leaves open is accepted.
  match = ok, every preferred token in order plus extras (or one off on a 3+ token route) = check,
  else flag.
- **Eligibility** (which preferred routes apply): the Altitude column (ranges, AOA/AOB, TEC class
  limits like `JM100P080`), else the Type (H/SHD/HPD need FL180+, L/SLD/TEC below), RNAV-only
  routes need an RNAV suffix, JETS / NON-JETS / PROPS against TFMS's engine class, and Hours (UTC,
  wrapping midnight) at the departure time. **An unknown equipment suffix skips the RNAV test**
  rather than failing it; the suffix is SFDPS's, else TFMS's, else "L" when the ICAO plan has PBN
  codes. Requested altitude and TAS from SFDPS, else TFMS.
- **na** (the pair has preferred routes, none applies) and **none** (no preferred route) are not
  flagged. Preferred routes are not mandatory everywhere and a TMI reroute beats them, so a flag is
  a prompt to look. Real ERAM's APRs are facility adaptation; these are the public stand-in.

Not checked against live departures when written (no .NET in the container).

## Departure release board (`/tbfm/{apt}/idst`), IDST style

`TbfmDepartures` (`Services/TbfmDepartures.cs`, pinned by `TbfmDeparturesTests`) and
`GET /api/tbfm/airport/{apt}/departures?ahead=&back=&early=&late=`, laid out after the IDST's
Flights to Work pane (TI 6480.10G 4.6; not in the repo): Scheduled Flights (status, ACID,
destination, type, scheduled departure time, CSP and its STA), Unscheduled Flights (TBFM
schedules them but there is no release time yet, by ETD), and recent departures checked against
their release time. RELEASE tab on the airport strip.
- Release time is TBFM's `flt/std`; the CSP is the scheduled point (`sfx`, else `mfx`) of the
  record carrying it, else the earliest STA among the flight's records. **The `std`/`etd` formats
  have not been checked against live messages**; if the board is empty while flights are
  departing, compare `/api/tbfm/flight/{cs}` with `ParseTime`.
- Only SCHD is shown: SENT, ACK and SWAP, and the approval mode (Automatic / Semi Automatic /
  Call For Release), live between IDST and TGUI and are not in TBFM MIS.
- Actual departure is TFMS's runway departure time when its departure airport matches. The
  window defaults to 2 min early / 1 min late (the TMA Departure Window in the FAA de-icing CDM
  brief), compared in whole minutes, inclusive.
- **The page is the IDST window** of TI 6480.10G Figure 4-1 (`tbfm/idst.*`, `data-sim`): menu bar
  (IDST / View / Help; Update a Flight, Constraint Information Tables and Airport Default
  Departure Configuration grayed, read only), the arrival configuration banner (the board's
  `activeConfigs[0]`), a Notification Center whose alerts are departures outside the window or
  without a release time (acknowledged per browser, `localStorage['idst.ack.{APT}']`), Flight
  Search and Sort By, the three-column Unscheduled Flights list, the Scheduled Flights table,
  Flight Plan Data and Super Stream Class from `/api/tbfm/flight/{acid}` (`flt` typ/bcn/spd/etd/
  ara/a10, `mrp/scn`, departure runway `flt/drw`), and two canvas timelines: the selected flight's
  CSP and every departure from the field (ETD green left, SDT yellow right). The constraint bars
  are not drawn (TBFM internal). Window, conformance limits, font and timeline length are in IDST
  Configuration (`localStorage['idst.cfg.v1']`); the departed list is in Help > Info Panel.

## Diversion recovery list (`/tfm/diversions`)

`Diversions` (`Services/Diversions.cs`, pinned by `DiversionsTests`) and `GET /api/tfm/diversions`,
laid out as the ATCSCC's Diversion Recovery page (ACID, Diverted To, Type, ORIG, ETD, CTD, DEST,
ETE, DCENTER, ACENTER, Priority, Comments; column set from a copy of the tool in the user's
reference folder, not in the repo).
- FSM v8.4 C.3.2: a Diversion Recovery is DVREC A or G, DVT Y, not cancelled; DVT is DVRSN in
  field 11 (ADL field 88). DVREC is ADL-only, so the list is **DVRSN in the SFDPS remarks, not
  landed or cancelled**: a superset of what FSM prioritizes.
- ORIG is found from another SFDPS record with the same callsign ending where the recovery starts;
  often blank since SFDPS keeps records an hour. Priority and Comments are browser-local.
- A second table lists TFMS flights whose `diversionIndicator` is not `NO_DIVERSION`, with the
  raw values held (`indicatorValues`). Live on 2026-12-22: `NO_DIVERSION`, `AIRBORN_NOCTL` (26) and
  `GROUND_NOCTL` (3). `DemandChart.Dvrec` reads them as the ADL's A and G (item 61: destination
  changed after or before the flight was active), which fits the flights seen (SKQ37 re-filed MLU to
  BTR, DAL178 back to ATL). No document lists the values, so that reading is ours, and the table
  says "destination changed", not "diverting".

## Post-ops history (`/tfm/poet`), POET style

`PostOpsRecorder` and `PostOpsReport` (`Services/PostOps.cs`, pinned by `PostOpsTests`) and
`GET /api/tfm/postops?days=|from=&to=&by=&dep=&arr=&carrier=&type=&aid=&group=&limit=`,
after the FAA's Post Operations Evaluation Tool (POET v2.2 User Guide, "Available FAA Performance
Metrics"; not in the repo). Once a minute every TFMS flight that departed or is ACTIVE is folded
into one record per (callsign, departure, arrival); a leg is written to `postops/YYYY-MM-DD.jsonl`
(UTC day of arrival) 15 min after its runway arrival or 20 min after TFMS stops sending it, and
only if it departed. Kept 90 days; open legs in `flight-cache/postops-pending.json`.
- **A leg is written once** (since 2026-12-22). TFMS keeps sending a flight long after it lands, and
  until then every pass reopened the settled leg and wrote it again: one DEN landing was on file 48
  times, one day of DEN arrivals read as 13,602 flights, and the first search after a restart took
  13 minutes. Written legs are now remembered until TFMS has been silent on them for 3 h
  (`flight-cache/postops-closed.json` carries them over a restart). `Read` joins the copies of a
  leg (same callsign and city pair, landing within an hour), so older day files count right too, but
  12-19 to 12-22 stay large and slow to read. Counts and averages seen in POET before this were wrong.
- **TFMS silence does not close an airborne leg.** After a restart the TFMS picture starts empty, so
  the 20-minute rule closed every leg in the air without its arrival. The repeats above used to hide
  that. The first version of the fix (#310) dropped the later copy that had the landing, and 421 of
  856 DEN legs showed no arrival. Now such a leg stays open until an hour past its planned arrival, and
  one closed without a landing is taken up again when the landing comes.
- **Planned** OFF/ON are TFMS's `originalDeparture`/`originalArrival`, else the first ETD/ETA
  seen. POET's plan is ETMS-modeled from the filed plan, so these approximate it.
- **Actual** OFF/ON are TFMS runway times, else SFDPS's actual departure (joined at close by
  callsign + destination, with the EDCT and NRP in the remarks).
- **AIR** = flown minus planned air time. Differences over 12 h (OFF/ON) or 5 h (AIR) are dropped
  as wrong-leg joins.
- **Fix chg** = TFMS's arrival fix changed while tracked. **Hold** = `ArrivalWatch` saw a hold
  (`HoldingKeys`, LID with only a leading K dropped, so the keys match). EDCT compliance is whole
  minutes inside -5/+5.
- POET's Distance metric is not computed. History starts at deploy; nothing is backfilled.
- **Query**: each of dep/arr/carrier/type/aid takes a comma list (OR within a field, AND across
  fields). `by` is one to three of arr, dep, pair, carrier, type, hour, day, fix, all, comma
  separated (keys joined with ", "). `from`/`to` (yyyy-MM-dd) pick a date range instead of `days`;
  `group` narrows to one group (drill-down); `limit` caps the flight list (500, max 2000). The
  response adds `overall` (every leg as one group), `available` (first and last day held), and per
  flight `key`, `planAir`, `actAir`.
- **The page is POET v2.2's main window** (`tfm/poet.*`, `data-sim`): menu bar, toolbar, child
  windows (Home, Flight-Based search, Results Table, Charts, Flight, Performance Metrics), after the
  guide's figures. The search lives in the URL so it can be linked. What is grayed and why is in
  `docs/fidelity/postops.md`.

## EDCT compliance (`/tfm/compliance`), RT-FSA 9.0 style

`CtlOutcomeRecorder` (`Services/EdctCompliance.cs`) records every flight SFDPS gives an EDCT
(`departure/runwayTime/controlled`), one line per flight in `ctl-outcomes/YYYY-MM-DD.jsonl` (UTC day
of the CTD); `ComplianceReport` (pure, pinned by `ComplianceTests`) builds
`GET /api/tfm/compliance?days=&apt=&dep=&dctr=&carrier=&early=&late=`. It is **not** built on the
metering recorder above: that one sees only flights TBFM meters, and most EDCT flights never are.
A 60 s pass over SFDPS keeps only flights with an EDCT (a few hundred on a program day), merges the
copies of a leg by (callsign, origin, destination), and takes the departure time from SFDPS, else
TFMS `RunwayDeparture`. In-progress flights are saved to `flight-cache/ctl-pending.json`.

The rules follow the RT-FSA 9.0 User's Guide ("Compliance Report", "Exclusions", "How RT-FSA
Measures Compliance", Appendix A and B). 9.0 changed nothing in compliance from 8.4; its new
features are pop-up and compression reports. The guide is not in the repo.
- **GDP/AFP: measured against the CTD held at departure**, the last EDCT first seen at or before the
  departure time; a later one is ignored. Window (-5, +5), inclusive, adjustable per query.
- **SFDPS drops the EDCT in the departure message** (actual time present, controlled time absent).
  Until 2026-12-22 that emptied `EdctTime` before the recorder looked again: over three days 618 of
  631 controlled flights were recorded as never departed, and most of the 13 measured were
  EDCTs that appeared hours after takeoff. `FlightState.SetRunwayTimes` now keeps the value as
  `EdctAtDeparture`, which the recorder, the metering join and the post-ops join read. Day files
  written before that cannot be repaired: they have no departure time.
- **The departure message runs minutes behind the takeoff**, so an EDCT revised in between is not one
  the flight held (DAL359). `CtlOutcome.Steps` keeps each EDCT with when it was seen until the flight
  departs. When none was seen by then (`ctdPre: false`), the flight is left out and counted as
  "CTD seen only after takeoff".
- **GS: compliant if ARTD >= the stop's CTD**, no late bound. FSM gives every ground-stopped flight
  a CTD of the stop's end + 1 minute (Appendix A), so `TmiAdvisories.GroundStopFor` marks a CTD as a
  ground stop's when it is within a minute of an actual TFMS `gsAdvisory` end + 1 for the
  destination. A substitution that keeps the CTD inside the stop is still measured on the stop's
  CTD (`GsCtd`); an update, blanket or substitution outside the stop is measured on that CTD with
  the window, and the flight still shows GS. GS flights are never "overdue".
- **Control Action** (`Ctl`) is inferred, since SFDPS's `TMI_IDS` format is unread: GS as above,
  AFP when TFMS lists the flight under an FCA, GDP when an actual TFMS GDP for the destination is in
  force (`GdpInForce`), else it keeps what it was (GDP by default). TFMS advisories are kept 36 h,
  so a stop older than that cannot be matched.
- **Whole minutes**: departure and CTD are truncated to the minute before subtracting, as ADL times
  are, so ETD-CTD is an integer and 5:30 late is +5.
- **Left out**: international origins (not in NASR), flights that never departed or have no
  departure time, and **data anomalies** (Appendix B; here only "ARTD changed after it was received",
  a later departure time more than `AtdTolerance` = 5 min from the first). "ARTD disappears" is not
  applied: one SFDPS copy dropping out can take it away while the flight is fine.
- A flight is written 20 min after its departure time appears, or 20 min after SFDPS stops
  carrying it. SFDPS keeps a departed flight for up to an hour, so a closed leg is
  remembered and its echoes are ignored rather than recorded twice.
- **Element** is the FCA for an AFP, else the destination.

The page lays the non-compliant list out as RT-FSA's report: "{ELEMENT} Compliance", the window
line, "Flight List Generated at HHMMz on MM/DD/YYYY", columns Departure Hour | ACID | ETD
(`A{dd}/{HHMM}`) | Depart CTD | ETD-CTD | Origin | Dest | DCenter | Non-Compliance Reason |
Comments | Control Action, grouped by departure hour newest first, any column sortable, a pipe
separated TEXT VERSION, and a WORKBOOK CSV after the airline compliance workbook's summary sheet
(GS flights left out). It reloads every 2.5 min, as RT-FSA does.

**Non-compliance reasons** (`ComplianceReasons`, `ctl-outcomes/reasons.jsonl`): RT-FSA 9.0's five
(Aircraft Operator, Equipment, TMI, Weather, Other) with comments, facility id and initials, all
required; never edited, a new entry is added and the last one shows. Keyed by
`ComplianceReport.ReasonKey` (callsign|origin|destination|CTD). `POST /api/tfm/compliance/reason`
is operator only because it writes to disk.

**Not possible from the feeds:** FCA Arrival Compliance (no CTA anywhere), Cancels That Flew, the
workbook's CTD-before-PGTD exclusion. Not verified on a live ground stop when written.

## The TMU workstation (`/tfm/ws`)

One full-screen desktop that the TFM tools run inside, the way a TMU position runs them, instead
of separate web pages with site navigation. `wwwroot/tfmws/` (`index.html`, `ws.css`, `ws.js`,
`webtop.html`), served by `StampDir(c, "tfmws")` in `NasRoutes`; card on the home page.

- **Sources** (the user's local reference folder, never committed): the TSD-C Reference Manual 9.6
  Quick Guide ch. 2-3 and the Thin Client Quick Start Guide. TFMS runs through Secure Global
  Desktop: a webtop in Firefox lists the applications (up to 3 TSDs and 1 FSM per session, each
  with suspend / resume / end), and each opens as an X window titled like
  `Traffic Situation Display (Dynamic Projection) (on lxstn02)` with a window-menu button,
  minimize / maximize / close and resize borders. The screenshots show Red Hat GNOME; panel
  colors and the blue title bar were measured from them.
- **Ours**: the GNOME panel menus (Applications groups TFMS, TBFM, TFDM, ERAM and Internet), the
  host names in titles, and putting non-TFMS tools (TGUI, PGUI, TFDM, EDST, FDIO) on the same
  desktop. No logos and no login screen, on purpose: a page that imitates the FAA sign-on is what
  must not be built. Log Out returns to `/`.
- **Each window is the existing page in an iframe**, so no tool logic moved. `shared/ws-embed.js`
  (loaded by `frame.js`, and directly by the TSD, EDST and FDIO pages) runs only when
  `parent.TfmWs` exists: it hides site chrome (`shared/ws-embed.css`), focuses the window on a
  pointer press, passes Alt+F9 / Alt+F10 to the window manager, reports the document title, and
  turns same-origin links into windows (`TfmWs.link`, which maps a URL to its app or opens it in
  a Firefox window). A page that wants to close itself calls `window.WsHost.close(window)` (the
  TSD's Display > Quit). Outside the desktop nothing changes.
- **The window layout persists** in `localStorage['tfmws.v1']` (apps, positions, maximized,
  minimized, z order, the URL each window was on). First run: a maximized TSD with the webtop in
  front. `?open=<app>` and `?apt=` open a tool on arrival.
- The parent's `blur` fallback (a click inside an iframe without ws-embed) must not raise the
  clicked window over one it has just opened: a webtop click that launches the FSM fires both.
  `lastCreate` guards it.
- **A tool's dialogs are their own desktop windows** (X transients of the tool's window: above it,
  minimized and closed with it, closed when its page reloads). `WsDetach` in
  `shared/ws-embed.js` moves the dialog's element into an empty same-origin frame in a window
  from `TfmWs.child`, copying the page's stylesheets and `<html>`/`<body>` attributes, so it
  renders as it did and keeps every handler; a comment node marks where it goes back. `open(el)`
  is used by the TSD's `win()`; `watch(el)` opens the window when the page clears `hidden` and
  closes it when the page sets it, which is all the FSM needed (GDT Setup, Flight List, Open
  Element, Rates, Help; the Bar Graph is the FSM window). A page must look ids up through
  `WsDetach.find` as well as `document` (both pages' `$` do). Esc closes a dialog window; other
  keys typed outside a field are re-sent to the page, so the tool's shortcuts still work. System >
  Preferences > Tool Dialogs (`S.dlg`) switches back to dialogs inside the tool window, and a
  dialog's window menu has Move Into Tool Window. Every tool window's menu has Open in Its Own
  Page (a browser tab, no workstation). TGUI, PGUI and IDST still draw their Motif windows inside
  their page.
- **Shared Setups** (System > Shared Setups; ours, no real TMU has it): Share This Setup sends
  every localStorage key under `WsShareStore.Prefixes` (the workstation layout `tfmws.v1` plus the
  tools' own settings: `tsd2.`, `tsdmon.`, `tgui.`, `pgui.`, `idst.`, `tbfm`, `edst.`, `fdio.`...)
  to `POST /api/tfm/ws/share` and gets a code, the first 8 hex of the setup's SHA-256 (same setup,
  same code; lengthened only on a collision). `/tfm/ws?share=CODE` (`GET /api/tfm/ws/share/{id}`)
  writes those keys into the opener's browser after keeping theirs once under `wsShareBackup.v1`,
  which Restore My Own Setup puts back. Stored in `ws-shares/`, oldest-used pruned past 5,000.
  Keys outside the list (sign-in, LADD, compliance initials) are never sent or stored; the
  client's `SHARE_PREFIXES` must match the server's (`WsShareStoreTests`).
- **`<html data-sim>` marks a page that simulates a real system** (TGUI, PGUI, IDST, FSM, RT-FSA,
  advisories, Surface Manager, FDIO). With it `frame.js` adds no HOME/up cluster, font zoom or
  exit badge, `appnav.js` adds no tab bar, and `frame.css` hides the site header, airport tab
  strip, notes and build footer, standalone as well as on the desktop. `data-sim-header` keeps a
  page's own header when that header is the real system's title bar (Surface Manager). A new
  replica page should carry it; the user finds the site frame on a replica ugly.
- **The TGUI is one full-screen timeline window plus Motif windows** (TI 6480.10 ch. 2-4): the
  green button (F1) opens Status and Schedule with the real Control and Display menus, F9
  Timeline Setup, the number under a timeline its Timeline Controls, `@` Find Aircraft (reverse
  video for 15 s), a tag or Ctrl+A Aircraft Data, right-click a tag the Scheduling menu, F12
  help, Esc / Alt+F4 close. Items that would change the schedule are grayed (read only). A
  yellow / red X on the message line is delayed / failed data (Figs 3-1, 3-2). Window positions
  are in `localStorage['tgui.win.v1']`.
- **The rest of the replica pages lost our control bars too (2026-12-20).** FSM demand has a
  Metal menu bar (File / View / Bar Graph / Display / Help) with Open Element and Rates dialogs
  and a status line; RT-FSA compliance is the RT-FSA web app (title banner, bulleted left menu,
  `?view=report|summary|main|admin|help`, Site Administration holds the filters); advisories is a
  plain advisory list page (no real screenshot exists to copy). `/tbfm/center/{ctr}` is the PGUI
  (TI 6480.10G ch. 3); its layout and panels are in the next bullet.
- **The PGUI was rebuilt from the real references (2026-12-21).** The first version was our own
  design (meter point / rate / airport tables, hold-colored targets, dashed leaders to the
  point). It now follows the "TMA PGUI Display" screenshot on the TMA CBI PGUI sheet and the
  F2 / F3 / F7 / F11 / F12 / Flight Plan figures in TI 6480.10G Appendix A: a big clock and the
  sequence list (AID MFN M/STA M/ETA OFN O/STA O/ETA RWY, grouped by meter point, frozen rows
  green) on the map top left, green triangles with three-line data blocks, dwell ring and blue
  block, the real key set (fig. 8-7), and Update Failure / Delayed Data dialogs with the big red /
  yellow X. The traffic endpoint grew a `seq` object per flight (gate, TRACON, cfg, CID, beacon,
  requested altitude, engine, route, outer arcs) for the list and the Flight Plan window. The
  three tables are gone: the list's AAR line and F2's airport grid carry that data. Settings are
  in `localStorage['pgui.v2']`, panel positions in `pgui.win.v2`; styles in `tbfm/pgui.css` on
  top of the Motif ones in `tgui.css`. Every row is in `docs/fidelity/tbfm.md`.

## The airport tab strip (`shared/aptnav.js`)

The per-airport traffic-management pages are one tab strip apart: **METERING** (`/tbfm/{apt}`),
**TIMELINE** (`/tbfm/{apt}/tgui`), **REPORT** (`/tbfm/{apt}/report`), **DEMAND** (`/tfm/demand?apt=`), **ADVZY** (`/tfm/advisories?apt=`), **COMPLIANCE** (`/tfm/compliance?apt=`), **PRD** (`/tfm/prd?apt=`), **DEP QUEUE**
(`/tfdm/{apt}/queue`), **SURFACE** (`/tfdm/{apt}`) and **TSD** (`/tfm/tsd/{apt}`), the current one
underlined. Styles live in `shared/aptnav.css`, linked by every page that shows the strip. Each page has an
empty `<nav class="aptnav" id="aptnav" hidden>` under its header and calls
`AptNav.render(apt, key)` once it knows the airport (the demand and queue pages again when the
airport is changed). Links use the FAA LID, which every target accepts. It replaced a handful of inline-styled header links that differed per page,
which is how the timeline came to be hard to find. The strip scrolls inside itself on a phone; it
never widens the page. Both TFDM pages are now served through `AssetVersion.Stamp`, so a returning
browser picks up a changed `frame.css`.

## The TSD (`/tfm/tsd`, `/tfm/tsd/{apt}`) is its own page now

The TSD used to be the NAS map in a fixed mode, and it read as the NAS map: a side panel of
controls, tiles, every class of target. Asked for "visually similar, like STARS and ERAM", it is
now a separate page in `wwwroot/tsd/` that looks like the TFMS workstation: a **black Lambert
conformal scope** (standard parallels 33/45), a **beige menu bar** (Display / Maps / Flights /
Alerts / Weather / FEA/FCA / Tools / Help), **beige dialog windows** with OK / Apply / Cancel,
and a status bar. **Nothing is drawn until asked for**: data blocks, routes, lead lines and
history all start off, and hovering a flight shows its block. That restraint is what makes it
readable, and it is the difference from the NAS map.

**Reference: vTSD** (github.com/Virtual-Traffic-Situation-Display/vtsd), a desktop TSD for
VATSIM. It is **CC BY-NC-SA 4.0**, so it was read for behavior only: menu structure, dialog
contents, default colors, keyboard keys, what each right-click menu offers. No code, geometry or
assets came from it (the airplane icon is our own outline). This repo is GPLv3 and NC is an added
restriction GPLv3 forbids, so its code cannot be merged in.

What works: Move/Zoom, Show Map Item (airports, VORs, fixes, airways), Range Rings (the RM's
Select Range Ring dialog), Overlays
(states, countries, ARTCCs, jet/victor routes, airports by class, VORs, ARTCC sectors from the
vNAS FAVs by stratum, FCAs, FEAs), Select Flights (rows of arrival/departure with color, data
block, route text, draw route, and Filter, which turns the rows into a whitelist), Flight Count,
Find Flight, Customize Flight Display, Altitude Filter, NAS Monitor, MRMS weather, the Times
box, Examine FEA/FCA, WX Report (METAR and TAF, `/api/taf`), Snapshot, Identifier Lookup, saved filter sets, an
Adapt dialog for colors and fonts, and the keys A B D F I M U W X Z. Items the real system has
and this cannot do are shown **disabled**, as the real menus show them. Left-click a flight for
Flight Detail (from `/api/track`), right-click for its menu.

Data: identified en-route and terminal traffic from `/nas/ws` (`cls: EnRoute, Terminal`, cap
10,000, dedupe on); state and country lines from `us-atlas` / `world-atlas` on jsdelivr via
`topojson-client`, built once into `Path2D`s in projected units so pan and zoom only change the
transform; the MRMS WMS image is equirectangular, so it is drawn as a 24x16 grid of affine cells
to stay registered to the conic boundaries.

`/tfm/tsd/{apt}` opens with one Select Flights row for that field's arrivals (Filter on, data
blocks on), centered 180 nm around it. It keeps its own settings (`tsd2apt.*`) apart from the
national view (`tsd2.*`). The old `/tbfm/tsd` links still 301 here.

Served by `StampDir(c, "tsd")` in `NasRoutes`, stamped over `tsd/` and `shared/`.

**Menus and quick keys follow the TSD-C Reference Manual 9.6 (ch. 4 menus, ch. 7 keys).** Real items with no data are grayed (RAPT, CTOP, Alarms, scheduled SUA, Replay, Database/EDCT commands, Command Line, Report Manager, Script, Reroute Create); items we invented were removed or are listed in `docs/fidelity/tsd.md`. The keys are the manual's (`%` alerts, `@` find, `#` map item, `|` data blocks, `-` route, `_` history, `/` lead lines, H/L/S sectors, J/V airways, Y airports, Z/U/X zoom, Insert/Delete rings, I initialize, Q quit). Display > Minimize asks the workstation (`TfmWs.minimize`).

**Checked against a real TSD screen (2026-12-20).** The menubar order is the real one: Display,
Maps, Flights, Alerts, Weather, RAPT (grayed), Reroute, FEA/FCA, CTOP, Tools, and Help at the far
right, on light goldenrod yellow (`#FAFAD2`). CTOP's items are grayed: no CTOP data on our feed.
Default scope colors are the screen's own, which are X11 named colors: state lines chartreuse
`#7FFF00`, ARTCC lines `#D60000`, airports blue `#0000FF`, an FCA steel blue `#4F94CD` with a
dot stipple fill, and reroutes cycling orange, dark sea green, light sea green, violet red 1 and
yellow. A boxed RVSM indicator sits after Tools on the real bar; what it does is not known here,
so it is not drawn. Saved colors win over the defaults (Display > Adapt > Initialize resets them).
The reference screenshot is not in the repo and must not be committed.

Rules a full sweep of every control found, each of which looked fine until checked:

- **A Select Flights row with both fields is "from Departure to Arrival"**, as on the TSD (vTSD
  does the same). So `KDCA` in both matched only flights from DCA to DCA, i.e. nothing, which
  is what a user typing a field into both boxes means least. The same airport list in both is now
  read as "in or out of".
- **A prefix has to match the code as sent.** Airports are compared with the leading K stripped,
  so `K*` became `` * `` against `LGA` and matched nothing; it is matched against the raw code too.
- **"Flights displayed" counts what is on screen.** The stream sends a box padded 30% past the
  view, so counting every flight the page holds said 3,279 at a 318 nm range.
- **IEM's MRMS image is opaque where it has no data**: gray outside radar coverage, black where
  there is no precipitation. Drawn as served it covers the map in a gray quilt. Only saturated
  pixels are kept (precipitation is always colored), and the 24x16 warp cells are assembled on
  their own canvas and blended once, since blending each overlapping cell darkens every seam.
- **Surface traffic (under 40 kt, or Surface class) is not drawn**: landed arrivals otherwise pile
  up as a knot of data blocks on the field on the airport view. **It is held state, not a
  sample** (`groundStep`, `GND_HOLD_MS` = 10 s). The first version hid any flight whose latest
  speed was under 40 kt and asked the stream for EnRoute + Terminal only, so the server deleted a
  target whenever ASDE-X called it Surface. STARS speed on a slow target near the ground, ASDE-X
  speed on a high-speed exit and a missing speed (sent as 0) all cross 40 kt from one update to
  the next, so traffic on and around the field blinked. The stream now includes Surface and the
  page flips a flight between ground and airborne only after the new answer has held 10 s.
  `TsdGroundContractTests` pins it.
- Move/Zoom, range rings and the airport view locate an identifier with `/api/nasr/find` alone;
  `resolveIdent` also downloads the NASR airport and navaid lists to name the type, which made a
  first "Go" take seconds.

## Alerts, airport status, Flight Count and views (ported from vatflow)

vatflow (github.com/djbrombizzle/vatflow, by Matt) is a VATSIM TMU suite whose Command Center
models the same TSD; its author gave permission to reuse its code, and ported code says so in
place. From it the TSD took:

- **Alerts > Show Alerts (key L), Select Alerts, Examine Alerts.** vatflow's Monitor/Alert rule
  per 15-minute bin: RED when active (airborne) flights alone exceed the MAP, YELLOW when active
  plus proposed do, on the peak one-minute counts with MAP On/Off hysteresis (see Sector load).
  The counts are TFMS's own predicted crossings (`/api/tfms/sector-load`, `peakAir` and `peak`),
  drawn by filling the sector's vNAS FAV footprint (every slab of that sector
  number, so the stratum chosen in Overlays does not matter). **MAPs are local adaptation and are
  not in SWIM**: a sector uses the MAP On/Off set for it, or its center, in the NAS Monitor
  (`TsdMonitor.levels`), else the default in Select Alerts (18). Terminal sectors (`ZDCMT1`)
  are listed but have no polygon.
- **Alerts > Airport Status** and its map overlay: fly.faa.gov's colors and legend
  (`AirportStatus.cs`, `/api/tfm/airport-status`). Yellow/red from TBFM airborne holding (the
  average over flights held a minute or more), orange from 3+ EDCTs to the field still on the
  ground (GDP or AFP, both "delayed at the departure point") or a TFMS ground stop. The ground
  stop match is loose (`GS`, `GROUND STOP` in type or category) because the live wording is not
  confirmed. Taxi delays and closures are not inputs: TFDM's taxi-out is not a delay against an
  unimpeded time, and nothing closes a whole airport.
- **Flight Count** takes typed filters (`ARR EWR`, `DEP JFK`, `FROM BOS TO DCA`, `PHL`) that
  become Select Flights rows, and counts Actv (airborne flights held) and Visib (on screen).
  Centers and MIL are refused with a message: there is no airport-to-center table client-side
  and no military flag in the feed.
- **Maps > Views**: preset regions (CONUS, Northeast, Southeast, Midwest, West, Alaska, Hawaii,
  Caribbean).

## Reroutes on the TSD; Playbook, CDRs and preferred routes in the RMT

**TFMS's SWIM feed carries no reroutes.** Its message kinds were checked on the live feed
(`/api/tfms/msgtypes`): FXA, RSTR, APTC, the TMI flight lists and flight data, nothing about
routes. The reroutes a real TSD draws come from the ATCSCC's route advisories, which the FAA
publishes on fly.faa.gov. `FaaRouteService` (`Services/FaaRouteService.cs`, parsers in
`FaaRouteParsers.cs`, `FaaRouteParsersTests`) polls them every 5 min:

| data | fly.faa.gov path | refresh |
|---|---|---|
| advisories (today + yesterday UTC) | `/adv/adv_list?...` then `/adv/adv_otherdis?adv_date=MMddyyyy&advn=N` | 5 min, only unseen ROUTE / CANCEL ones |
| Playbook | `/playbook/playbookMenu?active=1`, `/playbook/playbook?playkey=` | daily; plays on demand, cached 24 h |
| CDRs | `/rmt/data_file/codedswap_db.csv` | daily |
| preferred routes | `/rmt/data_file/prefroutes_db.csv` | daily |

The files are cached in `faa-routes/` and are replaced only when the new copy parses (those URLs
answer an error page with a 200). A reroute is keyed by its TMI ID, so a MODIFIED advisory replaces
the one before it, and a REROUTE CANCELLATION removes it by name or by "CANCELS ADVZY n".
Flights are matched to a reroute on its INCLUDE TRAFFIC origin and destination (airport, or the
center NASR puts the airport in) only: not route, altitude or time, so the colored set is a
superset. Routes resolve through `NasrService.ResolveNamed`, which keeps each fix's name for the
labels. **The cloud container cannot reach fly.faa.gov or nfdc.faa.gov**; the Pi can.

APIs: `/api/tfm/reroutes`, `/api/tfm/playbook[/{key}]`, `/api/tfm/cdr`, `/api/tfm/prefroutes`,
`/api/tfm/route-resolve`, `/api/tfm/restrictions-geo` (active TFMS restrictions placed at their
NAS element; elements that are not points are counted as `unplaced`). On the TSD it is the
**Reroute** menu (between Weather and FEA/FCA, as on the real menubar; key R): reroutes dashed in
their own color with fix labels and "NAME ddhhmm" (the end of the valid time) and included flights
in the same color. Restrictions and TMI-delay coloring were taken off the TSD on 2026-12-20 (in
neither the TSD manual nor vTSD; owner's choice).

**Playbook, CDRs and preferred routes live in the Route Management Tool** (`/tfm/rmt`,
`wwwroot/rmt/`, workstation TFMS > Route Management Tool), laid out after the RMT 1.50 User's
Guide: CDR / NFDC / PLAYBOOK tabs (ROG and AD HOC grayed), the guide's query fields with `*` and `?`
wildcards, its `|` / `&` / `!` operators and system aliases (`RmtQuery`, `RmtQueryTests`; `/api/tfm/cdr` and `/api/tfm/prefroutes` take one query
parameter per field), a results table, Save to File, and Send to Map. The **RMT Map**
(`/tfm/rmt/map`) is the TSD page with no flights (`RMT_MAP` in `tsd.js`, settings under `rmtmap.`);
the RMT writes the routes to `localStorage['rmt.map.v1']` and the map redraws on the storage
event. The NFDC tool's other tables (LocID, Fixes, Airways, Navaids, Airports, DPs, STARs) come
from the NASR cycle the server already downloads: `NfdcTables` builds each one from the cycle's
CSVs on first use (three kept) and `GET /api/tfm/nfdc?table=&<field>=` searches it with the same
`RmtQuery` rules. A column the cycle lacks is listed in `missing` and shown on the page, since the
NASR column names were not checked against a live download from here. AwyIntxn has no NASR source
and stays grayed. Ledger: `docs/fidelity/rmt.md`.
