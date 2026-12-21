# Sector load (`/tfm/sectors`)

A Monitor Alert style matrix of TFMS's predicted sector (or center) load: rows are sectors,
columns quarter hours from now, a cell is a count compared against a MAP. `GET
/api/tfms/sector-load?level=sector|center&artcc=&hours=` and `/api/tfms/sector-load/{name}`,
`TfmsSectorLoad.cs` (`SectorLoad` is the pure part, pinned by `SectorLoadTests`). The page is
the **TSD's NAS Monitor** (`wwwroot/tsd/monitor.js`): the same window opened from Alerts > Show
NAS Monitor, filling the screen at `/tfm/sectors`. It is the TSD matrix: a white label column,
beige time headers, bold Courier counts on green, yellow or red, combined rows in blue (`05+`)
followed by their member sectors in gray (`(07)`), TRACON rows in teal. Summary view is the US
centers; Sector view is one ARTCC. Double-click a row label for its alert levels, right-click a
cell or label for the RM row menu (Time in Sector, Baseline, Bar Chart, Alerts Report, Remove Row). The Functions and Customize menus and the C, G, R and = keys follow the TSD-C RM; `docs/fidelity/tsd.md` says which items are grayed.
It replaced a page with a control bar, three count modes, sorting and a detail panel,
which was more than the question needs.

**The window follows vTSD's NAS Monitor control for control** (behavior only, vTSD is CC BY-NC-SA):
an Enable/Disable split button whose menu also saves and loads the settings as a JSON file; a
60-480 min horizon slider in 15 min steps with the ">3hr: high resource usage" warning; View
Summary/Sector with the ARTCC picker shown in Sector view; Combine Sectors and Hide All Baselines
always shown but disabled in Summary; the TRACON / Ceiling (99999 ft default) / Add row above the
table; a 60 px label column and 50 px cells; the first column is the current time and then each
quarter-hour mark inside the horizon. Two deliberate differences: no default 12/20 alert levels
(a VATSIM-sized number that turns every real center red), and combined rows can come from the
AIXM position data as well as typed rules.

**Spans come from entry times only.** TFMS sends each crossing as seconds from ETD, never an
exit. A flight is in a sector from its entry until it enters the next one, and in the last one
until its ETA (a fixed 20 min when there is no usable ETA). **The first crossing usually has no
time at all** (live: `ZMEMEM` first on a MEM departure, `ZDCMT1` on a DCA one): it is the
departure terminal sector, entered at ETD. An untimed crossing past the first is skipped.

**The base is the ETD sent with the traversal**, kept as `TfmsFlight.TraversalBase`, because
`airlineData` can also set `Etd` and the crossing offsets were computed against the one in
`ncsmRouteData`. Whether the two ever differ on the live feed has not been measured.

The API returns per bin: **in sector during the bin** (any moment of it, each flight once),
**peak at once** (`peak`, most present at any whole minute), **airborne peak** (`peakAir`), and
**entering**. The monitor and the TSD's map alerts use the peaks, because that is what the real
Monitor Alert compares to the MAP (TSD-C Reference Manual 9.6, "Alerts": sector demand is "the
greatest number of flights projected to be within the sector at any instant"): red when the
airborne peak exceeds MAP On, yellow when the total peak does (the manual's Time in Sector
colors), and an interval once alerted stays alerted until its peak is at or below MAP Off
(`TsdMonitor.alertState`, memory per row and interval start, in the page only).

**Summary view is the System Summary** (manual, "System Summary"): one row per US center, each
cell the worst alert of any of its sectors in the interval (sector-level data, combined as
worked), showing the yellow count, or `red/yellow` (`1/2`) when any is red, blank when green.
Rows are the Top center, its 1st tier, then 2nd tier (thick line between groups, alphabetical
within), then the rest; Tier picks All / 1st / 2nd. **The tier table (`NEIGHBORS` in
`monitor.js`) is adjacent centers, ours, not FAA adaptation.** Clicking a center opens its Sector
view; right-clicking a cell lists its alerted sectors. "Updated: HHMM" goes red and flashes past
5 min. A Sector MAP there is the fallback for every sector with no MAP of its own or its
center's; with none, the summary is all green and says so. Show Canadian is not offered: TFMS
sector names do not say which are Canadian (they fall under OTHER).

**Airports alert on arrivals and departures separately** (manual, "Show Alerts": "excessive
arrivals or departures trigger alerts independently"). `GET /api/tfms/airport-load?apts=&hours=`
(`TfmsAirportLoad.cs`, `AirportLoad` pinned by `AirportLoadTests`) counts every flight projected
to arrive or depart in each quarter hour, by `DemandChart.Classify` (the demand graph's rules),
split into active (landed/departed or airborne) and total. Unlike a sector this is an in-interval
count, not a peak. Red when the active count exceeds MAP On, yellow when the total does. **The
MAP is the user's, else the published AAR/ADR per quarter hour, rounded up** (TFMS `aptc`, else
TFDM; 0 is "not set"), switchable with "MAP from AAR/ADR". The sector default MAP is never applied
to an airport. `apts=*` adds every airport with a published rate, which is what the TSD map
checks (plus the monitor's own list); an airport with neither a set MAP nor a rate cannot alert.
In the monitor, add an airport for rows `ATL(A)` over `ATL(D)`; right-click the label removes it,
right-click a cell opens `/tfm/demand`. On the map an alerted airport is a filled circle (the
manual's airport icon; sectors are filled areas), toggled by Select Alerts > Airports: All, and
Examine Alerts lists them under the sectors.

**Alert parameters (MAP On / MAP Off) are not in the SWIM feed.** Set per row, with a per-center
default for that center's sectors (a row with its own On uses its own pair). Off blank means
equal to On. Kept in `localStorage['tsdmon.v1']`; earlier yellow/red levels are converted on load
(the red level, else the yellow, becomes On and Off), and the previous page's
`tfm.sectorAlert.v1` and `tfm.tracons.v1` are imported on first use. With none set, cells are green whatever the count and
nothing is flagged, because a relative scale would call the busiest sector "over" on a quiet
night.

**COMBINED** (`?combine=true` on both endpoints, sector level only) rolls each ERAM sector into the
position working it now, from the AIXM position data (`AirspaceBridge`). Typed rules from the
Combine Sectors dialog travel as `&rules=ZDC:05=07,72;ZDC:10=11` (`SectorLoad.ParseRules`) and
replace the AIXM data for their center, so a planned combination can be modeled; `&live=false`
leaves centers with no rule uncombined. A volume id is
`{sector:3}{volume:2}`, so `00701` is sector 7, which matches TFMS's `ZDC07` (checked live: every
numbered ZDC sector name in TFMS has that shape). The row is named after the position's primary
sector (`ZDC05`) and lists its members. A flight's spans inside one combined row are joined
(`SectorLoad.Merge`), or a crossing from 07 into 72 under one position counts as two entries. A
sector whose volumes sit under two positions keeps its own row rather than going to whichever was
enumerated first, and so do terminal sectors (`ZDCMT1`) and any center with no AIXM data. The
response carries each center's AIXM `updatedAt`: live it ranged from under a minute to 80 minutes
old, and a combination is only as current as that. Each position appears twice in the AIXM data;
that does not matter.

**TRACON rows** (`GET /api/tfms/tracon-load?f=PCT:170,N90:150`, ceiling in hundreds of feet) are
**live STARS counts, not predictions**: TFMS predicts terminal sectors but carries no altitude per
crossing, and its terminal names (`ZDCMT1`) do not map to TRACON ids. `TraconLoad.Count` takes
targets whose radar is under 30 s old, skips pseudo tracks and unpositioned ones, and reports
targets with no Mode C apart rather than assuming them low. Being a count of now, it fills only
the monitor's first column.
Because SwimServer sees only part of the STDDS queue (see "Two of our own services share one STDDS
queue"), a STARS target can be missing for a scan; the counts are of what this process holds.

Completed, cancelled and landed (runway arrival time) flights are left out. Sector names group
by their `Zxx` prefix (`ZDCMT1` is ZDC); anything else is OTHER. The Summary view lists the US
centers only (with ZAK, ZWY, ZSU), not the foreign FIRs TFMS also predicts.

Not verified against the live API in this container (no .NET here): the page was checked against
a JavaScript port of `SectorLoad` run over 140 real ZDC traversals from `/api/track`.
