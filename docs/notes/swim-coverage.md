# What SWIM sends that we don't use (review of 2026-12-23)

Read-only inventory of the Pi's queues (about 66-75 minutes after a restart), compared with the
parsers. Counts are for that window. "Not used" means the element name appears in no parser.

## One-minute weather is not in ITWS

None of the 25 ITWS products received has a temperature, altimeter or visibility field. The nearest is
**Configured Alerts (9840)**: center field wind and gust, about once a minute, each valid 60 s, **PHL
only** on this queue. The FAA's product list (SWIFT 15 briefing, August 2021, slides 49-51) shows no
surface observation product either. The same briefing (slide 35) says the CSS-Wx program planned to
publish "OMO" to SWIM; whether it is live or offered on SCDS is unknown (check the SCDS portal).
Outside SWIM, one user reports that NOAA's MADIS limits 1-minute ASOS to government users and gives
the public 5-minute data (hightemptoday.com, November 2026); not confirmed with NOAA.

## Arrives and is dropped

| Feed | Data | Volume | Could feed |
|---|---|---|---|
| SFDPS | Special activity airspace status (AIXM). `AirspaceBridge` takes every AIXM message and keeps only sector assignments | 80 of 165 AIXM messages were not sector assignments; the one read was "COUGAR L", ACTIVE, 500 to 10900 | Built 2026-12-24: EDST Airspace Status View, TSD Show Scheduled SUA, `/api/airspace/sua-status` |
| TFMS | `raptTimelineMessage`: blockage per departure route and time, echo top, trend | 53 | Built 2026-12-24: TSD RAPT menu, `/api/tfms/rapt` |
| TFMS | `eramAmendmentStatusUpdate`: a TMU route amendment sent to ERAM, and its status | 104 | Built 2026-12-24: EDST TFM indicator, ERAM TFM REROUTE, `/api/tfms/reroute-amendments` |
| TFMS | `deicingMessage`: airport, status, remarks ("30S WITH -SN") | 14 | Built 2026-12-24: airport board, `/api/tfms/deicing`. The status number has no code list, so it is shown as sent |
| TFMS | `cdmUpdateData`: slot, CTD, CTA and exempt flag per flight | 94 | EDCT and GDP pages (they rely on SFDPS for EDCTs) |
| TFDM | `runwayDemands`: arrival and departure demand per runway and bin | 37,196 bins | Built 2026-12-24: `/tfdm/{apt}` and the departure queue |
| TFDM | Taxi time split (ramp, spot to queue, queue wait), gate conflict, ramp area, runway queue entry, metering holds | queue wait on about 1 in 4 sampled flights, the rest rarer | Taxi split built 2026-12-24 (EXOT hover, columns, Watch List); gate conflict, ramp area and the rest are not used |
| TBFM | `oth/tmg`: metering on or off per airport and center (`mas`); `oth/int`: interface up or down | 1,156 | Built 2026-12-24: TBFM boards and PGUI F8 |
| STDDS | ISMC `AssetMonitorMessage` ("BIL_STARS_B FAILED") | 4 | Link status banners |
| SFDPS | ADS-B position, velocity, altitude and time (`ADSB_*_17xA` name values) | on about half of flight records | Finer ERAM positions; not evaluated |
| SFDPS | `altFixAlt`, `adaptedDepartureRoute`, `delayTimeToAbsorb`, `SPEED_ADVISORY_INFO` | rare | Flight detail |

`SPEED_ADVISORY_INFO` (40 seen) may be the speed advisories the ERAM ledger calls unavailable. Its
values were not read.

## Documented but not seen

SFDPS altimeter settings (HA), route status (HR), general information (GH), sign in/out (SY) and
traffic counts. TAIS sign in/out, alerts, IMC and traffic counts: only `TATrackAndFlightPlan` and
`TAStatus` arrive. ITWS Runway Configuration, Tornado Detections and Hazard Text Long Range; Airport
Lightning Warning is encrypted for most users. Not seen does not mean not offered: the SCDS portal
decides what a queue carries, and SFDPS messages with no `<flight>` are not counted by us. SMES roots
we do not parse (and `mlatReport`) are not counted either.

Separate FAA services on the registry (nsrr.faa.gov) that we have no queue for: CSS-Wx, Data Link
Dispatch, DCNS status. Whether SCDS offers them is unverified.

## What the samples showed (Pi, 2026-12-24)

- **SAA status** has a name, `activation/.../status` (ACTIVE in the first sample), and low and high
  altitudes in feet. `validTime` is empty and there is no shape (for schedules see the live check below). ERAM
  abbreviates ("COUGAR L"); `SaaStatus.Key` brings that and the FAA layer's "COUGAR LOW MOA, KS" to
  one spelling. That rule comes from one sample: check `areas` in `/api/airspace/sua-status` for
  empty lists and extend it. `/api/debug/aixm/sample?kind=saa` returns the last message.
- **The messages come in bursts**, with hours of nothing between, so a status is kept 24 hours and
  the pages show when it was received. No message means unknown, never OFF.
- **Solace header values** must be read through `ISDTField.Value`. The field's `ToString()` is its
  type name, so every header used to read as `SDTFieldImpl` and no center was ever found that way.
- **Reroute amendments**: `flightAmendmentStatus` is a container, not a status.
  `amendmentStatusUpdTime` is epoch milliseconds while `amendmentTime` is ISO. `msgId` repeats
  across flights, so it is not a key. Seen: `amendmentStatus` PEND, `eramStatus` SUCCESS.
- **RAPT** `DepartureTime` is "23:55" with no date (order by `SequenceNumber`), and a `PIGTimer` of
  -1 means no timer.

## Live check after the build (Pi, 2026-12-24, 15:45Z and 16:02Z)

- RAPT: 129 routes in four metroplexes (NYC, CHI, PCT, PHL), seven bins each.
- Reroute amendments also come as APLD (applied), DROP ("either rejected by the controller, or the
  amendment is no longer valid because the route of flight has changed") and HELD, which has no
  `eramStatus` at all. Only PEND counts as pending.
- `FDPS_SourceFacility` is the center (ZDC). `FDPS_SourceSystem` is not: it read ATL on a ZDC message.
- TBFM metering and interface status is repeated rarely: ten minutes after a restart 9 of 20
  centers had sent no interface and ATL no metering, so both are now saved with the adaptation. An interface's `ifm` (mode)
  reads DN on nearly every working link; only `ifs` (state) says whether it is up.
- TFDM sent no airport information for KATL in that time, so it had no runway demand; KCLT's runway counts add up to
  its airport totals.
- Special activity airspace (21:02Z, four messages in five hours): R2503B and W174C matched the FAA
  layer. GOJUMP (ZLA) has no area there and is listed without a shape. Beside ACTIVE there is
  AVBL_FOR_ACTIVATION, taken as OFF. **Some do carry a schedule**: `SAAScheduleExtension` with `type`
  S and day-hour-minute times ("241945"), one per `AirspaceVolume` and in the same order, each volume
  with its own ceiling. Pairing by order rests on one message (seven of each). Type D is the TSD
  manual's dynamic schedule and has not been seen.
