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

## First morning after the fix (2026-12-22, hours 13Z, 14Z and 16Z)

ATL, DEN, ORD, LAX and DFW together, forecast against actual. 15Z has no actual (a deploy restart
left 49 live minutes).

| | 1 h ahead | 2 h ahead | 4 h ahead | 6 h ahead |
|---|---|---|---|---|
| Departures | 825 / 851 (-3%) | 761 / 851 (-11%) | 641 / 851 (-25%) | 225 / 314 (-28%), 16Z only |

- One-hour arrivals ran high, 895 against 797. DEN at 16Z is 44 of that 98: 112 forecast against 68
  landed. That was metering, not a counting fault. In the TBFM records for the same bank (last
  runway STA where no landing was joined), 69 flights fall in 16Z and 77 in 17Z; taking each
  flight's peak hold back off gives 101 and 43. The median hold was about 20 minutes. 17Z then landed
  61 against 45 forecast, with 51 live minutes.
- So **the forecast is demand before metering delay**: TFMS's ETA an hour out did not carry the hold. At a metered
  airport a forecast above the landings, followed by an hour the other way, is delay moving the bank.
- The 6 h column leaves out 13Z and 14Z because their forecasts were taken two to three hours after
  the deploy, before the table had filled. The 4 h ones may still be low for the same reason.
- `parkedCount` was 16,693 at 18Z, up from 1,965 an hour after the deploy. Much of it is the next
  day's schedule: ATL's chart ran out past 17Z the next day.
- Double counting looks rare: the same callsign, direction and city within 8 hours turned up 7 times
  across those five airports' 24-hour lists.
- Each restart costs forecasts for 30 minutes, and can cost the hour its rate or its actual, so a day
  of several deploys has gaps.
