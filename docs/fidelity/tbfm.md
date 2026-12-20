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
| Timeline offsets, load graphs | 6480.10 | OPEN | Not built |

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
| `std` / `etd` formats | none | OPEN | Not checked against live messages |
