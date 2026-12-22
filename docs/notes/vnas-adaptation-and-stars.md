# vNAS adaptation: video maps, and surviving a rename

## Video maps come from vNAS, on demand
`KNOWN-DEVIATIONS G10` used to say vNAS published the video-map *catalog* but never the geometry,
so an operator had to seed a CRC export tree by hand. That was wrong, and the mistake is worth
remembering: `/api/artccs/{id}/video-maps/{mapId}` returns **401**, which reads as "not public".
It is the **admin** API. CRC never touches it.

**CRC hardcodes no endpoints.** It asks `https://configuration.vnas.vatsim.net/` where everything
lives and uses what comes back:

| key | value |
|---|---|
| `dataApiBaseUrl` | `https://data-api.vnas.vatsim.net/api` |
| **`videoMapBaseUrl`** | **`https://data-api.vnas.vatsim.net/Files/VideoMaps`** |
| `artccBoundariesUrl`, `nexradBoundingBoxesUrl`, `navDataUrl`, `aircraftCwtUrl`, `aliasesBaseUrl` | all under `/Files/`, all public |

```
{videoMapBaseUrl}/{ARTCC}/{mapId}.geojson      → 200, no auth
```

Verified byte-identical to a local CRC copy (ZJX `01KTWZMWDCE96H2S8XMBGT8XH0`, 132,419 B both
sides). `StarsBridge` **resolves** that base URL on its daily refresh rather than hardcoding it —
same reason CRC does — and fetches maps on demand.

## crc-export is a cache now, and presence is not freshness
The on-disk tree is still written, but a cached file is served only when its mtime is **at least as
new as the catalog's `lastUpdatedAt`** for that map. That is the rule CRC applies and the one this
lacked: the Pi's seeded **2.8 GB** tree had silently drifted from the published set (ZBW 273 vs 293,
ZID 954 vs 968, ZMP 1359 vs 1336).

Fetch-on-demand alone isn't enough — a map nobody opens stays stale until they do — so after each
daily catalog refresh `SweepStaleMapsAsync()` re-pulls what changed, paced 100 ms and capped at
**500 downloads per sweep** (a capped sweep continues next tick). First run on the Pi: *15,350
checked, 514 stale, 500 updated*; second: *14 stale, 14 updated*; now zero. `GET
/api/stars/videoMaps-sync` reports it.

**The local copy is defended, because it's what's left if vNAS is unreachable or wrong:**
- a replacement must parse as GeoJSON and must not take a map that had features down to **zero**.
  Nothing is signed so authenticity can't be checked, but refusing to overwrite good geometry with
  something that isn't geometry catches the realistic failures — a truncated download, an error
  page served with a 200.
- the replaced version is kept one generation under `crc-export/_backup/`, and is served if both
  the download and the current file are unusable.
- **nothing is ever deleted because the catalog stopped listing it.** A map we hold and vNAS forgot
  is exactly the copy worth keeping.

## PBI became DJT — and how the next one handles itself
NASR, ITWS and TDLS have all moved: `PBI`/`KPBI` resolve to **nothing** in NASR, `KDJT` is
*PRESIDENT DONALD J TRUMP INTL, WEST PALM BEACH FL, ZMA*. Even the oldest archived day (2026-09-17)
is 370 × `KDJT` and 0 × `PBI`, so the rename predates our whole history. vNAS's own adaptation still
says PBI; that is their data.

Two different problems, two mechanisms:

**Display names** — the directory pages keep their curated short labels (they read better in a card
than a full legal name), but anything the table doesn't cover is filled from `/api/airports/find`
**after render**, so a slow lookup can't hold up the page. That directory is OurAirports (monthly)
plus NASR (28-day) and it resolves the **retired** identifier as well as the new one, so a future
rename fills itself in from either direction with nobody editing a table. `shared/airport-names.js`.

**Identifiers in hand-maintained config** can't be guessed, so they're made visible:
`GET /api/airports/audit` checks every id in `destination-codes.json` / `handoff-codes.json`.
Two traps are already baked in:
- **Check NASR, not OurAirports.** The first version checked OurAirports and reported 0 problems
  out of 51 — sailing past the very rename that prompted it, because a retired code lives on as the
  airport's **IATA** code. These files hold FAA LIDs; NASR is the FAA's own list and has dropped PBI.
- **Follow position, not identifier,** when naming the replacement. Asking OurAirports what PBI "is
  now" answers `KPBI` — it renamed the airport and kept the ident. The NASR record at the same
  **coordinates** (1.5 nm tolerance) is the current id whatever it has become, which needs to know
  nothing about this particular rename. Output: `PBI → DJT, retired — the field at these
  coordinates is now DJT`.

## A facility with no STARS config is the common case, not an error

`/stars/{artcc}/{facility}` used to serve the scope shell for **any** two strings. A facility with
no `starsConfiguration` therefore drew a blank screen and explained nothing — no maps, no ASR
sites, centered on whatever `visibilityCenters[0]` happened to be. That is not an edge case:
measured across 10 ARTCCs, **306** facilities have no STARS config and only 6 in ZMA do.

DJT is why it looked like a video-map bug. vNAS splits Palm Beach into the **ATCT (DJT**, no
config, 0 maps**)** and the **TRACON (PBI**, 160 maps**)**, and names *both* "Palm Beach ATCT".
After the airport's PBI→DJT rename, DJT is the identifier you reach for and the one that shows
nothing — while PBI, which looks stale, is the one that works. vNAS's facility id stays PBI; that
is their data, not ours to rename.

`StarsBridge.Resolve` (pure, over the facility tree) now classifies the request:

| status | when | what the route does |
|---|---|---|
| `Ok` | has a `starsConfiguration` | serve the scope, redirecting to canonical case |
| `Aliased` | no config, but **exactly one** STARS facility in the ARTCC shares its name | 302 to that facility, query string preserved |
| `NoStarsConfig` | no config, no unique name match | 302 to the picker with `?notice=` |
| `NotFound` | no such id in this ARTCC | 302 to the picker with `?notice=` |
| `Unknown` | vNAS unreachable | **serve the scope anyway** — fail open |

**The alias rule is name-based on purpose.** Over those 306 non-STARS facilities it fires exactly
once (DJT → PBI) and is **never ambiguous**, so it needs no table and handles the next ATCT/TRACON
split by itself. Requiring *exactly one* match is what makes that safe — two matches means say
nothing. `Unknown` fails open deliberately: an upstream blip must not turn a facility that normally
works into an error page.

Two smaller bugs in the same path: `FindFacility` compared ids with `==`, so `/stars/zma/pbi` —
a URL people type — 404'd and fed the scope a 404 body where it expected a facility; it is
case-insensitive now, and `Ok` canonicalises the URL so one spelling reaches everything
downstream. `/api/stars/facility/...` also returns `hasStars` so no caller has to infer
"displayable" from a null config.

**The `?notice=` banner is rendered with `textContent`, never `innerHTML`** — it comes straight off
the query string, so innerHTML would be a reflected-XSS hole on a page anyone can link to.

## CA inhibit commands (TI 6191.409 §7.9-7.19, §8.1-8.2)
The CA key is **Ctrl+F11**. The TCW keyboard has CA in the F11 slot, but F1-F11 keep the CRC
layout the user chose (KNOWN-DEVIATIONS G25), so plain F11 stays the browser's fullscreen.
`stars/cainhib.js` (`window.StarsCaInhibit`, pure, loads in node) holds the per-track, pair-wise,
position and MCI suppressions and decides which of the server engine's pairs are shown:
`scope.js applyCaPairs` keeps all pairs in `window.caPairsRaw` (the commands act on current
conflicts whether shown or not) and the shown ones in `window.caPairs`, which the data blocks,
the LA/CA/MCI list and acknowledgement read. Field 2 gets `Δ` / `+`, the SSA `CA INHIB <TCP>`,
`CA`, `MCI`, and there is an MCI SUPPRESSION list (F7 T Q). Local to this scope, though the manual
makes them system-wide; KNOWN-DEVIATIONS G29.

## CA area types and suppression zones (TI 6191.409 §2.16.3, §8.4-8.5)
`Ca/CaAreas.cs` (`CaAreaMap`, pinned by `CaAreaTests`) puts each track in the manual's type 1
(runway), 2 (approach), 3 (near) or 4 (far) area from the runway DB, and `ConflictAlertSystem`
checks a pair against the smaller of its two lateral standards (`LateralFor`: 1 / 2.5 / 3 / 3 NM,
from JO 7110.65 5-5-4; the area geometry is ours, KNOWN-DEVIATIONS G30). This replaced DGScope's
auto-built 30 NM final corridors, which blanked CA on every final. UT=4 now carries `Zones` (the
zone tag `BOS 04R 2` of each conflicting track) and, every 15 s, `ZoneList`; `cainhib.js` keeps
which zones are suppressed (`CA Q`, `CA Q Q`, `CA Q Z`) and the CA Suppression zone list is drawn
in `ssa.js`.

## Emergency airports and the Hospital list (TI 6191.409 §7.1-7.7)
`stars/emergency.js` (`window.StarsEmergency`, pure parts load in node) handles `*` + two slews,
`*<0-4>[L]` + slew (Enter steps to the next field) and `*<line#>` Enter; `MULTI FUNC T H` shows,
hides or moves the Hospital list (`ssa.js renderHospitalList`). The data is NASR, not adaptation:
`Services/EmergencyAirports.cs` builds the field table once per cycle (category from the longest
hard runway, helipads are NASR's H runways, UNICOM from `FRQ.csv`, which the NASR download now
extracts; a subscription without it gets an empty file so the cycle is not re-downloaded on every
start) and `/api/stars/emergency` / `/api/stars/hospitals` serve it. KNOWN-DEVIATIONS G31.

## The STARS picker keyed live traffic on the wrong id (Palm Beach read as dead)

`/stars` showed PBI with no track count, no position chips, and — in REPLAY — grayed out as having
no recording, while the TRACON was working 170 tracks with 7 positions staffed. The facility was
fine. **vNAS calls Palm Beach TRACON `PBI` while TAIS publishes it as `DJT`** (the airport was
renamed), so all three of the picker's live lookups missed: `taisCounts["PBI"]`, `tcpByFac["PBI"]`,
`taisRanges["PBI"]`.

`ResolveFeedId` already solves this and the **scope** has always used it (`scope.js feedId()`), so
opening PBI's scope worked — only the directory didn't, which is why it read as a facility going
offline rather than a key mismatch. The resolver is now threaded through
`GetStarsFacilitiesAsync` so every summary row carries **`feedFacilityId`**, and the picker keys on
that. The id shown in the row and used in the launch URL stays vNAS's; the scope resolves the feed
id itself.

**Audited across all 24 ARTCCs: PBI is the only mismatch in 213 STARS facilities.** 71 others have
no feed under their own id at all, and those are legitimate — military RAPCON/RATCFs (CVS, HMN,
LUF, GUS, NQI …) and Hawaii/Guam/PR, none of which are on our STDDS subscription.

## An SPC colors its own two characters, not the whole data block

CRC gives **no** data-block color for a special purpose code: "the associated two-character
identifier will be displayed in the first line of the data block", plus an SSA entry and a tone.
Its one red data-block item is **CA** ("blinking red in the top line"), and its target-color
descriptions are white = owned, green = another controller's, cyan = highlighted, yellow = incoming
point out, red = CA. There is no emergency block color.

DGScope has one (`RadarWindow.cs:5436 if (Emergency) → DataBlockEmergencyColor`) and this port
copied it for 7700/7600/7500. The cost was not cosmetic: **white-vs-green is whose aircraft it is**,
and reddening the block threw that away exactly when it matters most — an emergency on your own
frequency rendered identically to one three sectors away. Dropped. The `EM`/`RF`/`HJ`/`MI`/`LL`
identifier is still red on its own line (matching CRC's red `RF EM` SSA line) and still blinks
until the track is slewed. FDB promotion on an emergency is untouched — that is behavior, not
color.

The pattern to remember: **appearance follows the CRC docs, algorithms follow the DGScope source.**
`docs/crc-stars-reference.md` already warned that matching DGScope where CRC is silent moves us
*away* from the standard; this is that warning coming true.

## DCB map buttons belong to the POSITION, and vNAS is the source

A facility publishes one `mapGroup` per group of TCPs — vNAS says so, every group carries a
`tcps` array. Two things were wrong:

- The binding was computed **once at bootstrap** from `?tcp=` off the URL. Open a facility cold and
  you got `mapGroups[0]`, whichever vNAS happened to list first. Measured over all 24 ARTCCs:
  **97 of 213 facilities publish more than one map group, and 92 of those have groups whose DCB
  slots 1-6 differ.** PCT publishes 15 groups, SCT 33, NCT 39. PCT group 0 is `[1,2,3,4,5,6]` and
  group 2 is `[37,38,39,40,4,3]` — no overlap worth speaking of. Signing on afterwards with `.SO`
  re-derived ownership but never revisited the maps.
- `loadProfileMaps()` replaced the vNAS catalogue **unconditionally** whenever a DGScope
  ScopeServer profile existed ("profile maps supersede vNAS maps on v2"). That inverts the
  precedence: vNAS adaptation is authoritative and covers all 213 facilities; a ScopeServer profile
  is a legacy/reference artifact for a handful. PCT has one and was discarding its own 237 vNAS
  maps and 15 position groups in favor of the profile's 6-slot binding.

`selectMapGroup()` is now keyed on `ownTcp()` and called from bootstrap **and** `setOwnTcp`, and
the profile path runs only when vNAS gave us nothing (`?dgmaps=1` forces it for comparison).
The picker's live position chips launch with `?tcp=`, since you can't type `.SO` before the scope
exists. Verified: PCT no-tcp → `[1,2,3,4,5,6]` (flagged `activeMapGroupIsDefault`), `?tcp=3M` →
`[22,23,24,25,3,26]`, `?tcp=1K` → `[37,38,39,40,4,3]`, all matching vNAS exactly.

**An area needs a group too (2026-12-22).** Opening `?area=` without `?tcp=` still bound group 0,
so PCT's Mount Vernon showed Chesapeake's maps. vNAS links an area to a map group only through its
positions (`position.areaId` + `tcpId`, then `mapGroup.tcps`), and a tower area's positions sit under the
tower's own facility (DCA), so `StarsBridge.AreaPositions` collects them across the ARTCC and
`stars/maps.js pickGroup` decides. Over all 213 facilities, 648 areas: 559 resolve this way (35
have positions in more than one group, starred wins); 89 have no usable position. `?tcp=` alone
now also picks that position's area, and saved maps/center are kept per area. The slot count was
wrong as well: a group has 38 (6 + 32), and stopping at 32 hid 441 bound buttons (345 in
slots 33-36 at 63 facilities, 96 in 37-38 at 40), such as PCT Mount Vernon's 702, 703 and
705-708.

**A dead alias sat behind this.** `mapButtonAssignments` was bound once at module load, but both
`selectMapGroup` and `loadProfileMaps` **reassign** `activeMapIds` rather than mutating it — so
the alias pointed at a dead array from the first rebind. `applyProfile()` wrote a vNAS JSON
profile's `tcp.dcbMapList` into it, which nothing reads, so **`?profile=NAME` never applied its
map buttons at all.** The variable is gone; `window.mapButtonAssignments` is a live getter.

## `window.starsState` and `starsState` were different objects — one missing `window.`

The six **WX buttons did nothing** and NEXRAD painted **every intensity level**. One cause.

There were two objects both named `starsState`: the MCA container assigned to `window.starsState`,
and the DCB container declared as a module-scope `const`. **A `const` in a classic script is not a
property of `window`**, so which one you got depended on how you spelled the read — unqualified
`starsState.foo` hit the const (it shadows the global), `window.starsState?.foo` hit the other.
Both spellings are used throughout `scope.js`, `dcb.js`, `nexrad.js` and `preview.js`.

`wxLevels` lived on the const, the WX buttons wrote to the const, and `nexrad.js draw()` read
`window.starsState?.wxLevels` — `undefined`, every frame. It then took its documented fallback,
`prefSet.Nexrad.enabled ? prefSet.Nexrad.levels : 0`, whose `levels` defaulted to **`0x3F`** (all
six). Hence every level drawn and a WX press that moved the highlight and nothing else.

Fixed with `Object.assign(window.starsState, {...})`, so the const and the global are one object
and the spellings cannot disagree again — not about `wxLevels`, and not about `TPASize`,
`MSAWActive`, `AutoOffset`, `rangeBearingLines`, `minSeps` or `tempLine`, each of which is likewise
read through `window.` in one place and written unqualified in another. `prefSet.Nexrad.levels`
now defaults to **0**: it is only a fallback for a case that can't happen, and "draw nothing" is
the right answer there.

## Cache-busting silently did nothing, so shipped scope.js fixes never arrived

`/stars` and `/starsv2` compute a version from the newest asset mtime and stamp it into the HTML.
The pattern was:

```
(src|href)="([\w.-]+\.(?:js|css))"
```

which needs the closing quote **immediately** after `.js`/`.css`. Every tag in `scope.html`
already carried a hand-maintained version — `scope.js?v=68`, `dcb.js?v=7` — so the pattern matched
nothing, the rewrite was a no-op, and the page kept emitting the literal `?v=68`. That URL had
been frozen since **2026-09-28**, so every change to scope.js after that date was invisible to any
browser that had loaded the page once. The character class also has no `/`, so `/shared/*.js|css`
was never stamped at all.

**This defeats browser-based verification, which is the part to remember.** A fresh headless
Chromium has an empty cache, so it fetches whatever the HTML names and shows the new behavior —
every check passes, and would pass no matter how broken the stamping is. Confirming a change in a
clean browser says nothing about whether a returning user will see it. **Check the emitted tag.**
`AssetVersion.Stamp` + `AssetVersionTests` (which asserts against the real `scope.html`) exist
because a unit test is the only thing that can see this.

The numbers written into the HTML are inert now — the server always overrides them — so forgetting
to bump one can no longer serve stale code.

**Every page is stamped now, and stamped assets are cached for a year (2026-12-21).** The ~30
pages that went out through `SendFileAsync` with hand-kept numbers use
`AssetVersion.ServePage(c, webRoot, "dir/page.html")`, which stamps each tag with **that file's
own mtime** (`StampFiles`). The static-file handler sends `public, max-age=31536000, immutable`
only when a request's `?v=` equals the served file's own mtime ticks (`IsStamped`), so a URL is
cached only while it can name one exact build; a hand number, or a folder-wide version some
other file set, stays `no-cache`. The page HTML itself is always `no-cache`. A new page should use
`ServePage`.

## PTL "always on" is a persisted preference, not a stuck flag
`savePrefsToLocalStorage` persists `PTLOwn` and `PTLAll`, so once either is toggled it restores on
every load, forever. The gate itself (`ShowPTL || (Owned && PTLOwn) || (FDB && PTLAll)`) is
correct and dates from June. The DCB AUX buttons render lit when active, which is how to tell.
Worth knowing before hunting a rendering bug: a clean browser profile shows the defaults (both
off) and will never reproduce it.

## ADS-B callsign enrichment: the regions, not the matching

Ported from the `ADSBBeaconReader` receiver in the DGScope branch (`yanjz124/scope`). Four tiers,
in `CallsignEnrichmentService`:

| tier | gate | serves |
|---|---|---|
| Mode S hex | exact | anything TAIS gives a Mode S code |
| discrete beacon code | 5 NM / 1,000 ft | correlated tracks |
| — | — | *(the DGScope receiver's squawk+position tier; not ported, the index already de-duplicates)* |
| position only | **1.5 NM / 500 ft, and rejected if a second candidate is inside the gate** | **uncorrelated targets** — TAIS publishes no Mode S for them |

**Non-discrete codes are never correlated on** (`BeaconCodes`): the 64 block-boundary codes
(anything ending in 00), the conspicuity/special-purpose set, and the DC SFRA/FRZ allocations, per
FAA JO 7110.66 and 7110.65 Ch.5 S.2. Matching on them was a *wrong-answer* bug — several `1200`
targets sit inside a 5 NM box in busy VFR airspace, so "nearest wins" handed a track somebody
else's callsign, and 7700/7600/7500 are non-discrete too.

The position tier **declines an ambiguous match on purpose**. With no identifier, two candidates in
the gate means no tiebreaker, and picking the closer one is a coin flip that produces a
confidently wrong callsign. Untagged is the honest answer and the one a controller can see.

For an uncorrelated target the ADS-B callsign goes to **`Scratchpad1`**, with the squawk staying on
line 1 (`PublishEnrichmentAsync`); for a Mode S target it goes to the callsign field.

### What was actually broken: coverage, and only measurement found it
"The beacon reader isn't working" could not be investigated — the matching logs at Debug, on a box
whose journal is capped, and silence from the service is indistinguishable from "nothing matched".
`GET /diag` now carries per-tier counters, and they named the cause immediately:

| | |
|---|---|
| `matchedByPosition` | 651 |
| **`positionNoCoverage`** | **1397** — no ADS-B target within ~90 NM of the track *at all* |
| `positionNoCandidate` | 1094 — targets nearby, none inside the gate |
| `positionAmbiguous` | 87 |

**Splitting no-coverage from no-match is what made it findable.** A single "no candidate" count
points at the gate, and loosening the gate would have changed nothing. The region list was five
hand-placed 250 NM circles, and **15 of the 28 busiest TRACONs fell outside every one** — Seattle
by 386 NM, Portland 279, Phoenix 196, Salt Lake 188, Denver 167, Boston 129, plus Houston, Miami,
Detroit, Cleveland, Minneapolis, Cincinnati, Nashville, Albuquerque and **Palm Beach**. Those
facilities could never be enriched by position however good the matching was.

Now 20 circles, generated to cover every facility we serve and pruned to the minimum that still
does (verified zero uncovered). **Regenerate it that way when the facility list grows** — nudging
circles by hand is how the gaps survived. And because the rate limiters are per-source while
`GetByLocationAsync` always tried adsb.fi first, all 20 would have queued behind one 1.1 s gate;
it rotates the lead source now and fetches three regions at a time, so 20 cost about what 7 did.

Matching now runs every 10 s (`EnrichmentRegionRefresh`/6, floor 5 s) while the 20 region fetches
stay on the 60 s refresh — matching is pure in-memory work against an index already held, and a
minute was long enough for an uncorrelated VFR target to come and go unmatched. The queued entry is
overwritten by each TAIS update, so the *position* used is current — it is latency, not staleness.

### Third half: ADS-B was never the only source we had

Reported as "only a few targets get an F1 callsign". True, and the reason was that the service
had exactly one source of truth — public ADS-B APIs — so a target they did not cover stayed
untagged forever. We already hold two sets of positively identified aircraft and were using
neither: every en-route **SFDPS** flight, and every TRACON track that **another facility** has
already correlated.

Measured first, across 142 facilities and 14,148 untagged targets:

| candidate source | names |
|---|---|
| discrete beacon + 5 NM/1,000 ft gate vs SFDPS | **31.0%** |
| same, vs another facility's tagged tracks | **24.6%** |
| Mode S vs another facility's tagged tracks | 10.9% |
| ambiguous, correctly declined | 3.1% |
| **union** | **38.6%** |

**SFDPS had no Mode S at all, and nothing said so.** FIXM documents
`aircraftDescription/@aircraftAddress`; that is what this parser read for its whole life, and on
the live NAS feed it is **never populated** — 0 of 8,863 positioned flights carried a `ModeSCode`,
while the supplementalData nameValue **`ADSB_02M_52B`** (the hex prefixed with a hyphen,
`-AD9003`) was the **single most common key in the entire feed at 399,198 occurrences**. The field
existed in the model, in the WS payload and in the LADD masking call; it was simply always null,
which reads exactly like "this aircraft has no Mode S code". Parsing it took SFDPS from 0% to
**88%** Mode S coverage, and that is the tier that matters most: an exact Mode S match needs no
distance gate and cannot be ambiguous, and **21.7%** of untagged targets carry a Mode S code with
a *non-discrete* squawk, so nothing else can reach them. `ModeSSourceTests` pins it.

**And it is not always this flight's code.** On 2026-12-18 one GUFI's record for N318TC
alternated between A36635 (its own: a US tail's code follows from the registration) and
AC8439, and N652SV between A895CC (also what the terminal radar reported) and ABA694. Taking
the latest value flipped the code every few messages, and the NAS index, which rightly reads a
different Mode S as a different airplane, split the flight off under a new id each time: a
TSD delete plus add every few seconds. `ModeSAddress.Report` now settles it. A US N-number
registration fixes the code outright (`FromNNumber`, the FAA's assignment); otherwise a new
code replaces the current one only after three consecutive messages carry it.
`GET /api/nas/splits` (operator-only) lists recent identity splits with their reason, which is
how this was found. `ModeSAddressTests` pins both rules.

**The candidates are shaped as `AdsbFiAircraft` and merged into the one existing index**, not
matched by a parallel path, so they inherit every tier, every gate, the non-discrete beacon rule
and the decline-on-ambiguity rule unchanged. The ambiguity rule in particular *only works if all
candidates share a bucket* — two sources each finding one "unique" match is precisely the coin
flip it exists to refuse.

**SFDPS arrives over HTTP** (`GET /api/enrich/aircraft` on SwimServer, operator-gated, which for
the real consumer is the unproxied-loopback case). It cannot be subscribed to here: a Solace queue
is competing-consumers, so a second subscriber would *split* the feed, not duplicate it. LADD
aircraft are omitted entirely rather than masked — a masked row still pairs a position with a
beacon code, and turning exactly that pair into an identity is what the list is for.

Two bugs that only measurement found, both of which looked like success:

- **The cross-facility source held one entry in the whole NAS.** It read
  `TrackPositionEvent.Callsign`, which is the obvious place for a correlated callsign and is almost
  always null — TAIS puts the callsign on the **flight plan** (a live capture: 14 of 1,237 track
  records carried one). Position and identity are now joined on `(facility, track number)`, and
  only an entry that is both identified *and* located is evidence. `/diag` reports held and named
  counts separately, because the gap between them is the only thing that shows this.
- **The SWIM refresh ran once every two minutes**, not every ten seconds. The matching cycle is
  self-limiting: a pass is "slow" if 60 s have elapsed since the last region refresh, and a slow
  pass spends ~20 rate-limited region fetches plus up to 50 hex lookups at ~1.1 s. Once one pass
  exceeds 60 s, *every* pass qualifies and it never recovers. That defeated the source's own rule
  of stripping positions older than 60 s so a 5 NM gate could trust them. It has its own loop now;
  `pending` fell from ~11,000 to ~2,600.

**Two rules worth keeping.** A tagged track from the *same* facility is never a candidate — that
is the facility's own picture, so a hit is a duplicate, not a correlation. And an `ADSB_ENRICH`
event is explicitly refused as evidence: it carries a callsign this service guessed, and letting
one guess justify the next would spread a wrong answer across facilities with no way back.

Result after 22 minutes live: 30,303 matches, **adsb 15,648 / sfdps 7,191 / tais 7,464** — the two
new sources are **48%** of all matches. `/diag` now splits by **source** as well as tier, because
a rising match count otherwise cannot distinguish "ADS-B coverage improved" from "we started
reading our own feed", and those have completely different follow-ups.

### The second half: it matched, published, and still showed nothing
Coverage was only half of "the beacon reader isn't working". With it fixed the service reported
**435,400 published** enrichments and F1 still revealed nothing, because the callsign was arriving
in fields the display does not read.

**STARS' F1 hold-to-reveal readout renders the TRACK's callsign** — `ShowCallsignWithNoSquawk` →
`t.Callsign` in `scope.js`, mirroring `Aircraft.cs:591-609`, because in DGScope `ADSBBeaconReader`
is a *receiver* that sets it on the Aircraft itself. An uncorrelated target has no flight plan, so
the callsign is a property of the **target**. Our enrichment instead fabricated a
`FlightPlanDataEvent`, and `DstarsTrackUpdate.Callsign` only ever carried `track.Callsign` — which
TAIS leaves null for exactly these targets. Measured on a live PCT capture: **1,237 track records,
14 with a callsign, and all 14 were military-injection pseudo tracks.** Not one enrichment.

The two fields it *did* fill were both wrong, and each had its own visible consequence:

| was | became | why it was wrong |
|---|---|---|
| `Callsign = track.Squawk` | `null` | It made the beacon code the client's dedup key. `dedupByCallsign` grants its "many aircraft share 1200" co-location escape only to keys **it** built (prefix `SQ:`), so a literal `"1200"` arriving as a callsign read as a unique aircraft id and **every VFR 1200 target in the facility collapsed onto one**. Null lets the client derive `SQ:1200` and refuse to merge. Line 1 falls through to the track's own squawk, so nothing is lost. |
| `AssignedSquawk = callsign` | `null` | A callsign in a beacon-code field. FDB line 3's assigned-vs-received mismatch test rendered **`1200 N98RR`**. An uncorrelated target has no assigned code. |

`Scratchpad1` keeps the callsign — that is what you see on an FDB, and it is the one place it was
always legitimately visible.

**It travels as an explicit `AdsbCallsign` field** on the event, and `DgScopeAdapter` moves it to
`_adsbTrackCallsigns` (keyed by **track** guid, not FP guid) for `ConvertTrack` to apply.
**Deliberately not published as a `TrackPositionEvent`**: a synthetic position event would restamp
`LastPositionTime` with a fix that is already seconds old, which is precisely the
"position-frozen, callsign-shedding ghost" the purge rule in `TrackStateManager.GetTrackGuid`
exists to prevent. Riding the next real radar update costs one scan and invents nothing.

`AdsbBeaconReaderTests` pins all three fields, and `ConvertTrack`/`ConvertFlightPlan` are `internal`
so it can assert on the emitted JSON. **That is the only check that can see this class of bug** —
the same lesson as the cache-busting no-op above. Nothing threw, nothing logged, every counter read
healthy, and the scope was correct to show nothing: it was told nothing. The diagnostic that
settled it in one step was dumping `/dstars/{fac}/updates` and counting **track** records carrying a
callsign — not flight-plan records, which looked fine.

### Fourth half: every candidate was compared where it USED to be (2026-12-18)

Reported as "not working too well". `/diag` over five minutes: position tier **17% hit rate**
(1,756 matched, 7,464 no candidate, 848 ambiguous), `pending` **4,781 -> 9,373**. Three causes:

- **No time alignment.** The ADS-B sweep is fetched once and held for the whole refresh
  interval, SFDPS lags its radar fix, a neighbouring facility's track is kept two minutes; all of
  them were compared raw against a 1.5 NM gate. At 150 kt, 36 s is 1.5 NM. That both missed real
  matches and named a non-ADS-B target after whichever aircraft had been on that spot a minute
  earlier, which the ambiguity rule cannot catch (the real aircraft is no longer in the gate).
  `EnrichmentGate` now dead-reckons each candidate (`PositionTime`, ground speed, track,
  vertical rate) to the TRACON track's fix time and refuses one it cannot place (unknown age,
  over 75 s, or no velocity and over 10 s): `positionCandidatesUnplaceable`. ADS-B times are the
  response's `now` minus `seen_pos`; `/api/enrich/aircraft` gained `fixAge`, `vx`, `vy`, `gs`,
  because its `age` was record age (`LastSeen` moves on plan amendments with no position). The
  altitude-supplement event also stopped moving the target to the candidate's stale lat/lon.
- **Two of three ADS-B APIs were dead, silently.** airplanes.live answers 403 "Missing or invalid
  API key"; adsb.lol allows **500 requests per day** (`x-ratelimit-limit: 500;w=86400`), spent in
  minutes. Both logged at Debug. A 401/403 now takes the source out of rotation for an hour, a 429
  until `Retry-After` / `x-ratelimit-reset`, with a Warn, and `/diag` -> `adsbSources` shows each
  one's state. In practice adsb.fi carries everything.
- **The region refresh blocked matching.** It was awaited in the matching loop and took 44-164 s
  through one source; it has its own loop now, and per-hex lookups are capped at 15 a pass.
  The SwimServer fetch timeout went 5 -> 15 s: at load 13 the SFDPS candidates aged to 67 s.

`EnrichmentGateTests` pins the projection, the refusal rules and the backoff parsing.

## Nothing in the STARS scope could be cleared, and slew commands did nothing

Reported as "it works but I can't clear anything or get out of it". Four separate bugs, all in
`preview.js`, `dcb.js` and the canvas click handler:

- **The slewed track was remembered forever.** `PA.clickedPlane` was set on every click and never
  reset, and `executeCommand` fell back to it on the **Enter** path. DGScope's enter path runs with
  `clickedplane = false`, and every "clear all" form depends on that: `*T` Enter (clear all
  range/bearing lines), End (MIN) with no track (clear all min-sep), and so on. After the first
  click of a session those forms instead acted on whatever was clicked last. Enter now passes no
  track; a slew passes exactly the one track it hit.
- **A slew appended the callsign to the typed text.** `2A` + slew became `2A AAL123`, so every
  length-routed slew command (handoff, scratchpad, aircraft type, SPC) silently matched nothing.
  DGScope hands the track over as an argument, never as text.
- **`*T` could start a line but never finish or cancel one.** The second slew did nothing unless a
  waypoint had been typed, so the line followed the cursor until reload; clearing reset the list but
  left `tempLine` pointing at a deleted line, which blocked every later `*T`. Now `*T` + slew opens
  (the `*T` stays in the preview), a second slew of a track **or an empty location** finishes, and
  Esc abandons it. Empty-location slews are routed to the preview area at all now
  (`window.previewMapClick`), which also makes `F P` / `F S` placement by click work.
- **Esc did nothing in the DCB** unless a brightness/range button was selected. CRC: "click the
  DONE button or press Esc to return to the main DCB." `DCB.escape()` backs out one level: an
  adjustment in progress, then an armed PLACE CNTR/RR, then an open submenu. And the armed place
  action was a *second* variable in scope.js, set on every PLACE click including the one that
  cancels — so a button showing "off" still moved the scope on the next click. The canvas reads
  `dcb.placeMode` directly now.

End is the **MIN** key per CRC Table 17: it inserts `MIN`; MIN + two slews draws the pair, MIN +
Enter clears them. It used to act on `PA.clickedPlane` at keypress time.

None of this is visible to a browser smoke test — the page loads, nothing throws, and each failure
is a command that quietly does nothing. It was verified by running the real `preview.js` in Node
with a stubbed DOM: the previous file fails the slew-handoff and every `*T` / Esc case.

## Targets vanishing and coming back

Three causes, each confirmed in code:

- **Connect snapshots carried dead targets.** `GetSnapshot` replayed every cached track, and
  `PurgeStale` only drops one 45 s after its last position (on a 10 s timer), so a snapshot held
  targets up to ~55 s dead. The client stamps each update with its arrival time, so every page load
  or reconnect re-drew already-vanished targets for 30 s, then dropped them again.
  `DgScopeAdapter` now stamps each track broadcast and leaves anything older than 25 s out.
- **STARS replay wiped the picture every 2 minutes.** The recorder writes a full TAIS snapshot every
  2 min and the replay re-sends it mid-playback; `onSnapshot` called `clearReplayTracks()`, losing
  every history trail, leader override and owned state each time. It reconciles now, as ERAM's
  `applyReplaySnapshot` always has.
- **`dedupByCallsign` flipped its primary every scan.** Its "keep the incumbent unless 3 s newer"
  rule had no memory: `byKey` is rebuilt each frame, so the incumbent was just whichever track was
  enumerated first, and two track numbers for one callsign reporting a few seconds apart traded
  places every scan. `_dedupPrimary` keeps last frame's choice while it is still reporting.

**Out-of-order positions (guarded, effect unmeasured).** `TaisMessageParser` stamped only
`Timestamp = receivedAt`, so with `SCDS_FLOWS > 1` a message delayed on one flow could overwrite
a newer position and the target jumped backward. The parser now also reads TAIS `<mrtTime>` into
`TrackPositionEvent.FixTime`, and `DgScopeAdapter` drops a position whose fix time is strictly
older than the last one it broadcast for that track (equal passes; no time on either side never
drops). **Nothing in this repo had read `mrtTime` before and there is no captured TAIS XML here,
so whether the live feed carries it was not verified.** `GET /diag` → `Ordering` says:
`fixTimePresent` 0 with `fixTimeAbsent` climbing means the field is absent and the guard is inert;
`outOfOrderDropped` is how often it fired. `TrackOrderingTests` pins the rule and the parse.

## STARS had no dot commands

`.find`, `.center` and `.rings` (CRC Table 39) had no handler: `.FIND KDCA` fell through to the
slew catch-all and silently did nothing, while the same command worked on the ERAM scope. They
resolve through the same NASR lookup `*T` uses (`resolveStarsWaypoint`, `/api/nasr/find`), answer
`ILL FIX` on a miss, and `.find` draws a blinking box plus the name for 30 s or until Esc (the ERAM
shape; CRC says only "highlights", so the exact STARS look is undocumented). `.autotrack` is listed
by CRC and not ported.

## The empty SITE submenu is intentional — don't wire it up
`starsState.asrSites` reads `fac.starsConfiguration.areas.flatMap(a => a.asrSites)` and always
comes back **empty**, because STARS areas carry no `asrSites` key at all. The ASR list lives at
`facility/eramConfiguration/asrSites` on the **ARTCC root** (ZMA: VRB, FLL, MYN, QYY, RSW, ZQA,
each with lat/lon, range and ceiling), which is ERAM adaptation, not a TRACON's sensor list.

So the menu only ever offers MULTI (disabled, as in DGScope) and FUSED — and **that is the
intended state**: this scope always runs fused/multi-sensor, which is also what a real STARS sits
in for normal operations. FUSED is active by default (`state.radar == null` selects it), so the
menu already reflects reality.

Populating it from the ARTCC's ERAM ASR list would be the wrong data in the right-looking place:
it would offer single-site selections for radars that may be nowhere near the TRACON, backing a
mode nothing here implements. Leave it. Noted because the empty menu reads like an unfinished
feature and invites exactly that fix.

## The SFDPS watchdog was killing local instances every four minutes

`SWIM_FEED_HOST` is documented as leaving "pages, APIs, the flight cache and replay" working for
local UI work. They did not: `FeedGuard` blocks the SFDPS thread, so `lastMessageTicks` never
advances, so the 240 s health escalation fired and stopped the process — on a loop. The watchdog
now returns early when SFDPS was never started (no `SFDPS_USER`, or `FeedGuard.LiveFeed` false).
A no-op in production, where both are true, and it is what makes verifying a change locally
possible at all.

## ARTCC documents live on disk, not in memory (2026-12-22)

The STARS picker took 31-45 s to list a center's facilities the first time, then 0.15-0.8 s (live
site, six centers; ERAM and ASDE-X pickers about 1 s). vNAS was not the cause: it served the same
documents in under 0.5 s to a PC, and the server had been up two hours, long past its own preload.
What fits is swap: 24 parsed documents (15 MB as JSON) sat idle, and walking one faulted it back
from the SD card page by page. That was inferred from the timings, not measured on the Pi.

- `StarsBridge.GetArtccAsync` saves each document to `<crc-export>/_artccs/{id}.json` and parses it
  on demand. The disk copy counts only if fetched since the last refresh. If it cannot be saved, it
  is held in memory as before.
- A small index per center (facility ids, names, areas, internal airports) stays in memory and
  answers the picker and the scope route's facility check. A refresh keeps the old one until its
  replacement has loaded, so nobody waits on a download. Every center is loaded right after a refresh.
- The picker shows its rows without waiting for the video map count, and binds their clicks before
  it asks for profiles. Both of those took 3-5 s cold, and the rows used to be drawn but dead.
- **Don't cache a parsed ARTCC document again.** If something needs a field from it often, add the
  field to the index.
