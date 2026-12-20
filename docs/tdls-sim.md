# TDLS clearance delivery position: sources and deviations

`/tdls/{airport}/position` (also `/tdls/position?apt=`) is a replica of the TDLS (Tower Data
Link Services) clearance delivery position, where a tower controller issues PDC and CPDLC (DCL)
departure clearances. Files: `tools/SwimServer/wwwroot/tdls/position.{html,css,js}` and
`pdc-parse.js` (the clearance text parser and composer, pure, also loads in node as
`globalThis.TdlsPdc`). It opens from the TMU workstation under Applications > Tower, and from
the POSITION link on `/tdls/{airport}`.

Per the owner's standing rule, every feature below names its source, and everything that is
ours says why.

## Sources

| Source | What it gave | Notes |
|---|---|---|
| vNAS vTDLS documentation (docs.virtualnas.net/vtdls) | Screen layout, colors, list behavior, flight plan window fields, keys, ops config footer | vTDLS models the real FAA screen. It is the only public description of it. |
| Live TDES traffic (`TDLSCSPMessage`, `TowerDepartureEventMessage`) | Clearance text formats: ACARS PDC, CPDLC DCL, the pilot response and the clearance request | Read off the feed. No TDES or TDLS interface document is in the repo or the owner's folder. |
| D-ATIS (`DatisStore`, `/api/datis/{apt}`) | The DATIS indicator and its letter | See the D-ATIS section of `CLAUDE.md`. |
| FDIO terminal strips (`/api/fdio/terminal`) | The flight plans that fill the DCL list | Same rules as `/fdio`, including the PDC squawk rule from PR 140. |
| Owner's TMU reference folder (`D:\Downloads\TMU`) | Nothing specific | It has no TDLS manual. PDC and DCL appear only in TFDM and Surface CDM material. |

No FAA TDLS user manual is published. If one turns up, it wins over vTDLS (standing rule).

## Feature by feature

| Feature | Source | Ours / deviation, and why |
|---|---|---|
| Header: facility buttons, TIMS, TEDC, CPDLC; FDIO, DCL, DATIS indicators | vTDLS | Colors measured off the vTDLS screenshots (header buttons `#11ee11`, DCL bar `#11be11`, list bars `#80ee80`, FDIO `#1111ee`, DATIS `#c311c3`, Ops Config `#66d6cf`, frame `#cacdd2`). |
| Second position button (`...b`) | vTDLS | Grayed: one position per airport here. |
| TIMS, TEDC | vTDLS | Grayed: what they open is not publicly documented. |
| DCL list (flights still to clear) | vTDLS (list, paging arrows, column flow) | **Ours:** a flight enters 45 min before its P-time. The real lead is facility adaptation and not published. Flights come from FDIO's terminal strips, plus any clearance request (`ACID 001 TAIL ORIG GATE`) with no plan yet. |
| PDC and CPDLC lists | vTDLS (2 h retention, lower panes, `*` for a pilot response) | **Ours:** a flight also leaves when it departs. Departure is TDES's takeoff time, else the plan dropping out of FDIO more than 10 min after the clearance, because many airports send no departure message. |
| Zeros drawn as `Ø` | vTDLS | |
| Selection: black with white text | vTDLS | |
| Flight plan window: ACID, beacon, route, type, P-time, remarks, CID, altitude; Expect, SID, Transition, Climb out, Climb via, Maintain, Contact info, DEP FREQ, Local info | vTDLS | No ETE in the route: the plan API does not carry one. |
| Field defaults per SID ("DCL Config") | vTDLS (configs per SID) | **Ours:** real configs are adapted by the facility and not published, so they are learned from this airport's live clearances (LIVE: last 3 h, ALL DAY: every clearance held). The transition defaults to the route's second token when that SID has used it. |
| Mandatory fields (Climb via or Maintain, and DEP FREQ) | | **Ours:** vTDLS marks mandatory fields but the set is adaptation. These are the fields every live clearance carries. |
| Send (F12) | vTDLS | **Deviation:** nothing is sent to an aircraft or written to the server. The composed PDC is kept in this browser (`localStorage['tdls.v1.{LID}']`) and the footer says "COMPOSED (NOT SENT TO THE AIRCRAFT)". |
| Dump (F4) | vTDLS | Local to this browser, as Send. |
| Edit | vTDLS | Grayed: amending a plan needs the host. |
| PDC text composed on Send | Live ACARS PDC layout | Same layout the feed carries, tab separated header. |
| Read-only view of issued clearances | Live TDES | Shows the parsed fields and the raw message log, since they came from the real system. |
| Keys: Up/Down, Tab or backquote, Enter, F4, F10, F12, Ctrl+Alt+Left/Right, Esc | vTDLS | |
| Ops Config footer: PDC ADR SUPR, CAF, PDC AUTO, CPDLC AUTO | vTDLS | Static text: these settings change nothing here. |
| Facility menu (Esc): facility, D-ATIS, FDIO, about | vTDLS (facility menu) | **Ours:** the D-ATIS text, FDIO and "TDES message explorer" (`/tdls/{apt}`) items. |
| No site frame | Standing rule | `<html data-sim>`. |
| Phone layout (under 760 px) | | **Ours:** the real screen is a desktop display; the panes stack so it stays usable on a phone. |
