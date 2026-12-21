# ERAM sectorization: vNAS Fixed Airspace Volumes beat the KML

`VnasAirspace.cs` + `GET /api/airspace/favs[/{artcc}]`. **This is the good sector geometry**; the
KML below is what it replaces.

**`GET {dataApiBaseUrl}/favs/{ARTCC}` is public, no auth.** It is not in any documentation — it was
found by pulling apart the SvelteKit bundle at `https://airspace.virtualnas.net/`, whose
`/[artcc_id]/airspace` page fetches exactly this. `dataApiBaseUrl` is resolved from
`configuration.vnas.vatsim.net` rather than hardcoded, same as CRC and the video maps. The site
itself also confirms `/api/artcc-summaries`, which carries **`eramDataLastUpdatedAt` per ARTCC** —
the freshness key, so a cached file is only re-pulled when vNAS's ERAM data actually changed.

**The API filters on User-Agent.** `curl` gets 200; `Python-urllib/3.x` gets **403**. The
HttpClient sets one explicitly — without it every ARTCC reads as "has no airspace", which is a
much more confusing failure than an error.

## What a FAV is
One sector's airspace, `favId` = `{sector:3}{volume:2}` (ZDC 00701 and 00702 are sector 7's two
volumes; the prefix matches `eramConfiguration.sectors[].sectorId` exactly, and all 54 published
ZDC sectors have at least one). Its **modules** are altitude slabs, each with its own polygon and
explicit `lowerAlt`/`upperAlt` in feet. ZDC's Gordonsville 32 is three stacked slabs —
21,100-23,000 / 23,100-27,000 / 27,100-33,400, each a different shape.

Measured 2026-11-03 across all 24 ARTCCs: **2,641 FAVs, 4,504 modules, 75,185 boundary points**,
~3.7 MB. 20 ARTCCs publish them; ZAN/ZHN/ZSU/ZUA return an empty array (the real answer, not an
error — and an empty response never overwrites a cached set that has geometry).

| | `AllSectors.kml` | FAVs |
|---|---|---|
| ZDC geometry | 78 placemarks | **141 volumes, 365 modules** |
| altitude | free text, 27 spellings for ZDC (`240-ABV`) | **numeric floor/ceiling per slab** |
| category | scraped from a KML folder name; 204 of 2,124 placemarks have no folder path, needing a regex fallback | n/a — real volumes |
| sector identity | the placemark name | **`favId[:3]` = the ERAM sector id** |
| dated | April 2025, not in the repo | 2026-10-22, fetched and cached |
| parsed | in the browser, every page load, 4.5 MB | server, cached to `vnas-airspace/` |

## Three things the data does that a first reading gets wrong
- **No ring is closed.** All 4,886 of them end somewhere other than where they start, so the
  converter repeats the first point; without it the polygon is invalid and renderers disagree.
  FAV points are `lat`/`lon` objects, GeoJSON wants `[lon, lat]`.
- **`99xxx` is not junk, it is "and above".** No module has a *normal* ceiling above 98,990, while
  **464** pair a normal floor with a 99,000-99,900 ceiling — ZAB 06701 runs 30,000 to 99,100, i.e.
  FL300 and above. Dropping those would delete the ceiling of every high sector in the country;
  they are reported `upperAlt: null, unlimitedCeiling: true`. Separately, **224** modules have
  *both* ends ≥ 99,000, in a ladder of 100 ft bands at 200 ft spacing ((99800,99900) alone 117
  times). What that encodes is **not known**, so they are kept, flagged `sentinel: true`, and
  hidden unless asked for — never matched by an altitude query.
- **`excludeModules` are a 3-D subtraction, not a polygon hole.** Only 38 of 382 share an altitude
  band with any parent module; ZAU 01101 subtracts just the bottom 100 ft of a 0-10,000 volume. As
  a GeoJSON interior ring that area would vanish at *every* altitude of the feature, so they travel
  as their own features with `exclude: true` and their own band.

## Bands are inclusive and tile with a 100 ft step
1,805 of ~1,830 consecutive module pairs gap by exactly +100 ft, so 23,000 and 23,100 are
**adjacent**, not 100 ft apart with a void between. An overlap test taken literally returns nothing
for an aircraft reporting 23,050 — a real hole, since Mode C is not restricted to band edges. The
query therefore treats a ceiling of C as covering C+99; the reported `upperAlt` is untouched.
`VnasAirspaceTests` pins this, and caught it.

Caching keys on **`eramDataLastUpdatedAt`**, which `/api/artcc-summaries` carries per ARTCC — but
that stamp has to survive the restart or it is useless. The first version threw it away on
`LoadCache`, so every restart re-downloaded all 20 ARTCCs (**4.3 MB**) even with a current cache,
and the auto-deploy timer restarts on every backend push. It is now kept in a `_fetched.json`
sidecar beside the cached bodies — a sidecar rather than a field inside each file, so the cached
body stays byte-identical to what vNAS served.

## The AIXM feed already says who owns which volume
`AirspaceBridge` (the AIXM position data, confusingly also `[AIRSPACE]` in the log — the FAV client
logs `[FAV]`) reports per ERAM position the **5-digit volume ids that position owns**: ZDV position
07 owns `00701, 00702, 00703, 00800, 06100, 06700`. Sampled against ZDV's FAV set, **28 of 28 were
a `favId`**. So AIXM gives ownership *now* and FAVs give the shape — join them and you have the
real combined/decombined sectorization, color-coded by the position actually working it, which no
static file can express. Nothing consumes the join yet; it is the reason to do the scope work.

`?lowFt=&highFt=` filters to the slabs overlapping that band, `?sector=` to one sector (bare or
zero-padded), `?sentinel=true` includes the 99k-only modules. **The ERAM scope still draws the KML**
— switching its boundary layer over is the open piece of work, and the interesting part is that the
sidebar's existing FL low/high filter can then reshape the boundaries, which the KML cannot do.
