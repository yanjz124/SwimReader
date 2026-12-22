# The NAS map (`/nas`)

The overview browser over the fused index above: `wwwroot/nas/` + `NasStream`/`NasView`
(`GET /nas`, `WS /nas/ws`, `GET /api/nas/flow`). Ungated, like `/ws` and `/api/asdex` — it is air
traffic. Only `/api/nas/stats` stays operator-gated, because what *it* reports is CPU, allocation
and key-map size, which is deployment state.

## The stream is viewport-bounded, and identity rides the add
The whole fused picture is **690 kB raw, ~96 kB deflated** at ~17,500 targets — ~48 kB/s per
client at a 2 s cadence, of which almost nothing changed. Each client declares a viewport and
gets only what is inside it, and of that only what moved.

- **Identity (callsign, type, origin, dest, owner) travels on the ADD, 12 fields; movement is a
  7-field UPD.** Identity is what hover, labels and highlighting need and also what almost never
  changes. A target whose identity *does* change — an untagged return a facility correlates, which
  happens constantly — is re-sent as an add and the client upserts it.
- **The volatile hash is over the ROUNDED position.** Hashing the raw double marks every target
  changed every tick from movement below the five decimal places actually transmitted: a delta
  stream that sends everything, every time, while every counter says it works.
- **Truncation above the cap is deterministic** — class priority, then entity id. An arbitrary
  subset makes a third of the screen blink at the tick rate, which reads as a broken renderer
  rather than a limit. The client is told `shown`/`matched`/`total`.
- **Longitude ranges wrap.** Leaflet reports a Pacific viewport as west > east (170 → −170), and
  `lon >= w && lon <= e` then matches *nothing* — over the one stretch where a NAS view
  legitimately spans the date line, which is where Anchorage and Honolulu traffic is. An empty
  Pacific looks exactly like a quiet one.

`NasView` holds all of this, separate from the socket, because every rule in it fails silently.
Eight mutations, all caught.

**One tick at a time.** `System.Threading.Timer` callbacks overlap when one outlasts the 2 s period,
which every Pi stall causes. Two broadcasts then write one client's `NasView` from two threads, and
the most likely reading of the 240 `[NAS-WS] ... Index was outside the bounds of the array` lines
seen in 12 minutes on 2026-12-22 is a dictionary corrupted that way, failing on every later tick.
The timer now skips a tick while one is running, and a client whose diff throws is reset to a fresh
snapshot.

## The canvas rides the map pane
`NasCanvas` does what `L.Renderer` does for Leaflet's own vector layers: targets are drawn in
**layer** coordinates, so the pane's CSS transform carries them during a drag at zero cost, and a
zoom animation scales the drawn pixels with the tiles. It re-anchors and redraws only when the
view settles, or when a fling passes the 0.4-screen padding.

The first version cancelled that transform and redrew on a 110 ms throttle, which pinned stale
pixels to the **screen** while the tiles moved underneath — the targets visibly swam.

Measured over a synthesized drag: **25 distinct pane offsets, 1 canvas origin**, then exactly one
re-anchor on `moveend`. (`_getNewPixelOrigin` is Leaflet-internal and used deliberately — it is
the call `L.Renderer` makes, and reimplementing the projection maths to avoid it would be worse.)

## Symbols say what, color says where
One shape per class, so the kind of target stays legible when color is carrying altitude. Two
borrow conventions already in this repo rather than inventing any: ERAM draws an uncorrelated
primary as **`+`**, the ASDE-X scope draws a vehicle as a **square**. En route is a filled delta,
terminal the same shape hollow, surface a fuselage along the track.

**The classes with no identity are deliberately not airplanes.** A triangle asserts a nose and
therefore an aircraft, which is a claim the data does not make for a primary return — about half
of which are not aircraft at all.

Color is a **mode**: by class, by altitude, or by **energy** — specific energy height
`h + v²/2g`, a real quantity rather than a blend of two numbers, and the one that makes a fast low
aircraft and a slow high one comparable (the kinetic term is ~9,000 ft at 450 kt). The legend key
is therefore the *symbol*, not a color chip: in by-value mode a chip would be actively lying, so
the chips go neutral and a gradient scale appears.

## An untagged target's identity is who is reporting it
The add row carries **facility, airport and squawk** after the flight-plan fields (appended, since
clients decode by index). For a tagged flight they are extra; for an uncorrelated return they are
all there is, and without them it is an anonymous dot.

It matters most where the user noticed it: **a primary return near a TRACON boundary is published
by both facilities**, and with no Mode S and no callsign nothing in the index merges them — they
arrive as two entities on top of each other. Measured live: **468 co-located groups reported by
different facilities**, several three-way (`CLE/IND/SDF` on one target, all squawking 0513). The
facility is the only thing that explains the pair. A target with no callsign is now labelled with
it, with the squawk underneath instead of a flight level.

Facilities **accumulate** into a `+`-joined list rather than first-one-wins, held in **ordinal
order**. The ordering is not cosmetic: entities are rebuilt every pass from sources iterated out
of a `ConcurrentDictionary`, so an unsorted list comes out `PCT+N90` one pass and `N90+PCT` the
next — which moves the identity hash and makes the stream re-send every multi-facility target in
full, on every tick, forever, while every counter says the delta stream is working. Membership is
checked token-by-token and not with `Contains`: **`N9` is a substring of `N90`**, and a substring
test silently drops a real second facility.

Live examples of the merged case, which arrives via Mode S (TAIS publishes a Mode S code on many
tracks that have no callsign): `ST3` on `CLE+PIT+YNG`, and untagged returns on `CLE+CMH+D21+TOL`
and `CMH+CVG+HTS+LEX`.

## Airspace: three sources that are not the same data
| layer | source | altitude |
|---|---|---|
| ARTCC boundaries | vNAS `ArtccBoundaries.geojson`, 24 one-ring polygons | **none** — an ARTCC boundary has no high/low variant |
| ERAM sector volumes | vNAS FAVs | **reshapes with the altitude filter** — the slabs carry a numeric floor and ceiling |
| Legacy KML | `AllSectors` / `AllHigh` / `AllLow` | free text only |

Sector volumes load for the centers **in view** (capped at 8); nationally they are 2,641 volumes
and 75,185 points. Exclusions and the 99k sentinel volumes are left out — an exclusion is a 3-D
subtraction, not a boundary anyone works to. The KML list comes from `GET /api/kml`, so a
deployment without the files does not advertise three dead options.

**The KML parser is `shared/kml-sectors.js` and the ERAM scope delegates to it.** Its
categorization is not mechanical: most placemarks carry a `FolderPath`, the **western ARTCCs carry
none** and have to be recovered by walking up to an ancestor `<Folder>` named like `ZLA_HIGH_NEW`.
Without that fallback those centers silently vanish, which looks like missing data rather than a
parse gap.

All boundary layers are `interactive: false` in a pane below the targets, so none can take a hover
or a click from an aircraft.

## Flow restrictions (`GET /api/nas/flow`)
What is holding traffic, drawn where it is held. **Two sources answering different questions,
deliberately not added together:**

- **TBFM** — arrival metering, airborne holding into a field. The figure is the governing hold,
  which is the chain **maximum and never a sum**: TBFM distributes a hold upstream, so a center
  that has absorbed it reads ~0 one point downstream.
- **TFDM** — the field itself: runway configuration, AAR/ADR, closures, gridlock, terminal
  restrictions. Surface and departure.

An airport routinely has one without the other. The ring is sized by the metering hold; the chip
turns amber when TFDM has something in force. An airport merely reporting a runway config is not
restricted and is not drawn.

Three traps, all of which shipped and were caught live:

- **The two feeds key airports differently** — TFDM publishes ICAO (`KLAS`), TBFM the FAA LID
  (`LAS`). Joining raw matched almost nothing: LAS came back as two rows, one with metering and no
  field data and one with field data and no metering, which reads as two different airports. Both
  sides normalize with `NasRoutes.Lid`, and **only a leading K is stripped** — taking the first
  character off any four-character identifier turns PANC into ANC and PHNL into HNL.
- **TFDM's gridlock enum is usually negative.** `NO_PREDICTED_GRIDLOCK` was being captioned onto
  the map as though the absence of a problem were a problem.
- **3,600/hour is TBFM's "no restriction" default, not a rate** — 53 of 57 published AARs sat at
  exactly that. Read `aarRestricted`.

TMIs are collapsed the way the TFDM airport page already collapses them: one restriction is
published under several `tfdmTmiId`s and a reissue usually arrives under a new id without the old
being deleted, so a raw count overstates what is in force.

An airport NASR cannot place is returned **without** coordinates rather than dropped, and the
panel reports how many were unplaced — a count of restrictions should not silently lose one to an
unknown identifier.

## Flow areas: FEA and FCA (`GET /api/tfms/fca`)

TFMS publishes the **outline** of every flow area and `TfmsBridge` was throwing it away, keeping
only the TMI flight lists keyed by `fcaId` — which is why the dashboards could say 1,300 flights
are in `1_ORD_ALL` and not where that is. `fi:FXA` carries
`feaFca/{polygon,line}/points` with `floor`/`ceiling`, plus the reason, the schedule and the
type; `fi:RSTR` carries the published restrictions (`/api/tfms/restrictions`).

**The type is the first thing to get right.** An **FEA** is a Flow Evaluation Area — a traffic
manager watching a volume, nothing restricted. An **FCA** is a real constraint. They arrive in
the same message in the same shape and the FEAs vastly outnumber them (live: **14 FCA / 108
FEA**), so they are separate switches on the map. One combined toggle paints the country with
boxes that mean nothing is wrong. `feaFcaType` is the only thing that separates them and is never
inferred from the name.

**A line is not a degenerate polygon.** An FCA can be a flow *line* aircraft cross rather than an
area they are inside; closing it into a two-point ring draws something that looks like a line
while every "is this inside" test downstream answers a question the line never asked.

Three more rules, each of which renders as something plausible when wrong:
- **Floor and ceiling are hundreds of feet**, as everywhere in TFM — 120 is FL120. Converted once
  at the parse edge, because a half-converted altitude is a perfectly plausible number.
- **`active` is not `exists`.** An area is routinely defined days ahead (the LANNA FEA live was
  defined for a week), so a map that conflates them shows tomorrow's constraints as today's.
- **An update carrying only a schedule change must not erase geometry already held.** An area
  with no outline silently stops being drawn, with nothing to say it used to be there.

On the map the shapes are `interactive: false` like every other overlay, so an area can never
take a hover or a click from an aircraft; the only pointable thing is a small label chip at the
centroid. The **altitude filter applies**, because an area carries a real floor and ceiling. A
missing floor or ceiling is treated as unbounded that way rather than excluded — missing is not
zero.

**Chips get one cell of screen each, FCAs claiming theirs first.** Centroids cluster hard — the
space-launch hazard areas alone put a dozen names on one patch of Texas — and a stack of
unreadable chips is worse than none. The *outline* is always drawn; only the name is dropped, and
the note says how many. Live at CONUS zoom: 75 outlines, 30 chips, 45 names hidden. It re-runs on
`moveend` as well as `zoomend`, because the collisions are in screen space and a pan changes them
with no data having moved.

## Labels: placement was chosen, and that was the bug

Which fields a label carries is a setting — ID / ALT / TYPE / SPD / RTE / SQ, with off / auto /
always — because the useful answer depends on the question: a continental overview wants a
callsign and nothing else, one airport's arrivals want type and speed too.

**Placement is fixed: one position, right of the symbol, always drawn.** That is a deliberate
reversal. It replaced a chooser — sixteen candidate anchors (eight directions x two rings),
a hash-grid occupancy test with every target symbol as an obstacle, sticky placement, a leader
line on the outer ring, and a label that fitted nowhere being **dropped** rather than drawn over
its neighbor. Each rule is defensible and the measurements were real (Atlanta, zoom 9, ~320
targets: one ring drew 105 and dropped 209; two rings plus 6 px cells drew 232 and dropped 107).

**It still made the moving map worse, which is the only thing that matters here.** Reported from
outside as *callsigns popping in and out*: a target drifts past another, loses its slot, its label
disappears; the neighbor moves on and it comes back. At the 110 ms repaint that is a flicker, and
a flicker reads as a broken feed rather than as a declutter policy.

The trade is not close. Two overlapping labels are hard to read for exactly as long as the two
aircraft are close to each other. A label that blinks is unreadable the whole time **and** pulls
the eye to the wrong place. **Stable and overlapping beats clean and unstable.**

Worth keeping as a shape: the original note in this file said the sticky-ordering rule was "what
makes the other two worth having — without it the first two produce a legible still image and an
unreadable moving one — exactly the class of thing a screenshot cannot catch." That was correct
about the failure mode and wrong that stickiness fixed it. Stickiness only delays a move; the
*drop* is what blinks, and nothing short of not dropping removes it. **A declutter rule that can
hide a label has to be judged on video, not on a capture**, and the only check that found this
was a person watching the map.

What survives: the deterministic order (identified traffic, then id), which now decides who draws
**on top** where two labels collide rather than who gets the space; and a per-frame count cap,
raised 700 → 2000, since with no collision test a label costs one `fillText` per line.

**Altitude in a label is the zero-padded-hundreds data-block form**, deliberately *not* the
FL-above-18,000 rule `/track` and the bot follow. That rule is about prose, where "at FL10" on
short final is the wrong unit for a reader; a data block is read as hundreds by definition, and
mixing two notations in one column is worse than either.

**Primary returns** were `#5a6472`, a shade off the basemap itself — and a target you cannot see
is not de-emphasized, it is missing. This class is ~20% of the picture. Now `#9fb0c4`, still the
coolest and least saturated of the six so it stays at the bottom of the hierarchy, and drawn over
a **dark halo** rather than merely brightened: raising the color cannot help where the
*background* is the problem, which is any city, coastline or NEXRAD cell the cross falls on.

## What cost what
Steady state at midday: index **150 ms CPU/pass = 7.5% of one core**, ~19 GB/h allocation against
the process's own ~273 GB/h. The stream adds a per-client diff bounded by that client's cap.

## The TSD features came off `/nas`

Before the TSD had its own page (`/tfm/tsd`, below), it was this map in a fixed mode, and `/nas`
picked up its features along the way: color by delay with a DLY label field, the selected flight's
route line, pinned data blocks, long lead lines, a trail interval, MAP ITEMS (airports, VORs,
plotted fixes, range rings), SAVED VIEWS and an MRMS weather source. The TSD page does all of
them, so they were removed here and `/nas` is back to the fused-traffic map. A saved setting
naming a removed control or option is ignored on load (`color: "delay"` falls back to by class).

What stayed: `GET /api/nas/delays` (no page reads it since the TSD dropped Color by TMI Delay
on 2026-12-20) and the one-direction search in `NasView.Matches` (`>KATL` arrivals, `KATL>` departures, also with
`-`), which still works in the `/nas` search box though the placeholder no longer advertises it.

## The controls are remembered, and the basemap is a choice

`localStorage`, **not a cookie**, which is what was asked for and the wrong store for it: a cookie
rides along on every request this origin makes — every tile, every API call, the WebSocket
upgrade — to carry settings the server has no use for, and it is capped around 4 KB. None of
this leaves the browser, which is why the ASDE-X auto offset and the STARS prefs already live
there.

Saved by **element id**, so adding a control needs no migration: an unknown key is ignored on read
and a control that no longer exists is skipped. A `<select>` is checked against its own options
before being restored, or a removed option leaves the control holding a value nothing can satisfy
— a KML file that 404s, a cap that reads as `NaN`. Bump `PREF_KEY` only when an existing
value's *meaning* changes, which is the case a stale entry restores silently and wrongly.

Every access is wrapped: in a private window, or with site data blocked, the accessor itself
**throws** rather than returning empty, and a map that will not render without its settings is
worse than one that opens on the defaults.

Two scope decisions:
- **The search box is not saved.** A query is a question about one flight right now, not a
  preference, and a filter restored from last week that hides most of the country reads as the
  map being broken.
- **The view is saved, but a URL wins.** `/nas?lat=..&lon=..&z=..` is someone being *sent*
  somewhere; restoring the last view over it would break every shared link.

The overlay loaders (`updateArtccLayer` and friends) now run at startup, because a layer can be
restored already on — **after** the canvas layer is built, since the draw path touches `layer`.
Same ordering trap this file already documents for the TDZ bug. `updateBase()` has the same
constraint for a different reason: `$` is a `const` declared further down the file, so a
module-scope call sits in its temporal dead zone and takes the whole module with it.

**Basemaps**: dark (the default), dark with labels, light, Voyager, Esri satellite with Esri's own
reference layer over it, and **none** — a black field is what a radar scope actually looks like
and costs no tiles at all. CARTO still goes through `/basemap/` so the API key stays in the
server's `.env`; Esri needs no key and is fetched directly, as NEXRAD already is. Attribution
sits in a note under the control because this map runs with Leaflet's attribution control off.

**Every alternative is brighter than the default, and brightness is what competes with the
targets** — so each basemap carries the dim it wants and selecting it applies that, rather than
leaving a washed-out scope and a control to go and find. Dimming works because the container is
near-black (`#05070a`): less opacity is literally less basemap. A dim set by hand afterwards
survives, and is reset only by picking another basemap (`lastBase`; the bootstrap seeds it from
the control, or restoring a saved dim would be undone by the first call).

## Mobile: three queries, because they are three different questions

`/nas` reflowed at narrow widths long before it was usable on a phone, which is the trap worth
recording: **a layout that passes a screenshot test can still be impossible to operate.**

The queries are deliberately separate, and rolling them into one `max-width` is how the first
version went wrong:

| query | decides |
|---|---|
| `max-width: 760px` | where the panels go |
| `pointer: coarse` | how big everything has to be |
| `max-height: 520px and landscape` | the sheet becomes a side panel; 58% of 390px is not a card |

A tablet with a trackpad wants the first and not the second; a touchscreen laptop wants the second
and not the first.

**The one that actually mattered was not layout at all.** `pick()`'s grab radius was
`8 + 3 * size` — about **11 px** against a fingertip that covers ~9 mm, or **~34 CSS px**. Selecting
a target on a phone was mostly luck, and no amount of reflowing fixes that. It is now
`(touch ? 22 : 8) + 3 * size`, and `touch` comes **from the event, not from the device**: a stylus on
a tablet still gets mouse precision, and a touchscreen laptop gets a fat radius for the finger and a
thin one for the trackpad in the same session. `matchMedia` only seeds it; every `pointerdown`
corrects it. The existing nearest-target tie-break is what keeps the wider radius from picking the
wrong one of two neighbours.

**`pointermove`, not `mousemove`, because it says what moved.** A tap synthesizes a `mousemove` on
nearly every browser, so the hover readout appeared under the finger and then **stayed** — a
touchscreen sends no `mouseleave`, so nothing was ever going to take it back down. The same
reasoning retires `mouseleave` for `pointerleave`.

**Two absolutely positioned boxes at fixed `top`s cannot be stacked.** `.bar` and `.search` were
anchored at 8px and 44px; the bar wraps at phone width (the counts are ~48 characters on their own),
so it was drawn straight over the search box. They are one flex column (`.topstack`) now, which
cannot collide with itself — and the desktop geometry is unchanged because the column's own offsets
reproduce it.

Smaller things, each a real failure rather than polish:
- **16px on the search input.** Below that, iOS Safari zooms the whole page when a text field takes
  focus — and it zooms the *map* with it, which then has to be pinched back by hand. A `<select>`
  never triggers it and nothing else here is a text input, so that is the only forced size.
- **`viewport-fit=cover` plus `env(safe-area-inset-*)`**, so the map runs under the notch and the
  home indicator while every piece of chrome comes back out. The insets are `0px` everywhere else,
  which is why the desktop rules use the same `calc()` rather than duplicating them.
- **`dvh` with a `vh` fallback** on the panel and the sheet, or the URL bar clips them.
- **The gradient scale was being drawn on top of the zoom buttons** at narrow widths — a
  pre-existing bug in the old mobile query, since bottom-left was already taken. It sits above them.
- **A tap on empty map dismisses the sheet and the control panel.** Aiming a thumb at a 12px close
  glyph is not a gesture, and on a mouse it matches every other map UI, so it is not touch-only.
- **`compact()` reads the breakpoint off `#ctlToggle`'s computed `display`** rather than restating
  760px in JS, so the number lives in exactly one place: the CSS.

## A headless probe rebooted the Pi

Verifying the basemaps in headless Chromium put the Pi's load average at **57** against the
watchdog's threshold of 24, and the box rebooted — ssh refused, the tunnel returned 530, and
`last -x reboot` plus `journalctl -b -1` told the story in one line:
`watchdog[1074]: loadavg 57 24 14 is higher than the given threshold 24 18 12!`

**The basemap tiles are proxied.** A browser sweeping six basemaps over a CONUS viewport makes
*the Pi* fetch and re-serve hundreds of tiles from cartocdn, on top of the SWIM feeds. Earlier
probes of this map were cheap because the basemap never changed and the tiles were already cached.

So the check split in two, and the split is the reusable part:
- **tile reachability is six `curl`s, not six hundred tiles** — one `GET` per basemap URL
  template is the whole question ("does this path answer"), and it answered 200 for all six;
- **the browser pass runs on `base=none`** (zero tiles) over a near-empty viewport, because the
  stream is viewport-bounded and the logic under test is entirely client-side.

## Two verification traps, both of which cost a round here
- **`node --check` cannot see a temporal dead zone.** `layer.addTo(map)` runs
  `onAdd → reset → draw` *synchronously*, and `draw` touches half the module's state — so every
  `const`/`let` below that call was in its TDZ and threw in turn (`cx`, then `visList`). The throw
  escapes module evaluation, so **nothing after it runs**: the socket never connects and the page
  sits on "connecting" with an empty canvas. One bug that presents as the whole page being dead.
  The layer is constructed at the **bottom** of the file now.
- **The Pi's headless screenshots tear.** At a 1600×900 window with a busy canvas and ~1,000 SVG
  paths, `Page.captureScreenshot` hands back black rectangles, a half-drawn side panel and no
  canvas content — while the page probes perfectly (counts right, `visList` populated, canvas
  pixels present, console clean). That reads exactly like a rendering bug and is not one. Capture
  after two presented frames, and **use a smaller window** (~900×620) — the box is four cores at
  load 5-10 with `--disable-gpu`. Always probe the DOM alongside the image; the probe is the
  evidence and the image is the illustration.
- **`will-change: transform` on the canvas made that much worse** and bought nothing (Leaflet
  already transforms the pane). It promoted a 1764×902 canvas to its own compositor layer, which
  headless with `--disable-gpu` then dropped from the capture entirely: tiles and no targets,
  against a page reporting 370 targets and 1,322 painted samples. Removing it fixed the capture.
- **A numeric control read as `+el.value` returns NaN** for a blank or unrecognised option, and
  `4 * NaN` draws every symbol at radius NaN — an empty map with nothing in the console. Found by
  a probe setting size to `"1.0"` when the option value is `"1"`. `num(id, fallback)` guards them.
