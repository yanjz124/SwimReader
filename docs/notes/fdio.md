# FDIO strip printer and terminal (`/fdio`)

**Every strip field, command and visual is traced to its real-world source in
`docs/fdio/REFERENCES.md`**, with each deviation and its reason. Update it with any FDIO change.

Flight progress strips as an FDIO printer puts them in front of a tower, TRACON or center sector,
plus the FDIO keyboard/CRT. `Routes/FdioRoutes.cs` (joins the feeds), `Services/FdioStrips.cs`
(the rules, pure, pinned by `FdioStripsTests`), page `wwwroot/fdio/`. `GET /api/fdio/terminal?apts=`
(departure and arrival strips, `?dep=`/`?arr=` leads), `/api/fdio/enroute?fac=&sec=` (`?lead=`),
`/api/fdio/flight?flid=` (one strip for SR). Strips, bays, pen notes and local amendments live in
`localStorage['fdio.v1.{position}']`; nothing is written back to the server.

**Sources.** Block layout and contents: FAA JO 7110.65 2-3-2 (en route, TBL 2-3-1, Fig 2-3-2) and
2-3-4 (terminal arrivals TBL 2-3-3, departures TBL 2-3-4). The en route print (inverse AID, slashed
zeros, `T468 G555`, strip/revision `05/2`, raised minutes in block 15) follows the ERAM strip in
TI 6110.100 Fig 1-20. The terminal paper (pale green, pre-printed boxes, OCR style) and the `TD`
test strip follow a photo of a real FDIO test strip in the user's local reference folder (not in
the repo, never commit it). FDIO command forms (SR, FP, AM by field name or NAS field number
03-11, DM, TD) come from training flashcards and the eATS manual; HM, PR and RF are recognized
and answered as not available, since there is no host to send them to.

**Approximations, all on purpose:**
- **When a strip prints is site adaptation** (ERAM's DSPI, ISPI, ESPI intervals) and is not
  published. Defaults are 30 min before the proposed time (TFMS ETD), the coordination fix, or
  the posted fix, and the page lets the user change them.
- **En route strips post at the first TFMS route fix inside the sector** (else the last one
  before entry); real ERAM posts at adapted fixes, which SWIM does not carry. One strip per
  sector, not one per posted fix.
- **Arrival coordination fix** is TFMS's arrival fix, else the destination at ETA (TBL 2-3-3
  block 8 allows "coordination fix or destination airport").
- **Revision numbers** are counted by the server per flight over type, beacon, TAS, altitudes,
  route and remarks, and only when a strip is requested, so an amendment between two polls
  counts once. A restart starts them at 1 again.
- Overflight strips (TBL 2-3-5) and blocks 29/30 (transfer of control) are not built.
- **Terminal strips look like vNAS vStrips, not the paper** (user's choice). A real strip is 8 in
  by 1 5/16 in (6.1:1) and vStrips' are 7.3:1, but the user asked for 8 in by 1 in, so a strip is 8:1, 768x96 px at 100% (8 in at CSS's 96 px/in), scaled 50-200% with the STRIP SIZE -/+ buttons in the top bar (there, not on the printer, because the printer panel resizes with the strips and the buttons moved under the cursor) (`--sw`, `localStorage['fdio.scale']`); positions are percentages and type a share of the width, so everything scales together. The 3x3 boxes run to the strip's right edge. The
  terminal layout was measured off a vStrips departure strip: ID / type / CID with a barcode,
  beacon / time / altitude, `KBOS KTPA`, three route lines (`ORIG ... ***DEST`, remarks after a
  circle on the third line when the route leaves room), and a 3x3 box grid; off-white paper and
  lavender holders in black bays. The barcode is Code 39 of the CID (CID BARCODE setting turns it
  off). Arrivals keep the FAA arrival content (no route). Airports
  print as filed ICAO (`origIcao`/`destIcao` on the API). En route strips keep the ERAM layout.
- **What prints is a setting** (POSITION dialog): departure strips, arrival strips, ATCSCC
  advisories. Advisories come from `/api/tfms/advisories` once a minute and print as a ticket as
  long as the text when their element, center or text names one of the position's airports (or
  its ARTCC). At sign-on only advisories issued in the last 15 minutes print.
- **Fonts are vFSP's** (vfsp-alpha, the user's Zebra strip printer tool): `font-install/Printer.ttf`
  ("Flight Strip Printer", its 0 is already slashed and its euro sign is the remarks circle) and
  Shantell Sans for pen notes. Printer.ttf has no license statement, so it is gitignored and copied
  by hand to `wwwroot/fdio/fonts/strip.ttf` on the server (`fonts/README.md`); without it the page
  falls back to Consolas and draws the slashed zero and circle itself (`stripFont` in fdio.js).
  Shantell Sans (OFL) loads from Google Fonts. vfsp-alpha's ZPL templates (203 x 1624 dots, 1 x 8
  in at 203 dpi) are a second layout reference; they print no barcode.
- **A departure strip's beacon code comes from its PDC until SFDPS has one.** Measured 2026-12-20
  over 11,367 departures: ERAM assigns the code about 30 min before the proposed time (the TDLS PDC
  carries the same code 98.5% of the time, median 29.9 min before P-time), but SFDPS publishes it
  only when the flight departs (median 0.5 min after takeoff). So the strip takes SFDPS's assigned
  code, else the newest TDLS clearance's (`FdioStrips.PdcBeacon`: within 6 h, same
  destination, not used up by a later takeoff). At an airport without PDC the box stays blank until
  departure rather than invented.
- **A late beacon code is written into the printed strip, not reprinted** (`FdioStrips.BeaconFilledIn`
  keeps the revision when the only change is blank to a code; the page fills every printed copy).
  Measured 2026-12-20: TFMS carries no beacon code on our subscription (so it left the fallback),
  STARS/TAIS publishes a departure only from liftoff, and ASDE-X has the squawk while the aircraft
  taxis, so the order is SFDPS, PDC, then ASDE-X (`FdioStrips.SurfaceBeacon`, discrete, under 60 s).
- A strip gets the 7110.65 deletion "X" (2-3-1; the .65 has no whole-strip strike, it says to remove strips no longer needed) when a higher revision of the same flight prints, and 2 min after the server stops listing a flight it had listed, except departure strips, which just stay (owner's call). Setting CROSS OUT DONE STRIPS; CLEAR ALL empties tray and bays, with one UNDO.
- **A proposed plan outlives the 60-minute purge** (`FlightRetention.KeepProposed`): SFDPS sends nothing between filing and takeoff, so a flight filed early or delayed at the gate was purged while still on the ground and its strip lost the late PDC code (JIA5530, PHL, 2026-12-20). Kept until 3 h past the proposed time (8 h idle cap), and the departure strip stays listed as long (`FdioStrips.DepKeepMin`).
- A click or tap anywhere on the terminal focuses its command line (in the tap handler, so iOS
  raises the keyboard), unless text is selected; the input is 16px on touch so iOS does not zoom.
- The CRT look and the exact response wording (`ACCEPT`, `REJECT - FLID NOT STORED`,
  `REJECT - FORMAT`) are approximations. FP, AM and DM are local to the browser.
- **Apple Pencil ink** (owner 12-24, ledger D30): `pointerType === "pen"` on a strip writes ink
  (capture-phase listeners stop the drag code from seeing it); fingers keep hold-and-drag and the
  menu. iPad Safari pans under a Pencil unless its `touchstart` (`touchType === "stylus"`) is
  cancelled, and that is done only for the stylus touch, so a finger still scrolls the bays. Strokes
  live in `st.ink[id]` in an 800x100 box, are redrawn as an SVG on each render, and `persist()`
  drops ink whose strip is gone. If a bay re-renders mid-stroke, the stroke carries on on the new
  copy of the strip. Write only (owner: reprint to fix a mistake). Double-tap and squeeze are not
  available to web pages anyway.
