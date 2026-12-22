# Airport demand vs capacity (`/tfm/demand`)

The FSM-style bar graph: one airport's arrivals and departures per quarter hour (or per whole
hour) against its AAR/ADR. `GET /api/tfms/demand/{apt}?hours=&back=`, `TfmsDemand.cs`
(`DemandChart` is the pure part, pinned by `DemandChartTests`), page `wwwroot/tfm/demand.*`.
Linked from the home page, and from the TBFM arrival board's header as DEMAND.

**Demand is TFMS's own ETA/ETD**, which exists from the moment a flight is scheduled, hours before
it files or reaches SFDPS. Bars are stacked by how firm it is, and the words TFMS actually sends
decided the split. Measured over 10,298 live flights: PLANNED 4,434, ACTIVE 3,851, COMPLETED 830,
CANCELED (one L) 7, **no status at all 1,176**. There is no SCHEDULED or PROPOSED, so:

| bar | rule |
|---|---|
| landed / departed | a runway arrival (departure) time, or COMPLETED; binned at the **actual** time |
| airborne | ACTIVE, a runway departure time, or no status but a position (HCS track messages that beat the status) |
| filed | PLANNED with a route of flight |
| no flight plan | PLANNED with no route: airline schedule only, about two thirds of PLANNED |

**The past undercounts**: `PurgeStale` drops a TFMS flight 30 minutes after its last message,
so a bin more than about half an hour old holds only what is still retained. The response
carries `pastRetainedMin` and the page says so.

**Planned flights are kept until they go** (`TfmsParked.cs`, 2026-12-22). TFMS sends a planned
flight when something changes, not on a clock. Live, 2,931 PLANNED records had ages spread level
from 5 minutes right up to the 30-minute cutoff, so the purge was discarding flights still due
out, and the demand count an hour ahead held under half the departures that happened. When
`PurgeStale` drops a PLANNED flight, the fields demand uses are parked until it departs, is
cancelled, is 30 minutes past its ETD, or reappears under a new reference. The chart, the GDP and GS
modelers, the airport alerts and the demand recorder count parked flights; sector load, AFP entry
times and the TFM flight list do not (no traversal is kept). Saved to `flight-cache/tfms-planned.json`
every 30 min and on shutdown, since a restart would otherwise lose them. `parkedCount` is in the
TFMS stats.

**Capacity has three sources and none is always there**, so all three are returned and the page
shows them side by side. Auto takes the first real number per side:

- **TFMS** airport configuration (`aptc`): the TMU's own rates and runways. **0 means not set**
  (live: ATL arrRate 0 while TFDM said 132), so it is reported as null.
- **TFDM** AAR/ADR, plus TFDM's **own 15-minute demand forecast**, drawn as dots over the bars.
  It is a different estimate, not a copy: ATL arrivals agreed within one or two flights a bin,
  departures did not (TFDM counted more), and seeing that difference is the point of drawing it.
- **TBFM** AAR, only when restricted: 3600 is its "no restriction" default (see the TBFM section).

A what-if AAR/ADR can be typed in (`?rate=custom&aar=`). Hourly bins drop partial hours at the
window's edges, which would undercount. Clicking a bar lists its flights (shift-click a second bar
for the bins between) in FSM's Flight List window, `tfm/fsm-flightlist.js`: View menu, Group
Flights tree, Sort Flights and Add/Remove Columns, kept inside the list element so they move with
it into a workstation window (`docs/fidelity/fsm.md`). LADD callsigns are
masked as in every other TFMS endpoint.

Above the Bar Graph sits FSM's main window (menu bar, Open Data Set / Map / Search By Callsign /
GDT Mode / IPM Mode / Update / ECR, element buttons APT/E and APT/G, Connected Servers line).
View > Time Line opens `tfm/fsm-timeline.js` (`window.FsmTimeLine`): a column per hour, a row per
minute, an aircraft icon per flight in its Status color; click a minute and Shift+click another
to list those flights. A Time Line or callsign-search selection is `picked.tl` in `demand.js`,
which `renderList` filters by minute instead of by bar.

## FSM breakdowns and the GDP modeler (2026-12-20)

The page is drawn as FSM's bar graph window: save and print icons and 15/30/60 buttons, the
tabs **Status, Arr/Dep Status, Aircraft Category, Carrier, Afix, Dfix, Centers, Control Type**
(the set in every FSM screenshot, 2011 to 2018; there is no User Category tab), a white rate
line (View > ADL AAR Line) and a gold now line, on a gray panel. Arrivals / departures is ours
and lives in the View menu only. Status uses FSM's legend and colors (from real
FSM screenshots): Arrived black, Flight Active red, EDCT Issued brown, Irregular yellow,
Departing green, Past Dept Time dark green (`DemandChart.FsmStatus`). **EDCT comes from SFDPS**
(`runwayTime/controlled`), joined by callsign + origin + destination: TFMS on our feed carries
no control times. Irregular is only TFMS's diversion flag (its negative is `NO_DIVERSION`).
"Arr/Dep Status" here is the older firmness split; what FSM's own tab of that name shows was not
confirmed. Centers is the first (arrivals) or last (departures) center of TFMS's traversal.
Open-ended tabs rank keys over both graphs so a key keeps one color.

`GET /api/tfms/gdp/{apt}?start=HHMM&end=&rates=30/30/36&after=&plus=45&ceiling=&centers=|dist=`
runs `GdpModel`, a simplified RBS++ (FSM v8.4 algorithm appendix): a flight is in the program
if its ETA **or its scheduled arrival** is in the window (Step 1c); exempt are airborne flights,
flights departing before now+plus, flights outside the scope, and flights **scheduled before
the start but delayed into it** (Step 2g, "to avoid double penalty"); slots come from the rate
less the pop-up factor (`popup=2,2,1`, Step 6a) on whole minutes; exempt flights take slots
first by ETA, then the rest by **original** arrival; EDCT = slot minus en route time; a delay
limit (slot minus base ETA, Step 8b) caps delay and leaves the slot free; past the end slots
continue at `after` with later arrivals served first. No compression or substitutions. The page
draws the result by CTA and drafts the proposed advisory in the ATCSCC format (marked as a model).
`GdpModelTests` / `DemandFsmTests` pin it. Written without .NET in the container: CI is the build.

**ETD/ETA prefixes** in the Flight List (ADL spec v14.1 items 7 and 10): `DemandChart.EtdPrefix`
/ `EtaPrefix`. TFMS's etd/eta elements may carry a type attribute (`TfmsFlight.EtdType`/`EtaType`,
raw), counted by `GET /api/tfms/time-types`. Seen live 2026-12-22: etd ACTUAL, PROPOSED, SCHEDULED,
ESTIMATED and METERED (a TBFM release time, the ADL's M); eta ACTUAL, ESTIMATED and SCHEDULED.
ESTIMATED maps to E only for an airborne flight, which is what the ADL's E means. Otherwise the prefix is worked out (A runway departure,
E airborne, P filed route, S schedule only; ETA A / E / C for an EDCT) and drawn in italics. L, T,
N and R need CDM, early intent or reroute state on TFMS's side and are never produced.

**Ground stop modeler** (Program Type GS in the same GDT window): `GET /api/tfms/gs/{apt}?start=&end=|stmts=1400-1500,1400-1530&facilities=&plus=`,
`Services/GsModel.cs`, pinned by `GsModelTests`, after FSM v8.4 C.5.7. A stop holds
**departures**: a flight is covered when its ETD is in [t0, t1]; it is exempt when its departure
time (its EDCT if it has one, else its ETD) is before now + plus (FSM's GS default is 0),
when it is airborne, when neither its departure center nor its departure airport is in the
facility list, or when it was scheduled to arrive before t0 and is delayed into the stop. The rest
get new ETD = t1 + 1 minute and CTA = new ETD + en route time. Up to four statements (late start /
variable release) are sorted by end, so the latest release wins. Not modeled: user-category
filters, specific exemptions, the purge of previously controlled flights.
The draft advisory follows the "GS Advisory - Proposed" layout (Advisories and General Messages
v1.3). The response is shaped like the GDP one (`type: "GS"`), so the page draws it the same way.

## GDP revisions and Include Only Options (2026-12-21)

**A GDP run over flights that already hold EDCTs is a revision** (FSM v8.4 C.3, the slot-ID
rules). `GdpModel.Flight.Ctd` is the EDCT from SFDPS (`EdctFor`); such a flight is previously
controlled: included when its ETA is after the start even past the end (Step 1c-ii), exempt by
departure time on its **CTD** (2b), its **old CTA** (EDCT + ETE) is its schedule for the
double-penalty test (2g), and it is rationed in **Q2 by that old slot time, ahead of Q3** (never
controlled, by schedule). Its earliest arrival and its delay are measured from its base
departure: TFMS usually moves the ETD to the EDCT, so the ETA already carries the old delay,
and using it would make every revision look delay-free. Base departure is TFMS
`OriginalDeparture` when that is earlier than the ETD (`DemandFlight.OrigDep`). Whether
`OriginalDeparture` is gate or wheels time on the live feed has not been checked.

**Control element is guessed.** SFDPS carries an EDCT but not which program issued it. A flight
on a TFMS FCA flight list (`TfmsBridge.FcaFor`) is taken as an AFP's and goes in Q3 by its CTA
(C.3 Step 3c-b, `Flight.OtherElement`); any other EDCT on a flight to this airport is taken as
this airport's slot.

**Include Only Options** (`ProgramFilter`, `afix=`, `actype=JET|PROP`, `carrier=` on both
`/api/tfms/gdp` and `/api/tfms/gs`): the GDT Setup group from the 2012 refresher p. 10. A flight
that does not fit is not demand and gets no EDCT; under a GDP one that would have been exempt
still takes a slot that is then thrown away (C.3 Step 1e and 8a-i), shown as "not included,
holds its slot". Jet is TFMS engine class J, prop is T or P; an unknown class fits neither.
Carrier is matched against the TFMS airline (or the callsign prefix), not a major carrier: there
is no regional-to-major table here, so `DAL` does not catch `SKW` flying for Delta. The draft
advisories carry the matching FLT INCL lines (GDP 10a-d, GS 7a-c).

## AFP modeler (2026-12-21)

Program Type **AFP - DAS** in the same GDT window: `GET /api/tfms/afp/{fcaId}?start&end&rates&after&plus&ceiling&centers&exarr&popup&actype&carrier`.
FSM v8.4 C.4 is the GDP algorithm with the element's entry time in place of the arrival, so the
route feeds `GdpModel.Run` entry times (ETA = ENTRY, OrigArr = scheduled entry = original
departure + entry offset, ETE = ENTRY - ETD). What C.4 adds is in `Services/AfpModel.cs`: exempt
arrival airports, and **exempt by control element** for a flight already held by an airport GDP
or another FCA's AFP (its slot is used up, as Step 7a removes it), via
`GdpModel.Flight.ForcedExempt`. Control element comes from TFMS's FCA flight lists
(`TfmsBridge.FcaFor`): an EDCT on no list is taken as an airport program's.

**Entry times** (`TfmsBridge.FcaEntries`, `TfmsAfp.cs`): TFMS's own `entryTm` when the area has a
TFMS flight list (`fxaFlightData`), else `AfpModel.EntryTime`, the first crossing of the TFMS
traversal waypoints (seconds after `TraversalBase`) into the polygon or across the line,
interpolated. Planar lon/lat scaled by cos(lat); fine for a crossing. **The altitude band is not
applied** (the traversal has no altitudes), so a high-altitude FCA over a busy terminal counts
the low traffic too. The response says how many entries came from each source.

**Live, 2026-12-22, the two sources never meet.** Our feed carries flight lists only for ARTCC FEAs
(222 of them) and shapes only for the Command Center's and SDI's areas (139), with no id in both. So
every AFP run uses route crossings (FCA016: 286 entries, about half a second), and no EDCT is ever
matched to an AFP: the control element and RT-FSA's AFP label stay unproven until an AFP's list shows
up. A flight on several areas has one `fxaFlight` each; `FxaFlightFor` picks the area's own (it took
the first for all of them). Many areas stay up for days, so a default program ends with the area
only within 24 h, else after four hours (it used to answer "program longer than 24 h").

An FCA has no capacity on the feed, so with no rate the model
runs at the demand's own hourly average and the page says so.
