# Tower information display (`/ids/{airport}`)

**Shelved 2026-12-21: the page and its API answer 404, the code is kept.** See the top of
`docs/fidelity/ids.md` for what was turned off and how to restore it.


A replica of a tower information display (ERIDS / NIDS / IDS4 style) laid out after photos of
fielded screens (the ERIDS BUR tower page is primary; no IDS manual is in the reference folder):
system bar and clock, facility title, ATIS letter, satellite rows, CFR / IDAC / EDCT / FLOW / GS /
RTE CHECK lists, NOTAMs and closures, altimeter, runways and approaches in use, runway winds,
sunrise/sunset, page buttons. Live data only, from existing APIs (`/api/airport`, D-ATIS, SFDPS
EDCT, TBFM releases, TFMS restrictions and programs, ATCSCC reroutes); panels a facility types in
(binders, timers, special info, phone lists) are grayed. `wwwroot/ids/` (`ids-model.js` is the
pure part), `Routes/IdsRoutes.cs` (`GET /api/ids/{apt}`: time zone and the default satellites,
the nearest towered public-use fields within 30 nm). Workstation app `ids` (Applications >
Tower). Ledger `docs/fidelity/ids.md`; keep it current.
