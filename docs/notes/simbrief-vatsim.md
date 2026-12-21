# Handing a flight to SimBrief / VATSIM

Both `/dispatch` and the flight table's detail panel do this, through **one shared module,
`wwwroot/shared/simbrief.js`**. Anything that decides *what SimBrief receives* lives there: the
tail / fleet / variant / type lookups and their caches, the variant storage key, the airframe
label, the equipment-string assembly, the post-override tail-selection rule, and the URL builder.
Each page keeps only what is genuinely its own — row rendering, and its own route cleaning
(`cleanRoute` vs `nasToIcaoRoute`) — and normalizes its record into one flight shape.

**It was two copies, and they drifted.** The same bug had to be fixed twice on one day (a TYPE
override reloaded the VARIANT list but not the AIRFRAME list, so SimBrief could be handed a tail
whose real type contradicted the chosen type). Reading the two builders side by side then found
**four more disagreements, every one silent** — SimBrief ignores a parameter it does not recognize
and simply opens with the field blank, so none of these ever produced an error:

| | was | per [the docs](https://developers.navigraph.com/docs/simbrief/using-the-api) |
|---|---|---|
| `hexcode` | flight table sent it **top-level** → Mode-S never arrived | an **`acdata`** field |
| `extrarmk` | flight table sent `RMK/` **top-level** → remarks never arrived | an **`acdata`** field (top-level is `manualrmk`) |
| `cat`/`equip`/`transponder` | set independently, so a flight with no surveillance code silently lost its equipment string | **all three or all three are discarded** |
| `fl` | flight table sent `assignedAltitude/100`, i.e. `360` for FL360 — which reads as 360 ft | documented examples are `34000` and `FL340`; there is no bare-hundreds form. **Feet.** |

And `/dispatch` sent none of the equipment data at all, although `/api/dispatch/search` has
returned `wake`/`equip`/`nav`/`surv`/`pbn`/`datalink`/`remarks` all along — so the route finder
now prefills as completely as the flight table does.

**The lesson worth keeping:** a prefill API that ignores unknown parameters gives no feedback, so
duplicated builders drift silently and stay wrong indefinitely. Check a generated URL against the
parameter list rather than against the other page.

Verified live on both pages after the extraction — overriding TYPE reloads the operator's fleet
for the new type and moves the tail to one that is actually that type: dispatch SWA B738 192
tails → B38M 355 tails, flight table AAL1080 B738 307 tails/N902AN → B38M 105 tails/N356TX.

**SimBrief** — `dispatch.simbrief.com/options/custom?…`. Three selectors drive it:
- **AIRFRAME**: which real tail to pre-fill with — the flight's own (resolved to its aircraft-DB
  record so SELCAL and Mode-S come along), any tail from the operator's fleet of that type, or
  *generic* (no tail data). A tail not in the DB still sends its registration.
- **TYPE**: the ICAO type SimBrief should use, defaulting to what was filed. Free text, with a
  datalist of the 224 types SimBrief actually has an airframe for (`GET /api/simbrief/types` →
  `[{type, name}]`). Changing it reloads the VARIANT list for that type. The family table below can
  only ever cover the cases someone thought of, so this is the general escape hatch: a filed type
  with no SimBrief airframe at all, or flying a different variant than was filed (B738 filed, B38M
  add-on).
- **VARIANT**: SimBrief's own "Variant or Airframe", passed as `type`. **Pick it here, not in
  SimBrief** — changing it inside SimBrief wipes the registration/SELCAL/Mode-S that were
  pre-filled. The choice is remembered per aircraft type under `dispatch.sbVariant.<TYPE>`, shared
  by both pages.

Precedence for SimBrief's `type`: chosen VARIANT → chosen TYPE → the chosen tail's type → filed.

On the flight table the **SIMBRIEF** button opens this panel (with a **DISPATCH** button that
actually leaves); nothing is fetched for a flight until it's opened.

**VATSIM** — `my.vatsim.net/pilots/flightplan?raw=<ICAO FPL>`. Both pages build a real ICAO 2012
plan and hand it over; dispatch used to produce a human-readable block to retype, which was useless.
One quirk worth keeping: VATSIM's importer mishandles the ICAO `A###` below-transition level,
leaving the altitude blank and dumping field 15 into the route — so the level is rewritten `A###` →
`F###` **for the link only**, never for the displayed/copied plan.

**Type families.** Some ICAO types share one airframe in SimBrief, and `SimbriefRoutes.Families`
merges them. The E-Jet forced it: SimBrief has airframes under `E170` **and** `E175` but **none at
all** under `E75L`/`E75S`/`E75X`, so an E175 — most of the regional fleet — offered no variants and
couldn't reach the add-on it would actually fly. The family is
`{E175, E75L, E75S, E75X, E170}`, **headed by E175**: `E75L`/`E75S`/`E75X` *are* E175s, so pointing
them at `E170` (a shorter, different airplane) was wrong, even though the same add-ons model both
and the E170 entries are still worth offering. A merged list keeps the **filed type's own default**
(so "SimBrief default" never silently refiles the aircraft as a different ICAO), drops other
members' defaults, and tags borrowed entries with where they came from (`… · E170`), leaving the
type's own entries untagged and first. Each variant carries the family head as `fam`, which both
pickers use as the localStorage key so one choice covers the whole family.

**FlightAware** — both pages, plus the hero on `/track`, link
`flightaware.com/live/flight/{ident}`. The ident is the callsign (a GA flight's callsign *is* its
tail), and the page lands on the current leg or the most recent one.

Note on engine data: SWIM can't help pick a variant. TFMS publishes only a class (JET/TURBO/PISTON),
and the variant lists are mostly "which add-on do you own" (30 A321 variants, all CFM56-5B3) rather
than engine choices, so even the FAA registry's per-tail engine model would only disambiguate a
handful of types (A20N LEAP vs PW, A320 CFM vs IAE).
