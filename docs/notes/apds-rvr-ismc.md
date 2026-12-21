# APDS runway visual range and ISMC link status

Both arrive on the STDDS queue at a few messages a minute and were counted by
`/api/debug/stdds` for months without being read. `Services/ApdsRvr.cs`,
`Services/StddsStatus.cs`, `Routes/StddsRoutes.cs`; `StddsAuxTests` pins both.

**APDS `RVRDataUpdateMessage`** is one airport, one `runwayData` per runway with RVR sensors:
touchdown / midpoint / rollout visual range, each with a `+`/`-` trend, plus edge and centerline
light settings. **A blank field is spaces and means no sensor, not zero.** The value is hundreds of
feet (`60` = 6,000 ft, the top of the scale). The message does not say so; it was confirmed against
METAR RVR groups in Central Valley fog and Florida rain (KFLL 10L 2400 vs `R10L/1200V2000FT`, KSMF
17R 1000 vs `R17R/0800FT`, KFAT 29R 6000 vs `R29R/P6000FT`). A few sensors send **`FF`** instead
of a number; what it means is not documented here, so it is passed through as `*Code` and shown
as sent. `GET /api/rvr` returns `rawValues`, the distribution of raw values seen. The runway id is `numericRunwayID` (`04`) plus `runwaySubID` (often a
space); `ApdsRvr.RunwayKey` normalizes both it and NASR's end ids (`4`, `04L`) to `4` / `4L` so
`/api/airport/{id}` can attach a reading to each runway end. The board shows an RVR panel only for
a field that reports it, with every RVR runway listed whether or not NASR matched it.

**ISMC `*ServiceStatus`** is the FAA's own view of each STDDS site: TAIS `starsLink` per STARS
facility, SMES `asdexLink`, APDS `rvrLink`, TDES `tdlsLink`/`efstsLink`, each with a status, a
mode and usually an A and a B connection. **One message names only some of the links** (live: an
SMES message listing only KSTL), so links merge by name. A B connection on `Standby` is the normal
shape of a redundant pair; a link is `down` only when its status is not Normal, its mode not
Online, or a connection's status not Normal. A link not reported for 15 min is `stale`, not down.
`GET /api/stdds/status` is public (it describes the FAA's system, not this deployment). The TAIS,
ASDE-X and TDLS directories show `FAA LINK DOWN` on a card and, above the grid, the sites the FAA
reports down (`shared/stdds-links.js`) -- the list matters more than the badge, because a site the
FAA stopped publishing has no tracks and so no card. `AssetMessage` (heartbeat) and `STDDSStatus`
(versions and rate meters) are not modeled.
