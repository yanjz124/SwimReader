# Departure Spacing Program (`/dsp/{apt}`)

**A period replica.** DSP was a tower and TRACON tool at the Northeast airports (PHL, EWR, LGA,
JFK) for spacing departures over shared fixes. It is retired: the FAA's TFDM program lists DSP
among the legacy systems TFDM consolidates, with its functions allocated to TFDM, TFMS and TBFM
(CDM program brief "TFDM ... System Consolidation: AEFS, DSP, EFSTS, SMA, ARMT"). The page shows
what the 2017 PHL screen looked like, fed by today's feeds. The home card and the workstation menu
say it is a retired system.

Code: `tools/SwimServer/wwwroot/dsp/` (`dsp.js`, `dsp-model.js`, `dsp.css`), server
`Routes/DspRoutes.cs` (serves the page only). Workstation app `dsp` (Applications > Tower). Node
tests `tests/js/dsp-model.test.js`.

Built 2026-12-21 at the owner's request (item 3 of the replica list: "Yeah let's do all of them").

## Sources

Private library, never committed (see `docs/real-world-references.md`). No DSP manual is in the
folder (FAA JO 6110.66, *Maintenance of the Departure Spacing Program*, is FAA-network only), so
the page follows the owner's photos of the PHL tower DSP touch screen, 4 June 2017, cited by file
name (`TMU Material\Real World Materials\Pictures`):

- **P1** `IMG_20170604_083951.jpg`: the whole screen. Top key row (clock `12:39:50`, Advance
  Flight, Insert, Swap, Gate Hold, Edit Flight, Edit Rwy, a green "No Current Delay" box, a red
  box with a stack-of-strips icon). Second row: the selected flight as `DAL805/354` and runway
  keys `17 8 9L 27L 9R 27R 35 ESC`. Four cream list panes with scroll bars: the flight list
  (`AAL518 R01` yellow, `AAL615 CAF` green ..., `DAL805` black with yellow text), "No Data",
  "Rwy 27L" (`AWI4082 1229 CAF S`, `AAL2028 1229 CAF O`, `RPA4733 1230 R01 P`), "No Data". Over
  them the "DSP Flight Information (on phltwr1)" dialog.
- **P2** `IMG_20170604_083953.jpg` and **P3** `IMG_20170604_083954.jpg`: the dialog close up.
  Columns `DAL805 / MD90/L / 354`, `2211 / P1300 / 280`, `PHL`, route summary
  `STOEN-REEFI-EMI-CSN --KATL`, an empty message box, `Status: P  CSI: R01`,
  `Gate Area: TE  Rwy: 27L`, a 3x3 block of blank keys and text fields; the pit strip below it;
  OK, DISMISS Pit Strip, CANCEL.
- **P4** `IMG_20170604_084831.jpg`: the same dialog for AAL518 (A319/L, T445, `02/1`, P1310,
  370, beacon 1157, `Gate Area: TA`), amended route in red across four lines.
- The FDIO ledger's S17 (`docs/fdio/REFERENCES.md`) is the printed strips of the same flights,
  which settles that `PHLATLPH---` is a coded route name and that the digit after the slash is
  the revision.

## Screen

| Feature | Source | Status | Notes |
|---|---|---|---|
| One 1280x1024 touch screen, scaled to the window | P1 | REAL | The monitor is a 5:4 Elo touch screen. |
| Frame, key, pane and row colors | P1 | APPROX | Matched by eye to the photos (screen glare); not measured. |
| Clock HH:MM:SS, UTC | P1 | REAL | P1 shows 12:39:50 on a photo whose file time is 08:39 EDT, so the clock is UTC. |
| Advance Flight, Insert, Swap, Gate Hold | P1 | GRAYED | Read only: each would change the real departure sequence or hold a flight. Drawn, disabled, with a tooltip. |
| Edit Flight opens the DSP Flight Information dialog for the selected flight | P1 | REAL | P1 shows the dialog open over the lists, Edit Flight dimmed while it is up. A double-click on a row also opens it (OURS, a mouse stand-in for the touch). |
| Edit Rwy and the runway keys | P1 | GRAYED | Read only: assigning a runway changes the real system. The keys are the airport's runway ends from NASR, leading zero dropped (`9L`, `8`, as P1). P1's order (`17 8 9L 27L 9R 27R 35`) is site adaptation; ours is NASR's order. At most eight. |
| Selected flight box `ACID/CID` | P1 | REAL | Empty with no selection. |
| ESC | P1 | APPROX | Ours clears the selection and closes the dialog (also the Esc key). Its real meaning on that row (cancel Edit Rwy) has no use while Edit Rwy is grayed. |
| "No Current Delay" box | P1 | APPROX | Green "No Current Delay" when TFDM reports no departure delay for the field; amber "Delay nn min" from TFDM's departure delay when it does (the photo shows only the green state, so the amber one is ours); grayed blue when the field has no TFDM. The real source of DSP's delay is not documented. |
| Red box with strip icon | P1 | GRAYED | Read as the pit strip printer. No printer here. |
| Flight list (first pane): every proposed departure, alphabetical, ACID and CSI | P1 | APPROX | Real list order looks alphabetical in P1. The flights are SFDPS departure plans within 120 minutes of their proposed time, as the FDIO terminal strips carry them (`/api/fdio/terminal`). A flight leaves the screen when TFDM (runway entry, ATOT) or TDLS (takeoff) says it is airborne. |
| Row color: green CAF, yellow amended (R01...), uncolored before a clearance, black with yellow text when selected | P1 | APPROX | Read off P1: every green row reads CAF, the yellow ones R01. Ours: from TDLS. A PDC or DCL not amended is CAF; each amended one (the PDC's dashed route lead, a DCL's MODIFIED RTE / REVISED) counts one revision, shown R01, R02. A flight with no clearance message yet shows no CSI and no color. DSP's own CSI codes beyond CAF and R01 are not in our sources. |
| Runway panes: "Rwy 27L" header, ACID, list time, CSI, status letter; "No Data" when empty | P1 | APPROX | Three panes. Which runway a real pane shows is set at the position; ours fills them with the runways that have flights, busiest first. Runway from TFDM (actual, assigned, predicted), else the runway TDLS reports at taxi. Order: TFDM departure sequence, else list time. |
| Runway list time (`1229`) | P1 | APPROX | Its meaning is not documented; P1's times are minutes before the clock, close together, on flights in the runway list, so it reads as the time a flight joined the list. Ours: TFDM movement-area entry, else TDLS taxi time, else TFDM estimated departure, UTC HHMM. |
| Status letter (P, O, S) | P1, P2 | APPROX | Meaning not documented. P2 shows P on a flight still before its proposed time. Ours: P before off-block, O after TFDM's actual off-block, S once in the movement area (TFDM, else TDLS taxi). |
| Scroll bars on every pane | P1 | REAL | Native scroll bars, colored to the pane. |

## DSP Flight Information dialog

| Feature | Source | Status | Notes |
|---|---|---|---|
| Title "DSP Flight Information (on {apt}twr1)" | P1 | REAL | Host name follows P1's `phltwr1` pattern for the airport shown. |
| ACID, type/equipment, CID; beacon, proposed time, altitude; departure airport | P2 | REAL | From the SFDPS plan (FDIO strip). Type without the CWT category the FDIO terminal strip adds (P2 reads `MD90/L`). Altitude is the assigned altitude, else the requested one. |
| Route summary `STOEN-REEFI-EMI-CSN--KATL` | P2 | APPROX | Ours: the first four fixes of the filed route (airways, procedures and `./.` left out), `--`, the destination. The real rule is not documented; P2's summary is four fixes long. |
| Message box | P2 | GRAYED | Empty in every photo; no feed carries DSP messages. |
| Status, CSI, Rwy | P2 | APPROX | As in the lists. |
| Gate Area (`TE`, `TA`) | P2, P4 | APPROX | DSP's gate areas are site adaptation (PHL terminals). Ours: the gate TDLS reports at taxi, else TFDM's ramp spot, as given. |
| 3x3 keys and text fields | P2 | GRAYED | Blank in every photo; their function is not in our sources. |
| OK, CANCEL | P2 | REAL | Both close the dialog (nothing here can be edited, so there is nothing to keep or discard). |
| DISMISS Pit Strip | P2 | GRAYED | No pit strip printer. |

## Pit strip

| Feature | Source | Status | Notes |
|---|---|---|---|
| Blocks: ACID, type, TAS (`T471`), CID, `nn/r`; a blank block; the departure block with an up arrow, two small boxes and `KPHL P1300`; a blank block; altitude; route; beacon at top right | P2, P4 | REAL | Laid out from the photos. Values from the SFDPS plan. |
| The number under P2's TAS (`58`) | P2 | GRAYED | Not identified (a sector number on an en route strip would sit there); left blank. |
| `nn/` strip number | P2, P4 | APPROX | A per-printer counter on the real strip; ours numbers flights 01-99 in the order their dialog is first opened. |
| Revision digit after the slash, red on an amended clearance | P2, P4, FDIO S17 | APPROX | The FDIO revision (amendments to the SFDPS plan, none on the first) or the TDLS revision count, whichever is higher; red when TDLS shows an amended clearance. |
| Route block: departure airport, then the route; an amended route in red | P2, P4 | APPROX | Red text is the amended route from the latest amended PDC (the part between dashes) or DCL; the destination follows in black when the amended part does not end with it. Not amended: the filed route in black. The coded route name before `---` (`PHLATLPH`) is not printed: no feed says when a coded route was used (same as FDIO D30). |

## Not built

| Feature | Source | Status | Notes |
|---|---|---|---|
| Departure spacing itself (DSP's sequence of release times over departure fixes) | none | GRAYED | DSP computed it from the TRACON's adaptation; no feed carries it. TFDM's sequence and times stand in where the field has TFDM. |
