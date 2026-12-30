# STARS scope (`/stars/{artcc}/{fac}`)

Code: `tools/SwimServer/wwwroot/stars/`, server `src/SwimReader.Server/` (CA, enrichment).

Sources:

- **409**: TI 6191.409 STARS Operator Manual, Rev 30 (S6.00R8, Aug 2019). Rev 25 also held.
- **410**: TI 6191.410 STARS Quick Reference, Rev 30.
- **CRC**: `docs/crc-stars-reference.md` (vNAS CRC STARS docs). DGScope source for algorithms.
- **Photo** (owner's folder, not in the repo): a STARS keyboard and trackball in a tower cab. Checked 2026-12-21: it shows the 409 keyboard (green function keys, yellow CLEAR/BACK SPACE, blue numeric pad). Nothing to change: the scope keeps CRC's F-key layout by the owner's choice (G25).

The detailed deviation log is `docs/stars/KNOWN-DEVIATIONS.md` (G1-G33). This ledger lists the
features and points there; it does not repeat it.

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| FDB / PDB / LDB / SDB layout and fields | 409 §2.11-2.13, Figs 2-20 to 2-23 (PR 85, 132) | REAL | G26-G28 |
| Position and target symbols | 409 §2.11 | REAL | |
| FDB time-share: field 3 altitude / scratchpad 1 / scratchpad 2 ("+" in field 4), field 5 ground speed / type / requested altitude; a field with nothing to alternate stays steady; LA/CA pin the altitude | 409 §2.12 "Alternating fields", Fig. 2-20 | REAL | Destination fallback (DGScope) removed; the cycle timing (2.0 / 1.5 / 2.0 / 1.5 s) is adaptation, not in the manual, kept from DGScope (G12) |
| FDB line 3 as fields 6 and 7 side by side (reported code, ATPA, DA / blinking assigned code, A###) | 409 Fig. 2-20 | REAL | |
| Leader length 0-7 (eight lengths, about 0 to 1.5 in) and eight directions | 409 §4.14.1-4.14.3, Fig. 4-20 | REAL | Length 0 still draws a short stub, as in CRC Fig. 33 (CRC) |
| SSA content | 409 Fig 2-24 | REAL | |
| Ownership colors (white owned, green other, cyan, yellow PO, red CA) | CRC | CRC | 409 is silent on exact shades |
| Emergency SPC colors only its own two characters | CRC | CRC | DGScope reddened the block; dropped |
| F1-F11 key layout | CRC | CRC | Owner's choice 2026-12-20 (G25) |
| SIGN ON on F12 (also Insert); AR on Shift+F12 | 409 App. D Tables D-1, D-2: AR on F12, SIGN ON on Insert | OURS | Owner's choice 2026-12-22 (G24): F12 signs on, as in DGScope. The manual's Insert works too |
| CA key Ctrl+F11 | 409 keyboard has CA on F11 | APPROX | F11 kept for the browser and CRC layout (G29) |
| Table D-3 keys: Shift+F2 SITE, Shift+F3 WX, Shift+F6 LDR, Shift+F10 RR, Page Up MAP, Page Down RANGE | 409 App. D Table D-3 p. D-4; §4.2.1, §4.6, §4.14.3, §6.1.1, §4.5.1, §4.4.1 | REAL | The key puts its label in the Preview area and the value runs on Enter, with the manual's error messages. LDR takes the length straight after the key instead of going through the DCB button (G25). Map numbers above 749 are accepted because vNAS adapts them. SITE accepts + (the feed is already fused) and answers RDR UNAVAIL for single sensors and Multi-sensor |
| Table D-3 keys: Shift+F1 CORE, Shift+F5 BRITE, Shift+F8 CHAR SIZE, Home CNTR, Delete CLEAR | 409 App. D Table D-3; §4.9.2, §4.10, §4.9.1, §4.4.3, §2.5 | REAL | CORE clears the Preview area like F I *; BRITE and CHAR SIZE open their submenus; CNTR toggles the default center (OFF CNTR); CLEAR does what Esc does |
| Table D-3 keys: Shift+F4 MODE, Shift+F9 PREF, Pause TGT GEN, Print Screen F13 (RD) | 409 App. D Table D-3; Table 2-4 | GRAYED | The keys work and show their labels, but the functions answer ILL FNCT: no modes, preference sets, target generator or coordination messages here. Print Screen is read on key release, since Windows does not pass its key press to the page |
| Typed range ring spacing values | 409 §6.1.1 p. 6-8 | REAL | 2, 5, 10 or 20 only; ILL VALUE or FORMAT otherwise (was any number, from DGScope). Also applies to Ctrl+F9 |
| CA inhibits, MCI suppression | 409 §7.9-7.19, §8.1-8.2 | APPROX | Local to this scope, the manual makes them system-wide (G29) |
| CA area types 1-4 and suppression zones | 409 §2.16.3, §8.4-8.5 | APPROX | Manual gives no numbers; separations from JO 7110.65 5-5-4; type 2 reaches 20 NM so parallel finals are covered (G30) |
| Coast/Suspend list | 409 | REAL | G21 |
| LA/CA/MCI list | 409 | REAL | G23 |
| Restriction areas, workstation notes (Shift+F12 AR) | 409 | REAL | G24 |
| Quick look, requested altitude, F I * | 409 | REAL | G25 |
| Implied entry on a slewed track: scratchpad 1 (2-4 chars, reserved words and 3 numerals refused ILL SCR), +text scratchpad 2, ddd pilot-reported altitude (ILL FNCT with Mode C; `*` in the handoff column), +ddd assigned altitude (A### on line 3), ++ddd requested altitude, n/type with * and ** fills, 000 clears | 409 §5.6.2-5.6.3, Table 5-15 | APPROX | Altitudes are local to the browser (G33); DGScope's "3 chars = scratchpad" and "4 chars + = scratchpad 2" rules removed |
| Implied quick look: TCP [+] Enter toggles, own TCP Enter lists | 410 p.9; 409 §6.13.11-12 | REAL | Bare `Q<pos>` and bare `Y` scratchpad were DGScope forms with no source and are removed (MULTI FUNC Q / Y remain) |
| MULTI FUNC D readout | 409 | APPROX | Partial (G22) |
| MULTI FUNC O, OE or OI: auto offset of Full data blocks | 409 §4.14.4 | APPROX | G35: our rule (shared with ERAM and ASDE-X), also avoids history dots (owner's ask); leader length positioning and the conflict/MCI exception not built |
| MULTI FUNC E, EE or EI: forced FDBs for all overflights (tracks with entry and exit fixes) | 410; 409 §4.14.9 | REAL | Off at cold start, as the manual says |
| MULTI FUNC K: default display characteristics | 410; 409 §4.1.10 | APPROX | Restores every preference except the vNAS-adapted center, range ring location and maps; FORMAT on extra input |
| MULTI FUNC M + slew: Mode C altitude off/on for an owned associated track | 409 §5.6.14 | APPROX | `***` or the pilot-reported altitude while off; turning it on clears the pilot altitude. Display only: CA/LA run on the server and still use Mode C (G34) |
| MULTI FUNC Z + slew, or Z ACID/beacon Enter: track data readout | 409 §6.28, Table 6-1 | APPROX | Table 6-1 layout; TK, SIM, UN, EL and PF blank (not on TAIS), HD is true, not magnetic (G34) |
| MULTI FUNC 9 and other letters with no handler | 410 (9 is DoD, supervisor) | GRAYED | ILL FNCT |
| Unrecognized command | 409 §2.15 | REAL | FORMAT (was silent) |
| Emergency airports / hospital list | 409 §7.1-7.7 | APPROX | NASR stand-ins (G31) |
| Video maps and map groups per position and area | vNAS adaptation (mapGroups, tcps, positions); CRC STARS docs, Video Maps | CRC | The signed-on TCP's group, else the group of the open area's positions, else the first group (G36). Maps flagged always visible are always drawn; the Top-Down-only ones (airport diagrams) are left out, as we have no Top-Down mode |
| Handoffs, point outs | 409 / CRC | APPROX | Local only, nothing is sent (G18) |
| ATPA volumes | 409 §8 (p. 8-53 to 8-57) | APPROX | No FAA adaptation: the volumes come from the facility's DGScope ScopeServer profile (PCT has one; others have none, and ATPA stays off there). No per-TCP "of interest" adaptation, so every profile volume counts (G19, G33) |
| CRDA | 409 | GRAYED | No published runway-pair adaptation (G19) |
| SSA INTRAIL lines (fields M2, M3) | 409 Table 2-19 M2/M3, p. 8-53, 8-55 | REAL | "INTRAIL ON" alone, or "INTRAIL OFF:" with the disabled volumes; "INTRAIL 2.5 ON:" with the 2.5 nm volumes; "INTRAIL" on the OFF line when ATPA is inhibited. Was DGScope's list of every active volume. The 32-character width before "+" is ours (G33) |
| MinSep | 409 | APPROX | Now-snapshot, no projection (G20) |
| SITE submenu (only FUSED) | 409 | APPROX | Scope is always fused; ERAM ASR list is the wrong data (CLAUDE.md) |
| Dot commands .find / .center / .rings | CRC Table 39 | CRC | |
| .autotrack | CRC Table 39 | GRAYED | Answers ILL FNCT: it takes track control, and ownership is the live facility's (G32) |
| Significant point readout (*F) | 409 §6.18, Fig 6-20 | APPROX | NASR fixes, navaids and airports stand in for the adapted points (G32) |
| Weather levels: two colors, three stipples, behind everything | 409 §4.6, Fig 4-6 | REAL | RGB from DGScope, the manual names the colors only (G32) |
| Weather keyboard command WX 1-6 / E / I / A / C | 409 §4.6 | REAL | G32 |
| SSA weather level status line | 409 Table 2-15 field D | APPROX | Levels present in the NEXRAD volume; no SSA FILTER (G32) |
| Main DCB buttons and order | 409 2.6.1 Table 2-6, Fig 2-10 | REAL | RANGE, PLACE/OFF CNTR, RR, PLACE RR/RR CNTR, MAPS, six map buttons, WX1-6, BRITE, LDR DIR/LEN, CHAR SIZE, MODE, SITE, PREF, SSA FILTER/GI TEXT FILTER, SHIFT. Button heights and states follow DGScope |
| MODE, PREF, SSA FILTER, GI TEXT FILTER | 409 Table 2-6 | GRAYED | No mode switching; preferences come from `?profile=`; the SSA and GI text have no field filters here. Gray is the manual's "not defined for this site" (2.6 rule 12) |
| Aux DCB buttons and order | 409 Table 2-6, Fig 2-11 | REAL | VOL, HISTORY/H_RATE, CURSOR HOME, CSR SPD, MAP UNCOR, UNCOR, BEACON MODE-2, RTQC, MCP, DCB TOP/LEFT/RIGHT/BOTTOM, PTL LNTH, PTL OWN/ALL, DWELL/TPA/ATPA, SHIFT |
| History trail kept while the tab is hidden | ours | OURS | A real scope never stops sweeping; a browser throttles a hidden tab's timers, so the 1 s sweep fell behind and the trail stopped. Each track keeps its recent fixes and a late sweep adds the dots it missed (`stars/history.js`), placed as the sweep would have: last fix before each sweep time, extrapolated along its track |
| History trail and fused-track symbol colors | 409 App. B Table B-1 | REAL | History 1-5: 30,80,200 / 70,70,170 / 50,50,130 / 40,40,110 / 30,30,90 (5 also for 6-10); fused-track symbol 30,120,255. The palette was never wired, so every dot was the fused-track blue, and DGScope's slot 0 held that blue too |
| ATPA caution / alert data block colors | 409 App. B Table B-1 pp. B-2, B-3 | REAL | Full data block yellow in caution, orange 255,55,0 in alert, owned or not; the ATPA cones use the same two colors. Blinking is not separated from steady (no ATPA acknowledge here) |
| LA/CA/MCI list colors | 409 App. B Table B-1 p. B-5 | REAL | Title green ("List Title"), rows red ("Alert List Text") |
| Position symbol letter color | 409 App. B Table B-1 p. B-2; CRC handoff text | REAL | Owned white, highlight cyan, handoff attention blinking white, otherwise green (CRC: "converts to green"). Was light gray for every track |
| Fused target symbol: opacity, letter outline, letter position, inner dot | 409 p. 2-53 (Target symbols), Table 2-10 p. 2-55 | OURS | The manual gives the circle an "adapted opacity" with no published value; the owner chose solid (2026-12-21, after trying 0.7). Table 2-10 draws the letter plain; the 0.75 px black outline is the owner's, for reading green on blue. The letter is moved down so its ink is centered in the circle (about 1 px at the default size). DGScope's 3 px return dot under the circle is gone, since Fused mode shows one filled circle |
| Restriction area colors | 409 App. B Table B-1 pp. B-4, B-5; §6.6 p. 6-36 | REAL | Border and fill color 1 (dim gray), text yellow, blinking yellow. Colors 2-8 are "for DoD sites only" (G24) |
| History trail and fused-track symbol colors | 409 App. B Table B-1 | REAL | History 1-5: 30,80,200 / 70,70,170 / 50,50,130 / 40,40,110 / 30,30,90 (5 also for 6-10); fused-track symbol 30,120,255. The palette was never wired, so every dot was the fused-track blue, and DGScope's slot 0 held that blue too. Drawn at the HST brightness only; an extra per-slot fade of ours (80% to 35%) is gone |
| CLEAR (Esc) on the DCB | 409 §2.5 p. 2-12 | REAL | Ends an adjustment and restores the value from before it began; removes a submenu; replaces the aux DCB with the main DCB. Selecting the button again keeps the new value |
| VOL, CURSOR HOME, CSR SPD, MAP UNCOR, UNCOR, BEACON MODE-2, RTQC, MCP, DWELL, TPA/ATPA | 409 Table 2-6 | GRAYED | No audio, cursor or sensor controls in a browser; no uncorrelated search targets, Mode-2 codes or test targets on the feed. TPA/ATPA work through the *B, *D+ and F 2 ATPA commands instead of the submenu |
| PDB SPD, NO BCN (Aux DCB) | none | OURS | Owner-requested toggles, after the real buttons: PDB ground speed is a facility setting in CRC; NO BCN hides untagged targets with no beacon code, primary-only returns included, while lit (off by default, `nobcn=1` in the URL) |
| Mouse wheel or two-finger pinch changes the range; right-button or two-finger drag moves the scope | none | OURS | Web convenience beside the DCB RANGE and PLACE CNTR buttons, which are unchanged; the two-finger gestures are for phones and tablets, which have no wheel or right button, and work as on the ERAM scope (G7) |
| Crosshair pointer everywhere on the page | none | OURS | Owner-requested (2026-12-22): it stays a crosshair over the DCB (grayed buttons and blank space too), SSA, preview area, lists and panels |
| BRITE submenu | 409 4.10, Fig 4-13, Table 4-1 | REAL | Same 17 categories in the same order, plus DONE (the FMA-only AMZ/RWY/NTZ/REF are not built) |
| MAPS submenu | 409 4.5.1, Fig 4-4; CRC STARS docs Fig. 4 | CRC | DONE, CLR ALL, 32 map buttons (slots 7-38), GEO MAPS, CURRENT. AIRPORT and SYS PROC are not in vNAS adaptation. One strip after the MAPS button; the wheel scrolls it when the window is too narrow (G36) |
| Video map lists: GEO MAPS, CURRENT, MULTI FUNC T X | 409 4.5.2-4.5.4, Fig 4-5; CRC STARS docs Fig. 21 | CRC | Reference only, as in the manual. The title of the CURRENT list and the starting place are ours (G36) |
| Ctrl+F2 MAPS key, then map number and Enter | CRC STARS command reference | CRC | Opens the MAPS submenu and starts a MAP entry. DGScope's checklist of every map moved to Ctrl+Shift+F2 (ours) |
| CHAR SIZE, SITE submenus | 409 Fig 2-8, 4.2 | REAL | SITE offers FUSED only (MULTI grayed); see CLAUDE.md on the empty site list |
