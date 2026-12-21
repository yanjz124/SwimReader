# Replay recording and playback

## Replay Storage (gzip → zstd)
Replay hours (`replay/{eram,asdex/<apt>,tais/<fac>}/yyyy-MM-ddTHH[-N].jsonl.*`) are written as `.jsonl.gz`
(gzip Fastest, flushed so the live hour is readable). `ReplayCompactor` (`ReplayFiles.cs`) re-encodes each
finished hour to `.jsonl.zst` in the background — ~10× smaller for STARS/ASDE-X, ~3× for ERAM — verifying the
line count before deleting the `.gz` and keeping its mtime (the budget trims oldest-by-mtime). **Always open /
list replay files through `ReplayFiles` (`OpenRead`, `List`, `Find`, `Stem`)**, never `*.jsonl.gz` + `GZipStream`
directly, or compacted hours silently disappear from replay. ERAM uses level 3 + long-distance matching (128 MB
window — its snapshots repeat far apart); STARS/ASDE-X use plain level 9. `REPLAY_COMPACT=0` disables; `REPLAY_ZSTD_LEVEL` overrides.

## What a restart, crash or reboot does to the recorded data (2026-12-20)

The Pi restarts on every backend merge and the watchdog has rebooted it mid-hour, so every
recorder has to read correctly after being cut off. An audit found eight ways it did not; none
threw anywhere a person would see.

- **A restart inside an hour writes `{hour}-1.jsonl.gz`, and ordinal order put it first.** `-`
  (0x2D) sorts before `.` (0x2E), so incident slices and the heatmap read the minutes after a
  restart before the ones before it. Every replay listing goes through
  `ReplayFiles.Chronological` / `ForHour` now (hour, then restart number). The player also
  stopped capping an hour at ten parts.
- **Seeking into a restart part played it from its start.** The catch-up path returned the
  start of the file instead of the record it had found.
- **A file the process never closed (reboot, SIGKILL) throws at the tear.** `ReplayFiles.OpenRead`
  wraps the decompressor in `TruncationTolerantStream`, which reads that as end of file, so the
  player keeps going instead of closing the socket.
- **`Dispose` cancelled the writer before draining it**, dropping up to 4,000 queued records per
  recorder on every restart, and ~180 recorders closed one after another. Now the queue is
  written first, all of them close in parallel (`ReplayRecorder.DisposeAll`), and only a
  recorder past its 2 s budget is abandoned.
- **A quiet recorder never flushed**: the 30 s flush only ran when the next record arrived. It
  runs on a timer now. Records are serialized straight to UTF-8 (`WriteRecord`, byte-identical
  to the old string path, pinned by a test).
- **`*.partial` files from a compaction cut off by a reboot were never deleted** and sat outside
  the budget; ones untouched for an hour are removed.
- **JSONL day files** (flight history, TDLS history, flow/EDCT/post-ops outcomes, compliance
  reasons, pins, splits) append through `JsonlFile.Append`, which closes a torn last line first,
  so a crash costs one record rather than gluing the next onto it. A crash between appending a
  closed outcome and saving the pending file re-closes it on restart; the outcome readers drop
  the repeat (`JsonlFile.DistinctBy`, first copy wins).
- **`FlightHistoryIndex` put a line that crossed its 1 MB read buffer at the wrong offset** (too
  early by the newline's index), so those flights read back as garbage. Fixed
  (`ContinuedLineOffset`).
- **A flight cache over 60 min old was discarded**, and its flights never reached flight
  history, because history is written when a flight is purged from memory. After a long outage
  the stale cache is now archived to history once (renamed to `flights.json.archived` first).

Playback got cheaper too: the header of each skipped line is read from its first 96 characters
instead of UTF-8 encoding the whole line, and a recorded line is sent by splicing its `d` bytes
into the live envelope (`RawEnvelope`) rather than parsing and re-serializing it.
`ReplayRobustnessTests` and `JsonlRobustnessTests` pin all of it. Written without .NET in the
container, so CI was the first build.

## Replay seek, and why "it's slow because it's compressed" is the wrong answer

Reported from outside (chris, via Hunter): STARS replay play/pause flaky, speed changes sluggish,
and **seeking to a time inside the recorded range answering "End of data"** — all attributed to the
recordings being compressed, with a request for an uncompressed build to test against.

**Compression was not the cause and removing it would be a bad trade.** Measured on the largest
TAIS hour on the Pi: **3.95 MB compressed vs 199 MB plain, 50.5x**, and decompressing the *entire
hour* takes **0.21 s**. Storing replay uncompressed costs ~200 MB per facility-hour to save a fifth
of a second — ruinous for anyone self-hosting, which was the actual plan behind the question.

**The real bug was a destructive read used as a boolean.** The pending seek lived in one captured
local; `consumeSeek()` both returned *and cleared* it. Four nested loops used it purely as a
predicate to unwind toward `PlaybackLoop`, the only place that can act on it (it owns
`currentTime`):

```csharp
if (consumeSeek() != null) break;   // target read, cleared, and thrown away
```

So the innermost check destroyed the answer, every outer check then saw null, the `continue` that
would have handled the seek never ran, and control fell through to "move to the next hour". Seeking
near the end of a recording therefore ran out of files and emitted `replay_end`. Seeking while
paused lost it the same way. It was intermittent-looking — a seek landing exactly while the outer
loop was at its top did work — which is what "finicky" meant.

Split into `peekSeek()` (non-destructive) and `clearSeek()`, called in **exactly one** place;
`ReplaySeekContractTests` pins that. Verified live: a forward seek across 237 h of archive, from
hour 1 to within 2 h of the end, is acked and streams data; pause gives 27 -> 0 -> 33 records.

Second, smaller cause of "sluggish": pacing slept in one `Task.Delay` of up to 5 s, so a seek sat
unserved and a speed change didn't bite until the old wait expired. It now sleeps in <=100 ms
slices and **rescales the remainder when speed changes** mid-wait. At 300x: 836 records/4 s.

**All sockets now negotiate permessage-deflate** (`SwimWs.AcceptAsync`), replay included — it was
`/ws` only at first, which missed the one that matters most to a self-hoster paying for bandwidth.
Client-negotiated, so a consumer that doesn't offer it (the DGScope WPF app) is unaffected.

A note on diagnosing these: the control channel is `{cmd: "..."}`, **not** `{type: "..."}`, and the
receive loop wraps parsing in `catch { }` — so a malformed command is silently ignored and looks
exactly like a server that isn't responding to the UI. That cost a debugging round here.

## "1x" was not 1x, and only the quiet facilities showed it

Reported from outside: **STARS replay stops and every target disappears after about 30 seconds.**
Three defects in a chain, and the 30 seconds is the last link, not the first.

**The pacer skipped any inter-record gap over 5 s.** `if (scaled > 5000) accWaitMs = 0;` was there
so a recording outage wouldn't sit idle, but it tested five seconds of *scaled wait* and served
anything above it with **zero** wait. A quiet TRACON's normal reporting cadence is above that, so
most of its hour was skipped for free. Measured over one recorded hour, simulating the real pacer
against the real timestamps:

| facility | hour recorded | gaps > 5 s | effective speed at "1x" |
|---|---|---|---|
| A80 | 34 MB | 24 (173 s of 3599) | 1.1x |
| PCT | 24 MB | few | 1.1x |
| GTF | 30 KB | 179 (2929 s of 3575) | **5.5x avg, 32x locally** |
| FAI | 2.9 KB | nearly all | **123x** |

**That is why it read as a STARS bug.** ERAM is one dense recording and ASDE-X is per big airport,
but TAIS is recorded **per facility** and 140 of the 143 recorded facilities are small TRACONs. The
scopes anyone checks against were the 1.1x ones.

**Racing is what killed the session.** `PlaybackLoop` treats the end of the newest hour file as
end-of-archive, so a replay that overtakes the recorder sends `replay_end` and closes. Verified
live: GTF started 70 s behind real time ran at 4.8x, crossed the live edge at 37 s wall, and the
socket closed. **Then the client's `LOST_TARGET_MS = 30000` (scope.js) stopped rendering every
track 30 s later** — which is the reported symptom, and the bar's "End of data" is the only clue
on screen.

Fixes: the threshold is `GapSkipMs` (60 s) measured against **real recorded time**, so it means the
same at every speed and separates a restart's minutes of nothing from genuine quiet; a skip emits
`replay_gap`, which the bar already renders; the skip never advances past the live edge
(`RecorderFlushLagMs`), so a caught-up replay waits for the recorder; the per-record 5000 ms wait
cap is gone, since with real quiet time now paced it would let the accumulator grow without bound
(the <=100 ms slicing is what keeps a long wait responsive); and `GetTimeRange` no longer advertises
the **future** — the last file is the hour in progress, so `end.AddHours(1)` let the scrubber drag
into unwritten time, which also ends the session. GTF 5.5x -> 1.6x, A80/PCT -> 1.00x.

**`ReplayPacingTests` is the only thing that can see this class of bug** — same lesson as the
cache-busting no-op and the ADS-B callsign fields. Nothing threw, no counter moved, and a check on
a busy facility passes at 1.1x no matter how broken the rule is. The test paces a synthetic
sequence at several cadences and asserts wall time equals recorded span; every case above 5 s
fails against the old rule and passes against the new one.

**Still open:** a replay that legitimately reaches the end of the newest hour file ends rather than
tailing it. The clamp above stops it *racing* there, but following a live recording means resuming
reads on a gzip stream that is still being appended, which is a real change, not a threshold.

## Pausing a STARS replay blanked the scope, because ageing ran on the wrong clock

Reported as "the 30 second replay still appears and the time on top left doesn't reflect replay
time", with a screenshot of N90: bar saying **Playing**, clock frozen, **not one target on the
scope**. Two independent bugs, and the screenshot was showing both at once.

**Track ageing measured wall-clock time.** `LOST_TARGET_MS` (30 s), the 24 s coast test, the
history ticker, dead reckoning and the 120 s purge all ask "how long since this track reported",
and all asked `Date.now()`. Live that is right. **In replay it is not**: the replay clock runs at
the chosen speed and stops dead on a pause. Measured with an in-page sampler at N90, 1x, pause at
t=55 s:

| t | tracks held | drawn |
|---|---|---|
| 55 s (pause) | 141 | 141 |
| 76 s | 141 | 141 |
| **77 s** | **141** | **0** |

Exactly 30 s after the last record, with every track still in memory. That is the whole "30
second replay": pause it — or hit a quiet stretch, which the pacing fix above deliberately now
*honours* in real time instead of skipping — and the scope blanks half a minute later. At 10x it
failed the other way, holding dead targets ten times too long.

`scopeNow()` is the radar clock: **exactly `Date.now()` when live**, so live behavior is
unchanged, and `ReplayBar.clockMs()` during a replay — interpolated between server messages,
frozen while paused, scaled by speed. It is anchored near `Date.now()` rather than at the archived
timestamp, so a site that still reads `Date.now()` is wrong by the length of a pause rather than
by a week. `clockMs()` must be **re-anchored on resume** (`_timeWall`), or the first frame after a
pause jumps by the pause's whole length and flashes the scope blank — the same symptom, one step
later.

Verified after the fix on the same run — pause at t=21 s, resume at t=66 s, sampling both rules
side by side: **the page's own count never left 140-146**, through the pause and across the
resume, while the **old wall-clock rule hit 0 at t=52 s and stayed there**. The SSA clock froze at
`1200/26` and resumed at `1200/27` with no jump, which is what the `_timeWall` re-anchor buys.
That permanent wall-clock 0 is also the measurement behind the anchoring claim: after a 45 s pause
the radar clock trails `Date.now()` by 45 s **for the rest of the session**, so any site still
reading `Date.now()` is quietly wrong from then on. The test is the real guard; the anchor only
bounds the damage.

**The server was never involved**, and checking that first is what kept this from becoming another
pacing investigation: reading `/replay/tais/ws/N90` directly from Python gave **0.98x over two
minutes, 145 messages, largest inter-message gap 4.1 s**. A browser-side stall and a server-side
one look identical from the page.

**`history.replaceState` under `<base href="/stars/">` throws the path away.** replaceState
resolves a **relative** URL against the *base*, not the document — and a bare `"#…"` is relative.
So the bar parking its position rewrote `/stars/ZNY/N90?r=20&tcp=2A` to `/stars/#replay=…`:
facility and every display param gone, within one save interval. The running page carries on (it
had already read them), so nothing looks wrong until a reload lands on the picker. **That URL is
the tell** — a screenshot whose address bar reads `/stars/?r=20&b=…` is this bug, not a typo.
Fixed in both writers: the bar builds from `location.pathname`, and the scope's own
`_internalPushUrlState` keeps `location.hash` instead of dropping the replay position on the next
DCB press.

Two smaller ones from the same trace: the bar still read **"Playing" while paused**, which is what
made a blank scope look like a broken replay rather than a pause; and the SSA clock showed **live**
time on a replay page until the first record arrived (now seeded from the start time in `onStart`).

`ReplayClockContractTests` pins all of it, and all three cases fail against the previous commit.
A browser cannot see either bug — the page loads, nothing throws, and you only meet the first if
you happen to pause and then wait thirty seconds.

**ERAM already had half of this** (`histClock()` in `eram.js` is replay-aware for history), which
is why only STARS was reported. Its remaining `Date.now()` uses are legitimate: TBFM is live-only
in replay, and the point-out 3-minute client timeout is a UI timer.
