# FDIO: real-world sources and deviations

Every part of `/fdio` (strip printer, strip bays, FDIO terminal) is listed here with the real
document it follows and, where it does not follow one, why. Rule from the project owner: a
replica follows its real-world reference unless there is a good reason not to, such as data the
feeds do not carry or a newer, better reference, and every such case is written down.

The source documents are not in this repo and must not be committed (see
`docs/real-world-references.md` for where they are kept).

## Sources

| Id | Document | Used for |
|---|---|---|
| S1 | FAA JO 7110.65, 2-3-2 "En Route Data Entries", TBL 2-3-1, Fig 2-3-2 (FAA Form 7230-19) | En route strip blocks |
| S2 | FAA JO 7110.65, 2-3-4 "Terminal Data Entries", TBL 2-3-3 (arrivals), TBL 2-3-4 (departures) | Terminal strip blocks |
| S3 | TI 6110.100 ERAM R-Position User Manual, Fig 1-20 | Printed ERAM strip: inverse AID, slashed zeros, `T468 G555`, strip/revision `05/2`, raised minutes in block 15 |
| S4 | Photo of a real FDIO test strip ("Blank Terminal Flight Strip.jpg", owner's reference folder) | `TD` test strip, terminal paper |
| S5 | STARS LITE TI 6191.620 2.15 | FDIO prints flight plans about 20 min ahead |
| S6 | N90 and ZNY SOP strip pages (owner's folder) | Strip marking practice |
| S7 | FDIO command flashcards (Quizlet set 519138880) and the eATS manual (`docs/eats-computer-commands.md`) | Command forms SR, FP, AM (by name or NAS field 03-11), DM, HM, PR, RF, TD |
| S8 | vNAS vStrips documentation and a vStrips screenshot from the owner | Terminal strip look (owner's choice, see D1) |
| S9 | vFSP (vfsp-alpha) install on the owner's PC: `Printer.ttf`, ZPL templates (203 x 1624 dots) | Strip font and a second layout reference (owner's choice, see D2) |
| S10 | Measurement on the Pi, 2026-12-20, 11,367 departures | When the beacon code becomes available (D8) |
| S11 | Second measurement on the Pi, 2026-12-20: TFMS (~14,500 flights x 30 polls), TAIS (69 watched departures, 243 recorded departures at A80/N90/PCT), ASDE-X (31 taxiing departures at ATL/ORD/DFW/CLT/DEN) | Which other feeds carry the code before takeoff (D8, D9, D16) |
| S12 | Owner's photo of real FDIO strips (2026-12-21), including two TMU advisory strips ("ATTN OS/CIC/SCTRS/TWRS.  TMU ADVSY NO. 08 ... TMU241611TD") | Advisory strip layout (D13) |
| S13 | Owner's second, clearer photo of real FDIO strips (2026-12-21): departure strips for DAL513 (`F/A320/L`, KDCA to KATL), N101GH and N70CH (`H/E55P/L`), two general information strips (`GI E2 ATTN OS/CIC/SCTRS/TWRS. ...`), and three one-line flight plan readouts (`385 N70CH E55P/L 5367 452 KILM D1619 310 KILM..WALLO..ESTER..TYI..NEAVL.DUCXS5.KRIC/1656`) | Type block with the CWT category (D22), block 8 = departure airport only, route block from the departure airport to the destination, no barcode, `GI E2` heading and one-space continuation indent on advisory strips (D13), readouts (D23) |
| S14 | FAA JO 7360.1 Appendix A (Aircraft Type Designators), CWT category per type, as tabled in `src/SwimReader.Server/AdsbFi/RecatLookup.cs` | Category letter in the terminal type block (D22) |

TI 6110.111 (FDIO) covers maintenance only and gives nothing for the display.

## What follows a source

| Part | Source | Notes |
|---|---|---|
| En route strip blocks and their contents | S1, S3 | Layout and print conventions from S3's figure |
| Terminal departure blocks (ID, type, CID, beacon, P-time, requested altitude, route, remarks) | S2 TBL 2-3-4, S13 | Block 8 prints the departure airport only (TBL 2-3-4 block 8, and every departure strip in S13); the route block runs from the departure airport to the destination, words separated by spaces (`KDCA CLTCH3 FLASK OZZZI1 KATL`) |
| Terminal arrival blocks (no route; coordination fix or destination, ETA) | S2 TBL 2-3-3 | Owner confirmed arrivals without routes are right |
| Revision number reprint on amendment | S1 block 2, S3 | Counted by the server (D6) |
| Departure time written in block 10 (terminal) / 18 (en route) by `DM` | S1, S2 | |
| `TD` test strip | S4 | |
| Command forms SR, FP, AM, DM, TD | S7 | |
| Print about 20-30 min ahead | S5 | Exact lead is adaptation (D4) |

## Deviations

| # | What | Why | Reason type |
|---|---|---|---|
| D1 | Terminal strips look like vNAS vStrips (off-white paper, lavender holders in black bays, 3x3 boxes) instead of the green paper of S4. Since S13 the route block follows the real strips (no `***` before the destination) and the Code 39 barcode of the CID is off by default (CID BARCODE in POSITION turns it on); real strips print none | Owner's choice (2026-12-20); vStrips is the current reference controllers use on VATSIM. S13 shows real departure strips on both white and green paper | Owner decision, newer reference |
| D2 | Strip font is vFSP's `Printer.ttf` (Regular only), falls back to Consolas; pen notes in Shantell Sans | Owner's choice. `Printer.ttf` has no license, so it is kept out of git and copied by hand to the Pi | Owner decision |
| D3 | Strips are 8 x 1 in (8:1), scalable 50-200%. A real terminal strip is 8 x 1 5/16 in | Owner asked for 8 x 1 in | Owner decision |
| D4 | Print lead times default to 30 min and can be changed in POSITION | ERAM's DSPI/ISPI/ESPI intervals are site adaptation and not published | Missing data |
| D5 | En route strips post at the first TFMS route fix inside the sector (else the last fix before entry), one strip per sector | ERAM's posting fixes are adaptation and not on SWIM | Missing data |
| D6 | Revision numbers start at 1 after a server restart, and an amendment between two polls counts once | SWIM carries no strip revision; we count changes ourselves | Missing data |
| D7 | Arrival coordination fix is TFMS's arrival fix, else the destination at ETA | Allowed by S2 TBL 2-3-3 block 8; no other source names the fix | Missing data |
| D8 | Beacon code order: SFDPS assigned, else the TDLS PDC's code (within 6 h, same destination), else the squawk ASDE-X sees on the taxiing aircraft at its origin (under 60 s old, discrete codes only) | S10: ERAM assigns about 30 min before P-time and the PDC carries it, but SFDPS publishes it only after takeoff. S11: TFMS carries no code on our subscription (dropped from the order), STARS/TAIS publishes a departure only from liftoff, ASDE-X has the reported squawk while taxiing (matched the PDC 27 of 29). Without any of these the box stays blank rather than invented | Missing data |
| D9 | Departures from airports without PDC show no beacon code until the aircraft taxis (ASDE-X airports) or takes off (elsewhere) | S11: nothing else on our feeds has the code 30 min before P-time | Missing data |
| D10 | `HM`, `PR`, `RF` answer "NOT AVAILABLE IN THIS SIMULATION" | There is no host computer to send them to | Missing system |
| D11 | `FP`, `AM`, `DM` change only this browser's strips; nothing is sent back | Read-only feeds | Missing system |
| D12 | CRT look and reply wording (`ACCEPT`, `REJECT - FLID NOT STORED`, `REJECT - FORMAT`) are approximations | No source gives the exact FDIO CRT text | Missing data |
| D13 | ATCSCC advisories print on the strip printer for the position's airports or ARTCC, as strips: same size and paper as a flight strip, no format lines, the text typed across in the strip font, upper case, headed `GI E2 ` with every later line indented one space (S13; what `E2` stands for is not in our sources, it is copied as printed), three lines to a strip at the flight-strip line positions, wrapped at word boundaries to 64 characters (the photo wraps between 62 and 69). A longer advisory continues on the next strips. The same text under a second key (a TFMS refresh, or the issued and composed copies) prints once | Layout from S12. Which advisories reach an FDIO printer, and how a message longer than one strip prints, are not in our sources; the advisories here are ATCSCC ones from TFMS (the photo's are local TMU messages), and composed program advisories carry our composed text (see the advisories page) | Real source for the layout; owner decision for routing; APPROX for continuation |
| D14 | Overflight strips (TBL 2-3-5) and blocks 29/30 (transfer of control) are not built | Not yet done | Not built |
| D16 | A beacon code that arrives after the strip printed is written into the printed strip (tray, bays, held strips); it does not print a new strip or bump the revision. A changed code is still an amendment | The real FDIO prints with the code already assigned (S10), so a late code is our feed's delay, not an amendment. Owner's request (2026-12-20) | Missing data, owner decision |
| D17 | A strip gets an "X" corner to corner in pencil when a higher revision of the same flight's strip prints (an SR reprint at the same revision does not), and 2 min after the server stops listing its flight (landed, cancelled, out of the sector). Departure strips are never marked for leaving the list. CROSS OUT DONE STRIPS in POSITION turns both off | JO 7110.65 2-3-1 defines no whole-strip strike: strips no longer needed are removed, and an "X" deletes an item without erasing it. The "X" is that deletion mark applied to the whole strip; SWIM has no strip-done signal. Owner's request (2026-12-20) | Owner decision, APPROX |
| D18 | CLEAR ALL (with one UNDO) empties the tray and bays at once | Ours; a real position pulls strips one at a time. Owner's request (2026-12-20) | Owner decision |
| D19 | Bays (departures, arrivals) sit side by side as vertical columns; a double-click writes a pen note in the printed box it lands in (terminal: the 3x3 boxes and the cells of the frame) | Bay arrangement is a desk layout, not in the FAA forms. Owner's request (2026-12-21) | Owner decision |
| D20 | A terminal strip (departure or arrival) gets no new revision when only the altitude changes; the printed strip keeps its altitude and the controller writes the new one by hand. Route, type, beacon, speed, requested altitude and remarks still reprint. En route strips still reprint for altitude | JO 7110.65 2-3-1a: "Write the new altitude information immediately adjacent to it and within the same space." Neither 7110.65 nor the FDIO manual (TI 6130.6, PC/RCU maintenance) says which amendments print a new terminal strip; the ZNY SOP shows a route amendment printing to the tower. Owner asked for the .65 (2026-12-21) | Real source, APPROX |
| D21 | A beacon code from a PDC or from ASDE-X goes on a strip only when it is shown to be the same leg: the PDC is at the flight's departure airport, names its destination (element or body), and was issued within 3 h of the flight's proposed time (else 6 h of now); the ASDE-X track carries the flight's SFDPS GUFI or its departure and destination airports. A track or clearance that says neither is not used | Owner's rule (2026-12-21): an inbound or another leg under the same callsign must never give its code. No real FDIO does this matching (ERAM has the code itself); it exists because we fill the code from other feeds | Owner decision |
| D22 | The terminal type block leads with the consolidated wake turbulence category: `F/A320/L`, `H/E55P/L` (category / type / equipment suffix). A type JO 7360.1 does not list prints with no category. En route strips keep the heavy/super prefix of TBL 2-3-1 block 4 | S13 shows the category on every real departure strip, and both match S14 (A320 = F, E55P = H). Our copy of 7110.65 TBL 2-3-4 block 3 was not rechecked for a CWT prefix; the photo is the evidence used. The en route strip was not in the photo | Real source |
| D23 | The one-line flight plan readouts in S13 (CID, ID, type/suffix, beacon, TAS, departure airport, `P` or `D` time, altitude, route in NAS form ending `/ETE` or `/ETA`) are not printed | S13 shows the format but not what made the printer print them (a request, a departure, an amendment); nothing is built until that is known | Not built, missing data |
| D24 | Strip handling with a mouse: click posts a tray strip or highlights a bay strip, Alt+click pulls a strip, right-click opens a strip menu (post or move to a bay, move to top, write in a box, erase notes, cross out or remove the X, delete), drag moves a strip between bays or onto a trash bin at the top right. A hand-removed X stays off | A real position pulls and moves paper strips by hand; nothing in the FAA documents describes an on-screen equivalent. Owner's request (2026-12-21): Alt+click to delete, right-click for menus, a trash bin to drag onto | Owner decision |
| D25 | Strip handling by touch: tap as a click; press and hold, then drag, to move a strip; press and hold and let go for the strip menu (which also holds Delete and Write in this box, in place of Alt+click and double-click) | Same reason as D24; browser drag and drop does not work by touch. Owner asked for the page to work on an iPad (2026-12-21) | Owner decision |
| D26 | ONE BAY view (default on touch screens): one panel at a time, full screen, with tabs for the printer, each bay and the terminal, each tab showing its strip count; dragging a strip onto a bay tab drops it there, and holding over the tab opens it | Desk layout for an iPad, not in the FAA forms. Owner's request (2026-12-21) | Owner decision |
| D27 | Position settings AUTO POST TO BAYS (off by default: new flight strips go straight into their bay), DELETE CANCELLED STRIPS (on: a flight SFDPS marks CANCELLED has its strips pulled from tray and bays; the server lists the cancelled strip keys, and a refiled copy still listed is not pulled), SORT BAYS BY TIME (on: a strip posted to a bay goes in at its event time, earliest on top; strips without a time stay put) and a SORT BY TIME button | A real position posts, orders and pulls strips by hand (7110.65 2-3-1). Owner's request (2026-12-21) so strips do not pile up | Owner decision |
| D15 | A tap anywhere on the terminal focuses its command line; input is 16 px on touch | Usability in a browser on iOS (owner uses the iOS app) | Platform |

When a deviation is removed or a new one is added, update this table in the same change.
