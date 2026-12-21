# TBFM tools: TGUI, PGUI, IDST

Pages: `/tbfm/{apt}/tgui` (`tgui.*`, `tgui-model.js`), `/tbfm/center/{ctr}` (`center.*`,
`map.js`), `/tbfm/{apt}/idst` (`idst.*`).

Sources: **6480.10** = TI 6480.10G TBFM System Reference Manual (2017): TGUI ch. 2, PGUI ch. 3,
IDST 4.6 / Fig 4-1, tag colors Table 4-1; **CBI** = TMA_CBI one-pagers (tags, timelines, freeze
horizons, PGUI); **NY** = real TGUI screenshot (TMA New York). None in the repo.

## TGUI

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Time axis up, now at bottom, ETA / STA sides | 6480.10 ch. 2; NY | REAL | |
| Double rail, five-minute numbers, labels under the reference line | NY | REAL | Exact shades ours |
| Tag colors (ETA green, STA yellow / blue frozen) | 6480.10 Table 4-1; CBI | REAL | |
| Size symbols (wake class) | CBI | APPROX | Wake not in TBFM MIS: from type prefix / lists / engine |
| Delay notation and colors | CBI | REAL | |
| Scheduling symbols m, [ ], ?, NF | CBI | REAL | |
| PR, !, e, plum/red/white internal departure tags | CBI | GRAYED | Not in the feed |
| Freeze horizons | CBI | APPROX | Estimated from frozen/unfrozen STAs (setting is adaptation) |
| Status and Schedule, Timeline Setup, Timeline Controls, Find Aircraft, Aircraft Data, Scheduling menu | 6480.10 ch. 2-4 | REAL | Schedule-changing items grayed (read only) |
| Yellow / red X on the message line | 6480.10 Figs 3-1, 3-2 | REAL | |
| Graphs window (F2), Graph Setup (Shift+F2) | 6480.10 2.3.24-2.3.26, Figs A-4/A-5 | REAL | Line or bar graph, reference point, X axis minus/plus, Y range, Traffic Count Window 1-20 min, Window Start Fixed/Sliding (Table 2-7) |
| Load graph values | 6480.10 2.3.26.1, Tables 2-8/2-9 | REAL | Line graphs: centered sliding window per minute; bar graphs: blocks of the window, fixed to the hour or sliding (`TguiModel.loadSeries`) |
| Number of graphs | 6480.10 2.3.26 | APPROX | Up to 4 (the manual allows 9); more do not fit a browser window |
| Graph Controls dialog | 6480.10 2.3.24 | APPROX | The graph number button opens Graph Setup directly |
| Plot Controls (Information, Category, Engine, Traffic, Numbers, Color, Legend) | 6480.10 2.3.38-2.3.39, Fig A-5 | REAL | Four plots per graph; Estimated default Green per Fig A-5 |
| Scheduled plot color yellow, AAR line red | TGUI brochure p.2 | REAL | Brochure: yellow scheduled, red AAR |
| Load limit line | 6480.10 2.3.26 | APPROX | Off / AAR (restricted TBFM AAR scaled to the window) / User Defined; the AAR choice is ours since adaptation is not on the feed |
| Reference points | 6480.10 2.3.25 | APPROX | This airport's runways (THD), meter fixes and arcs from the schedules; no adapted reference point list on the feed |
| Super category | 6480.10 2.3.39 | APPROX | Derived from the aircraft type; TBFM MIS carries no wake class |
| Past side of a graph | none | APPROX | Undercounts: TBFM stops scheduling a flight once it lands, and the window footer says so |
| Reader lines: vertical while the middle button is held, horizontal while the right is, both together | 6480.10G 2.3.26 | REAL | White, following the pointer; the manual gives no color or readout, so none is drawn |
| Timeline offset | 6480.10 2.3.37, 2.3.60 | APPROX | Timeline Setup "Offset (min below now)", 0-30 min, URL `off=`; the real offset is adapted per timeline, the choices are ours |

## PGUI

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Map window, 25 nm scale, scratch pad, data line | 6480.10 ch. 3 | REAL | Read only |
| Red / yellow X when TBFM data is 5 / 1 min old | 6480.10 ch. 3 | APPROX | Thresholds ours |
| F2 General Setup, F3 Map Options, F8 TRACON status, F12 Help, General Menu | 6480.10 ch. 3 | REAL | |
| F4-F7, F10 | 6480.10 | GRAYED | Not built / no data |
| Meter Points, Acceptance Rates, Adapted Airports lists in the General Menu | none | OURS | Our views of adaptation data; OPEN decision |
| Traffic positions | TBFM has none | APPROX | Joined to SFDPS by callsign |
| ARTCC boundaries | vNAS | CRC | |

## IDST

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Window layout, menu bar, banner, Notification Center, lists, timelines | 6480.10 4.6, Fig 4-1 | REAL | |
| Update a Flight, Constraint tables, Default Departure Configuration | 6480.10 | GRAYED | Read only |
| Statuses SENT / ACK / SWAP, approval modes | 6480.10 | GRAYED | Live between IDST and TGUI, not in TBFM MIS |
| Departure window 2/1 min | FAA de-icing CDM brief | APPROX | Adjustable |
| Constraint bars | 6480.10 | GRAYED | TBFM internal |
| `std` / `etd` formats | Live TBFM MIS (2026-12-21) | REAL | Checked live: ISO 8601 UTC with `Z` (`2026-12-21T01:41:32Z`), seconds kept. `std` is carried only on the record of the center that schedules the flight's CSP (often not the departure center), `etd` on most records; the board takes each from the record that carries it. Release conformance computed on live departures (e.g. AAL489 -3 early, SKW6424 +3 late) |
