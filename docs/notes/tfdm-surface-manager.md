# Departure queue / Surface Manager (`/tfdm/{apt}/queue`)

TFDM's surface picture laid out as the real **TFDM Surface Manager** (TFDM User Guide, March 2024,
and the FAA Surface CDM tech talks): title bar "Surface Manager :: <airport name>", warm gray
workspace, orange-tabbed panels, and workspace tabs along the bottom: **Departure Queues** (the
guide's Figure 5 queue graphs per runway, the ETOT runway schedule, runway queues in departure
order), **Flight Lists** (departures at stand, departed, measured taxi-out), **SMP Manager**,
**Airport Configuration** (the real table's columns less the ones the feed lacks: Op Cond,
Blocking, RDR Acc, RwyUDB) and **Traffic Management Initiatives**. Nothing on it is a dead
control. `GET /api/tfdm/{apt}/queue?back=&ahead=`, `TfdmQueue.cs` (`DepartureQueue` is the pure
part), page `wwwroot/tfdm/queue.*`. `/tfdm/queue` with no airport opens ATL.

**TFDM's flight state is the `@value` attribute** of `flightStatus/tfdmFlightState` (and
`tfdmAtcFlightState`); the element text is its `reportedTimestamp`. An earlier version read the
text, which is why the state "came out as a timestamp" and was ignored. Values are normalized by
`TfdmTtp.Enum` to the guide's words in upper case (AT STAND, AMA TAXI OUT, IN DEPARTURE QUEUE,
LUAW, ...). **The phase still comes from timestamps first**: runway entry set = departed;
movement-area entry set = taxiing; otherwise a current moving state (ramp taxi out through take
off roll, record updated in the last 10 min) = taxiing; else at the stand while ETOT is in the
window.

Four things the live ATL data forced, each of which renders as a plausible queue when wrong:

- **TFDM does not close out every flight.** ATL held ~2,600 records, thousands with departure
  estimates hours old and still being updated. A flight in the movement area for over 60 min with
  no runway entry is dropped (`TaxiStaleMin`), and a gate flight whose estimate is over 30 min
  behind likewise (`GatePastMin`). Without that the queue fills with airplanes that left long ago.
- **One flight, two `tfdmId`s** (DAL186 live). One row per callsign, the most recently updated.
- **TOBT is often hours stale**: the gate list had TOBTs of 1117 and 1430 on flights estimated at
  0219, so it sorts by departure estimate.
- **TFDM's closure list named a runway in heavy use** (ATL 27R closed, 19 departures an hour off
  it). A closure on an active runway is shown as "TFDM: CLOSED", muted, not as a red CLOSED. What
  that list means there is not known. Likewise TFDM's own per-runway queue count is shown beside
  ours, amber where they disagree (it said 09L 3 / 08R 3 while traffic was west).

**Measured taxi-out is runway entry minus movement-area entry**, ramp exit to runway: 2.5-12 min
at ATL, median ~5. TFDM's `taxiOutEst` is a **gate-to-runway** estimate (~13 min), so the two are
reported side by side and never averaged together. A measured value below 0 or over 90 min is
dropped as implausible.

**In trail** marks a taxiing flight with the same departure fix as the one ahead of it in that
runway's queue (DAL1482 then DAL2945, both RESPE, on 26L). Queue order is TFDM's `depSeq`, then the
departure estimate, then movement-area entry.

**Departure history is short**: `PurgeStale` drops a TFDM flight 30 min after its last message,
so roughly the last 45-60 minutes of departures exist. The departed window defaults to 1 h and the
page says why earlier bins in a longer window read empty.

Aircraft type is joined from TFMS by callsign (TFDM carries none), kept only when the TFMS record
departs this airport. Callsigns are LADD-masked like the other TFM endpoints.

**Runway cards need about 920 px each.** With the sequencer columns a queue table is about 915 px
wide. The grid used to split at 470 px, so an iPad on its side got two half-width cards that each
scrolled sideways (and one lone card still took half the screen). Cards now share a row only when
each has 920 px, and cell padding tightens between 601 and 950 px for an upright iPad.

## Taxi sequencer (`tfdm/taxi-seq.js`, ported from vatflow)

The SEQUENCER switch on the queue page (on by default, `?seq=0` turns it off) suggests an order
for each runway's taxi queue so successive departures split onto different courses. It is
vatflow's `shared/taxi-sequencer.js` (github.com/djbrombizzle/vatflow, by Matt, used with his
permission): JO 7110.65 intervals (1 mile diverging 15 deg or more, 5-8-3a; 3 miles in trail,
5-5-4; 2/3 min behind a heavy/super, 3-9-6f; ~45 s runway separation, 3-9-6a), runway
relations (same, parallels under 2,500 ft, independent), and a constrained-position-shifting
search (nobody moved more than two places from first come, first served) for the least total
wait. vatflow's ATL departure gates are kept: a gate replaces the fix.

What changed is the input. The server adds `sid` (TFMS), `seqFix` (TFDM's departure fix, else
TFMS's SID transition) and `brg` (true bearing field to fix from NASR, null past 300 nm) to each
row, plus `field` and `rwyEnds`. **TFDM has no surface position**, so a flight is taken to reach
the runway one median measured taxi-out after its movement-area entry (the runway's, else the
field's, else 6 min). **RNAV SIDs are not detected** (TFMS `DpType` values are unverified), so
the 10 deg RNAV rule never applies. The page also shows FIX CLOCKS: time until a departure to
each fix is 3 miles behind the last one to it. Pure module, loads in node as `globalThis.TaxiSeq`.

## TFDM terms, metering, and the queue chart

The boards use the TFDM User Guide's own terms (March 2024, Section 5.1), and two old labels were
wrong: the column shown as **TOBT/OBT was TFDM's initial off-block time** (IOBT, the first EOBT),
and **TSAT** is a European A-CDM term; what TFDM gives is **ETOT**, the estimated takeoff time.
EXOT is TFDM's total estimated taxi-out, stand to takeoff. TOBT (target off-block, = TMAT minus
ramp transit) and TMAT (target movement area entry) exist **only while a Surface Metering Program
(SMP) is running**, so those columns appear only when some flight carries them.

**The TTP element names now come from FAA documents** (the TFDM Data Operational User Guide and
the Surface CDM tech talk on SMP, both read from the user's local reference folder, not in the
repo). Each rule in `TfdmTtp` tries the documented path first, then a looser match:
TOBT `departure/offBlockTime/target`, TMAT `departure/movementAreaTargetEntryTime`, ETOT
`runwayDepartureTime/estimated`, AMAT `movementAreaActualEntryTime`, AQET
`runwayQueueActualEntryTime`, and `departureTaxiTime/{estimatedDepartureRampTransitTime,
estimatedSpotToQueueTaxiOutTime, estimatedDepartureQueueWaitingTime, totalEstimatedTaxiOutTime}`
(the last is EXOT). Metering hold has no element: it is TOBT minus EOBT. SMP exemption is
`departure/smpExemptionIndicator` + `smpExemptionReason` (seen live). Checked on the Pi on
2026-12-20 through `/api/tfdm/debug`: every non-SMP path above except the targets was present;
**no SMP was running, so no `target` element and no SMP message had ever arrived**. The first
SMP day is when TOBT/TMAT and `TfdmSmp` get confirmed.

**SMP service** (`TfdmSmp.Parse`, Guide 2.3.4): `surfaceMeteringProgram/smpDataMessage` carries
`smp/{smpData, smpAdjustmentData, smpDeletionData}` entries keyed by
`smpIdentifier/{identification, aerodrome}` (id format YYYYMMDDNNNN), with `smpStartTime`,
`smpEndTime`, `smpConstraint`, `smpConstraintType`, `smpStatus` (Recommended, Deferred, Rejected,
Expired, Obsolete, Affirmed, Active, Completed), `flightList/flightData` (with
`targetMovementAreaEntryTime`), `numberOfFlightsAffected`, the with/without-SMP hold, queue-time and
gate-conflict pairs, and `probabilityOfExtension`; an adjustment adds `smpAdjustmentType` and
`smpAdjustmentStatus` and is stored under `id/type`. `configuration/currentConfiguration` gives the
metering mode and per resource TQL / TQLLT / TQLUT; `parameters` the SMP parameters (shown grouped
as the Edit SMP Parameters dialog groups them, read only); `smpFlightListUpdate` replaces a
program's flight list. A flight list's TMATs are copied onto the flights (`SmpTmat`) when the flight's
own message has none. `TfdmTtpTests` pins all of it on XML built from the guide.

**Airport information** (seen live): queue lengths are read only under `actualQueueLengths`;
`predictedQueueLengthList/predictedQueueLength` (start, end, airport and per-runway counts) is
TFDM's own predicted queue and is the "Predicted Queue Length" line of the graphs (it used to be
mixed into the actual counts). `currentAirportConfiguration` and
`scheduledAirportConfigurations` give name, id, start, AAR/ADR and per-runway arrival/departure
rates (RAR/RDR); `closures/closureData` gives closures by region (`closedRunways`, read before,
does not exist; closed runways are now runway-region closures). Gridlock notifications carry
TFDM's own text and show as the page's alert banner.

The queue graphs: actual queue length (TFDM, solid cyan) and our taxiing count (dashed, sampled
once a minute by `SampleQueues`, kept 6 h, since TFDM publishes no history) on the past side,
TFDM's predicted queue on the future side, the target queue length (green) and its thresholds
band from the SMP configuration. The runway schedule panel is TFDM's predicted takeoffs per 15
min from ETOT against ADR/4. TMAT delta (movement-area entry minus TMAT) and the share within 5
min summarize compliance; `tmatComplianceWindow` is shown when TFDM publishes it.

**SMP compliance** (`Services/SmpCompliance.cs`, `SmpComplianceTests`; Reporting > MT / MRT
Compliance by Carrier Group) follows the Surface Working Group guide's scorecard definitions
(tables I and II and its Terms and Definitions; the guide is not in the repo). **MT** compliant =
movement-area entry inside [TMAT - lower, TMAT + upper]. **MRT** non-compliant = actual off-block
(AOBT) after TMAT + upper, or movement-area entry before TMAT - lower; compliant otherwise. **Not
Metered** = no TMAT, or SMP exempt. The window is TFDM's `tmatComplianceLowerWindow` /
`tmatComplianceUpperWindow` (or `tmatComplianceWindow`) when published, else the guide's 5-minute
example. A metered flight still at the stand past its window is non-compliant; one inside its
window is not counted yet. Counted over what the queue holds (the departed window, taxiing, metered
gate flights), not history. Carrier groups are ours: mainline plus single-brand regionals, US cargo,
N-numbers as General Aviation; SkyWest, Republic and foreign carriers are Other.

## The Surface Manager overhaul: what is the real system and what is ours

The queue page is laid out as the real TFDM Surface Manager. Only **five real screens** are
published, all CLT, all in the FAA Surface CDM tech talks (SMP Part 1 and 2; not in the repo):
the Airport Configuration grid with its Edit Airport Configuration dialog, Edit SMP Parameters,
Schedule New Airport Configuration, and Add/Edit TMI for an APREQ and for an MIT. Those are
followed closely: the menu bar (System / Workspace / Settings / Tools / Reporting), the Legend and
Search toolbar, the bottom tabs in their real order (Traffic Management Initiatives, SMP Manager,
Airport Configuration, Watch List Viewer), the grid's 19 columns (per-runway cells green
`#004426`, airport-level gray `#808080`, start times DDHHMM, `--` for no value), each dialog's
group boxes and labels, and the palette measured off the screenshots (workspace `#534E48`,
dialog `#524D47`, text `#DFD7CC`, orange panel tabs `#C8702F`). The queue graph uses the User
Guide's Fig 5 colors and legend order; an SMP's own proposed queue is drawn dashed and the title
reads "With SMP" / "Before SMP".

**Ours, because nothing draws them:** the SMP Manager, TMI and Watch List table layouts (their
columns are DOUG fields), the Legend contents, the three reports (shaped after the SWG guide's
Appendix B: SMP table, Runway Departures in its colors, Outbound Taxi/Hold Time with only the
two parts the feed gives), and the Departure Queues and Flight Lists workspaces, which are marked
as ours in italics on the tab bar. **Everything is read only**: Affirm/Reject, Activate, Add and
Remove are drawn disabled, because nothing is written back to TFDM. **EFS (electronic flight
strips) is not built**: the documents name the bays but never draw a strip.

**Unconfirmed on the live feed** (names from the DOUG, shapes assumed): the operating-condition
element on a configuration, `udbPercentageList`, the SMP's `meteredPredictedQueueLengthList` /
`proposedPredictedQueueLengthList`, the TMI fields the dialog shows (`nasElement`, `engineType`,
`apReqMode`, `asOne`, `passback`, `requestingFacility`, `tbfmApreqProgramId`, end time,
producer), and the SMP parameter keys (`smpLeadTime`, `deferralTimeout`, the deicing exemption,
the TMAT compliance window). Each reads as blank when absent. Check `/api/tfdm/debug` on the
first SMP day and tighten the readers to what arrives.
