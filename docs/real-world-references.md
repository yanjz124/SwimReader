# Real-world references

This page lists the real FAA and industry documents that the replica pages follow, and where
to find their text. The documents are not in this repo and must never be committed. That
includes extracted text, screenshots and figures. Where a real manual and CRC/vNAS or vatflow
disagree, the manual wins unless a known deviation says otherwise (see
`docs/stars/KNOWN-DEVIATIONS.md` and the per-system sections of `CLAUDE.md`).

## Where the library lives

The searchable library is kept in the project's private files folder, so a session can read it
without the owner's PC. The owner's PC holds the original and the source folder:

| What | Where |
|---|---|
| Searchable library (Markdown text of every document, page-anchored) | `/mnt/project-files/reference-library` (project files, private, not in the repo) |
| Same library, original copy | `D:\Downloads\TMU\_Reference Library` (owner's PC) |
| Source folder (PDFs, decks, spreadsheets, screenshots) | `D:\Downloads\TMU` (owner's PC only) |
| Figures extracted from the manuals and decks (`i-PAGE-N.png`) | `D:\Downloads\TMU\_claude_tmp\shots2\<file>_\` (owner's PC only) |

Inside the library:

- `INDEX.md` lists about 65 topics, each linked to the page that covers it (for example data
  blocks, conflict alert, EDST lists, TGUI tags, RBS++, ground stops, advisory formats,
  Monitor Alert, RT-FSA compliance, TOBT/TMAT/SMP).
- `systems/<system>.md` gives one page per system, with its documents and the chapter outlines
  of the main manuals.
- `docs/<system>/<doc>.md` holds one document's text. Anchors are `#pN` (page), `#sN`
  (slide) and `#sheetN`.
- `CATALOG.md` lists every file, its duplicates, and what was left out and why.
- Search it with `python search.py "query" [-s system] [-t title] [-r]`.
- `INDEX.md` ends with **Photos of real equipment**: the folder's `Real World Materials\Pictures`
  (ERAM scope and Data Comm slides, a STARS keyboard, FDIO strips and keyboard, the PHL TDLS
  screen, the PHL Departure Spacing Program, and NIDS/ERIDS/IDS4 information displays), grouped
  by system. Cite a photo by file name only.
- The system folders are `stars`, `eram`, `asdex`, `fdio-tdls`, `tbfm`, `fsm-gdp-ctop`,
  `advisories-ntml-perti`, `tsd-tfms-routes`, `rtfsa-poet`, `tfdm-surface`, `weather`,
  `facility-ops`, `cdm-program`, `research`, `vatsim` and `other`.

Text extraction drops symbol glyphs and drawings. When a section describes a symbol or a
figure, open the source PDF at that page. OCRed pages are marked `(OCR)` in the library and
can contain misread characters.

## Which document each replica follows

Page numbers are PDF pages unless a section number is given.

| Replica | Primary source | Notes |
|---|---|---|
| STARS scope (`/stars`) | TI 6191.409 STARS Operator Manual, Rev 30 (S6.00R8, Aug 2019), and TI 6191.410 Quick Reference Rev 30 | Data blocks, symbols and SSA are in §2.11-2.13 (Rev 30: FDB Fig 2-20, SDB 2-21, PDB 2-22, LDB 2-23, SSA 2-24). Rev 25 (S6R4, 2016) is also in the folder; its figure numbers differ. CRC's F1-F11 layout was kept on purpose (KNOWN-DEVIATIONS). |
| ERAM scope (`/eram`) | TI 6110.100 ERAM R-Position User Manual | Data blocks ch. 4; radar filter, brightness and fonts 4.15-4.17; CFR ch. 8; conflict alert 11.2; HOLD ch. 12; DEPT/INBND/MRP 13.3-13.5. CRC docs still govern where the manual is silent. |
| EDST (`/eram/edst`) | TI 6110.101 ERAM RA-Position (D-side) User Manual (figures: the PDF in the library's `sources/`, render with `pdftoppm`). Secondary, after the manual and real photos and above vatflow (owner, 2026-12-21): vEDST, github.com/vFlightDataSystems/VATSIM_EDST_frontend and its docs (GPL-3.0) | Toolbar 2.1 (p. 41-43), ACL ch. 3 (Plan Options, Altitude/Speed/Route/Previous Route/Stop Probe/Hold menus, Tools), DEP ch. 4, GPD ch. 5, Plans Display ch. 6, Wind Grid Display ch. 7, SIGMETS view ch. 10, WX REPORT ch. 11, ALTIM SET ch. 12. URET background: MITRE 05-0769. |
| ASDE-X scope (`/asdex`) | ASDE-X End-User Interface Evaluation report (ACT-530, 2001) | Target shapes only. Colors, map and data blocks follow CRC by the owner's choice. |
| FDIO (`/fdio`) | FAA JO 7110.65 2-3-2 and 2-3-4 (strip layouts); TI 6110.100 Fig 1-20 (ERAM strip); TI 6130.6 FDIO PC-RCU | A photo of a real FDIO test strip set the terminal paper look. |
| TGUI / PGUI / IDST (`/tbfm/...`) | TI 6480.10G TBFM System Reference Manual | TGUI ch. 2, PGUI ch. 3, IDST 4.6 / Fig 4-1, tag colors in table 4-1. The TMA_CBI one-pagers cover tags, timelines and freeze horizons. A real TGUI screenshot (TMA New York) set the colors. Traffic Count, Delay Reporting and the Airport Configuration Summary follow 2.3.62-2.3.63, 2.3.15, 2.3.40, 2.3.3 / Fig A-3 and Table 2-11; delay reporting parameters and defaults are TI 6480.4 (TMA) Table A-13. The PGUI follows the "TMA PGUI Display" screenshot on the TMA CBI PGUI sheet and TI 6480.10G figs. 8-7 and A-16 to A-22. |
| FSM demand and GDP/GS/AFP modeler (`/tfm/demand`) | FSM v8.4 Algorithms (App. C RBS++, AFP C.4, ground stop C.5.7, airborne holding C.6); ADL File Specification v14.1 (ETD/ETA prefixes) | The bar graph look comes from the March 2012 FSM refresher and the FSM/ESM 13 deck. |
| ATCSCC advisories (`/tfm/advisories`) | Advisories and General Messages v1.3 (CSC/TFMM-10/1077) | Exact advisory layouts. |
| TSD (`/tfm/tsd`) and NAS Monitor (`/tfm/sectors`) | TSD-C Reference Manual 9.6 Quick Guide (Release 11); Thin Client Quick Start Guide | Monitor Alert, MAP On/Off and System Summary. Playbook, CDR and preferred-route lookup moved to the Route Management Tool (row below). Menu behavior was also checked against vTSD (behavior only, CC BY-NC-SA). |
| Route Management Tool (`/tfm/rmt`, `/tfm/rmt/map`) | Route Management Tool (RMT) 1.50 User's Guide (31F1107-013-R0) | The RMT Display, Perform a Search, query field tables, Query Results, Send to Map, The RMT Map. Ledger `docs/fidelity/rmt.md`. |
| RT-FSA compliance (`/tfm/compliance`) | RT-FSA 9.0 User's Guide (and 8.4) | Compliance window, exclusions (App. B), reasons, report layout. |
| POET history (`/tfm/poet`) | POET v2.2 User Guide | Metric definitions; main window Fig 3/8; Search Results Map pp. 120-146 (Fig 128-135, 145-147). |
| TFDM boards and Surface Manager (`/tfdm/...`) | FAA TFDM User Guide (Mar 2024); TFDM Data Operational User Guide (DOUG); Surface Working Group guide; SMP tech talks Part 1 and 2 | DOUG gives the SWIM element paths. The SMP tech talks hold the only five real Surface Manager screens. |
| TMU workstation (`/tfm/ws`) | TSD-C Reference Manual 9.6 ch. 2-3; Thin Client Quick Start Guide | Webtop and window chrome. System > Shared Setups (share the layout and tool settings by a short hex code) is ours: no real TMU has it. |
| TDLS position (`/tdls/{apt}/position`) | No FAA manual is published or in the folder. Photos of the real PHL TDLS screen (2017, `Real World Materials\Pictures`) win; vNAS vTDLS documentation and live TDES traffic fill the rest | PDC/DCL appear only in TFDM and CDM material. Per-feature sources and deviations: `docs/tdls-sim.md`. |
| Departure Spacing Program (`/dsp/{apt}`, period replica) | No DSP manual is in the folder (JO 6110.66 is FAA-network only). Photos of the PHL tower DSP screen, `Real World Materials\Pictures\IMG_20170604_083951/083953/083954/084831.jpg` | Sequence-changing keys grayed. Ledger `docs/fidelity/dsp.md`. |
| Tower information display (`/ids/{apt}`, shelved 2026-12-21) | No IDS, ERIDS or NIDS manual is in the folder. Photos in `Real World Materials\Pictures\NIDS - ERIDS`: the ERIDS tower home page `BUR.png` (primary), `IAH.png`, `SAN.png`, the SCT pages, the PHL NIDS walk-through and the IDS4 pages | Locally typed panels (binders, timers, special info) are grayed. Ledger `docs/fidelity/ids.md`. |

## Feature-by-feature ledgers

This page says which document each replica follows. `docs/fidelity/` goes one level down: each replica's ledger lists its features, visuals and functions with the source section behind each, or the documented reason it deviates. Keep both current.

## Rules for using the folder

- Never commit anything from it: no text, figures, screenshots or file lists with internal
  names. Cite a document by title and section, as above.
- Some files in the folder are marked sensitive. Do not quote them anywhere public.
- The owner believes the folder was obtained from the FAA through FOIA. It stays private
  anyway.
