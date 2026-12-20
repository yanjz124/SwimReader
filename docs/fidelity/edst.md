# EDST (`/eram/edst`)

Code: `tools/SwimServer/wwwroot/edst/`, `Routes/EdstRoutes.cs`, `Services/EdstLists.cs`,
`Services/ConflictProbe.cs`.

Source: **101** = TI 6110.101 ERAM RA-Position (D-side) User Manual (Jan 2017). MITRE 05-0769
(URET) for background.

| Feature | Source | Status | Ours / reason |
|---|---|---|---|
| Toolbar, two rows, order | 101 2.1, Figs 2-1/2-2 | REAL | |
| SIG, NOT, GI, UA, STATUS, OUTAGE, WIND, MCA, RA, FEL | 101 2.1 | GRAYED | No feed carries their data; no MCA on this page |
| Position id and SIGN OFF at the end of MORE | none | OURS | Dashed border marks them as ours; needed to pick the sector |
| ACL layout, columns, posting areas, Clean Up | 101 ch. 3 | REAL | |
| ACL posting rule | 101 (trajectory model) | APPROX | Ours: ownership / handoff / point out / TFMS entry within 20 min |
| DEP list | 101 ch. 4 | APPROX | Proposed SFDPS flights, 30 min before ETD; removal interval unknown |
| Red / yellow alert boxes | 101 3.1.3.2 | APPROX | Our straight-line probe; ERAM's probe is not on SWIM |
| APR | 101 | APPROX | National Preferred Routes instead of facility APRs |
| GPD | 101 ch. 5 | APPROX | Probe's own projection |
| WX REPORT, ALTIM SET | 101 ch. 11-12 | APPROX | METAR text, not ERAM's report format |
| Interim altitude written `110T240`, `J/` for super | none | OPEN | Not verified against a live ERAM |
| Plans Display, Route Menu, every menu item | 101 | OPEN | Not compared line by line |
