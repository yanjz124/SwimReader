# Track a Flight (SwimServer)

A mobile-first page that follows one callsign across **every** source at once, for pilots/enthusiasts who just want "where is this flight and what frequency is it on." A callsign can appear as several SFDPS GUFIs (one per ARTCC tracking it) plus TFMS/EDCT/TDLS/TAIS/ASDE-X records — the page aggregates them all.

## Files & routes
- **`wwwroot/track/index.html` + `track/track.js`** — the page at `/track` and `/track/{callsign}`. Polls `GET /api/track/{callsign}` every 4s, backing off to 15s after 3 consecutive fetch failures and returning to 4s on the next success.
- **`Routes/TrackRoutes.cs`** — registers `GET /api/track/{callsign}` (combined JSON).

## `/api/track/{callsign}` response
`{callsign, found, ts, sfdps:[...], freqs:{FAC/SEC→freq}, tfms, edct, handoffHistory:[...], tdls:[...], tais:[...], asdex:[...]}`. `sfdps` is a lean per-GUFI projection (`SfdpsProjection`) with full flight plan, ownership/handoff, position, clearance (HSF), and times. `freqs` maps every sector referenced anywhere (controlling, handoff, point-out, STARS owner, and sectors named in history summaries) to its controller frequency via vNAS/TAIS data; the frontends append it wherever a `FAC/SECTOR` label appears. Sector-frequency lookup tolerates STARS TCP sub-position letters (`PCT/1J`→`PCT/1`) and leading-zero differences (`ZOB/01`↔`ZOB/1`).

## TFMS section — the earliest route
`tfms` is projected by `TfmsFlight.ToTrackJson()` (not the lean WS `ToJson`): route of flight, SID/STAR +
transitions, airways, departure/arrival/coordination/boundary fixes, the predicted **route-fix, center and
sector crossings**, filed performance, and CDM/gate/runway times. TFMS routinely has a flight — with its
filed NAS route — hours before it enters US airspace and appears in SFDPS, so for an inbound international
leg (and for a domestic prefile) this is often the only source carrying a route at all.
TFMS expresses crossings as **seconds elapsed from ETD**; `ToTrackJson` resolves them to absolute UTC
(same arithmetic as `GetSectorFlights`) and `TfmsFlight.FirstEntries` collapses runs of the same
center/sector name to the first entry (a later re-entry is real and kept). `/track` renders the crossings
as chip rows with passed entries dimmed and the next one ahead highlighted; `/t` is disabled (see below).

## What the Telegram bot shows for TFMS
`TelegramSummary` falls back to the TFMS route when SFDPS and ASDE-X have none, then adds up to three
lines of its own: `TFMS: {status} · ETD · ETA (+Nm vs original) · FL{req}`, a boundary line
(`NAS entry:` when the departure airport is outside K/P, else `Coord fix:`), and `Ahead:` — the next
four centers with the time it crosses each. A TFMS ETA within 2 min of an SFDPS ETA already printed is
skipped. `TelegramRoute` uses the same fallback so a TFMS route amendment still shows "was: …".

`TelegramChangeKey` gains only TFMS's **discrete** state — flight status and diversion indicator, plus a
presence flag — never ETD/ETA/position, which are re-estimated constantly and would push on every drift
(the same rule TFDM follows).

## Page sections
**Cards are grouped by the question they answer**, in the order someone following a flight asks it:
hero → **WHERE IT IS** (position/ownership, STARS, ASDE-X) → **WHAT IS AHEAD** (TBFM metering,
TFMS) → **PLAN AND CLEARANCES** (flight plan, EDCT, TDLS, TFDM) → **WHAT HAPPENED** (handoff and
point-out history). A group heading renders only when that group has a card. Before this the order
was the order the sources had been added — EDCT between the handoff log and the flight plan, and
TFMS last although it is often the *only* source for an inbound international leg — which read as
a pile of feeds rather than one flight.

Hero (callsign, origin▸dest·type/wake·registration, **phase** label, prominent next-frequency handoff banner, center + terminal frequencies, source presence) → Position/Ownership (per GUFI: controlling+freq, CIDs, handoff+freq, point-out, altitude, Line-4 HSF, ground speed, squawk/assigned, position+age, coast, status) → Terminal/STARS (entry▸exit, scratchpad, owner+freq, handoff+freq, alt/gs/squawk) → Handoff/point-out history → EDCT → Flight plan (full ICAO + equipment/capabilities) → TDLS (CPDLC + departure messages) → Surface/ASDE-X → Traffic flow/TFMS (route, procedures/entry fixes, predicted fix/center/sector transit, plan, times, position).

**No mock data blocks.** An earlier version rendered simplified ERAM/STARS data-block art in both the full page (`blocksCard`) and the text page (`EramText`). Both were removed as unrealistic — the same data (4th-line/HSF, handoff, STARS entry/exit/scratchpad) lives in the cards/rows below. Don't reintroduce the mock blocks. (`track.js` still contains the now-unused `blocksCard`/`eramBlockHtml`/`starsBlockHtml` helpers, dead but harmless.)

## TBFM metering on `/track` and the bot
`TbfmBridge.TrackSummary(callsign)` returns one typed `TbfmTrack` — **the same instance the page
serializes and the bot reads in C#**, so the two cannot drift apart on what TBFM says. It goes
through `GroupFlights`, which is what makes it inherit the three rules that are each easy to get
wrong alone: liveness (LANDED, LADD and past-STA records dropped), grouping by
`(callsign, destination)`, and **delay as the chain MAXIMUM, never the sum**.

That last one drives the display. The card's top figure is the governing hold (the max); the
per-center rows below show each link's own delay, which is what the sector working that point sees.
Summing them would double-count, because TBFM distributes a hold upstream and a center that has
absorbed it reads ~0 one point down.

Matching is **by callsign**, like TFDM — TBFM's `gufi` is ERAM's short form and SFDPS doesn't
publish it, so there is no id to join on. The departure filter keeps a TBFM chain whose `dep` is
unknown: an arrival chain with no departure field still belongs to the leg in the air, and dropping
it would blank the card on exactly the long inbound where metering matters most.

**The bot's change key carries only TBFM's discrete state** — scheduled point, runway, frozen,
suspended, and the hold **rounded to a whole minute**. The STAs and ETAs are re-estimated on every
update and would push on every drift; rounding the delay is what makes it discrete, so 4.6 → 5.1
min notifies and 4.61 → 4.62 does not. Same rule TFMS and TFDM already follow.

## What a flight is DOING: four bugs that all read as plausible text

Found by following five live flights across both surfaces rather than from a report. None threw,
logged, or moved a counter — an altitude renders as a plausible string whatever the unit, and a
phase is one word that reads fine until you check it against the flight. `TrackPresentationTests`
pins all of it, because a browser and a hand-read of the bot text confirm nothing here.

**Altitudes were in the wrong unit below FL180.** Everything printed `'FL' + ft/100`
unconditionally, so every arrival on approach was reported in a unit that does not apply to it —
`at FL10` for an aircraft on short final at 1,000 ft, `assigned FL90 · at FL166` for one at 9,000
descending through 16,600. **`FmtAlt` had the correct rule all along and was dead code, never
called once**, while the live path did its own thing. `Fl()` delegates to it now and `track.js`
has the matching `altFt()`. The data-block helpers keep the raw zero-padded hundreds — that is
what a data block shows, not prose.

**The phase label was wrong in both directions, and the fix needed three rounds.** SFDPS's
`flightStatus` and its ground speed are each unreliable in a specific way:

| symptom | cause |
|---|---|
| FL320, 477 kt, position 1 s old → `DROPPED` | SFDPS marks a flight DROPPED when the **losing** center drops the track mid-handoff, before the receiving center reports. It says nothing while radar is current. |
| landed at ATL → `AIRBORNE` | `COMPLETED` was never consulted, though SFDPS publishes it with an actual arrival time. |
| taxiing at 6 kt → `AIRBORNE` | **SFDPS's ground speed goes stale on touchdown.** Its last radar fix is on final or the rollout and then stops updating. |
| stopped on the field at 0 kt → `DROPPED` | same staleness, one level up: the position ages out, so `livePos` is false and the DROPPED test fired first. |

So **a surface movement radar outranks both SFDPS signals** for an aircraft that has landed —
ASDE-X reports every second — and the test has to sit above the DROPPED test as well as the
AIRBORNE one. Measured over 290 ASDE-X callsigns, 61 read low-and-fast off SFDPS: 43 were already
`COMPLETED`, **11 had ASDE-X under 40 kt while SFDPS claimed 81-147 kt** (several parked at 1-7
kt), and 7 were genuine rollouts, which ASDE-X also reports fast. It is gated on ASDE-X itself
reporting slow **and** a known low Mode C, which is what keeps the case the original ordering
guarded against — an airborne aircraft appearing briefly in surface data — and excludes those 7.
`AIRBORNE` is deliberately **not** gated on position freshness: a coasting flight is still
airborne, and that would flip the word across one missed scan.

**`sfdps[0]` was arbitrary, so the page and the bot could describe the same flight differently.**
`/api/track` built its SFDPS array by iterating a `ConcurrentDictionary`, i.e. in enumeration
order. The bot picks its record with `BestFlight` (non-DROPPED first, then freshest) but
`/track`'s hero reads `sfdps[0]` — and the page's pick was not merely different, it was arbitrary.
Measured on en-route traffic: 12 of 237 callsigns carry several GUFIs and 2 were mis-ordered. Low
frequency, bad when it lands — **NJZ196 led with a DROPPED record at 34,000 ft whose position was
495 s old, while the live ACTIVE record sat behind it at 20,500 ft and 6 s old.** That is exactly
the stale dead leg `BestFlight`'s own comment warns about, reaching the page through the one path
that never consulted it. `CurrentLegFirst` is now the single ordering both use; keeping them as
separate copies is how the two SimBrief URL builders drifted.

**A source listed as present must contribute a line.** The bot's `Surface` line carried only the
TDLS gate and runway, which an arrival never has, so a flight taxiing in at ATL listed ASDE-X in
its sources and then showed nothing from it. It leads with the airport and ground speed now, which
a surface track always has.

Two smaller ones in the same pass: a `RETRACTION` printed `Next: ZFW/22 · retracted`, but a
retraction is the controller taking the handoff back so there is no next frequency to name; and
the TFMS and ASDE-X cards formatted their own altitudes, so the page showed `Altitude 34000 ft`
directly beside `Assigned Alt FL340` for the same aircraft.

**The `/api/track` ASDE-X entries are `{airport, track:{…}}`** — the fields are nested one level
down. A checker reading `entry.spdKts` gets `undefined`, which `|| 0` then turns into a *passing*
comparison; that produced four false positives in the verification pass for this work before the
nesting was noticed. `track.js` has always read `asd.track.spdKts` correctly.

Verified after the fixes over 110 live flights across every phase: no bogus flight level below
18,000 ft, no `sfdps[0]` leading with a DROPPED record while a live one exists, no `AIRBORNE`
while ASDE-X has the aircraft slow and low, no retracted handoff advertised as next, and no source
listed without a line.

## The `/t` text page is disabled (and why)
`/t` was a ~2 KB, no-JS, `<meta http-equiv=refresh content=30>` page meant for constrained wifi. It is
**turned off**: `GET /t` and `GET /t/{callsign}` now 302 to `/track`, the TEXT link is gone from the page
header, and `track.js` no longer redirects there on Data-Saver/2g/repeated failures (it backs off instead).
`TrackRoutes.TextPage()` and its helpers are still in the file — re-register the two routes to bring it back.

It was removed because it never solved its problem, and its link sat next to the back arrow on a phone where
it was mostly hit by accident. Airline "free messaging" wifi blocks all HTTP/DNS except a whitelist of
messaging endpoints, so **no** web page — however small — will load; `/t` only helped on real-but-slow
internet. Apps like Flighty deliver inflight updates over **APNs push** (the same whitelisted pathway as
iMessage), not the web: the server pushes serialized lat/lon/alt/ETA every few minutes into a Live Activity,
working even in Airplane Mode. The answer for SwimReader is the Telegram bot (a whitelisted messaging
channel), not a lighter page. See [[track-text-wifi-limitation]].
