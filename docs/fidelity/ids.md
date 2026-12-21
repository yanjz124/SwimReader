# Tower information display (`/ids/{apt}`)

**Shelved 2026-12-21** at the owner's request ("let's shelf it, just deactivate the page but keep
the code"). `IdsRoutes.Shelved` is true: `/ids`, `/ids/...` and `/api/ids/...` answer 404 (static
files included), the routes are not registered, the home card is commented out and the
workstation's Applications > Tower menu no longer lists it. The code, this ledger and the tests
stay. To restore: set `Shelved` false, uncomment the card in `home/index.html` and put
`['Information Display (IDS)...', () => launch('ids')]` back in the Tower menu in `tfmws/ws.js`.
Open asks at the time of shelving, not started: FREQS, EQUIP, CHARTS, WAKE and APCHs/SIDs pages,
and showing the departure ATIS letter beside the arrival one at split-ATIS fields (today the big
letter is the combined, else arrival, broadcast; the departure text only feeds runways and NOTAMs).

Code: `tools/SwimServer/wwwroot/ids/` (`ids.js`, `ids-model.js`, `ids.css`), server
`Routes/IdsRoutes.cs` (page, `GET /api/ids/{apt}`: time zone and default satellites).
Workstation app `ids` (Applications > Tower).

Sources (private library, never committed; see `docs/real-world-references.md`). No FAA manual
for IDS, ERIDS or NIDS is in the folder, so the page follows photos of fielded screens, cited by
file name (`Real World Materials\Pictures\NIDS - ERIDS`):

- **Primary**: the ERIDS tower home page `BUR.png` (layout, colors, panel names, page buttons).
  `SAN.png` and `IAH.png` are the same system at other towers.
- **Secondary**: `IAH.png` (RVR table columns), `SCT-BUR.png` / `SCT-SAN.png` (TRACON version),
  the PHL NIDS walk-through `IMG_20170604_155815.jpg` onward, and the IDS4 pages
  `FullSizeR (1).jpg`, `FullSizeR (2).jpg`.

Built 2026-12-21 at the owner's request ("We can make a NIDS/ERIDS sim too"). Most of a real
display is typed in by the facility (binders, phone lists, timers, special info); none of that is
in any feed, so those controls are drawn and grayed. Everything shown is live data.

## Screen

| Feature | Source | Status | Notes |
|---|---|---|---|
| 1600x900 single screen, scaled to the window | `BUR.png` | REAL | Kiosk-style fixed layout. |
| System bar: File / User / Tools / Help, user and workstation id, icon toolbar, message line with View / Ack, HH:MM:SS clock | `BUR.png` | APPROX | Clock is UTC (the photo's zone is not stated). Toolbar icons are drawn grayed: their functions are not identified. Message line stays empty and View / Ack are grayed: no feed carries IDS messages. User id and workstation id are ours. |
| File > Open Airport, Satellite Airports, Quit | none | OURS | A real IDS is set up for one facility; choosing the airport is needed because ours serves any field. |
| User and Tools menu items | none | GRAYED | Local IDS functions (log off, edit panels, timers) are not simulated. |
| Facility title bar | `BUR.png` | APPROX | Built as "{NASR airport name} AIR TRAFFIC CONTROL TOWER"; the real title is adapted text. Shrinks its letter spacing to fit. |
| Airport id and large ATIS letter | `BUR.png` | REAL | ATIS letter from D-ATIS (TDES), combined or arrival broadcast. |
| Red banner beside the ATIS letter | `BUR.png` | APPROX | The photo shows a red banner with no text; its meaning is not documented. Ours turns red with the field's own GS / GDP / AFP from TFMS, otherwise shows the D-ATIS runway-use text on navy. |
| Red X box | `BUR.png` | APPROX | Read as a no-data indicator (as on TGUI / PGUI). Ours shows the X when the field has no current D-ATIS, otherwise the D-ATIS time. |
| Satellite rows: id, ATIS letter, runway, METAR | `BUR.png` | APPROX | The satellite list is local adaptation. Ours: the nearest towered public-use fields within 30 nm (NASR, `IdsRoutes.Satellites`), or the user's list (File > Satellite Airports, `?sat=`). ATIS letter and runway from that field's D-ATIS, METAR from AWC without station or remarks. |
| CFR panel | `BUR.png` | APPROX | Real entries are typed by the TMU. Ours: TFMS APREQ / call-for-release restrictions that name the field, as ELEMENT/HHMM (end time). |
| IDAC panel | `BUR.png` | APPROX | Ours: TBFM scheduled release times from this field (`/api/tbfm/airport/{apt}/departures`), DEST/HHMM, earliest per destination. Checked live 2026-12-21 (was always empty: the board wraps each flight as `{flight, status}`). |
| EDCT panel | `BUR.png` | APPROX | Ours: undeparted flights from this field with an SFDPS EDCT, DEST/HHMM, earliest per destination. |
| FLOW panel | `BUR.png` | APPROX | Ours: TFMS restrictions that name the field (MIT and others), "VIA element value reason". Real entries are typed. TFMS reissues a restriction under a new id without deleting the old one, so identical lines are listed once; MIT comes from TFMS's category (its type is ARRIVAL / DEPARTURE). |
| GS panel (red header) | `BUR.png` | APPROX | Ours: every ground stop in force (TFMS), DEST/HHMM end, since a departure field is held for any of them. |
| RTE CHECK panel | `BUR.png` | APPROX | Ours: ATCSCC reroutes in force whose included traffic names the field or its center. |
| NOTAMS panel | `BUR.png` | APPROX | D-ATIS NOTAM sentences (shared/datis-parse.js), less closures and outages. The facility's own NOTAM list is not in any feed. |
| OUTAGES / CLOSURES panel | `BUR.png` | APPROX | D-ATIS closure and NAVAID / lighting outage sentences. |
| SPECIAL / INFO panel | `BUR.png` | GRAYED | Typed by the facility. |
| LASER / BIRD / LLWS | `BUR.png` | GRAYED | Reported to the tower, not in any feed. ITWS wind shear reaches us for PHL only (see CLAUDE.md ITWS section). |
| ALT box and ATIS letter | `BUR.png` | REAL | Altimeter from the METAR. The small "+0.00" field beside ALT is grayed: its meaning is not documented. |
| Runway-in-use tiles | `BUR.png` | APPROX | Runway numbers named in the D-ATIS runway-use sentences, limited to ends NASR has. |
| Wind box under the runway tiles | `BUR.png` | APPROX | The photo shows it red-X'd (no data). Ours: METAR wind in METAR form and its time; red X when there is no METAR. |
| APCHs IN USE (ILS, VA, ...) | `BUR.png` | APPROX | Approach types named in the D-ATIS runway-use text (ILS, RNAV, RNP, LOC, VOR, visual as VA). |
| RWY n WIND boxes | `BUR.png` | APPROX | For the first two runways in use: METAR wind with head/tail and cross components from NASR alignment. The real boxes are fed by the field's wind sensors, which are not on our feeds. |
| RESERVED FOR TIMERS | `BUR.png` | GRAYED | Local timers. |
| RISE / SET | `BUR.png` | APPROX | Computed (NOAA simplified solar position, zenith 90.833 deg) in the field's local time zone. |
| POSITION BINDERS (AL LC CD FD GC HC FLM/CIC RB) | `BUR.png` | GRAYED | Facility documents. |
| Page buttons: SCT MAIN, PUBS, FREQS, PHONE, ARPT INFO, EQUIP, WX, MAPS, CHARTS, WAKE, RSTN, APCHs/SIDs, EMERGENCY, HOME | `BUR.png` | REAL | Order and colors from the photo. Only HOME, WX, ARPT INFO and RSTN have pages; the rest are grayed (local documents and phone lists). |
| WX page: METAR, TAF, RVR table, D-ATIS | `IAH.png` (RVR columns RWY / TD / MP / RO / E / C) | APPROX | Page layout is ours: no photo of a BUR WX page exists. RVR from APDS, in hundreds of feet with trend. |
| ARPT INFO page | none | APPROX | NASR airport and runway data. Page layout is ours. |
| RSTN page | none | APPROX | Every TFMS restriction naming the field. Page layout is ours. |
