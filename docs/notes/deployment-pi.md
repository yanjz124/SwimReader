# Deployment (Raspberry Pi)

## Host
- **Pi**: `JY@JY5` (Debian 12 bookworm, ARM64, 4 cores, 8GB RAM)
- **Co-tenant services**: the Pi also runs unrelated user services that compete for the 4 cores — `vncrcc.service` (uvicorn web app), `larperdetectorv3.service` (bot), and `vatsim2m.service` (VATSIM→JSON; disabled 2026-06-21 as it burned ~⅔ of a core). RAM is ample (8GB); **CPU is the scarce resource** — when diagnosing "high load", check per-process CPU (`ps -eo pid,pcpu,comm --sort=-pcpu`), not memory.
- **SSH**: `ssh JY@JY5` (no password needed). If SSH hangs/`Permission denied`, it's almost always a **local Tailscale problem, not the Pi** — e.g. the PIA VPN kill-switch blocking tailscaled's control-plane traffic. Disable PIA + `tailscale up --reset`. The Pi stays reachable via Cloudflare (`https://swim.vncrcc.org`) regardless.
- **.NET**: installed at `/home/JY/.dotnet`. Runtimes 8.0.24 and 10.0.16 (NETCore + AspNetCore, 10 added 2026-12-21); SDK 8.0.418 only. CI builds the Pi binaries, so the Pi needs only the runtime. The local-build fallback in `deploy.sh` needs an SDK that matches the projects' target framework (SDK 10 after the .NET 10 upgrade), so on SDK 8 it fails rather than building. The service units' `ExecStart` names the build directory (`bin/Release/net10.0/...`); `deploy-artifacts.sh` refuses to deploy (`stale`) when a unit still runs a dll from another target framework's directory, so after a framework change edit both units (`sudo systemctl edit --full <unit>`, then `daemon-reload`).
- **Repo**: `/home/JY/SwimReader`
- **Credentials**: `/home/JY/SwimReader/.env` (same format as local `.env`)

## Systemd Services
| Service | Unit | Port | Working Directory |
|---------|------|------|-------------------|
| SwimServer | `sfdps-eram.service` | 5001 | `tools/SwimServer` |
| SwimReader.Server (STDDS) | `swimreader-stdds.service` | 5000 | `src/SwimReader.Server` |

```bash
# Check status
sudo systemctl status sfdps-eram
sudo systemctl status swimreader-stdds

# Restart
sudo systemctl restart sfdps-eram
sudo systemctl restart swimreader-stdds

# Logs
journalctl -u sfdps-eram -f
journalctl -u swimreader-stdds -f
```

## Auto-Deploy (Smart)
- **Timer**: `swimreader-deploy.timer` polls `origin/master` every 60 seconds
- **Scripts**: `deploy/check-deploy.sh` (git poll) and `deploy/deploy.sh` (smart deploy) — in repo, auto-updated via git
- **Smart restart**: Only restarts services when `.cs`/`.csproj` files change. Frontend-only changes (`wwwroot/`) take effect immediately without restart (ASP.NET serves static files from disk).
- **CI**: GitHub Actions workflow (`.github/workflows/ci.yml`) runs build + test on push/PR to master
- **The Pi installs CI's build instead of compiling (2026-12-21).** On a push to master, after build and
  tests pass, ci.yml's `publish-pi` job uploads `swimserver-<sha>.tar.gz` and `stdds-<sha>.tar.gz` (the
  contents of `bin/Release/<tfm>/`, the same output the local build wrote) plus `.sha256` files to the
  rolling **`pi-builds`** prerelease (newest 15 commits kept). `deploy.sh` downloads, verifies, and swaps
  the directory in (`deploy/deploy-artifacts.sh`), keeping the old one as `<dir>.prev`;
  `deploy/rollback.sh swimserver|stdds` puts it back. While CI is still running it waits
  (`DEPLOY_ARTIFACT_WAIT_MIN`, 20); after that, or when a unit does not run the built dll, or with
  `DEPLOY_ARTIFACTS=0`, it builds locally as before. Not `dotnet publish`: that copies wwwroot beside the
  dll, and Program.cs then moves its working directory into bin/.

**Reboot-safe (2026-12-18).** `deploy.sh` used to pull first and build second, and
`check-deploy.sh` compared HEAD with `origin/master`. A reboot mid-build (2026-12-17, ~20:05Z)
left HEAD at the new commit with nothing built, every later poll read "up to date", and the Pi
ran the old binaries until someone rebuilt by hand. The last **completed** deploy is now recorded
apart from the checkout, in `~/.local/state/swimreader-deploy/` (`deploy/deploy-state.sh`):
`deployed` (build and restart both finished), `pending` (a deploy in progress; a reboot leaves it
behind and the next tick resumes with `--no-incremental`, because a killed compiler can leave a
truncated assembly in `obj/` that is newer than every source), and `failed` (a real compile error,
retried after 30 min rather than every minute). What to build is the diff from `deployed`, not
from the pre-pull HEAD. Builds run under `nice -n 15 ionice -c 3`, and `dotnet build-server
shutdown` frees the resident compiler afterwards.

**The timer was not running these scripts.** Found the same day: `swimreader-deploy.service` ran an
untracked `/home/JY/SwimReader/check-deploy.sh` (dated Feb 13) that called an untracked root-level
`deploy.sh`, so every change to `deploy/` in this repo had never reached the deploy that actually
ran. `deploy/systemd/` holds the reference units; ExecStart must be `deploy/check-deploy.sh`.

**The watchdog's `min-memory` is in pages, and this kernel's pages are 64 KB** (the daemon logs
"65536 byte pages" at startup). `min-memory = 10000` is therefore **~625 MB**, not ~40 MB, and the
2026-12-17 23:01 EST reboot was that check firing with 606 MB still available. The 15:08 EST reset
had no shutdown record and no watchdog error: the box stalled (Kestrel logged 51 s of thread-pool
starvation, swap nearly full) while the deploy compiled SwimServer, and the hardware timer reset it.

```bash
# What is deployed vs checked out
cat ~/.local/state/swimreader-deploy/{deployed,pending,failed} 2>/dev/null; git -C ~/SwimReader rev-parse HEAD

# Check deploy timer
systemctl list-timers swimreader-deploy.timer

# View deploy logs
journalctl -u swimreader-deploy.service --no-pager -n 30

# Manual deploy
/home/JY/SwimReader/deploy/deploy.sh
```

## The SD card is the bottleneck now, not the CPU (2026-12-21)

Symptom: the public site answered even a 40-byte `robots.txt` in 4 to 9 s now and then, then went
back under 100 ms. Kestrel logged its heartbeat running late ("thread pool starvation") 30 times in
three days, from 3 s up to **1 min 53 s** (2026-12-20 11:25 EST, when journald itself hung for 3 min
on the disk and systemd killed it).

Measured on the box: `mmcblk0` **100% busy** (diskstats io_ticks over 30 s) while writing only
**~1.3 MB/s**, with ~100-150 MB dirty waiting. The card is saturated by many small scattered writes,
not by volume:
- the replay recorder appends to **~190 files at once** (one per TAIS facility plus ERAM, a new
  segment file per facility after every restart);
- the replay compactor runs nearly around the clock: 5,740 `.gz` hours waiting, growing by day
  (865 / 2,073 / 2,802 for Dec 19/20/21), ~340 files an hour, each read, re-encoded and re-read to
  verify;
- after every restart the airline-research index reads the 90-day flight log (509 MB), 36 to 129 s
  on a quiet card and over 15 min behind the compactor;
- `flight-history` (~200 MB/day), `postops` (~115 MB/day), and `flights.json` (72 MB, rewritten every
  few minutes).

When the card falls behind, any thread that touches it waits, including journald, every
`Console.WriteLine` behind it, and the many synchronous `File.WriteAllText` saves on the thread
pool, so requests queue. A deploy's bare `sync` waited on all of it: blocked over 120 s on
2026-12-21 12:17 EST (kernel hung-task report), which is why that deploy took 8 min and the site
stopped answering during it.

What changed: the compactor, the airline index and the flight-log backfill demote their own thread
to I/O class `idle` and nice 19 (`Services/BackgroundPriority.cs`; BFQ honors the idle class).
`ThreadPriority.BelowNormal`, which they used before, is ignored by .NET on Linux. The deploy now
fsyncs only its own files. And `Console.Out`/`Console.Error` now go through a bounded queue drained by one thread (`Services/NonBlockingConsole.cs`): a log line is dropped and counted rather than blocking, because one writer stuck on a full journald pipe held the console lock for every thread that logs, the Solace receivers included (a follow-up measurement on 2026-12-22 saw six whole-process freezes of 2-66 s in 12 minutes, data unread in the sockets, almost no CPU, journald and jbd2 in D state). `SWIM_BLOCKING_CONSOLE=1` restores the old behavior. None of this fixes the card itself: moving `replay/`, `flight-history/` and
`heatmap-cache/` (~70 GB) to an SSD is the real fix.

## Logging volume (don't let it eat the journal)

The Pi's journal is capped at 500 MB. Left unchecked the two services were writing **~340 lines/s**
between them (`swimreader-stdds` ~400/s on its own), which rotated the journal away every **~33
minutes** — so after any incident, reboot or feed anomaly there was no history left to diagnose it,
and the SD card was taking constant writes.

Two causes, both fixed:
- `src/SwimReader.Server/appsettings.json` had `"SwimReader": "Debug"`, so production ran at debug
  level (TrackStateManager / ParserPipeline / CallsignEnrichmentService per-message lines). It is now
  `Information`, with `Debug` moved to `appsettings.Development.json` where it belongs.
- SwimServer's `[CLR]`, `[INTERIM]` and `[HOLDBAR]` per-message traces — investigation output from
  working out how SFDPS signals clearance/interim changes — now go through `Trace.Write` and are
  **opt-in**: `SWIM_TRACE=CLR,INTERIM,HOLDBAR` (or `all`).

If you need that detail back on the Pi, set `SWIM_TRACE` in the unit file briefly rather than
re-enabling it permanently.

## Flight State Cache
On shutdown (SIGTERM) and every 5 minutes, all flight data is serialized to `flight-cache/flights.json.gz`. On startup, the cache is loaded before Solace connects, so flights survive restarts with no data loss. Cache older than 60 minutes is discarded (matches purge timer).

**Saves are compressed (`SaveFile`, 2026-12-26).** `flights.json` was 55 MB every 5 minutes and
`aircraft.jsonl` 17 MB every 2, on a card that was over 90% busy; flight saves took 8 to 10 minutes at
midday. Both are now `.gz`. A start reads the newer of the plain and compressed copies and falls back
to the other if it is damaged. **Going back to a build from before this:** `deploy/rollback.sh
swimserver`, or push a revert; both unpack the saves first and create `tools/SwimServer/plain-saves`,
which makes the running server write plain files, its shutdown save included. The next normal deploy
removes that file. Swapping builds by hand skips all of this: run `source deploy/deploy-paths.sh &&
plain_saves` from the repo root first.

## Cloudflare Tunnel
- **Tunnel ID**: `07b88be3-c0eb-423b-97d4-57bde0bb21da`
- **Config**: `~/.cloudflared/config.yml`
- **Service**: `cloudflared.service`
- **Route**: `swim.vncrcc.org` → `http://127.0.0.1:5001` (SwimServer)

**DNS (manual step in Cloudflare dashboard):**
- CNAME `swim` → `07b88be3-c0eb-423b-97d4-57bde0bb21da.cfargotunnel.com` (proxied)

**Public URLs (once DNS is configured):**
- ERAM scope: `https://swim.vncrcc.org/eram.html`
- Flight table: `https://swim.vncrcc.org/index.html`
- Stats API: `https://swim.vncrcc.org/api/stats`
- ASDE-X directory: `https://swim.vncrcc.org/asdex`
- ASDE-X scope: `https://swim.vncrcc.org/asdex/{airport}` (e.g., `/asdex/kdca`)
- ASDE-X API: `https://swim.vncrcc.org/api/asdex`
- TDLS directory: `https://swim.vncrcc.org/tdls`
- TDLS airport: `https://swim.vncrcc.org/tdls/{airport}` (e.g., `/tdls/kord`)
- TDLS API: `https://swim.vncrcc.org/api/tdls`

**Not yet exposed externally:**
- STDDS/DGScope on port 5000 — needs either a reverse proxy or separate tunnel hostname to expose `/dstars` paths

## Kept out of search engines

Every response carries `X-Robots-Tag: noindex, nofollow, noarchive`, and `/robots.txt` answers
`Disallow: /` without signing in (`Services/NoIndex.cs`, first middleware in Program.cs, so the
HTTPS redirect and the gate's 401 carry the header too). The header is what drops a URL from
Google; robots.txt alone only stops crawling, and a crawler that obeys it never sees the header.
Check with `curl -sI https://swim.vncrcc.org/` and `curl -s https://swim.vncrcc.org/robots.txt`.
Removing something already listed faster needs Google Search Console (the owner's account).

## Sudoers
JY can restart swim services without password (`/etc/sudoers.d/swimreader`):
```
JY ALL=(ALL) NOPASSWD: /usr/bin/systemctl restart sfdps-eram
JY ALL=(ALL) NOPASSWD: /usr/bin/systemctl restart swimreader-stdds
```
