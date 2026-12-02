# Third-party material

SwimReader's own source code is licensed under the GNU General Public License v3.0 (see
`LICENSE`). The files below are **not** ours and are **not** covered by that license. They are
included for reference or display only and remain under their owners' terms. If you redistribute
this project, check those terms yourself, or remove these files.

| Path | What it is |
|---|---|
| `ERAMv110.ttf`, `tools/SwimServer/wwwroot/ERAMv110.ttf` | ERAM display font |
| `tools/SwimServer/wwwroot/stars/FixedDemiBold.otf`, `dstars-port/assets/FixedDemiBold.otf` | STARS display font |
| `docs/img/eram/`, `docs/img/asdex/`, `docs/img/stars/` | Screenshots captured from the vNAS/CRC documentation |
| `docs/crc-*-reference*.md` | Notes and excerpts taken from the vNAS/CRC documentation |
| `docs/eats-computer-commands.pdf`, `docs/eats-computer-commands.md` | eATS simulator manual and a text extraction of it |

## Ported code

The STARS scope (`tools/SwimServer/wwwroot/stars/`) and the DGScope adapter in
`src/SwimReader.Server` port algorithms and behavior from **DGScope** ([k2fc/scope](https://github.com/k2fc/scope)),
which is licensed under GPL-3.0. That is why this project is GPL-3.0 as well.

## Data

The license covers code, not data. Data received from FAA SWIM (SCDS) feeds, vNAS adaptation and
video maps, NASR, aviationweather.gov, IEM/Unidata NEXRAD archives and ADS-B services is governed
by those providers' terms of use, including the FAA's LADD program. Running this software does not
give you any rights to that data.
