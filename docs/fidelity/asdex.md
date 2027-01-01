# ASDE-X scope (`/asdex/{apt}`)

Code: `tools/SwimServer/wwwroot/asdex/`, `AsdexBridge.cs`.

Sources:

- **EUIE**: FAA ACT-530 ASDE-X End-User Interface Evaluation report (2001 prototype, Vol I),
  Figs 2-4.
- **CRC**: `docs/crc-asdex-reference.md` (fielded system as vNAS models it).

The EUIE is a 2001 prototype, so CRC is treated as the better reference for the fielded system.

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Target shapes (aircraft, heavy ring + dot, kite unknown, house vehicle) | EUIE Figs 2-4 | REAL | |
| Vehicle house rotates, pointy side = travel | owner, 2026-12-20 | OURS | Owner's call |
| Target colors | CRC | CRC | Owner's choice 2026-12-20, after trying the EUIE colors |
| Map and data block colors | CRC | CRC | Owner's choice |
| Coast 15 s, CST, coast numbers, C/S list, no coast symbol | CRC | CRC | 15 s not 1-2 scans: this process may see only part of STDDS |
| C/S list header is the clock | CRC | CRC | |
| DCB 14 columns, submenus, keys | CRC `main.png` | CRC | Fielded DCB, not the prototype's |
| Crosshair pointer everywhere on the page | none | OURS | Owner-requested (2026-12-22): the drawn crosshair stays over the DCB, lists and command text; our own web panels use the system crosshair |
| Text font: Consolas everywhere; DCB lettering at 0.85em, not letter-spaced | owner, 2026-12-21 | OURS | Owner preferred the earlier lettering over PR 122's larger spaced DCB text |
| Top DCB and status bar grow by the iPad's safe-area insets in full screen | none | OURS | Owner reported gaps at the top and bottom on an iPad (2026-12-24); a browser fit, not part of the real display |
| SAFETY LOGIC, TEMP DATA, LOCAL, DB AREA, TRK SUSP, INIT/TERM CNTL, OPER MODE, PREF | CRC | GRAYED | Local-only track control deliberately not built (owner, 2026-12-20) |
| RANGE in hundreds of feet | CRC | APPROX | Computed from map scale |
| VECTOR as seconds | CRC gives range only | APPROX | Unit not documented |
| Auto offset (OFFSET) | none | OURS | Optional aid, off by default. Shared engine with ERAM and STARS (`shared/auto-offset.js`, 2026-12-21, owner's ask): avoids target symbols and DCB HISTORY dots when any slot can; margin by zoom and density; two refinement sweeps on crowded screens (2026-12-22) |
| Map rotation (ROT) | CRC | CRC | |
| Destination of a flight whose route was amended to end at another airport (`...WYNDE3.KORD.EDDF`, plan still EDDF) | issue #351; `docs/notes/sfdps-pipeline.md` | OURS | Shows the airport the route ends at (KORD). The real system shows the plan's destination field until a controller changes it. Owner's choice (2027-01-01): the flight is going there, so every service says so. `RouteDiversion` |
