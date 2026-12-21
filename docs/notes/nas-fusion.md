# The fused NAS index — one airplane once, across SFDPS + STARS + ASDE-X

`NasFusion` (`tools/SwimServer/Services/NasFusion.cs`) + `GET /api/nas/stats` and
`GET /api/nas/targets`, both operator-gated. **Step one of a whole-NAS map, deliberately
headless**: an entity index and the numbers to judge it, so "can this box carry it" is answered by
measurement rather than argument before any pixel is drawn.

## Fusion here is an identity problem, not a de-duplication one
Measured before writing it (overnight trough, then midday):

| | overnight | midday |
|---|---|---|
| SFDPS fresh positions | 739 | 4,675 (of 10,732 records; 2,761 stale, 3,273 no position) |
| TAIS tracks | 3,808, **3,483 with no callsign** | 15,565 |
| ASDE-X tracks | 1,499, 1,240 unknown | 2,669 |
| **fused drawable entities** | **~5,710** | **17,000-18,000** (+ ~3,960 held unpositioned) |

The population a NAS map has to draw is dominated by targets **only one source has**, not by
airliners three sources all publish — duplication measured **1.05x** overnight and 1.7x at
midday. So the hard part was never collapsing duplicates; it is giving every target a *stable*
identity and classifying the uncorrelated majority honestly.

## Identity is a key ladder, and the two kinds of key have different lifetimes
Each record contributes the keys it can prove — Mode S hex, callsign, GUFI, its own
facility/track-number — and an entity is whatever any of them already resolves to. **Lowest
(oldest) id wins and every key is re-pointed at it**, which is what makes an id survive a target
going untagged → tagged → untagged again (a facility drops correlation routinely) even though no
single key is present throughout.

**A track number is not an identity.** It is a slot a facility assigns and then *recycles*, so
`T:`/`A:` keys live **60 s** and `H:`/`C:`/`G:` keys live **600 s**. Found by measuring the key
map, not by reading code: at a uniform ten minutes it settled at ~110,000 keys against ~19,000
live entities, because terminal churn mints ~130 new entities per pass (~65 targets a second,
average track life ~3 min). The memory was affordable; the *correctness* was not — ten minutes is
long enough for a busy TRACON to reissue a number still held, and the next aircraft to get it
inherits the previous one's entity id, so the client draws one history trail leaping between two
airplanes. Nothing errors. With per-kind TTLs the map plateaus at **64-68k keys**.

Timestamps are refreshed only past a third of their own lifetime — `ConcurrentDictionary` cannot
write a 16-byte value atomically, so it **allocates a node per update**, and that was ~68,000
allocations a pass for stamps that had barely moved. ~60,000 writes are skipped per pass now.

## A key may join two entities only if the record carrying it is a live sighting

Reported as aircraft blinking in the TSD, after the dedupe fix (below) had already cut it 200x.
Watching one id on the live stream: **entity 979022 was GJS4568, GJS4399 and GJS4469 in turn,
every few seconds, three airframes over 100 NM apart**, and 304796 was BWA603/BWA423/BWA480.

The cause was a flight plan, not a radar track. GJS4469 was filed EWR-CVG on N509GJ and the
CVG-ORD leg, under the same number, on N580GJ, which was at the time flying GJS4568. That
PROPOSED plan carried GJS4469's callsign and N580GJ's Mode S, so `ResolveId` (lowest id wins,
every key re-pointed) joined the two live flights. **And the merge never came apart**: both live
flights kept refreshing their keys at the shared id every pass, so it outlived the plan that made
it. The entity's callsign, squawk and position then came from whichever record was read first.

`Get` now has two rules, and `identitySplits` in `/api/nas/stats` counts what they prevent:

- **Only a record with a fresh position bridges.** A PROPOSED plan, or a stale fix, attaches to
  the first entity its keys name (Mode S, then callsign, then GUFI) and never re-points a key
  another entity holds.
- **An entity is never handed a record that contradicts it**: a different Mode S than it has
  this pass *or had last pass* (`_lastHex`), or a position more than `SplitNm` (25 NM) from where
  this pass has put it. The record goes to another entity its keys name, or a new one; the keys
  the contradicted entity holds stay where they are. Last pass's Mode S is what makes this
  independent of read order: without it, the fresher record reads first and claims the bad id.

Two legs on one Mode S in one place still merge (SWA519/SWA3872): that is one airplane.
`NasFusionTests` pins it; turning bridging back on for unpositioned records, dropping the Mode S
or distance test, or dropping `_lastHex`, each fails a test.

**A split record's own key has to go with it.** The record's track number, surface track or
GUFI names the record, not the airplane, but the split left it pointing at the entity the record
contradicted. Next pass it led the record back there, the split fired again and minted another
id, so the target was deleted and re-added every 2 s pass for as long as the contradiction held:
on the live TSD stream JIA5098 went through four ids in 2.5 minutes. `Get` now takes the record's
`own` key (TAIS track, ASDE-X track, SFDPS `Gufi`, never `FdpsGufi`, which several centers'
copies can share) and always re-points it. `ARecordSplitOffAnEntityKeepsItsNewIdOnLaterPasses`
pins it.

## Position precedence is by source; identity comes from the current leg
ASDE-X reports every second, TAIS every ~5, SFDPS every ~12, so position rank is
**ASDE-X > TAIS > SFDPS** regardless of write order, and within SFDPS an un-ended leg beats an
ended one before freshness is weighed. Flight-plan fields go the other way: SFDPS is written first
and the others only fill nulls. **SFDPS positions over 120 s are refused** — the TBFM map drew
SKW3759 from a 55-minute-old fix before that rule existed — and counted apart from "no position
at all", because the two look identical on a map and are unrelated.

**`CurrentLegFirst` (in `TrackRoutes`) is the one ordering, shared.** It had two gaps, both found
by asking the index about every named SFDPS flight it did *not* contain:

- **115 missing, 112 of them present under the other leg's callsign** — SWA519/SWA3872,
  JBU203/JBU204, ACA1322/ACA1323, CNS333/N702NF. Consecutive leg numbers, identical hex, squawk
  and position: one airframe with two legs live inside SFDPS's 60-minute retention. Merging them
  is right; `Fill` keeping whichever the `ConcurrentDictionary` enumerated first was not.
- **The remaining 20 were all the next rotation's flight plan.** An airframe files its next leg
  while still airborne, so SFDPS holds a PROPOSED record with the same Mode S and no position —
  not "ended", and *fresher*, because plan amendments arrive constantly while a radar position
  arrives every twelve seconds. SWA1306 at 31,000 ft was labeled SWA1410. A positioned record
  now outranks an unpositioned one **before** ended-ness: identity and position should come from
  the same record. Coverage went **115 → 31 → 2** (of 4,751; 0.04%, arrivals between reads).

`LegEnded` also covers COMPLETED and CANCELLED, not just DROPPED — a COMPLETED leg fresher than
the live one's last fix used to sort first, in `/track` and the bot as well.

## Correlating the uncorrelated: tier 4 is measured and never applied
Mode S and callsign are exact. **Discrete beacon + 5 NM/1,000 ft merges** (the rule
`CallsignEnrichmentService` already runs; `BeaconCodes` is *compiled in* from it via a `<Compile
Include>` rather than copied, because this repo has paid three times for two copies of one rule).
**Position-only is counted, never acted on** — with no identifier there is no tiebreaker, so
nearest-wins yields a confidently wrong callsign.

It was built to be counted so the numbers could decide, and they did: of 10,655 unidentified
targets it would have named **106 — 1%** — while 9,650 had no candidate within 1.5 NM at all,
because an uncorrelated primary return is overwhelmingly not an aircraft SFDPS also tracks. It
stays as a **1-in-8 sampled** counter so the answer can be re-checked; the counts are a *rate over
`positionSampled`*, not totals. Tier 3 deliberately does **not** inherit that sampling — putting
the sample check one line earlier would cut real beacon correlation to an eighth, and the only
symptom would be a lower match count, which reads like a quiet day.

Beacon matching names ~890 targets on a cold pass and ~1-25/pass warm: the merge is remembered in
the key map, so the cost is one-off and the effect accumulates.

**A Mode S shared by two *fresh positioned* records is always one airplane in one place** — 18
such codes, none over 10 NM apart — so the merge needs no distance guard. (The alarming ">100 NM
apart" pairs in the first pass were a missing age filter in the measuring script: every one paired
a 25-60 minute stale record with a fresh one, usually under the same callsign.)

## Cross-facility dedupe: one airplane that several facilities each publish

Everything above merges on **exact identity** — Mode S, callsign, GUFI — plus tier 3's discrete
beacon code against a *named SFDPS flight*. What none of it reaches is the pair that leaves
behind: an uncorrelated return near a TRACON boundary is published by **both** TRACONs, and with
no Mode S and no callsign on either copy there is nothing to join them on. They arrive as two
entities on top of each other.

It is not a rare edge. Live at midday: **1,546 groups covering 4,554 entities — ~18% of the
index**, chains up to 11 facilities long. One of them:

| facility | callsign | squawk | alt | gs |
|---|---|---|---|---|
| C90+MKE | **ENY4023** | 7201 | 15,700 | 374 |
| AZO / CMI / GRB / HUF / IND / MLI / MSN / RFD / SBN | — | 7201 | 14,600-16,100 | 351-380 |

One regional jet descending over the Midwest, drawn as **ten targets**.

**The evidence is a discrete beacon code plus agreement in three dimensions**, and it is only
good while it holds — so unlike tier 3 this is recomputed every pass and **never written to the
key map**. Targets that drift apart stop being one aircraft on the next pass, which is the right
answer rather than a cache to invalidate.

### A formation flight is why geometry is not enough
Two aircraft a quarter-mile apart are *geometrically identical* to one aircraft seen twice: same
position, same altitude, same speed, and if they share a code the same squawk. No distance gate
separates those cases, because they are not at different distances.

What separates them is **who is reporting**. A facility assigns one track per radar target, so a
facility contributing **two** members to a cluster is looking at two airplanes, and the cluster
is declined whole — counted as a formation and left on the map as the separate targets it is.
Conflicting callsigns or Mode S codes decline it too. Live: ~14-38 formations declined per pass,
0 groups with conflicting callsigns in the output.

**Declining must exclude every member for the pass, not release them.** Releasing is the obvious
thing and it is wrong: a two-ship at CLE plus one IND track declines as a whole, and then the
*second* CLE track forms the subset `{CLE, IND}`, which is one-per-facility and merges. The
ambiguity belongs to the cluster, so no subset of it is unambiguous. A test caught that; reading
the loop did not.

### It groups, it does not destroy
The merge is recorded on the entities (leader + members) rather than applied, so the option is
per **viewer**: one client collapsing its map must not change what another sees, and the raw
per-facility picture is what you want when the question is radar coverage rather than traffic.
`{cmd:"view", dedupe:false}` on the socket, `?dedupe=1` / `?dupes=1` on `/api/nas/targets`
(`dupes=1` returns every member of every group, which is how to audit a merge rather than infer
it from a count). Default **on** — a target published twice is one airplane, and drawing it twice
is wrong rather than conservative.

The client must **not** clear what it holds when the flag flips: the server's delta is computed
against what it believes that client has, so flipping re-sends the group leaders (their label
changed) and adds or deletes the followers, while a target in *no* group correctly gets nothing.
Clearing locally would delete every solo target — most of the map — and read as the toggle
breaking the stream.

## Two reports of one airplane are not at the same place, and that is not error

Each source reports where the aircraft **was** at its own fix time, and those times differ by up
to a minute across facilities. At 450 kt that is 7.5 NM of pure bookkeeping, so a raw distance
gate has to be opened wide enough to swallow the latency — which is exactly how much room it then
gives two genuinely different aircraft.

Measured over 1,562 live groups, advancing each report along its own track to a common instant:

| | p50 | p90 | p99 | max |
|---|---|---|---|---|
| raw | 1.07 | 3.32 | 6.00 | 9.03 |
| **age-compensated** | **0.28** | **1.30** | 4.15 | 8.71 |

The same evidence read correctly is four times sharper, so the gate is **2.0 NM compensated**
rather than 3.0 raw — tighter *and* catching more. Where track or speed is missing it falls back
to the raw pair and the wider gate rather than pretending to a precision it does not have. After
the change, measured again: compensated spread p50 **0.24**, p90 **1.05**, p99 **2.01** NM.

### The drawn position is the lowest estimated error

```
sigma = hypot( gs * age,  source floor,  azimuth error * range from the facility )
```

Rank alone was the first rule and it is too coarse. TAIS outranks SFDPS because it reports every
five seconds against twelve — but that is a claim about **cadence**, not about this particular
report, and a 60-second-old terminal fix preferred over a 3-second-old en-route one draws the
aircraft seven miles from where it is.

- **Delay dominates and is exactly known.** 45 s at 450 kt is 5.6 NM, an order of magnitude past
  any sensor's own error.
- **Range is angular**: ~0.2 deg is 0.2 NM at 60 NM and 0.5 at 150, so closer to the site is more
  accurate. It is **honest about what it knows** — vNAS publishes a STARS area's visibility
  *center*, not its antennas, so this is "roughly how far out in that facility's airspace". Where
  no reference is published the term is **dropped rather than guessed**.
  `StarsBridge.RefreshRadarRefsAsync` builds that map from every ARTCC's STARS areas, keyed by
  **both** the vNAS id and the feed id — those differ (PBI vs DJT) and the index only ever sees
  the feed id.

**Banded to half a mile.** Raw sigma creeps every second, so comparing it directly would trade
leadership between near-equal members on almost every pass — and each flip is a delete plus an
add, so the group blinks at the tick rate while every counter reports a healthy delta stream.
Inside one band the tie-break is **rank, then id**: stable where a float is not.

Live after the change: leader fix age p50 **5 s**, p90 18 s; the leader is the freshest member
76% of the time, the rest being within-band ties.

**Two mutations earned their keep.** The *source floor* survived deletion, and rightly — 0.03 vs
0.25 NM is under the half-mile band, so the number alone could never change a decision; rank is
now the explicit in-band tie-break. And "keep whoever the cluster started with" passed, because
the fixture happened to insert the fresher record first — the replacement test inserts the stale
one first, which is the only arrangement that tells the two rules apart.

Cost: the dedupe phase is ~27 ms of the pass; the index went from 7.5% to **~9% of one core**.

### The drawn ENTITY is not the best-position member: that made aircraft blink

Reported as "aircraft disappear and reappear in the TSD". Recorded off the live `/nas/ws` over
the northeast with `dedupe:true`: **1,376 named flights deleted and re-added within 2-6 s in five
minutes**, against **0** on a second socket with `dedupe:false` over the same box at the same
time. Of 300 sampled deletions, **256 were replaced in the same message by an unnamed, Untagged
member of the same group at the same spot**.

The best-position member was also the entity sent to the viewer, and it does not hold still:
sigma is mostly ground speed times age, so a 5-second TAIS cadence and a 12-second SFDPS one
trade bands every few seconds however the banding is set. Each trade was a delete plus an add
with a different id, usually no callsign and the wrong class. A viewer that filters on class
or skips unnamed targets (the TSD does both) drew nothing; `/nas` showed the label vanish.

The two questions are now answered separately. The **face** (`DupOf`, the id, callsign, class)
is the named member if there is one (`Agrees` already refuses two different names), then the
lowest id, which do not change between passes. The **position** is still the lowest-error
member's, carried on the face as `DupPos` and read through `Drawn(dedupe)` by `ToDelta`,
`ToAdd`, `VolatileHash` and the bbox test. A viewer that is not deduping still gets each
entity's own report. `NasDedupeTests` pins both halves; five tests fail if the face is set back
to the best-position member.

## Classification, because half the uncorrelated population is not aircraft
`enroute / terminal / surface / vehicle / untagged / primary`. **1,725 of 3,483 untagged TAIS
tracks report altitude 0 AND under 100 kt**, clustered at plains TRACONs (DSM/SUX/ACT/FSD/ICT) at
local midnight in November — live radar, p50 age 15-30 s, just not airplanes. Drawing them
unlabeled makes the NAS view ~30% clutter; dropping them silently misrepresents the sensor. They
get their own class so the map can filter and say so.

Two output bugs here, both found by cross-checking the fused output against its sources rather
than by measuring cost, and both rendering as something entirely plausible:

- **`surface` meant "ASDE-X positioned it".** ASDE-X covers the approach and departure corridors,
  so UCA4347 at 3,387 ft and 221 kt was a surface target, with ~200 others — taxiing symbols
  several thousand feet up. The gate is now ground speed under **40 kt**, the same threshold
  `/track` uses to separate taxiing from a rollout.
- **4,008 of 20,241 entities sat at exactly (0, 0)** — a fifth of everything, in a tight cluster
  in the Gulf of Guinea. 14% of SFDPS is PROPOSED with no position. Those records *belong* in the
  index (they carry identity, so a flight keeps its id when radar picks it up) but cannot be
  placed. `NasEntity.Positioned` gates every emission; `entitiesHeld` counts them.

An unidentified return **on** the surface is `primary` whatever its Mode C says — Denver's field
elevation is 5,430 ft, so the airborne noise-floor test would call every stationary unknown there
a plausible aircraft.

## What it costs (and how to measure that at all)
Steady state at midday, ~17,500 entities, **demand-gated so it costs nothing until something
asks** (the pass no-ops unless a snapshot was requested in the last 60 s):

| | |
|---|---|
| CPU | **150 ms/pass = 7.5% of ONE core** at the 2 s cadence |
| allocation | **10.6-12 MB/pass = ~19 GB/h**, against the process's own ~273 GB/h — **+6%** |
| wire form | 690 kB raw, **~96 kB deflated**, 40 B/target |
| key map | 64-68k, plateaued |

**`passMs` is not a cost.** This is the fourth time this repo has read a wall-clock-shaped number
as work — after `busyPct` charging lock-wait to parsing, `ps %CPU` being a lifetime average, and
the 250 ms pass that was mostly scheduler delay. On a box at load 5-10 the wall/CPU ratio runs
1.3-3.9x. **`ThreadCpu`** (`/proc/thread-self/stat`, read either side of the work) is the
instrument: no baseline, no second window, no assumption the box is quiet.

**And differencing two process-wide windows is also wrong here.** Two such measurements of the
same code gave **3.7%** and **21.7%** of a core, because the idle baseline itself moved 17% of a
core between runs. A difference of two noisy numbers is noise. `GC.GetAllocatedBytesForCurrentThread()`
is the exact per-thread analogue for allocation, and `/api/debug/memory` now carries
`totalAllocatedGB` as the denominator — without which "19 GB/hour" is unjudgeable.

Both are reported **per phase**, because a total is not actionable and the guess about which phase
dominates was wrong by 4x. The keys were the answer: built as `"H:" + hex` strings they were
**94% of the garbage — 1,053 B per SFDPS record and 590 per TAIS record**. A `NasKey` struct
(kind + the one or two strings the record already holds, ordinal-ignore-case) took the pass from
22 MB to 10.6 and 230 ms to 150. `LaddService.Normalize` also returns its argument now when there
is no punctuation to strip (the uppercasing was redundant — every set it is looked up in uses
`OrdinalIgnoreCase`), which helps every other caller too.

## The wire form
A positional array, **five decimal places** (1.1 m): one rounding has to serve a continental view
and a single airport, and 4 dp is 11 m — a thousandth of a pixel at CONUS zoom, a visible
quantisation on the surface. `[id, lat, lon, altFt, trk, gs, cls]`; **a new field goes on the
END**, since clients decode by index.

## LADD and gating
Blocked aircraft are **omitted entirely, not masked** — fusion's whole product is a position
paired with an identity, which is what the list exists to prevent. ~900 omitted per pass. Both
endpoints are `LaddService.OperatorView`-gated as well: they are bulk dumps of every target in the
country with its identity attached.

## What the tests are for, and what the mutation run kept finding
Every rule above renders as a plausible airplane in the right part of the country when it is
wrong, so **neither a browser nor a live `curl` can see any of it**. `NasFusionTests`,
`NasKeyTests`, `ThreadCpuTests` and `LaddNormalizeTests` exist for that, and the mutation run is
what made them real rather than decorative — **five tests were rewritten because a mutation proved
they could not fail**:

- the position-precedence test passed with the rank comparison deleted (ASDE-X is written last, so
  it wins on order alone) — it tests `TakePosition` directly now;
- the convergence test passed with both "highest id wins" *and* "keys never re-pointed", and the
  case re-pointing actually protects is a facility *losing* correlation;
- deleting `Kind` from `NasKey`'s equality, and deleting its second component, both left 194 tests
  green. The second was masked because `GetHashCode` still included it, so the mutated keys landed
  in different buckets and were never compared — **equality and hashing must be broken together to
  be visible through the index**, which is why the key type is tested directly;
- nothing asserted that a target which simply *keeps reporting* keeps its id, so "never refresh a
  timestamp" passed — with no refresh every track in the country is reborn on a 60 s cycle while
  sitting plainly on the scope;
- swapping the two leg-ordering terms passed, and they differ at every arrival.

One test-data note worth keeping: **beacon codes are octal and `4000` is non-discrete**, so a
naive `4000 + i` range yields 19 correlatable targets of 20 and fails for the wrong reason.

## Open, for the map itself
- **Viewport-bounded streaming is mandatory, not an optimization**: 690 kB per update to every
  client is not a stream. `?bbox=` on `/api/nas/targets` is the shape.
- The remaining allocation is dominated by rebuilding ~17,500 `NasEntity` objects per pass.
  Recycling them across passes is the known next lever (it would cost snapshot isolation, which
  currently comes free); the cadence is the cheaper dial — 4 s halves everything.
- Tier 4 stays measured. If `wouldMatchByPosition` ever rises well above 1% of `positionSampled`,
  it is worth revisiting; it has not.
