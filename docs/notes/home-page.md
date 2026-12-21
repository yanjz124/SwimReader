# The home page (`/`) lists entry points, not every page

Cleaned up 2026-12-20 at the user's request ("so much stuff and duplicate things"). Groups:
SCOPES (ERAM, EDST, STARS, ASDE-X, TMU WORKSTATION), FLIGHTS, AIRPORTS & WEATHER, RESEARCH, and the
operator-only SYSTEM group. **The TMU workstation is the one card for every TFM tool**: TSD,
FSM/demand, NAS Monitor, TBFM, TFDM, RMT, advisories, RT-FSA, metering report, PRD, POET
and diversion recovery all open from its menus, so they have no home card (the user's call). Pages
whose data a realistic tool already shows (`/tfm`, `/tfm/flow`, `/tfm/aptc`, `/edct`)
are hidden too. FDIO and IDS have their own cards under AIRPORTS & WEATHER, and EDST (an ERAM position tool, not TFM) is in SCOPES after ASDE-X and before the TMU workstation (user, 2026-12-21). `/sectors` was hidden as a duplicate of the NAS Monitor and is back under FLIGHTS: the user says it is not one (2026-12-21). The DSP card was dropped as repetitive; DSP opens from the workstation. A new non-TFM replica gets a card in the fitting group. Every route still answers; the list is a comment in `home/index.html`. A new TFM
tool goes in the workstation's `apps` and Applications menu (`tfmws/ws.js`), not on the home page.

**Each card shows when its page last changed.** `data-src` names the page's files relative to
wwwroot, a directory (`eram`) or a file stem (`tfm/advisories` = `tfm/advisories.*`);
`GET /api/pages/updated?keys=` answers from one `git log --name-only` over wwwroot, cached 10 min
(`PageUpdates`), falling back to file mtimes without git. Commit time, not mtime, because a fresh
clone gives every file the same mtime. Replica pages carry no stamp of their own: it would break
the immersion the user asked for. `PageUpdatesTests` checks every card's `data-src` exists.

The home page is now served through `AssetVersion.Stamp`, like `/stars` and `/airport`.
