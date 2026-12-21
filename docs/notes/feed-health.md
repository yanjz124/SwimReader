# Feed Health (`GET /api/feed`)

"Are we receiving everything SWIM sends?" is answerable rather than guessed. Per feed
(SFDPS/STDDS/TFMS/ITWS/TFDM), `FeedHealth` reports:

| field | meaning |
|---|---|
| `msgsPerSec` | throughput over the last 10s sample |
| `busyPct` | share of that feed's **single Solace callback thread** spent parsing |
| `discardEvents` | messages the broker flagged `DiscardIndication` — **confirmed data loss** |
| `lastDiscard` | when that last happened |

**`discardEvents > 0` is authoritative, not an estimate**: Solace sets that flag on the next message
it delivers after it has thrown some away. It is logged loudly the first time and every 100th after.

**`busyPct` is the early warning.** Every feed parses inline on its callback thread, which is
deliberately lossless — if parsing is slower than arrival the flow window fills and the broker
*spools* for us instead of dropping. But a queue that spools long enough hits its quota and then the
broker discards. So sustained high `busyPct` means the only thing keeping us lossless is the spool.
Do not "fix" that by putting a drop-oldest buffer in front of the parser: that converts back-pressure
(safe) into silent loss (not).

The other silent loss path is inside our own process: the STDDS service's bounded channels use
`DropOldest`, which discards when a consumer falls behind. Both now count what they drop via the
`itemDropped` callback and log it — `ChannelEventBus` per subscriber, and `ScdsHostedService`
(`InboundDropped`) for the raw inbound buffer.

## The dashboard answers it now, and three fields were added so it could

The home page's THROUGHPUT card is a row per feed: rate, kB/s, lag, **lag floor**, parse-thread
busy %, **flows**, **reconnects**, broker discards, and a 10-minute sparkline of rate and lag.
Before this it showed SFDPS's rate and nothing else; the other five feeds were invisible from the
site and "is anything being lost" was not answerable without SSH.

**`lagFloorSec` is the field worth understanding.** It is the lowest mean lag over the retained
10-minute window, and it exists because a lag *sample* cannot distinguish the two cases that
matter — and this repo has misread it in both directions:

| | lag | floor | what it is |
|---|---|---|---|
| queue pinned at the broker's ceiling | high | **high** | constant *because* delivery is capped. Reads like upstream latency. SFDPS sat here for months. |
| bursty feed that is keeping up | high | **~0** | sawtooth: climbs on a burst, drains between. TBFM does this, and one 12 s sample of it was read here as a regression in a fix that was working. |

A sawtooth touches zero; a pinned queue never does. `state` encodes the split as **`behind`**
(high lag, floor also high, busyPct < 25% → transport ceiling, raise the flow count) versus
**`lagging`** (high lag, low floor → fine). They are *identical* in a snapshot and have opposite
answers, which is the whole reason the verdict is computed server-side in `FeedHealth.Verdict`
rather than left to each reader's thresholds.

`flows` and `reconnects` are there because they complete the diagnosis: the answer to `behind` is
almost always a higher `*_FLOWS`, so the current value belongs beside the symptom; and a feed that
rebuilds its session every few minutes posts a healthy average rate with real gaps in it, which
nothing else on the page would reveal.

## `busyPct` counted lock-wait as parsing, so it pointed away from its own fix
`FeedHealth.Track` is constructed **before** the handler takes the feed's process gate, so the
original single timer charged time spent *blocked* to parse time. On SFDPS — 3 receivers against
one `sfdpsProcessGate`, so two are usually waiting — the feed reported **76.6% "busy"** while the
real parse cost was a fraction of it. Splitting them took the same feed to **9.2%**.

Two consequences, both bad:
- it read **`saturated`**, whose documented meaning is "only the broker's spool is keeping us
  lossless, do not put a buffer in front of the parser" — a diagnosis about parsing, on a feed
  whose parsing was 8x over-provisioned.
- **the metric moved against the fix.** More flows is the remedy for a transport ceiling, and
  each extra flow piles onto the same lock, pushing measured busyPct *up* — toward the reading
  that says stop adding flows.

`Scope` is a mutable struct with `Locked()`, called as the first statement inside each feed's
`lock`. Before it is `WaitTicks`, after it is `BusyTicks`; an ungated feed charges everything to
parse, which is correct for it. That makes a third verdict expressible:

| state | condition | answer |
|---|---|---|
| `saturated` | busy >= 60% | parsing is the bottleneck |
| `gated` | wait >= 25%, busy < 60% | processing is **serialized**. More flows will NOT help — shorten the critical section |
| `behind` | busy < 25%, wait < 25%, floor high | one session's transport ceiling. More flows |

All three look identical in a snapshot and two have opposite answers.

**`waitPct` measured 0.0% on all six feeds**, which disproved the hypothesis it was built for
(that `XDocument.Parse` inside `sfdpsProcessGate` was serializing the receivers — it is not; the
gate is held ~12% of wall time at 3 flows, ~29% at 6). That is the instrumentation earning its
keep: one measurement killed a plausible theory before anyone refactored the hot path on it.

**BUSY is gate utilization and is NOT divided by the flow count; WAIT is per-thread and is.**
Dividing busy was right while it included wait (TFMS once read **153.6%** on two receivers,
which is not a percentage of anything), and became a bug the moment wait moved out: only one
thread holds the gate, so `BusyTicks <= elapsed` and the quotient caps at **100/N**. SFDPS's
maximum was 33% and TBFM's, on six flows, **16.7%** — so the `saturated` threshold of 60% was
*unreachable on every multi-flow feed*. Wait stays per-thread because N receivers genuinely can
block at once.

## Two of our own services share one STDDS queue, and only one was counting

`SWIM_FEED_HOST` stops a second **host** binding a queue. It does not stop two services on the
*same* host, and we have exactly that: `sfdps-eram`'s `AsdexBridge` and `swimreader-stdds`'s
`ScdsHostedService` both bind `SCDSCONNECTION__QUEUENAME`, which is a single queue in the `.env`.
A Solace queue is competing-consumers, so **each STDDS message goes to exactly one of them** and
each sees a fraction of TAIS/TDES/SMES. Nothing errors; both report a healthy-looking rate.

Worse, `swimreader-stdds` had **no throughput instrumentation at all** — no message count, no
rate, no `DiscardIndication` check — so everything we knew about "the STDDS feed" came from the
process that only sees part of it.

`StddsFeedHealth` (in `SwimReader.Scds`) now counts per STDDS sub-service (TAIS / TDES / SMES /
APDS / ISMC, plus a `TOTAL`), with the same field names SwimServer's `FeedHealth` emits so the two
render side by side. It is served at `GET /feed` on :5000 and proxied by SwimServer as
**`GET /api/feed/stdds`** (2 s timeout, 5 s cache, `{reachable:false}` rather than a stall when the
neighbor restarts). The card shows both shares *and their sum*, which is the real queue rate.

**`ScdsHostedService` had no flow support at all** — a single hardcoded flow, while the other
five bridges had had `*_FLOWS` for months, and it is the queue's **largest** consumer (~525 msg/s
against SwimServer's ~74). So a queue needing ~600 msg/s was drained by two single-flow sessions
and both sat at a floor that never reached zero. `SCDS_FLOWS` (1-8, default 1) now binds N
receivers, each with its own context/session/manager, because a context owns one dispatch thread.
Receiver 0 keeps the DI-injected manager so disposal is unchanged, and each loop reconnects
independently so one dead flow is rebuilt while its siblings drain. Processing is untouched: every
flow writes the same bounded channel (already `SingleWriter=false`) and one loop drains it.

`ScdsConnectionManager`'s `_initialized` guard had to become **static** — `ContextFactory.Init`
configures a process-global and must run exactly once, so a per-instance guard would let every
manager call it again.

**A caveat on the "it's zero-sum" intuition**, which is wrong while the queue is backlogged:
competing consumers draining a backlog means more total flows gives faster *total* drain, so
raising either side helps both. It is only zero-sum once the floor reaches ~0 and they are
splitting a live stream.

**And then measuring it showed the queue was never the problem.** `StddsFeedHealth` had no lag
metric at all, so "STDDS is behind" rested entirely on SwimServer's floor — one consumer's view of
a queue it takes under a quarter of. With lag added to the service that takes the rest:

| | rate | lag | floor | settled |
|---|---|---|---|---|
| swimreader-stdds (76% of traffic) | 496 msg/s, 2.47 MB/s | 0.3 s | **0.1 s** | 37 windows |
| SwimServer's share | 149 msg/s, 0.77 MB/s | 4.6 s | **3.5 s** | yes |

Uniform 0.1-0.2 s floors across every sub-service, 0 discards. **A backlogged queue cannot hand
anyone messages a tenth of a second old**, so the queue is healthy and there is nothing to drain.

What is real is narrower: **SwimServer's own STDDS path sits at a 3.5 s floor** while the same
queue delivers to the neighbor at 0.1 s. Ruled out already — parse (gate held 6.3% of wall
time), gate contention (`waitPct` 0.2%), transport per flow (the neighbor pushes 2.47 MB/s over
the same 3 flows), and CPU. With competing consumers the broker holds each message for the flow
it assigned it to, so a consumer whose flows free their in-transit window more slowly sees *its
own* messages arrive older while the other's flow freely — that is the mechanism to look at next,
and it is specific to our side.

`STDDS_FLOWS=3` is still earned (floor 6.9 -> 3.5 s, share 74 -> 149 msg/s). **More flows is not:
that is now measured rather than assumed**, since the neighbor gained nothing from 1 -> 3 and
reaches a 0.1 s floor regardless. The second-queue option below is also unnecessary for
throughput — the split costs SwimServer freshness, not the queue capacity.

**Measured again 2026-12-17, per TAIS track rather than per queue:** SwimServer saw a PCT/N90
track update every **16-18 s median, 68-74 s at p99**, against **5.1 s / 28.9 s** in the STARS
service, so the 60 s TAIS purge was dropping live tracks that came back seconds later, on the
TAIS page, the NAS map's terminal targets, STARS replay recordings and the scratchpad collector.
`SWIMSERVER_STDDS_QUEUE` (optional `_USER`/`_PASS`) now gives SwimServer its own queue; the
startup log says which it bound. It needs the queue created in the SCDS portal first.

**A second STDDS queue would still help, but not for the reason first written here.** It was
described as "the real fix" on the assumption the queue lacked capacity; it does not. What a
second queue buys is removing the race for a share, which is what costs SwimServer its 3.5 s of
freshness — a freshness fix, not a throughput one.


## With its own queue, SwimServer's one STDDS gate read "saturated" (2026-12-17)
Once `SWIMSERVER_STDDS_QUEUE` gave SwimServer the **whole** STDDS stream instead of a ~23% share,
`/api/feed` showed it `saturated` at ~290-660 msg/s with ~9.5 s lag on 3 flows. That verdict is
`busyPct >= 60`: the single `_processGate` was held most of wall time, because every SMES, TAIS
and TDES message was **parsed and applied back to back under one lock**. More flows could not
help (they queue on the same lock), and a second queue would not either: each queue already
delivers the full stream, so splitting work across queues only moves it.

The fix is less work under the lock and more locks:
- **Parsing moved outside the gate.** `XDocument.Parse` touches no shared state and is most of the
  cost, so the receivers now do it in parallel. Each bridge has a parse half and an apply half:
  `AsdexBridge.ParseXml` + `ApplySmes`, `TaisBridge.Prepare` (returns the update as an `Action`),
  `TdlsBridge.Prepare`. `AsdexBridge.OnOtherMessage` became `PrepareOther`, which Program.cs
  implements by asking each bridge in turn; the telemetry counters run outside the gate too.
- **One gate per sub-service** (`GateFor(topic)`: SMES, TAIS, TDES, AUX). Each bridge's state is
  still updated by one thread at a time, which is what it was written for, but a TAIS update no
  longer waits behind an ASDE-X one.

`FeedHealth` had to learn about it, or the metric would lie in the other direction: summed across
four gates, busy time is not the utilization of anything (four gates at 20% would read 80% and
"saturated"). A feed that calls `RegisterGates` books busy **per gate**, and `busyPct` is the
**busiest gate**, which is what "a serial resource is near its limit" means. `/api/feed` adds
`gates` (per-gate busy) and `prepPct` (parse time per receiver, done before `Scope.Waiting()`;
parallel, so high prep means more flows *would* help). The home page shows the per-gate split
in the BUSY tooltip. `StddsGateTests` pins the routing, the parse/apply split and both metrics.

**Not measured yet:** `/api/feed` is operator-only and this was written without access to the Pi.
After deploy, read `curl -s http://127.0.0.1:5001/api/feed` on the Pi: STDDS `gates` says which
sub-service dominates, and if one gate (likely TAIS) still reads >= 60% the next step is a
per-facility lock inside `TaisBridge`, not more flows.
