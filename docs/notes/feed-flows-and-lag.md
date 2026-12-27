# One session can't drain SFDPS — run several (`SFDPS_FLOWS`)

**Symptom:** sparse history trails and tracks dropping to coast on the scope, while the server
logged nothing wrong. The SCDS portal told the real story: SFDPS **ingress ~85 msg/s (2.4 MB/s)
against egress ~35 msg/s (1.1 MB/s)**, the queue pinned at its 5-6k limit all day, and
**120-170k messages expiring per sample bucket** — continuous, permanent loss. Overnight, when
ingress fell below ~45/s, egress matched it exactly, the queue drained to zero and expiry stopped.

**It was never our processing.** The handler takes 1.4 ms and the dispatch thread was 95% idle
while this happened; CPU was 55% idle; each feed already had its own context and dispatch thread;
there were no reconnects; sampling the counter every 250 ms showed no stalls (longest gap 0.25 s).
Ack tuning (timer 1000 ms -> 50 ms, threshold 60% -> 10%) changed nothing. The ceiling sat below
the application, in **one session's transport** — which, with SCDS-mandated compression, is a
single serial stream.

**Fix: bind several flows to the same queue.** A Solace queue is competing-consumers — each
message is delivered to exactly **one** bound flow — so N flows drain N× faster with no
duplication and no loss. Each needs its own context (a context has one dispatch thread), so it is
N × (context + session + flow). `SFDPS_FLOWS` sets N, default **3**.

| | before | after (3 receivers) |
|---|---|---|
| throughput | 29 msg/s, 1.0 MB/s | **~95 msg/s, 2.4-3.0 MB/s** |
| lag behind publisher | 63 s, pinned | **3-5 s** |
| queue | pinned at 5-6k, 150k expiring/bucket | drains |

**Processing stays single-threaded** behind one lock (`sfdpsProcessGate`). The handler sustains
~700 msg/s alone, far above the ~95/s needed, and `FlightState` keeps the serialization its
mutation logic was written against. Only the transport is parallel, because only the transport was
the bottleneck. Each receiver also runs its own silence watchdog, so one dead flow is detected and
reconnected while its siblings are busy.

All five bridges take the same shape now — `SolaceTuning.Receivers(env, default)` and a
`_processGate` lock per bridge. Defaults: **SFDPS 3, TBFM 10, TFMS 3**, the rest 1 (cap 12), via `SFDPS_FLOWS` /
`TFMS_FLOWS` / `STDDS_FLOWS` / `TFDM_FLOWS` / `ITWS_FLOWS`. TFMS went from 10-12 s of lag to
**1.1 s** on two receivers; TFDM and ITWS sit at 0.0-0.1 s on one and need nothing.

## TBFM hit the same ceiling at 3 flows (2026-11-03)
The lesson above is not hypothetical and it recurred. TBFM shipped with `TBFM_FLOWS` default 3,
which was enough when it was measured. At full daytime volume it was not:

| | 3 receivers | 6 receivers |
|---|---|---|
| throughput | 241 msg/s | **371 msg/s** |
| lag | **11-13 s, flat** across ten minutes and three restarts | **sawtooth 0.4-12.9 s**, mean 7.5 |
| busyPct | 2.9% | 13.3% |
| discards | 0 | 0 |

Everything pointed the same way as SFDPS: flat non-zero lag, trivial parse load, no discards — so
the ceiling was the single session's transport, not our processing. **A flat lag and genuine
upstream latency are indistinguishable until you lift the ceiling and watch**, which is the whole
reason the number is worth sampling rather than glancing at. It drained instantly. Default is now
6; the same check applies to any feed whose lag sits flat and non-zero while `busyPct` is low.

**What "fixed" looks like here is a sawtooth, not a flat low number — don't spot-check it.**
Measured over 10 minutes at midday volume, 1 h 40 m after a restart, 6 receivers: lag cycles
**0.4 s to 12.9 s**, mean 7.5, dropping under 2 s six separate times. A single sample is therefore
worth nothing — glance at the peak and the feed looks exactly as broken as it was at 3 flows
(this happened: a 12.2 s reading was briefly taken for a regression). What distinguishes the two
is that **3 flows never came down at all** while 6 reaches ~0 repeatedly, which means capacity now
exceeds publisher rate.

The residual peaks are **upstream, not our ceiling**: throughput during them (351-518 msg/s) is no
higher than during the troughs (384-392), so we are not drain-limited — if we were, the peaks would
coincide with maximum throughput. `busyPct` stays 4-14% and discards stay 0 throughout. CPU is not
it either; peaks appeared with the box 65-83% idle, and the deepest troughs happened to fall while
load was 10-13 from an unrelated job. Raising flows further would not move this.

## SFDPS outgrew 3 flows too (2026-11-04) — and 60 s of it looked exactly like upstream latency
Third time for this shape, and the first where the wrong answer was actively argued for by the
dashboard. Reported as "why is everything behind". Settled 10-minute window, 3 flows:

| | |
|---|---|
| throughput | 97.8 msg/s, **2.70 MB/s** — sitting on the documented 3-flow ceiling |
| lag | 61.3 s, **floor 60.1 s**, flat for hours at 5 h uptime |
| discards | **0** |
| parse | gate held ~12% of wall time — about 8x headroom |
| gate contention | **0.0%** |
| CPU | ~idle; clock +0.7 s, NTP synced |

Everything after the socket was nearly idle, so the ceiling was the session transport again.
`SFDPS_FLOWS` **3 → 6** and the backlog drained in under two minutes:

| t | rate | MB/s | lag | floor |
|---|---|---|---|---|
| +1 min | **131.6/s** | **3.71** | 22.3 s | 22.3 s |
| +2 min | 86.8/s | 2.35 | 2.4 s | 2.3 s |
| +16 min | 94.3/s | 2.30 | 2.7 s | **2.1 s** |

**The t+1 min spike is the whole proof.** 131.6 msg/s and 3.71 MB/s is far above the ~85 msg/s
the publisher sustains, which is what draining a backlog looks like; at 3 flows we matched
publisher rate exactly and therefore never drained, which is *why* the lag was so perfectly
flat. A standing backlog and genuine upstream latency are the same picture until capacity
exceeds publisher rate — so the only way to tell is to lift the ceiling and watch. Floor
**60.1 s → 2.1 s**.

Same round: **TBFM 6 → 8** (volume had grown 371 → 477 msg/s since 6 was set), floor
**5.2 s → 0.4 s**, which restores the sawtooth that this file notes is what "fixed" looks like
here. **STDDS 1 → 3** on the SwimServer side, floor 6.9 s → 3.7 s and its share of the shared
queue 74 → 183 msg/s.

**Flow counts are not set-and-forget.** Each of SFDPS, TBFM and STDDS was sized against a
measurement and then quietly outgrown. The signature is always the same — a lag floor that
never reaches zero while `busyPct` and `waitPct` are both low — and it is worth re-checking
after any period of publisher growth rather than waiting for someone to notice.

## TBFM and TFMS outgrew theirs again (2026-12-17)
`/api/feed` read both `behind`: **TBFM 13.8 s lag, 10-minute floor 13.3 s** on 8 flows (busy 13%,
wait 0.8%), and **TFMS 13.0 s, floor 11.6 s** on 2 flows (busy 16%, wait 2%). Same signature as
every earlier round. TBFM was already at the old cap of 8, so the cap is **12** now and the
defaults are **TBFM 10, TFMS 3**.

**The Pi's `.env` set `TBFM_FLOWS=8` and `TFMS_FLOWS=2`, and an env value beats the code
default**, so the deploy alone changed nothing: both still read 8 and 2 flows and `behind` 20
minutes after it. The `.env` now says 10 and 3. Measured after that (2026-12-18), eight samples over
four minutes from 15:05Z (10:05 Eastern):

| | lag samples | 10-min floor | state |
|---|---|---|---|
| TBFM, 10 flows, 368-504 msg/s | 12.9-15.5 s | **0.6 s** (was 13.3) | `lagging` |
| TFMS, 3 flows, 58-124 msg/s | 0.3-14.7 s | **0.1 s** (was 11.6) | ok / `lagging` |

Both floors now reach ~0, which is the test. TBFM's samples still sit at 13-15 s between drains,
the same upstream sawtooth described for 6 flows above, so a single reading of it still looks
broken; the floor is what changed. Overnight (02:15Z) the floors were 0.3 s and 0.1 s.

## TBFM at 10 flows: the lag is not flows and not parsing (2026-12-18)
Sampled read-only on the Pi, 15:39-15:43Z, on a process restarted at 15:38 by an auto-deploy
(so only ~29 windows): TBFM 374-519 msg/s, lag **4.4-17.4 s**, busy 3-13%, wait 0.1-2%,
discards 0. Two facts point away from our flow count and our parse path:

- **TFMS spiked at the same time** — 11.4, 14.4, 8.9 s at 15:40:33-15:41:33Z, exactly while TBFM
  peaked at 15-17 s — on its **own** queue and sessions, 3 flows, floor 0.2-0.5 s. Two
  independent queues stalling together is a shared cause: the SCDS side, the network, or the Pi
  itself (load average **~15 on 4 cores** for the whole 15 minutes before; a starved dispatch
  thread is not counted in `busyPct`, which only times our handler).
- **Throughput is lowest at the lag peaks and highest as lag falls** (318 msg/s at 17.4 s, 505-519
  as it dropped to 4-7 s): delivery pauses, then drains. Parsing that could not keep up would show
  the opposite, high busy with flat throughput.

So adding flows past 10 is not the next step. `GET /api/tbfm/lag` (`TbfmLag.cs`) splits each
message's age at the Solace `SenderTimestamp` against the TBFM document's own `envTime`:
`upstreamSec` (the center's TBFM to the SCDS publisher, FAA side) and `deliverySec` (SCDS publish
to our receipt), **per center**. All centers share one FIFO queue, so a stall on our side or the
broker's moves `deliverySec` for every center in step; a delay in `upstreamSec`, or in some
centers only, is in the FAA's pipeline. Read it over 10 minutes with the box not building, and
compare the timing of TBFM's delivery peaks with TFMS's lag. `history` also carries `stallMaxMs` (how
late a 100 ms sleep woke) and `gcPauseMs`, so a delivery peak can be checked against this process
actually being held up. Receipt is stamped before the process gate, so gate wait is not booked as
delivery.

## TBFM's lag measured both ways (2026-12-22): two causes, one of them ours
Two read-only runs on the Pi, 10 flows: 12 minutes of `/api/feed` against the TBFM sockets' Recv-Q
(01:06-01:18Z), then 15 minutes of `/api/tbfm/lag` after 20 minutes of uptime (01:51-02:07Z).

**1. The everyday sawtooth (up to ~15 s) builds before the data reaches the Pi.**

| medians, 83 windows of 10 s | delivery | msgs / 10 s | stall ms | GC ms | Recv-Q |
|---|---|---|---|---|---|
| delivery >= 4 s (34) | 10.2 s | 5,194 | 76 | 1,137 | 0 |
| delivery < 4 s (49) | 0.5 s | 3,637 | 75 | 1,017 | 0 |

- `upstreamSec` is 0-0.5 s for every center but ZDC, so the centers' own TBFM systems are on time.
- `deliverySec` moves together across all centers (0.97-1.00 with the feed mean): it is in the
  shared path.
- Recv-Q was 0 in 30 of the 34 slow windows, so the data was not waiting in our kernel. SFDPS and
  TFMS, on the same broker address, were on time through the peaks in the first run, so it is not
  the network either.
- It comes in bursts about 2 minutes apart, 30-60 s each, when volume jumps by about half.
- It is not a flow ceiling that shows: 722 msg/s crossed at 4.2 s of lag, and 340-390 msg/s at
  8-12 s. The peaks were also ~13 s at 6 flows (2026-11-03) and ~15 s at 10.

What is left is the SCDS side: its queue, or its publisher handing bursts over late. That is by
elimination. Our ack latency was not varied on its own; the 6 vs 10 flow comparison argues against
it, but those were different days. **Do not add flows for this.**

**2. Freezes are ours: the SD card.** Recv-Q passed 1 MB in 11 episodes across the two sessions, up
to 66 s, and every feed fell behind at once (TBFM peak 63 s). The card ran 83% busy at 1.4 MB/s, 1.9 s per
write; paging was almost nil (0.03 major faults/s). Threads in D state were in file and ext4
journal waits. How a disk wait stops the receivers is not proven. `stallMaxMs` does **not** catch
these (111 ms at most during two of them): the process is still scheduled, its threads are blocked.
Use Recv-Q (`ss -tn`) for that. The remedy is less writing on that card; see `deployment-pi.md`.

**ZDC's TBFM really is ~46 minutes late, and it overwrote newer times.** Sampled 02:14-02:41Z from
the debug ring (1,776 ZDC messages): 77% are its live amendments, 45-48 min old on arrival and not
catching up; 23% are full snapshots (all `NEW`), 0.4-7.6 min old, one about every 15 min trickled out
over 7. The other 19 centers' messages were all under 17 s. The delay is before SCDS stamps the message. Of 78
runway ETAs in the old stream, 57 were already past on arrival. The two streams interleave, and our
merge had no time check, so an old amendment replaced the snapshot's value (up to 19.6 min apart).

Now a record keeps the `envTime` of its newest document, and a message more than 60 s older is
skipped, `DEL` included (`staleSkipped` in `/api/tbfm/debug`). The slack matters: updates are partial
and our parallel receivers reorder them by seconds. So while this lasts, a ZDC flight refreshes from
the snapshots; one not in a snapshot yet still shows the late value, with its true age. "Seen" times
use the document time when it is late, so an STA that was already past is not kept alive as
"re-sent". `dataDelaySec` drives the DATA n MIN LATE chip on `/tbfm` and the PGUI's Delayed Data
alert. In `/api/tbfm/lag`, messages over 2 minutes late upstream are only counted, as `staleMsgs`:
ZDC's swamped every mean they were in.

## Lag is the metric — `PosAge` cannot show this
`FeedHealth` reports `lagSec`/`lagPeakSec` per feed (publisher's own timestamp vs our receipt,
averaged over the 10 s window then reset), plus `kbPerSec` and `avgMsgBytes`. **Watch lagSec.**

`PosAge` counts from **receipt**, so a consumer draining an hours-old backlog still stamps every
record "fresh" and every dashboard looks healthy — which is how a halved feed hid for months, and
why "position ages look fine" is not evidence of anything. `FlightState.PositionFixTime` now keeps
the radar fix time from `<position positionTime="...">`, reported as `FixAge` beside `PosAge`;
`PosAge - FixAge` is the lag. Display logic still runs off `PosAge`, so coast and extrapolation are
unchanged.

A trap worth remembering: a **constant** lag reads like fixed upstream latency, and was initially
misread that way here. It was the backlog — constant precisely *because* delivery was pinned at the
ceiling. A real pipeline delay and a saturated queue look identical until you lift the ceiling and
watch whether the number drains.

## Restarts expire messages — keep shutdown short
TFDM's queue holds ~150 messages, under a second at 190 msg/s, so **every second of shutdown is
thousands of messages expired at the broker**, visible as spikes on the portal's Expired Message
Count that line up with `Started sfdps-eram` to the minute. Shutdown used to run everything
unconditionally, overrun systemd's `TimeoutStopSec=10`, and get SIGKILLed — paying for the
expensive work and then throwing it away. (It did *not* corrupt the flight cache: that write is
tmp+rename.)

`GracefulShutdown.Run` now takes a **5 s budget and a per-step deadline**, because a budget checked
only between steps cannot stop one slow step. Each step runs on a thread and is abandoned if it
overruns; that is safe here because the cache write is atomic and the replay streams are flushed as
written. Measured per step, which is the point of logging them:

| step | cost |
|---|---|
| stop timers | 0 ms |
| ITWS history | ~100 ms |
| sector/airspace | ~110 ms |
| replay recorders | **2.1-2.9 s** |
| flight cache (no backfill) | >2.6 s — usually abandoned |
| aircraft DB | **5.0 s** when dirty — moved last |

The aircraft DB saves on its own 2-minute timer and no-ops when clean, so the shutdown copy is
worth at most two minutes of last-seen timestamps against ~1000 expiring messages. The flight cache
skips `BackfillFromEvents` on this path (re-parsing stored XML per flight dominated it) and its
periodic save moved 15 min -> **5 min**, since the periodic save is what the cache actually is.

**One slow write used to cost every save after it.** A step's deadline was all that was left of the
budget. At the 17:54 ET stop on 2026-12-24 ITWS history, normally ~100 ms, took the whole 5 s and 13
saves never started. In the 10 stops logged since Dec 22 the flight cache was skipped every time and
ITWS history overran in 6. A step is now waited for 400 ms, then left running while the next starts,
and the slow ones share what is left at the end.

**Cutting the host's wait to 2 s was not enough to stop the SIGKILLs.** At that same stop the saves
ended 5 s in, the 10 s limit passed, and the process took 9 s more to go away *after* the SIGKILL.
A killed process that lingers is stuck in the kernel, and the SD card is the likely reason (its writes
were measured at ~1.9 s each, see `deployment-pi.md`), not confirmed. `[Shutdown] host stopped` in
the log now separates the two: a kill after that line loses nothing the saves had finished.

**Result: the queue is unbound ~18 s per restart, down from 29-42 s.** Still worth batching `.cs`
deploys — the auto-deploy timer restarts on every backend push.

## Memory: what grew, and why the working set never came back
A `gcdump` (safe to take right after a restart, when the heap is ~1.3 GB — not at 5 GB on an 8 GB
box) found **4.87M of 7.3M objects were strings** on a process holding only 12,500 flights. That is
a cache, not live traffic.

`FlightHistoryIndex` kept a `List<IndexEntry>` per date in a static dictionary and **never
evicted**. Six strings per entry, ~50k entries a day, so ~8 MB of permanently retained heap per day
searched — and the flight table queries the 7 most recent days as you type, against 48 days on
disk. Measured: searching 9 days grew the heap **462 MB**. `MaxCachedDates` now bounds it, LRU,
never evicting today (it is appended to on every flight purge). A dropped day re-reads its `.idx`.

**That bound was first set to 3, which was below every caller's window and made the cache do
negative work.** Both callers scan **7** days — the flight table (`HIST_MAX_DATES`) as you type,
and `/api/dispatch/search` at `days=7` — so each request walked days 1..7, evicted the early ones
before finishing, and re-read all seven `.idx` files from the SD card next time, under
`FlightHistoryIndex`'s single global lock. Measured on the route finder: a city pair took
**0.008 s at `days=1` and 2.5-3.3 s at `days=7`, with no improvement on repeat** (a 100% miss
rate), and the log carried 98 eviction lines in 30 minutes. An *airline* search stayed at 0.10 s
only because it fills its result cap on the first day-file and breaks out before touching the
rest — which is what made this look like "airport pairs are slow" rather than a cache bug.

It is **8** now: the 7-day window plus today, which is never a victim and so occupies a slot.
Still bounded (~80 MB, not the 400 MB+ of 48 days) — bounding was the point, 3 was not. **A cache
smaller than the working set is worse than no cache**: it pays the eviction bookkeeping and the
re-read both. If a caller ever widens its window, raise this with it.

The other half was `ReadMatching` returning a `List`: callers filter what comes back and stop at
their own cap, so the dispatch search read up to **1,000 records per day-file across 7 days to
produce at most 200 results**, each a seek+read in a ~300 MB `.jsonl` on the SD card. It yields
now, so the caller's `break` stops the I/O. Every caller enumerates once with `foreach`; add one
that takes `.Count` or re-enumerates and it must materialise at that call site.

Measured end to end on city pairs at `days=7`: **2.5-3.3 s every time → 0.08-0.31 s warm**, with
the worst outliers (KSAN-KOAK 12.6 s, KSTL-KTPA 8.9 s) now 0.31 s and 0.12 s. The **first** query
after a restart is still seconds — seven index files and a cold page cache — which is inherent,
and worth knowing before reading a post-deploy measurement as a regression.

The second half: the working set grew 465 MB in that test and **never came back**, because
`RetainVM` kept freed segments reserved. That was justified when RAM was ample; at 5.0 GB RSS /
53% fragmentation on a box that had started swapping to the SD card (16-24% iowait, flush worker
permanently in D state) it was not. It is off now. **Working set 5.0 GB -> 2.4 GB.**

## The biggest writer on the box was not SwimServer
An I/O audit (per-process `write_bytes` deltas + per-directory growth over 60 s) found the top
writer was **swimreader-stdds at 70 MB/min**, against SwimServer's 25 and the unrelated vncrcc
app's 43 — and it held no data file open, which is the signature of short-lived writes.

It was `dstars-cache/state.json`: **69 MB, rewritten whole every 60 s, ~100 GB/day onto the SD
card.** Two causes, both fixed without changing what the cache does:
- `Save` exported *every* target the adapter had cached plus its per-target track/flight-plan JSON
  and history, and `Load` then discarded anything older than `TargetTimeout` (45 s) — most of each
  write existed to be thrown away on the way back in. `ExportCaches` now takes the set being
  persisted; targets are filtered to a 3-minute window on the way out.
- The periodic save ran every 60 s, but a snapshot is only useful if it is younger than 45 s when
  loaded, so the periodic copy was already stale on most restarts. What seeds a normal restart is
  the `StopAsync` save on SIGTERM. Now every 10 minutes.

**69 MB/min -> 3.1 MB/min (95% less); load average 11.8 -> 3.7, iowait mostly 0-1%.**

## A working-set sample is as useless as a lag sample — I got this wrong first
Worth recording as a mistake, because it is the *same* mistake this file already warns about for
lag, made on a different metric an hour later.

Two readings after the 6-flow restart — 5,796 MB at 18 min and 6,198 MB at 20 min, with host free
memory down to 335 MB — were read as a linear ~200 MB/min climb toward swapping, and written up
here as "memory is now the binding constraint, do not raise any more flow counts". Sampling it
properly over nine minutes says otherwise:

| t (uptime) | 20:47 | 21:48 | 22:48 | 23:48 | 24:48 | 26:57 | 27:57 | 28:57 |
|---|---|---|---|---|---|---|---|---|
| working set MB | 5557 | 5794 | 5516 | 5771 | 5186 | 5511 | 5088 | **4600** |

It **sawtooths with the GC cycle and trended down**, host free memory recovered 335 MB -> 1,543 MB,
and **no swap was used at any point**. 6,198 MB was a peak, not a trajectory. The comparison that
made it look like a regression — "5.8 GB in 18 min where 3 flows took 70 min to reach 4.9 GB" — was
a peak against a single historical sample of unknown phase, which is not a comparison at all.

So: the working set at 6 flows runs **~4.6-6.2 GB, bounded, cycling, no swapping**, with SFDPS
steady at 94.8 msg/s / 2.5 s lag / 2.1 s floor. It is high on an 8 GB box and the unidentified
growth noted below is still real and still unsolved — but it did not become the binding constraint,
and nothing here needs dialling back.

**The rule generalizes past lag:** any metric that moves with a collection cycle, a burst, or a
flush needs a window, not a reading. For the working set that means several minutes of samples
spanning at least one gen2 collection. `GET /api/debug/memory` plus a gcdump taken shortly after a
restart (while the heap is still small enough to dump) is still the way into the growth itself.

One transient worth knowing: `/api/system` failed to answer once during that window (the sample
where host free dipped to 98 MB). Single occurrence, available memory stayed above 1.1 GB, and the
feed never faltered — but a GC pause long enough to drop a request is the first thing that would
show if this ever did become the constraint.

## Memory is still not solved
Two real leaks were found and fixed (the history-index cache, RetainVM) and the working set
dropped 5.0 -> 2.4 GB — but it climbs again, and faster now, because the feed fix means 3x the
SFDPS volume to allocate for. Measured 70 minutes after a restart: working set 4.9 GB, heap
3.2 GB, **1.2 GB fragmented**, 117 gen2 collections, with ~864k flight events (61 per flight, at
the 100 cap). Events alone cannot account for it. Whatever else accumulates has not been
identified; `GET /api/debug/memory` plus a gcdump taken shortly after a restart (when the heap is
small enough to dump safely) is the way in.

**Most of it was answered on 2026-11-15, and not by a gcdump** — see the two sections below. It was
never a leak: the live heap was flat while the *uncompacted* heap tripled, because a 1 MB gen0
budget against 100 MB/s of allocation promotes everything. What remains open is the allocation rate
itself and a 1.2 GB LOH.

## The watchdog was rebooting the box, and the load was not CPU

Reported from outside as "why is it down". **12 reboots in 3 days**, all in daytime traffic, none
overnight. The cause is one line:

```
19:01:13 watchdog[1071]: loadavg 26 10 7 is higher than the given threshold 24 18 12!
19:02:08 watchdog[1071]: loadavg 46 19 10 ...
19:02:18 watchdog[1071]: Retry timed-out at 65 seconds for <load-average>
19:02:18 watchdog[1071]: shutting down the system because of error 253 = 'load average too high'
19:02:19 systemd[1]: Received SIGTERM from PID 1071 (watchdog)
```

**`last -x reboot` shows these as CLEAN shutdowns**, because the watchdog reboots gracefully — so
the reboot record looks exactly like somebody typing `reboot`, and reading it that way cost a round
here. Several entries have no `shutdown` record at all, which is the hardware timer rather than the
daemon; the daemon's own reboots are the tidy-looking ones.

Ruled out by direct check, each of which would have been the obvious culprit: no OOM kill (**0**
occurrences in the whole preceding boot), no undervoltage, no thermal throttling, no hung-task
timeouts, nothing in the deploy log. `ReplayCompactor` looked like the answer for a while — 187
`[REPLAY] Closed` lines land together at the hour boundary and most reboot timestamps cluster just
past the hour — but it is single-threaded at `BelowNormal`, sleeps at least as long as each file
took, and does not start until 20 minutes after an hour closes. Reading the code killed that theory
faster than measuring would have.

**The load average counts uninterruptible tasks.** Once SwimServer's working set squeezes the page
cache and writeback backs up on the SD card, load climbs past 24 with nothing burning a core — the
site was still answering requests right up to the SIGTERM. So the watchdog was converting a slow
patch into a 90-second outage of every service on the box.

Thresholds **raised, not removed**: 24/18/12 -> 80/60/40. `min-memory` and `max-temperature` stay,
because those catch a box that is genuinely wedged rather than merely busy, and the observed peak
was 46/19/10.

Two traps in applying that, both of which bite silently:

- **All three limits had to move.** The reboot line reads `loadavg 46 19 10` against `24 18 12`:
  load5 was over its own limit too, so changing `max-load-1` alone would have changed nothing at
  all while looking like a fix.
- **`systemctl restart watchdog` leaves the box unsupervised.** The stop step exits 1, which fires
  `OnFailure=wd_keepalive.service`; keepalive takes `/dev/watchdog` — so the hardware timer keeps
  being petted and the box does *not* reset — and its start **cancels the queued start** of
  `watchdog` ("Job for watchdog.service canceled"). `systemctl is-active watchdog` then reads
  **inactive** while the box looks perfectly healthy and no load, memory or temperature check is
  running. A plain `systemctl start watchdog` afterwards fixes it. Always confirm with
  `lsof /dev/watchdog` that the holder is `watchdog` and not `wd_keepalive`.

## It was never a leak: a 1 MB nursery against 100 MB/s

**`dotnet-counters` attaches to the live process** — no restart, no gcdump, and it answered in 45
seconds what "memory is still not solved" had resisted for weeks. It is already installed in
`~/.dotnet/tools/` on the Pi; `which` does not find it, and it needs
`DOTNET_ROOT=/home/JY/.dotnet` or it reports a *missing runtime* rather than a missing variable.

| | before | after |
|---|---|---|
| **Gen 0 GC budget** | **1 MB** | 67 MB |
| gen0 collections | **250 / 10 s** | **12 / 10 s** |
| % time in GC | **41%** | **8%** |
| time paused by GC | 1,352 ms / 10 s | 782 ms / 10 s |
| **GC fragmentation** | **54.7%** | **14.5%** |
| gen2 size | 3,947 MB | 2,575 MB |
| GC committed | 4,851 MB | 4,161 MB |
| working set | 5,330 MB | 4,586 MB |
| process CPU | 27.9% | 17.0% |
| allocation rate | 1,009 MB / 10 s | 906 MB / 10 s |

**What separated this from a leak was a 45-minute window, not a snapshot.** `gcHeapMB` — the live
heap — was **flat** (1,862 -> 1,918 MB) while `fragmentedMB` **tripled** (810 -> 2,206) and the
working set climbed +23.5 MB/min. Nothing was being retained; the heap simply could not be reused.
Three gcdumps' worth of hunting for what accumulates was looking in the wrong place.

Allocating ~100 MB/s (**360 GB/h**) against a 1 MB gen0 budget is 25 collections a second, so
objects that should die in the nursery are promoted instead, and background gen2 **sweeps but never
compacts** — hence gen2 committing about twice its live set. The fix is one line,
`DOTNET_GCgen0size=0x4000000` (64 MB), in a drop-in at
`/etc/systemd/system/sfdps-eram.service.d/gc.conf`, reversible by deleting that file. Workstation
GC, concurrent GC and `RetainVM=false` were already set correctly and were not the problem.

**The shape of the fix is a sawtooth, not a lower number** — the same thing this file says about
TBFM's lag, on a different metric. Before, the troughs rose 4,022 -> 4,610 MB across 25 minutes and
nothing was *ever* released. After, it climbs **faster** (+56 MB/min) to a barely-changed peak and
then **gives back 1.3 GB in a single gen2 collection** (4,404 -> 3,323 MB at 01:45) and starts
again. Peak working set is not the win; the release is. `availMB` bottomed at **2,559 MB** against
the ~300-700 MB that preceded each reboot.

**Three things are still open and must not be read as fixed:**
- **The LOH is 1.2 GB** and is never compacted unless asked
  (`GCSettings.LargeObjectHeapCompactionMode = CompactOnce`). The apparent doubling from 612 MB is
  **unattributed**: the before reading was at 1 h 05 m uptime and the after at 1 h 47 m, so there is
  no matched-uptime comparison and the difference may be nothing but fill.
- **100 MB/s of allocation is the root cause and is untouched.** The NAS fusion pass accounts for
  ~5 MB/s of it (documented per phase); the rest is six XML feeds at ~940 msg/s plus the replay
  writers, and has never been attributed the way the fusion pass was.
- **One evening window is not a verdict.** Every reboot was in daytime traffic and none overnight,
  when SFDPS volume halves — so 45 minutes at 02:00Z proves very little. A 13-hour watch at
  2-minute intervals runs to `swim-watch/long-*.log` to cover the next peak.

## Six out-of-memory kills in three days: two services share the 8 GB (2026-12-24)

From the kernel log, which reached back to Dec 22 12:38 ET. Resident memory at each kill:

| ET | Run lasted | SwimServer | swimreader-stdds | Together |
|---|---|---|---|---|
| Dec 22 13:34 | unknown | 5,994 MB | 1,154 MB | 7,148 MB |
| Dec 23 10:35 | 13 h 13 min | 5,416 MB | 1,842 MB | 7,258 MB |
| Dec 23 12:57 | 2 h 22 min | 5,252 MB | 1,966 MB | 7,218 MB |
| Dec 23 17:55 | 4 h 57 min | 5,054 MB | 2,124 MB | 7,178 MB |
| Dec 24 10:34 | 15 h 31 min | 5,017 MB | 2,213 MB | 7,230 MB |
| Dec 24 12:45 | 1 h 10 min | 4,934 MB | 2,165 MB | 7,099 MB |

**The sum is what matters.** The kernel kills SwimServer because it is the larger, but it was killed
at a smaller size each time as swimreader-stdds (never restarted in that span) took more. All the
sections above looked at SwimServer alone; stdds had no memory figures at all.

Over 30 minutes SwimServer moved between 3.7 and 4.2 GB with no climb (heap about 3.1 GB, 9 MB
fragmented, so held data), and stdds between 2.1 and 2.8 GB. Stored flight messages were roughly
400 MB of it, from 20 sampled flights. **The rest was not identified** at the time; see below.

Changed: stored messages are compressed (`TextPacker`; about 15 us per message on a cloud machine,
ten times smaller on made-up messages); stdds drops handoff and association state with
its track (both grew for the life of the process, though their size was not measured); and an
overlapping flight cache save is skipped rather than holding a second copy of every flight.

**To see what holds memory, use `GET /api/debug/stores` (SwimServer) and `GET /memory` (stdds,
:5000).** `StoreSizes` walks a sample of each store by reflection, so the numbers are estimates, and
`accountedMB` against `gcHeapMB` says how much it could not see. Do not take a gcdump of the live
process: at these sizes the Pi has no room for it.

## Any restart with a page open ended in a SIGKILL (2026-12-24)

8 of 11 deploy stops since Dec 22 passed `TimeoutStopSec=10`; the three clean ones followed runs of
about 3 minutes or less. `GracefulShutdown` finishes in its own 5 s, but the host then waits for
every open WebSocket, by default for 30 s. Measured locally: 1.0 s to stop with no page open, 31.0 s
with one, 3.0 s with one after `HostOptions.ShutdownTimeout` was cut to 2 s. The saves run before
that wait, but they have their own 5 s budget, and on the Pi it is not always enough: at the
17:04 ET stop the flight cache, replay recorders and aircraft database were all skipped because it
ran out. A clean stop does not by itself mean everything was saved.

## What holds the memory, 27 minutes after a restart (2026-12-24, 17:40 ET)

SwimServer at 4,262 MB resident, but only about 2,150 MB of that was live heap: 1,624 MB was free
space inside the heap, and the reading at 16:10 (9 MB free) shows how much that swings.
`/api/debug/stores` named 1,635 MB. The largest was the airline research index at 655 MB (99,102
tails), then flights at 164 MB and `FlightHistoryIndex` at 129 MB. Stored messages were 39 MB.
`sqIndex` and `csIndex` read high (145 and 21 MB) because they point at the same flights and only a
sample of those is recognized as already counted.

The index kept every logged row twice: packed (32 bytes) and as merged entries (64 bytes), with the
packed list grown by doubling. It now keeps both packed, in exact-length arrays, and one array when
nothing merged.

swimreader-stdds was 303 MB (2.8 GB before the restart), so whatever grows there takes days to show.

After the index change (18:24 ET): 399 MB for 5,739,300 flights, from 655 MB. The saving did not show
in resident memory, which was 4,713 MB with 1,302 MB free inside the heap and about 1.5 GB of the
heap unnamed, 13 minutes after indexing ended. One reading cannot say how much of that was garbage.

**Do not merge two backend PRs a few minutes apart.** PRs 343 and 344 landed back to back, the second
download ran while the first build was starting, and the site was down for about 9 minutes.

## A day later: no kills, but a 6.8 GB peak nobody saw (2026-12-25)

At 16:01 ET, 21 h into the run, SwimServer was at 4,987 MB with a high-water mark of **6,823 MB**, no
time attached. swimreader-stdds was flat at 292 MB after 23 h. There had been no out-of-memory kill
since the updates.

`MemoryLog` is there to catch the next peak: `journalctl -u sfdps-eram | grep '\[Mem\]'`, or
`GET /api/debug/memory-log` for the current run. It samples every 15 s, writes one line every ten
minutes, and writes a line at once for each new high (200 MB over the last) naming the routes being
served. Expect a run of highs while a start loads its indexes.

## The peaks read from the memory log, and compressed saves (2026-12-26)

26 h run, 18:00 ET: resident 6,074 MB, high-water 6,679 MB at about 12:46, 1.1 GB available. Above
6 GB resident the heap was about 2.2 GB live and 3.1 GB free, so most of a peak is memory .NET has
not returned. The largest evening jumps came just after the top of the hour, when 187 replay files
roll over. That is timing only; records queuing while the SD card stalls is a guess.

Flight saves took 8 to 10 minutes at midday (longest 713 s) and 48 were skipped because the last one
was still running. PR 348 writes `flights.json` and `aircraft.jsonl` as `.gz`. Save times below are
estimated from the 5-minute timer; the log does not record them.

| | before (17:46 to 18:10 ET) | first hour after |
|---|---|---|
| flight save | 72 MB, 3.5 to 5.5 min | 15 MB, 6 to 41 s, one of 91 s |
| skipped saves | 9 in 2 h | 0 in 1 h |
| card busy | 63% and 97% (20 s samples) | 84% and 69% (60 s samples) |

The samples do not show a clear drop in how busy the card is. SwimServer writes nearly all of it, 64
to 91 MB a minute. The largest steady part found was replay recording; `notams.json` (9.4 MB) and
`sectors.json` (5.5 MB) were touched in both samples and are the next to look at. The list did not add
up to the total.

The 18:25 ET stop, still the old build, ran out of its 5 s with eight saves abandoned, the flight cache
among them, and ended in a SIGKILL. No stop of the compressed build has been measured. That kill left
`flights.json.tmp` and `aircraft.jsonl.tmp` behind (about 8 MB), which the new build never touches.

The hour after that deploy also had 156 `[NEXRAD] station load failed` 10 s timeouts, against 1 in the
two hours before. `NexradStations` kept NOAA's station table in memory only, so a restart lost it, and
until one fetch succeeded every request for the station list or the nearest radar tried again and
waited up to 10 s. Now the last good copy is saved in `nexrad-cache/` and used at the next start, NOAA
is asked again once the copy is a day old, and a failed try repeats every ten minutes (every minute at
most while a scope is asking). NOAA's file (www.ncei.noaa.gov) was unreachable from both the Pi and the
PC that evening, so the National Weather Service's list (api.weather.gov/radar/stations, no key) now
stands in when it does not answer. It answered the Pi in 0.4 s with 159 WSR-88D and 45 TDWR sites.
