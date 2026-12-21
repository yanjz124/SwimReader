# Traffic heatmap (`/heatmap`)

Every recorded position at one facility over a window of hours, as dots: STARS (one TRACON),
ASDE-X (one airport) or ERAM (one ARTCC). Colored inbound / outbound against a chosen airport,
helicopter, ground vehicle and other, by altitude, or by energy (altitude plus speed). `Routes/HeatmapRoutes.cs` +
`wwwroot/heatmap/`, card under TOOLS.

**It reads the replay recordings; nothing new is recorded.** `replay/tais/{fac}`,
`replay/asdex/{apt}` and `replay/eram` (the whole NAS, split by `reportingFacility`, else
`controllingFacility`). A busy TRACON hour is ~200 MB of JSON and an ERAM hour is every flight
in the country, so each **closed** hour is reduced once to per-track points (one per 5 s STARS,
3 s ASDE-X, 12 s ERAM, and never the same position twice) and cached gzipped under
`heatmap-cache/{source}/{fac}/{hour}.json.gz`. One ERAM pass writes all 24 ARTCCs. Builds run
one at a time below normal priority, at most 6 per request; the response reports
`pendingHours` and the page re-requests until it is zero. The hour still being written is built
but never cached. Cache files older than 45 days are deleted at startup. The ERAM pass also writes the POET Map's flown-track index
(`flown-tracks/`, see [`poet-map.md`](poet-map.md)); an ERAM hour without it counts as unbuilt.

**Classification happens in the page, not the server.** Each cached track keeps its raw identity
(callsign, type, origin, dest, wake, rules; `Trk`), and the response is a track table plus points
that index into it. So the airport, the color mode (direction / traffic class / altitude) and every
filter (traffic class, direction, type and callsign wildcards, origin, destination, altitude band,
IFR/VFR) recolor at once with no reload. Traffic class is read from the callsign shape: three
letters and a digit is an operator callsign (airline, cargo, charter, much military), N and a digit
is a US registration; no feed states it. LADD-masked callsigns are stored as null. **Adding a field
to `Trk` needs `CacheVersion` bumped**, or older cache files deserialize with it null and that
traffic silently drops out of any filter on it.

Things the data cannot do, by construction:
- **Helicopters are a list of ICAO type designators** (`HeliTypes`), because no feed says
  "rotorcraft". An unlisted type falls into "other".
- **ERAM only started carrying origin, aircraft type and flight rules in its recording with this
  change** (`FlightState.ToReplaySummary`, masked for LADD like the callsign). Older ERAM hours have
  destination only, so outbound and helicopter cannot be told apart there.
- Inbound/outbound need an airport. ASDE-X defaults to its own; STARS and ERAM offer the most
  common airports in the loaded data. AIRPORT takes one field, a list (`DFW DAL ADS`), or `ALL`.
  ALL is the response's `localAirports` (`LocalAirports`), not every origin and destination in the
  data: a TRACON sees overflights bound for fields a thousand miles away, and counting those would
  paint every overflight inbound. ASDE-X is its own field, ERAM every field NASR puts in that
  center, STARS every field inside the 2nd-98th percentile box of its own traffic. A hop between
  two chosen fields (DAL to DFW) counts as inbound.

**Ownership** is per point, not per track, because it changes at every handoff: STARS records the
owning TCP (`owner`), ERAM the controlling `FAC/SECTOR`. The point stride is 6
(`lat, lon, alt, track, owner, gs`, `HeatmapRoutes.Stride` / `STRIDE` in the page) with a global
`owners` table. ASDE-X carries no ownership.

**Energy** colors by specific energy height `h + v²/2g` (the same quantity the NAS map's energy
mode uses), banded in `ENERGY_EDGES` on the altitude palette. Ground speed is a per-point list
`Trk.S` beside `P` (kept out of `P` so its three-wide shape and every test on it stand), read from
`gs` (TAIS), `spdKts` (ASDE-X) and `groundSpeed` (ERAM). A point missing altitude or speed is
drawn as unknown, never as low energy. Adding it bumped `CacheVersion` to v5, so every cached
hour rebuilds on request or in the overnight pre-build.

**Density: warm vs cold** bins points per screen cell, box-blurs twice, log-scales to the 99th
percentile, and mixes a warm and a cool ramp by each cell's share of the two chosen groups
(direction, class or owner), so where both share airspace the color goes pale.

**Density: by airport** gives each AIRPORT field its own color (the owner palette, ranked by
shown tracks; past 14 they share one "others" gray). A track belongs to its destination when that
is a chosen field, else its origin; anything else is not drawn. Each cell sums its points' R, G
and B plus a count, all blurred alike (blur is linear, so sum/count stays the share-weighted mix),
and the count alone sets brightness. Where two fields' traffic overlaps the colors blend. It
needs AIRPORT set (a list or ALL); with none it draws nothing and the legend says so.
COLOR **airport** is the same per-airport coloring for dots and trails (and the glowing trails):
same ranking, same palette, same legend. There, traffic tied to none of the chosen fields stays
on the map in a dim gray underneath for context, and the DIRECTION "neither" box hides it.
A color picked on an airport's legend swatch (either airport mode) belongs to that **airport by
name**, not to its rank, and leaves the scheme and owner palette alone: it is kept in
localStorage (`heatmap.aptColors`) and in the URL as `ac=DCA:e8b923.IAD:3d8bfd`, which on load
replaces the browser's own, like `cc=`. Unpicked airports take the owner palette by rank. Only
the ranked airports (the first 14) can carry one; the "others" gray is shared.

**Nothing loads until LOAD is pressed.** Picking a source or facility clears the dots, fetches only
the video-map catalog and prefills AIRPORT (ASDE-X: its own field; STARS: the facility id when it
is one of its own internal airports, else the busiest airport in the data once loaded; ERAM: left
empty). A shared URL restores the settings but still waits for LOAD.

**Video maps** come from vNAS through `GET /api/heatmap/videomaps?source=&facility=[&artcc=]` and
the existing `/api/stars/videoMap/{artcc}/{id}` geometry. The catalog carries each map's vNAS
`tags` and the STARS `facilities` that bind it; the BROWSE pop-up filters by center (any of the
24), facility (the selected one's own maps by default, else a binding facility or facility tag)
and type (the type tags: STARS / ERAM / IAP / SID / STAR / MVA ...). Which tag is a type is a
client-side list plus "longer than 4 characters"; anything else short is read as a facility.
Selections are center-qualified and any number can be on at once; the URL keeps them as
`vm=ZDC:id1.ZNY:id2` (a bare id is read as the facility's own center).

**Trails, color schemes, export.** DRAW (dots / trails / trails, glowing) joins each point to the
one before it on the same track, but only when the hop is within three sample steps at the
source's top speed (`computeJoins`; the response's `stepSec` is the sample step after
server-side thinning, so the threshold widens when a big window is thinned). A longer hop is a
lost-and-reacquired target, or one flight split across two recorded hours, and is left open
instead of drawn as a straight line across the map. Two more rules break a join: a hop that
turns back more than 120 degrees on the one before it (jitter, or two returns sharing one track;
an aircraft cannot reverse in one sample), and any run shorter than 4 points or never spreading
further than half the hop limit from where it began; those stay dots.
Without them a parked target or a noisy primary return drew a hairball of short spikes. The
server also splits a recycled key: a STARS track number or ASDE-X track id that changes
callsign, or goes silent for over 2 minutes, starts a new track (`StartsNewTrack`), so two
aircraft that shared a slot are never joined. Glow strokes with `lighter`, so the paths
flown most often burn brightest. COLORS picks a scheme (default / neon / sunset / ice / mono);
each has its own owner palette, which sunset and ice at first borrowed from default and so looked
identical in owner mode.
Every legend swatch is a color picker; editing one copies the current scheme into **custom**,
which is kept in localStorage and, while selected, in the URL as `cc=` (all 37 colors, fixed
order). BACKGROUND sets the plain-map color. EXPORT PNG composes background, basemap tiles,
video maps and traffic into one canvas, with no page UI unless the legend or caption box is
ticked (both off by default; the first version drew them in, and an exported picture is wanted
clean), at 1x/2x/4x. Traffic and video maps are
redrawn at that resolution, while basemap tiles are only scaled. The total is capped at
16 million pixels, roughly where phone browsers refuse to create a canvas. Both the page legend
and the export draw from one `legendModel()`.

**FAA charts as basemaps.** MAP also offers the FAA's own VFR sectional, IFR enroute low and IFR
enroute high, from Aeronautical Information Services' public ArcGIS tile services
(`tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/.../{VFR_Sectional,IFR_AreaLow,IFR_High}/MapServer`,
note the `{z}/{y}/{x}` order). They are fetched directly, not through `/basemap/`, because tile
proxying is what once rebooted the Pi; they answer CORS for any origin, so the layer sets
`crossOrigin` and the PNG export can still draw them. Each service exists only over its own zoom
range (sectional 8-12, IFR low 7-12, IFR high 5-9): below it the layer is hidden rather than
scaling deep tiles down (thousands of requests at a CONUS view), above it the deepest level is
scaled up. The terminal area chart (`VFR_Terminal`) is 404 and `Helicopter` serves an HTML page,
so neither is offered.

**Pre-built overnight.** `StartPreload` walks every facility's closed hours, newest first, back
`HEATMAP_PRELOAD_DAYS` (7), and builds whatever is not cached, so a page reads reduced hours
instead of waiting on SD-card reads. It runs only inside `HEATMAP_PRELOAD_HOURS` (UTC, default
`4-11`, US night) and only while load1 is under one per core, resting at least as long as each
build took: the box is CPU-bound and its watchdog reboots on load. `HEATMAP_PRELOAD=0` disables.

Not verified against live recordings in this container (no .NET and no replay data here):
`HeatmapTests` pins the reduction, sampling, airport match and categories on synthetic files.
