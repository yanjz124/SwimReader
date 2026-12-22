# Fidelity ledgers

Every page that simulates a real system (STARS, ERAM, EDST, ASDE-X, FDIO, the TBFM tools, FSM,
the TSD, RT-FSA, TFDM, the TMU workstation and so on) has a ledger here. A ledger lists each
feature of the page (technical details, specs, visuals, functions), the real-world source it
follows, and, where we do not follow a source, why not.

The rule, set by the owner on 2026-12-20: a replica is faithful to its real-world references.
**Any deviation or anything we made up must be written down with a good reason.** Good reasons:

- **Missing data.** The feed does not carry what the control needs. Keep the real control and
  gray it out (disabled) rather than hiding it or inventing a value.
- **Read only.** The control would change a real system (issue a TMI, amend a plan, affirm an
  SMP). Gray it out.
- **A better or newer reference.** The manual we have is old and CRC/vNAS documents the
  current system (for example the ASDE-X prototype report vs CRC), or the owner chose CRC.
- **The owner's explicit choice.** Say when and what they chose.
- **Browser limits.** A key the browser keeps (F11, Ctrl+W), no printer, no second monitor.

"It seemed useful" is not a reason. A feature with no source and no reason above is either
removed or listed as OPEN until someone decides.

## Status codes

Every ledger row has one of these in its Status column. `FidelityLedgerTests` fails the build
on any other value, and on any replica page that has no ledger.

| Status | Meaning |
|---|---|
| REAL | Matches the cited real source. |
| CRC | Follows CRC/vNAS (or another newer reference) instead of, or where there is no, FAA manual. Reason given. |
| GRAYED | The real control is shown but disabled: no data, or it would act on a real system. |
| APPROX | The real feature, built from substitute data or an estimate. The substitute is named. |
| OURS | Not in the real system. Kept only with a reason (usually a tool that has no real screen, or a choice by the owner). |
| OPEN | Not yet checked against a source, or no source and no decision yet. Must be resolved. |
| REMOVED | Was on the page with no source and no reason, and has been taken out. Kept in the ledger so it is not added back. |

## How to keep it current

- Any change to a replica page updates its ledger in the same pull request.
- Cite a document by title and section, page or figure only. **Never copy text, figures or
  screenshots from the reference folder into this repo** (see `docs/real-world-references.md`).
- When a newer reference replaces an older one, change the Source column and say so in the row.
- A ledger may point to a deviation log kept elsewhere instead of repeating it (STARS:
  `docs/stars/KNOWN-DEVIATIONS.md`). FDIO's ledger is `docs/fdio/REFERENCES.md`, in its own
  format (sources S#, deviations D#).

## Index

The test reads this table: every replica page must be listed, and every ledger must exist.

| Page | Route | Ledger | Audit state |
|---|---|---|---|
| `tsd/index.html` | `/tfm/tsd`, `/tfm/sectors` | [tsd.md](tsd.md) | Menus, dialogs list and quick keys checked against TSD-C RM 9.6 (2026-12-20) |
| `rmt/index.html` | `/tfm/rmt`, `/tfm/rmt/map` | [rmt.md](rmt.md) | Layout, tabs, query fields and result columns checked against RMT 1.50 User's Guide (2026-12-20) |
| `tfmws/index.html` | `/tfm/ws` | [tfmws.md](tfmws.md) | Seeded |
| `stars/scope.html` | `/stars/{artcc}/{fac}` | [stars.md](stars.md) | Seeded; detail in KNOWN-DEVIATIONS |
| `eram/scope.html` | `/eram` | [eram.md](eram.md) | Seeded |
| `edst/index.html` | `/eram/edst` | [edst.md](edst.md) | Seeded |
| `asdex/scope.html` | `/asdex/{apt}` | [asdex.md](asdex.md) | Seeded |
| `fdio/index.html` | `/fdio` | [../fdio/REFERENCES.md](../fdio/REFERENCES.md) | Every field and command traced (PR 147) |
| `tdls/position.html` | `/tdls/{apt}/position` | [../tdls-sim.md](../tdls-sim.md) | vTDLS clearance delivery, ledger kept in its own format (PR 148) |
| `tbfm/tgui.html` | `/tbfm/{apt}/tgui` | [tbfm.md](tbfm.md) | Seeded |
| `tbfm/center.html` | `/tbfm/center/{ctr}` | [tbfm.md](tbfm.md) | Seeded |
| `tbfm/idst.html` | `/tbfm/{apt}/idst` | [tbfm.md](tbfm.md) | Seeded |
| `tfm/demand.html` | `/tfm/demand` | [fsm.md](fsm.md) | Seeded |
| `tfm/advisories.html` | `/tfm/advisories` | [advisories.md](advisories.md) | Seeded |
| `tfm/compliance.html` | `/tfm/compliance` | [rtfsa.md](rtfsa.md) | Seeded |
| `tfdm/queue.html` | `/tfdm/{apt}/queue` | [tfdm.md](tfdm.md) | Seeded |
| `tfm/poet.html` | `/tfm/poet` | [postops.md](postops.md) | Seeded |
| `tfm/diversions.html` | `/tfm/diversions` | [postops.md](postops.md) | Seeded |
| `dsp/index.html` | `/dsp/{apt}` | [dsp.md](dsp.md) | Period replica built from the PHL DSP photos (2026-12-21) |
| `ids/index.html` | `/ids/{apt}` | [ids.md](ids.md) | Built from the ERIDS / NIDS photos (2026-12-21); **shelved** the same day, page off, code kept |

"Seeded" means the ledger was written from what the code and `CLAUDE.md` already record about
each feature's source. The rows marked OPEN in it are the line-by-line audit still to do.

Pages that follow no real screen (TFDM airport board, TBFM arrival board and metering report,
demand vs. capacity review, PRD check, NAS map, heatmap, track a flight) are our own tools. They are not replicas and
have no ledger; if one is ever made to imitate a real screen, add `data-sim` and a ledger.
