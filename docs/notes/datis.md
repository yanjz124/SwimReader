# D-ATIS (`DatisStore`, `/api/datis`)

TDES `DATISData` used to be dropped in `TdlsBridge.Apply`. It now goes to `DatisStore`
(`Services/Datis.cs`), kept per airport and broadcast type (ARR / DEP / COMBINED) with the
last 8 letters, purged after 6 h. **The element names are not known here** (the TDES spec is on
NSRR and nothing had read one of these), so `DatisStore.Read` works by shape: the broadcast is the
longest text leaf, the airport a 3-4 letter value under an airport/station element, else the
topic, else the header (`DCA ATIS INFO K 2252Z`); type, letter and time likewise from a named
element first and the header text second. **After deploy, check `/api/debug/stdds/TDES%2FDATISData`
(first sample) and `/api/datis/{apt}?raw=1` against what was parsed**, and tighten `Read` to the
real names; `rejected` in `/api/datis` counts messages it could not read. `DatisTests` pins the
rules on made-up shapes, not the real schema.

The text is split in the browser by `shared/datis-parse.js`, **ported from vatflow** (Matt,
github.com/djbrombizzle/vatflow, with permission): header, METAR body, runways in use, and each
NOTAM classified (runway/taxiway closure, weather hazard, runway condition, obstruction, NAVAID,
construction, wildlife, procedure). The airport board (`/airport/{id}`) shows it under the METAR,
red for runway closures and wind shear. The board's asset version now includes `shared/`.
