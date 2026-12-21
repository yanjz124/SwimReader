# Airport Operations board (`/airport/{id}`)

A tower-style ASOS board: current wind on a north-up compass rose with that airport's runways drawn
**to scale and in their real relative positions**, the head/crosswind split for every runway end, and
the field's pressure/temperature state over the raw METAR. `AirportOpsRoutes` + `wwwroot/airport/`.

**Two sources, both of which were already here.**
- **NASR** gives the runways. `APT_RWY.csv` has dimensions/surface/lighting; `APT_RWY_END.csv` has
  one row per end with `TRUE_ALIGNMENT` and the threshold lat/lon — which is what makes a real
  diagram possible rather than a sketch. ~23k runways over ~19k airports. `APT_BASE` now also keeps
  field elevation, magnetic variation, name, city/state and ARTCC (`NasrData.AirportInfo`).
- **METAR** comes from `aviationweather.gov/api/data/metar?format=json&hours=6`, not the raw-text
  endpoint in `MiscRoutes`. The JSON form returns the observation already parsed (wind, temp,
  dewpoint, altimeter, cloud layers, flight category) *plus* history, which feeds the preceding-wind
  arrows and the 6-hour trend. Writing our own METAR parser would be a liability for no gain.

## Two palettes, not the site-wide yellow
`data-theme` on `<html>` selects **day** (the pale blue field / white panels / navy labels / cream
readout boxes the real ASOS boards use — color carries meaning there: blue is a heading, cream is an
instrument value) or **night**, remembered in `localStorage` and defaulting to the OS preference.
Every color on the page, including the SVG rose, runways and trend, is a CSS custom property and
the drawing code sets *classes*, never `fill`/`stroke` — so switching themes restyles what is
already on screen and redraws nothing. Note `/shared/frame.css` styles the bare `<header>` dark, so
the board overrides that while keeping its 100px left pad for the floating HOME button.

**Everything derived is computed server-side** — RH (Magnus), pressure and density altitude, heat
index (NWS Rothfusz) or wind chill, and the per-end head/crosswind — so every client reads the same
numbers and they can be checked with `curl`.

## True vs magnetic — the thing to never get backwards
A raw METAR's wind and NASR's `TRUE_ALIGNMENT` are **both TRUE**, so head/crosswind needs no
variation applied. A runway's *number* is magnetic, and `magnetic = true - declination` with
declination **east-positive** (`MAG_VARN` is unsigned with the hemisphere in its own column, stored
signed by `ParseAptBase`). The first version added it instead and IAD's runway 01C came out at 351°.

**The runway numbers are a free regression test**: each end's magnetic alignment must round to its
own painted number. Over 168 ends at 18 major airports, 22 "fail" — and all 22 are the FAA's
>3-parallels rule, where an extra pair is numbered one off from its actual heading (DEN 16s vs 17s,
LAX 06s vs 07s, ATL 08s vs 09s/10s, MCO 17s vs 18s, PHX 07s vs 08s). Zero unexplained. Re-run that
check after touching anything here.

## How old is this? — the observation chip, and ITWS where it exists

Every number on this board is derived from one METAR, so its age is the single most
important thing on the page — and it was only in the footer, which on a phone is several
screens down. There is a chip in the header beside the flight category now: `16m ago ·
METAR 1454Z`, **counting up once a second** rather than moving only when the poll lands,
because an age that sits still reads as frozen, which is the doubt it exists to remove.
Amber past ~70 min and red past ~130: a METAR is reissued hourly, so a little over an
hour is ordinary and two hours means the station has stopped reporting.

**ITWS can do minute-to-minute wind, at exactly one airport.** Measured 2026-11-18 across
all **91** airports ITWS publishes anything for: **one (PHL)** carries the
`Configured Alerts Product`, which is the only product in the whole feed containing an
anemometer reading. KEWB — the field this was reported from — is not in ITWS at all.
Widening that is a change to the queue's subscription in the FAA SCDS portal, not to this
code, exactly as the ITWS section above already says for the dashboard's wind cards.

Live at PHL, which is also the demonstration of why it is worth having:

| | |
|---|---|
| METAR wind | **CALM** |
| ITWS wind | **320° / 3 kt**, sampled 8 s ago |
| validity | `ca_aw_seconds` 14:59:46 → `ca_wind_expiration_seconds` 15:00:46 — **exactly 60 s** |

Three things worth keeping:

- **No second parser.** `ca_aw_*` was *already* parsed server-side to feed the wind
  history series, so `ItwsBridge.SurfaceWind` is an accessor beside that parse rather than
  another copy of the field names — this repo has paid three times for two copies of one
  rule. The **expiration is deliberately not added to the persisted history sample**: a
  value that is worthless 60 s later does not belong in `wind.json`, so the current wind is
  live state rebuilt from the feed like every other bridge. The cost is that even PHL has
  no reading for the first minute after a restart, which the absence message accounts for.
- **The poll follows the freshest thing on the page** — 20 s where ITWS exists, 60 s
  otherwise. A 60 s poll against a 60 s validity window shows an expired reading about half
  the time. It costs no extra upstream traffic: `CacheTtl` on the AWC fetch is 60 s, so the
  cache absorbs two polls in three.
- **Two absences are not the same absence.** The first version's message named PHL, which
  made it a self-contradiction on PHL's own page during that first minute. It now separates
  "waiting for this field's next message" from "this field publishes no such product", and
  the second names no airport.

**A failed fetch must not wipe a good observation.** AWC drops a METAR request now and
then — measured on PHL at one try in three shortly after a restart. The server already
serves a stale cache when it has one, but a cold process has none, so `metar` came back
null, every value read `--`, and the age chip hid with nothing on screen to say why. The
page keeps the last good observation instead; it carries its own `obsTime`, so it goes on
ageing honestly rather than pretending there is no weather. **Found by the layout probe,
not by a report** — PHL's chip read `--` at every viewport while KEWB's was fine.

## The phone tier, and the stamping bug that would have hidden it

The board had a `max-width: 780px` tier that reflowed the grid and stopped there, which is
why it was *unusable* rather than merely cramped: the header kept its 100px left pad for
the floating HOME button and a clock row that could not wrap, so the **UTC clock was
clipped off the right edge**, and the readouts kept their desktop sizes, so a two-line
value box (`4°C / 40°F`, `-1,754 ft`) was the normal case and every card was double height.
A 560px tier sizes the values to fit on one line and gives WEATHER/REMARKS the full width;
a 420px one moves the runway components onto their own row.

Measured at 390x844, 375x667 and 360x640: horizontal scroll **0 px**, nothing offscreen,
**0 of 14** value boxes wrapping, console clean.

Two bugs the probe caught that a screenshot would not:
- **The runway list scrolled sideways.** A grid item defaults to `min-width: auto` and so
  refuses to shrink below its own content, so a long runway descriptor pushed the row wider
  than its panel. Same fix as the NAS detail sheet's value cells (`min-width: 0`).
- **`/airport` was served with `SendFileAsync` and a hand-maintained `?v=4`.** That is the
  exact failure this file documents for `/stars`: a returning browser keeps the cached
  `ops.css` and never sees the change, while a fresh headless browser passes every check
  because its cache is empty. It serves through `AssetVersion.Stamp` now — verified by
  reading the emitted tag, which is the only thing that can see it:
  `ops.css?v=639306106617464147`. **A new page has no reason to repeat this**; `/nas`
  already carries the same note.

## Deliberately missing
No lightning/thunderstorm panel like the displays this is modeled on. ITWS publishes lightning but
it is **not on our SCDS queue** (26 product types, none of them lightning), and a panel that can only
ever say "0 strikes" is worse than no panel.

## Route patterns, not regexes
`/airport/{id:length(3,4)}`. A regex constraint's own braces must be doubled in a route pattern —
`{id:regex(^[A-Za-z0-9]{3,4}$)}` throws `RoutePatternException` **while mapping endpoints at
startup**, so the process aborts and systemd restart-loops: the whole site goes down, not just the
new page. Prefer `length()`/`minlength()`/`maxlength()` where they say the same thing.

## Screenshotting a page for review
`--dump-dom` includes the `<script>` source, so a regex for card markup happily matches unevaluated
template literals and looks like success; and plain `--screenshot` can't get past the first-launch
disclaimer, which is gated on a `swimAck` cookie. Drive headless Chromium over DevTools instead:
set the cookie with `Network.setCookie`, navigate, settle, `Page.captureScreenshot`, and collect
`Runtime.exceptionThrown` / `Log.entryAdded` so console errors are visible. (`chromium` and
`websocket-client` are both already on the Pi; pass `--remote-allow-origins=*`.)
