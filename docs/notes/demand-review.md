# Demand vs. capacity after the fact (`/tfm/review`, `/tfm/review/{apt}`)

What `/tfm/demand` forecast for an hour, the rate in force during it, and what landed (or departed).
Our own tool, not a replica. Opens from the TMU workstation (Applications > Internet) and the
airport tab strip (REVIEW). API: `/api/tfm/demand-review[/{apt}]?days=&lead=1|2|4|6&side=arr|dep`.

**Why a recorder was needed.** `postops/` and `flow-outcomes/` keep each flight's landing, but
nothing kept the demand count as it stood hours earlier or the AAR/ADR, and TFMS only ever sends
the current values. So history starts at deploy (2026-12-22) and cannot be backfilled.

`DemandHistory` (`Services/DemandHistory.cs`, pinned by `DemandHistoryTests`):

- Every quarter hour, copies the demand chart's counts for the next 7.5 h (`AirportLoadItems`, so
  the same `DemandChart.Classify` rules) and every airport's rate (`AirportRates`: TFMS, TFDM, then a
  TBFM restriction, first real number per side). Held in memory only.
- Every minute, notes landings and takeoffs. A runway time wins over an estimate; a flight TFMS
  calls done without a runway time counts at its last estimate and in `arrEst`/`depEst`.
- 45 minutes after an hour ends, writes one line per airport to `demand-history/YYYY-MM-DD.jsonl`
  (UTC). Kept 180 days. Counts only, no callsigns. In-progress state (which does hold callsigns) is
  in `flight-cache/demand-pending.json`.
- Airports: any with a published rate, plus US airports with 40 or more movements in the look-ahead.

Rules that give a plausible wrong number if broken:

- **No forecast for 30 minutes after a start.** The TFMS table starts empty and holds only flights
  heard from in the last 30 minutes, so an early count reads as a quiet day.
- **A forecast is the one held at its lead**, or the nearest within 30 minutes, the earlier of two
  equally near. If none, the lead is null and the hour is not scored at it.
- **An hour with under 50 live feed minutes has no actual**; the page says how many it had.
- **A planned flight must outlive TFMS's silence** (see `tfm-demand-fsm.md`, "Planned flights are
  kept"). Forecasts recorded before that fix (2026-12-22, about 05:30Z) read far low for
  departures: the hour of 03Z, forecast one hour ahead, had ATL 27 against 63 departed, DEN 23
  against 65, ORD 43 against 79. One-hour arrival forecasts were close (LAX 41 against 40, DFW 62
  against 61), being mostly airborne already.

**Score** is actual over the lesser of demand and rate, the form of the FAA's ASPM arrival
efficiency rate (https://aspmhelp.faa.gov/index/SAER.html). ASPM's demand comes from wheels-off plus
filed time en route and it works in quarter hours; ours is the forecast, by the hour, so the numbers
are not comparable with ASPM's.
