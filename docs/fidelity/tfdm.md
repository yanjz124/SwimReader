# TFDM Surface Manager (`/tfdm/{apt}/queue`)

Code: `tools/SwimServer/wwwroot/tfdm/queue.*`, `taxi-seq.js`, `TfdmQueue.cs`, `TfdmTtp`.

Sources: **UG** = FAA TFDM User Guide (Mar 2024); **DOUG** = TFDM Data Operational User Guide;
**SWG** = Surface Working Group guide; **TT** = Surface CDM SMP tech talks Part 1 and 2 (the only
five real Surface Manager screens, all CLT).

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Title bar, menu bar, Legend / Search toolbar, palette | TT screens | REAL | |
| Bottom tabs TMI, SMP Manager, Airport Configuration, Watch List | TT | REAL | |
| Departure Queues and Flight Lists workspaces | none | OURS | Marked in italics on the tab bar. Runway cards run full width until two fit at 920 px each (owner asked for full width on iPad, 2026-12-24) |
| Airport Configuration grid (19 columns) and Edit dialog | TT | REAL | Op Cond, Blocking, RDR Acc, RwyUDB omitted (not in the feed) |
| Edit SMP Parameters, Schedule New Configuration, Add/Edit TMI | TT | REAL | Read only |
| Queue graph colors and legend | UG Fig 5 | REAL | |
| Terms IOBT/EOBT/TOBT/TMAT/ETOT/EXOT | UG 5.1 | REAL | |
| Demand per runway in each runway's header | DOUG `runwayDemands` | OURS | Placement ours; TFDM's own forecast counts, every interval on hover |
| Ramp transit, spot to queue and queue wait (hover on EXOT, Watch List fields, columns on `/tfdm/{apt}`) | DOUG `departureTaxiTime` | OURS | Placement ours; the terms and values are TFDM's |
| SWIM element paths | DOUG | REAL | SMP paths unconfirmed live (no SMP seen yet) |
| SMP Manager, TMI, Watch List table layouts | DOUG fields | OURS | No real screen draws them |
| Reports (SMP, Runway Departures, Taxi/Hold) | SWG App. B | APPROX | Only the parts the feed gives |
| MT / MRT compliance | SWG tables I-II | REAL | Carrier groups ours |
| Affirm / Reject / Activate / Add / Remove | UG | GRAYED | Read only |
| Electronic flight strips | UG | GRAYED | Not built; no real strip drawing exists |
| Taxi sequencer | vatflow, JO 7110.65 | OURS | Not a TFDM function; aid ported from vatflow with credit |
