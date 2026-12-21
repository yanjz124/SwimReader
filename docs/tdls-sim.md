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
| Owner's TMU reference folder (`D:\Downloads\TMU`) | No manual | It has no TDLS manual. PDC and DCL appear only in TFDM and Surface CDM material. |
| Photos of the real PHL TDLS screen (owner's folder, `Real World Materials\Pictures`, `IMG_20170604_081303`, `_081403`, `_081604`, June 2017; not in the repo) | The real header, lists, flight plan window, buttons and status line | The only view of the real screen. Where it and vTDLS differ, the photo wins unless noted. Photo colors are not measured (a phone camera's white balance). |
| Photos of the FDIO/TDLS keyboard (same folder, `IMG_20170604_081904`, `_081908`, `_081910`) | Key legends (Info, ACK, Dump, Term Sess, Route, Edit, ADR SUPR, Send, Search Dict) | The keyboard's own keys are not simulated; the page uses the vTDLS function keys. |

No FAA TDLS user manual is published. The PHL photos are real-world and win over vTDLS where they differ; a manual, if one turns up, wins over both (standing rule).

## Feature by feature

| Feature | Source | Ours / deviation, and why |
|---|---|---|
| Header: facility buttons, TIMS, TEDC, CPDLC; FDIO, DCL, DATIS indicators | vTDLS; PHL photos show the same buttons and indicators (`phla phlb TIMS TEDC CPDLC`, `FDIO DCL D-ATIS`) | Colors measured off the vTDLS screenshots (header buttons `#11ee11`, DCL bar `#11be11`, list bars `#80ee80`, FDIO `#1111ee`, DATIS `#c311c3`, Ops Config `#66d6cf`, frame `#cacdd2`). |
| Second position button (`...b`) | vTDLS | Grayed: one position per airport here. |
| TIMS, TEDC | vTDLS | Grayed: what they open is not publicly documented. |
| DCL list (flights still to clear) | vTDLS (list, paging arrows, column flow) | **Ours:** a flight enters 45 min before its P-time. The real lead is facility adaptation and not published. Flights come from FDIO's terminal strips, plus any clearance request (`ACID 001 TAIL ORIG GATE`) with no plan yet. |
| PDC and CPDLC lists | vTDLS (2 h retention, lower panes); PHL photos (PDC list in columns; a CPDLC row is `W ■ UPS219`) | A CPDLC row now starts with the first letter of the pilot's response (W for WILCO) and a filled box, as in the photos, in place of vTDLS's trailing `*`. **Approx:** what the box encodes is not known (every row in the photos has it filled), so it is always drawn filled. |
| Open DCL flight marked `> □` | PHL photo (`IMG_20170604_081604`) | |
| PDC and CPDLC list removal | vTDLS (2 h retention) | **Ours:** a flight also leaves when it departs. Departure is TDES's takeoff time, else the plan dropping out of FDIO more than 10 min after the clearance, because many airports send no departure message. |
| Zeros drawn as `Ø` | vTDLS; PHL photos | |
| Selection: black with white text | vTDLS | |
| Flight plan window: ACID, beacon, route, type, P-time, remarks, CID, altitude; Expect, SID, Transition, Climb out, Climb via, Maintain, Contact info, DEP FREQ, Local info | vTDLS; PHL photo shows the same fields and order | No ETE in the route: the plan API does not carry one. **Ours:** the dropdowns keep vTDLS's labels; on the real screen they are unlabeled (`- - - -` when empty), which is hard to use without training. |
| Registration and CAF checkbox on the route line | PHL photo (`N8682B`, `CAF ☑`) | Registration from the clearance request's tail, else `REG/` or `/AN` in the remarks. CAF is shown checked and disabled, matching the CAF setting in the status line. |
| Term Sess button | PHL photo | Grayed: no CPDLC session exists here. |
| Field defaults per SID ("DCL Config") | vTDLS (configs per SID) | **Ours:** real configs are adapted by the facility and not published, so they are learned from this airport's live clearances (LIVE: last 3 h, ALL DAY: every clearance held). The transition defaults to the route's second token when that SID has used it. |
| Mandatory fields (Climb via or Maintain, and DEP FREQ) | | **Ours:** vTDLS marks mandatory fields but the set is adaptation. These are the fields every live clearance carries. |
| Send (F12) | vTDLS | **Deviation:** nothing is sent to an aircraft or written to the server. The composed PDC is kept in this browser (`localStorage['tdls.v1.{LID}']`) and the footer says "COMPOSED (NOT SENT TO THE AIRCRAFT)". |
| Dump (F4) | vTDLS | Local to this browser, as Send. |
| Edit | vTDLS | Grayed: amending a plan needs the host. |
| PDC text composed on Send | Live ACARS PDC layout | Same layout the feed carries, tab separated header. |
| Read-only view of issued clearances | Live TDES | Shows the parsed fields and the raw message log, since they came from the real system. |
| Clearance shapes the parser reads | Live TDES at ORD, ATL, DFW, EWR (2026-12-21, 6,140 messages) | Amended DCLs put words between origin and type (`MODIFIED RTE`, `REVISED EDCT`, `REVISED DPP ALT DEPFREQ`) and a modified-route DCL has no `CLEARED`: route token, then the SID. The destination is the last `CLEARED TO` that is not a clearance limit (`CLEARED TO RBV VIA ...`), with or without `AIRPORT`. CIDs can end in a letter (`49P`). PDC altitudes can be two digits (`40`), and an amended PDC leads its route with the changed part between dashes. Requests also come as `ACID 001 Y C .TAIL P0216 GK4` and `ACID 003 TAIL P0100 G` (G then the gate). Revised-only DCLs carry no route or destination; those fields stay blank. |
| Keys: Up/Down, Tab or backquote, Enter, F4, F10, F12, Ctrl+Alt+Left/Right, Esc | vTDLS | |
| Status line: message at the left (`MANDATORY FIELD NOT SET`), `ADR Suppression: NEVER  CAF: ON  PDC AUTO: OFF  CPDLC AUTO: OFF`, UTC clock | PHL photo (wording, the values PHL had, black text on the screen's light background, `12:16` = 08:16 EDT, so UTC) | Static text: these settings change nothing here. The Ops Config button is vTDLS's. |
| Facility menu (Esc): facility, D-ATIS, FDIO, about | vTDLS (facility menu) | **Ours:** the D-ATIS text, FDIO and "TDES message explorer" (`/tdls/{apt}`) items. |
| No site frame | Standing rule | `<html data-sim>`. |
| Phone layout (under 760 px) | | **Ours:** the real screen is a desktop display; the panes stack so it stays usable on a phone. |
