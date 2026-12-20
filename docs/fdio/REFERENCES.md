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

TI 6110.111 (FDIO) covers maintenance only and gives nothing for the display.

## What follows a source

| Part | Source | Notes |
|---|---|---|
| En route strip blocks and their contents | S1, S3 | Layout and print conventions from S3's figure |
| Terminal departure blocks (ID, type, CID, beacon, P-time, requested altitude, route, remarks) | S2 TBL 2-3-4 | |
| Terminal arrival blocks (no route; coordination fix or destination, ETA) | S2 TBL 2-3-3 | Owner confirmed arrivals without routes are right |
| Revision number reprint on amendment | S1 block 2, S3 | Counted by the server (D6) |
| Departure time written in block 10 (terminal) / 18 (en route) by `DM` | S1, S2 | |
| `TD` test strip | S4 | |
| Command forms SR, FP, AM, DM, TD | S7 | |
| Print about 20-30 min ahead | S5 | Exact lead is adaptation (D4) |

## Deviations

| # | What | Why | Reason type |
|---|---|---|---|
| D1 | Terminal strips look like vNAS vStrips (off-white paper, lavender holders in black bays, `ORIG ... ***DEST` route lines, 3x3 boxes, Code 39 barcode of the CID) instead of the green paper of S4 | Owner's choice (2026-12-20); vStrips is the current reference controllers use on VATSIM | Owner decision, newer reference |
| D2 | Strip font is vFSP's `Printer.ttf` (Regular only), falls back to Consolas; pen notes in Shantell Sans | Owner's choice. `Printer.ttf` has no license, so it is kept out of git and copied by hand to the Pi | Owner decision |
| D3 | Strips are 8 x 1 in (8:1), scalable 50-200%. A real terminal strip is 8 x 1 5/16 in | Owner asked for 8 x 1 in | Owner decision |
| D4 | Print lead times default to 30 min and can be changed in POSITION | ERAM's DSPI/ISPI/ESPI intervals are site adaptation and not published | Missing data |
| D5 | En route strips post at the first TFMS route fix inside the sector (else the last fix before entry), one strip per sector | ERAM's posting fixes are adaptation and not on SWIM | Missing data |
| D6 | Revision numbers start at 1 after a server restart, and an amendment between two polls counts once | SWIM carries no strip revision; we count changes ourselves | Missing data |
| D7 | Arrival coordination fix is TFMS's arrival fix, else the destination at ETA | Allowed by S2 TBL 2-3-3 block 8; no other source names the fix | Missing data |
| D8 | Beacon code order: SFDPS assigned, else TFMS, else the TDLS PDC's code (within 6 h, same destination) | S10: ERAM assigns about 30 min before P-time and the PDC carries it, but SFDPS publishes it only after takeoff. Without a PDC the box stays blank rather than invented | Missing data |
| D9 | Departures from airports without PDC show no beacon code before takeoff | Same as D8; nothing on our feeds has it earlier (being measured further) | Missing data |
| D10 | `HM`, `PR`, `RF` answer "NOT AVAILABLE IN THIS SIMULATION" | There is no host computer to send them to | Missing system |
| D11 | `FP`, `AM`, `DM` change only this browser's strips; nothing is sent back | Read-only feeds | Missing system |
| D12 | CRT look and reply wording (`ACCEPT`, `REJECT - FLID NOT STORED`, `REJECT - FORMAT`) are approximations | No source gives the exact FDIO CRT text | Missing data |
| D13 | ATCSCC advisory tickets print on the strip printer for the position's airports or ARTCC | Owner asked for it; the real routing of advisories to an FDIO printer is not documented in our sources | Owner decision |
| D14 | Overflight strips (TBL 2-3-5) and blocks 29/30 (transfer of control) are not built | Not yet done | Not built |
| D15 | A tap anywhere on the terminal focuses its command line; input is 16 px on touch | Usability in a browser on iOS (owner uses the iOS app) | Platform |

When a deviation is removed or a new one is added, update this table in the same change.
