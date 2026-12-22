# D-ATIS (`DatisStore`, `/api/datis`)

TDES `DATISData` used to be dropped in `TdlsBridge.Apply`. It now goes to `DatisStore`
(`Services/Datis.cs`), kept per airport and broadcast type (ARR / DEP / COMBINED) with the
last 8 letters, purged after 6 h. `DatisStore.Read` works by shape, because the element names were
not known when it was written: the broadcast is the longest text leaf, the airport a 3-4 letter
value under an airport/station element, else the topic, else the header; type, letter and time
likewise from a named element first and the header text second.

**Checked live 2026-12-22**: 28,110 messages, 0 rejected, and type, letter and time right on all 89
broadcasts held. The real elements are `airportID`, `srcAddr`, `DATISTime` (ddHHmm), `editType`
(A arrival, D departure, C combined), `atisCode` (the letter), `time` (HHmm), `dataHeader` and
`dataBody` (the text, starting `- ATL ARR INFO H 0052Z.`). The shape rules read all of it, so they
stay. `?raw=1` used to answer 400 (only `true` bound); both work now.

The text is split in the browser by `shared/datis-parse.js`, **ported from vatflow** (Matt,
github.com/djbrombizzle/vatflow, with permission): header, METAR body, runways in use, and each
NOTAM classified (runway/taxiway closure, weather hazard, runway condition, obstruction, NAVAID,
construction, wildlife, procedure). The airport board (`/airport/{id}`) shows it under the METAR,
red for runway closures and wind shear. Run over the same 89 real texts, every one split into
header, weather and closing; ATL, DCA, DEN and LIT had runway use filed under NOTAMs
(`APCHS IN USE VIS 26R`, `CVFP MTV 1`, `DEPG RWY17L`, `ILS RWY 22L`), which `RUNWAY_PHRASE_RE` now catches. The board's asset version now includes `shared/`.
