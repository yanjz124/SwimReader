# TBFM tools: TGUI, PGUI, IDST

Pages: `/tbfm/{apt}/tgui` (`tgui.*`, `tgui-model.js`), `/tbfm/center/{ctr}` (`center.*`,
`map.js`), `/tbfm/{apt}/idst` (`idst.*`).

Sources: **6480.10** = TI 6480.10G TBFM System Reference Manual (2017): TGUI ch. 2, PGUI ch. 3,
IDST 4.6 / Fig 4-1, tag colors Table 4-1; **6480.4** = TI 6480.4 TMA manual (delay reporting adaptation, Table A-13); **CBI** = TMA_CBI one-pagers (tags, timelines, freeze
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
| Timeline setup kept between sessions | none | OURS | Timeline type, range, offset, sides and the picked timelines are saved per airport in the browser, so the TGUI reopens as left (a real TGUI keeps its position's setup on its workstation). A link carrying its own view in the URL wins |
| Hot keys F5 Traffic Count, F6 Delay Reporting Settings, F7 Airport Summary (open/close) | 6480.10G Table 2-11 | REAL | Also on the Display / Control menus as 2.3.62, 2.3.15, 2.3.3 say |
| Traffic Count window: aircraft estimated or scheduled to pass an MFX or THD per interval, by category, refreshing | 6480.10G 2.3.62 | APPROX | The manual draws no Traffic Count window, so the layout is ours: one row per point (plus ALL), one column per interval, a Total column; By Category adds Super/Heavy/757/Large/Small rows (category from the type, as on the timeline) |
| Traffic Count Setup: format, type of data, airport, meter fixes and/or runways | 6480.10G 2.3.63 | APPROX | Reference MFX or THD, Estimated or Scheduled, interval 5-60 min, 1-12 intervals from the current clock-aligned interval, Totals or By Category, point check boxes. The real choices are not listed; these are ours. Airport is fixed to this TGUI's |
| Traffic Count past 24 hours, print or view | 6480.10G 2.3.63 | APPROX | Hour by hour from the metering outcome recorder (`/api/tbfm/history`): a flight's last meter fix or runway STA stands for its crossing. Reaches back only to when recording began; meter fix times are recorded from 2026-12-21. Print is the browser's print dialog |
| Delay Reporting Settings: threshold, closeout after the last reportable delay, Delay Started/Ended dialogs On/Off | 6480.10G 2.3.15; TI 6480.4 Table A-13 | REAL | Defaults are the adaptation "ALL" case of Table A-13: 15 min, 60 min, dialogs on. An On/Off box stands in for adaptation turning reporting on per airport |
| Delay period: starts when a flight's delay exceeds the threshold, closes `closeout` min after the last delayed aircraft crosses the meter fix | 6480.10G 2.3.15; TI 6480.4 Table A-13 | APPROX | Rule as written (`TguiModel.delayPeriods`). The delay is the flight's peak governing hold (STA minus ETA), not TBFM's "minimum possible delay", which is not on the feed. When a flight first went over the threshold is approximate: first sight if it was already over, else the time of its peak, since the recorder keeps those two moments only |
| Delay Period Started / Ended dialogs | 6480.10G 2.3.15 | APPROX | Checked once a minute against the last 12 hours of recorded flights; wording ours (no figure) |
| Print/View Delay Report: select a report, print or view | 6480.10G 2.3.40 | APPROX | One report per UTC day from the recorded flights. No sample report exists in our sources, so the text layout (period, count, total, average, max, then a line per flight with center) is ours. Real reports are kept 5 days (TI 6480.4 daily cleanup); ours as long as the recorder's day files (365) |
| Airport Configuration Summary window (F7): per-airport status and scheduled changes, check buttons for the summary at the top of the timelines | 6480.10G 2.3.3, Fig A-3 | APPROX | Title, "Select airports for continuous display on TGUI.", All / None and one check button per airport follow Fig A-3 (the EDC version). The arrival columns are not drawn anywhere: ours are CONFIG (from the schedules), AAR and NEXT (a rate whose effective time is still ahead). Airports listed are this TRACON's metered airports, since the TMA's adapted airport list is not on the feed |
| Summary data at the top of the timelines | 6480.10G 2.3.3, Fig A-2 | APPROX | Checked airports beside the clock as `APT CONFIG AAR n`; Fig A-2 shows only the EDC form ("EDCT On At: ...") |

## PGUI

Rebuilt 2026-12-21 from the sources: 6480.10 ch. 3, fig. 8-7 (F12 Help) and figs. A-16 to A-22
(F2, F3, F7, F10, F11, Color Options, Flight Plan); **PGUI sheet** = the TMA CBI "PGUI" page and
its "TMA PGUI Display" screenshot (layout, sequence list, data blocks; colors sampled off it).

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Map Window: black field, title "PGUI-{ctr} (NC)", large white UTC clock top left | PGUI sheet; 6480.10 fig. 8-7 title bar | REAL | NC = non-controlling, the default (TI 6480.4 table A-11) |
| Sequence list on the map under the clock: time, TRACON line with each airport's AAR, then AID MFN M/STA M/ETA OFN O/STA O/ETA RWY grouped under each meter point | PGUI sheet; 6480.10 3.4.4 | REAL | |
| Sequence list header: TRACON, runway config, `APT AAR: n` | PGUI sheet | APPROX | Config is the most common `mrp cfg` of the shown flights (TBFM MIS has no active-config record); an unrestricted AAR (3600) reads 0 |
| Sequence list order: latest STA on top within a group | PGUI sheet | APPROX | Read off the screenshot; groups are alphabetical (the real order is adaptation) |
| Frozen rows green, others white | PGUI sheet; 6480.10 fig. A-18 (frozen / unfrozen lists) | APPROX | Our reading of the green rows on the screenshot |
| Default list: points TRACON arrivals are scheduled to | PGUI sheet ("arriving aircraft") | APPROX | EDC departures and overflights hidden until F7 selects their points |
| Unknown outer fix UNK, no time xxxx | PGUI sheet | REAL | |
| Scratch pad: two inert boxes, data line under them, bottom left | 6480.10 3.3; PGUI sheet | REAL | Left box unused, right box sims only, so both are disabled |
| "(25 nm)" scale bar bottom right | 6480.10 3.3; PGUI sheet | REAL | |
| Aircraft symbol | 6480.10 3.3 | APPROX | Always a triangle: the manual names diamond, triangle and pound sign without saying which means what |
| Symbol and data block green by default (Aircraft_Meter_Point 0/255/0) | 6480.10 3.3, fig. A-21 | REAL | |
| Dwell: light green circle, data block turns blue | 6480.10 3.3 | REAL | Exact blue ours |
| Data block line 1 callsign + size letter, line 2 runway + altitude | PGUI sheet | APPROX | The middle letter on line 2 ("31R C 180") is not explained anywhere we have, so it is left out; size from the type (TBFM MIS has no wake class) |
| Data block line 3 ground speed in tens + meter point STA minute | PGUI sheet | APPROX | Our reading of the screenshot; the real block is configured on F11's Datablock Control Panel |
| Keys: @ # z u m c n s v w , . / Ctrl-x Ctrl-t Ctrl-_ arrows Page Up/Down; dwelling: _ d f j r t, keypad 1-9 | 6480.10 fig. 8-7 | REAL | `@` / `#` type on the data line, Enter runs; the real entry is not documented |
| Keys A C Ctrl-e F Ctrl-k Ctrl-o q W > < l spacebar; dwelling e g k o S Ctrl-w x | 6480.10 fig. 8-7 | GRAYED | Routes, AK/RA, TRACON status, quicklook, spacing, scheduling: not on TBFM MIS or read only |
| Track history 5 dots, trend vector cycle 0/1/2/4/8 min, halo 5 nm | 6480.10 fig. 8-7 | APPROX | The manual gives no counts or sizes |
| F2 General Setup Options: Drag, airport datablocks, color by, direction by meter point, Map Display Features | 6480.10 3.4.1, fig. A-16 | REAL | Only "Full Datablock" and "No Track" are on the figure; color by Meter Point / Arrival Airport uses colors from the screenshot in an order of ours |
| F2 Remove Aircraft, Color Internal Departure Datablocks, Datablock Type by Meter Point, VFR Aircraft, No MP Aircraft | fig. A-16 | GRAYED | No VFR or unmetered aircraft on TBFM MIS; Remove Aircraft has one value |
| F3 Map Options: map range, Full Map, Select Map (center or a TRACON), brightness sliders, range rings, fixes, Center boundary | 6480.10 3.4.2, fig. A-17 | REAL | Range values ours; Meter Points on by default because we have no center video map |
| F3 Set View from Sector Menu, PDR / PDAR, FAV / Sector / Approach / Geopolitical / SUA, Sector Data, Fix / Waypoints | fig. A-17 | GRAYED | No adapted maps or routes on TBFM MIS |
| F4 Load Display Files, F6 Winds/Temperatures, F10 Timeline Options | 6480.10 3.4.3, 3.5, 3.4.5 | GRAYED | No RUC weather on the feed; files and PGUI timelines not built |
| F5 Select Weather: PRECIP | 6480.10 3.6 | APPROX | NEXRAD base reflectivity (IEM) stands in for the CIWS product; forecasts and echo tops grayed |
| F7 Sequence List Options: meter point selection, planned flights (no track), data columns, time precision, format | 6480.10 3.4.4, fig. A-18 | REAL | Precision and format choices ours (manual names them without values); ETA Runway, Metering Data and Combine grayed |
| F8 TRACON Connection Status | 6480.10 3.8 | REAL | TRACON Data Available / Unavailable from the ARTS and STARS interfaces TBFM reports (`oth/int`, 2026-12-24); a TRACON it has not named reads unknown. Other interfaces it names (ERAM) and the center's feed age are listed too, which is ours |
| F11 Researcher Control Panel and Color Options (color list, brightness, RGB, Load Default Colors) | 6480.10 3.9, figs. A-20, A-21 | REAL | Datablock Control Panel and the Open / Save file buttons grayed; the color names past Aircraft_Meter_Point are ours |
| F12 Help | 6480.10 fig. 8-7 | REAL | Unsupported keys grayed |
| Flight Plan window (f while dwelling): CID, AID, type, beacon, runway, requested altitude; route; meter point | fig. A-22 | REAL | |
| General Menu: move scratch pad, move sequence list, undo last zoom | 6480.10 3.3 | REAL | |
| General Menu: the option panels | none | APPROX | A browser keeps F5, F11 and F12 for itself on some systems, so the panels are on the menu too |
| Update Failure dialog with red X; Delayed Data dialog with yellow X | 6480.10 3.8, figs. 3-1, 3-2 | APPROX | Thresholds are site adaptation: ours are 5 min with no TBFM message (red) and median track over 60 s old, or the center's own messages arriving over 2 min late (yellow) |
| "No Active Flights" in green below the clock | 6480.10 3.8 | REAL | |
| Mouse wheel zoom and drag pan | none | APPROX | The real map moves with z / u / m and the arrows; a browser user expects the mouse too |
| Traffic positions | TBFM has none | APPROX | Joined to SFDPS by callsign |
| ARTCC boundaries | vNAS | CRC | Color sampled off the PGUI sheet |
| Meter Points, Acceptance Rates, Adapted Airports lists | none | REMOVED | Were ours; the sequence list, its AAR line and F2's airport grid show the same data the real way |

## IDST

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Window layout, menu bar, banner, Notification Center, lists, timelines | 6480.10 4.6, Fig 4-1 | REAL | |
| Update a Flight, Constraint tables, Default Departure Configuration | 6480.10 | GRAYED | Read only |
| Statuses SENT / ACK / SWAP, approval modes | 6480.10 | GRAYED | Live between IDST and TGUI, not in TBFM MIS |
| Departure window 2/1 min | FAA de-icing CDM brief | APPROX | Adjustable |
| Constraint bars | 6480.10 | GRAYED | TBFM internal |
| `std` / `etd` formats | Live TBFM MIS (2026-12-21) | REAL | Checked live: ISO 8601 UTC with `Z` (`2026-12-21T01:41:32Z`), seconds kept. `std` is carried only on the record of the center that schedules the flight's CSP (often not the departure center), `etd` on most records; the board takes each from the record that carries it. Release conformance computed on live departures (e.g. AAL489 -3 early, SKW6424 +3 late) |
