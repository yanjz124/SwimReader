# STARS scope (`/stars/{artcc}/{fac}`)

Code: `tools/SwimServer/wwwroot/stars/`, server `src/SwimReader.Server/` (CA, enrichment).

Sources:

- **409**: TI 6191.409 STARS Operator Manual, Rev 30 (S6.00R8, Aug 2019). Rev 25 also held.
- **410**: TI 6191.410 STARS Quick Reference, Rev 30.
- **CRC**: `docs/crc-stars-reference.md` (vNAS CRC STARS docs). DGScope source for algorithms.

The detailed deviation log is `docs/stars/KNOWN-DEVIATIONS.md` (G1-G30). This ledger lists the
features and points there; it does not repeat it.

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| FDB / PDB / LDB / SDB layout and fields | 409 §2.11-2.13, Figs 2-20 to 2-23 (PR 85, 132) | REAL | G26-G28 |
| Position and target symbols | 409 §2.11 | REAL | |
| SSA content | 409 Fig 2-24 | REAL | |
| Ownership colors (white owned, green other, cyan, yellow PO, red CA) | CRC | CRC | 409 is silent on exact shades |
| Emergency SPC colors only its own two characters | CRC | CRC | DGScope reddened the block; dropped |
| F1-F11 key layout | CRC | CRC | Owner's choice 2026-12-20 (G25). F12 = AR and Insert = SIGN ON per 409 |
| CA key Ctrl+F11 | 409 keyboard has CA on F11 | APPROX | F11 kept for the browser and CRC layout (G29) |
| CA inhibits, MCI suppression | 409 §7.9-7.19, §8.1-8.2 | APPROX | Local to this scope, the manual makes them system-wide (G29) |
| CA area types 1-4 and suppression zones | 409 §2.16.3, §8.4-8.5 | APPROX | Manual gives no numbers; separations from JO 7110.65 5-5-4 (G30) |
| Coast/Suspend list | 409 | REAL | G21 |
| LA/CA/MCI list | 409 | REAL | G23 |
| Restriction areas, workstation notes (F12 AR) | 409 | REAL | G24 |
| Quick look, requested altitude, F I * | 409 | REAL | G25 |
| MULTI FUNC D readout | 409 | APPROX | Partial (G22) |
| Emergency airports / hospital list | 409 §7.1-7.7 | APPROX | NASR stand-ins (G31) |
| Video maps and map groups per position | vNAS adaptation | CRC | |
| Handoffs, point outs | 409 / CRC | APPROX | Local only, nothing is sent (G18) |
| ATPA volumes, CRDA | 409 | GRAYED | No published volumes (G19) |
| MinSep | 409 | APPROX | Now-snapshot, no projection (G20) |
| SITE submenu (only FUSED) | 409 | APPROX | Scope is always fused; ERAM ASR list is the wrong data (CLAUDE.md) |
| Dot commands .find / .center / .rings | CRC Table 39 | CRC | |
| .autotrack | CRC Table 39 | GRAYED | Answers ILL FNCT: it takes track control, and ownership is the live facility's (G32) |
| Significant point readout (*F) | 409 §6.18, Fig 6-20 | APPROX | NASR fixes, navaids and airports stand in for the adapted points (G32) |
| Weather levels: two colors, three stipples, behind everything | 409 §4.6, Fig 4-6 | REAL | RGB from DGScope, the manual names the colors only (G32) |
| Weather keyboard command WX 1-6 / E / I / A / C | 409 §4.6 | REAL | G32 |
| SSA weather level status line | 409 Table 2-15 field D | APPROX | Levels present in the NEXRAD volume; no SSA FILTER (G32) |
| DCB menus and buttons, item by item | 409 ch. 3 | OPEN | Not compared line by line |
