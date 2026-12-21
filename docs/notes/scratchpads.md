# The scratchpad collector (`/scratchpads`) kept only the latest value

Reported as "it isn't capturing all the scratchpads, especially if they get changed." Four causes
in code, plus one that no code here can fix.

- **No history.** `TaisTrack` held one `Scratchpad1`/`Scratchpad2` and the page polls every 30 s,
  so any value replaced between two polls was never shown. Each track now keeps every scratchpad
  state it has carried (`ScratchpadHistory()`, oldest first, capped at 20 with the first
  assignment always kept), returned as `spHistory`/`spChanges` by `/api/scratchpads` and shown in
  the page's SP HISTORY column (hover for times).
- **A cleared scratchpad was never cleared.** The merge was `NullIfEmpty(value) ?? previous`, so an
  empty pad kept the old value forever, on this page and on everything else reading `TaisTrack`
  (`/tais`, `/track`, the NAS index). `MergeScratchpad` now **replaces**: a `<flightPlan>` with an
  empty or absent pad clears it, which is how the STARS service's `DgScopeAdapter` has always
  applied it (`fp.Scratchpad1 ?? ""`). Non-ASCII content in `scratchPad2` is the handoff-TCP byte
  encoding, not a value and not a clear, so the previous value stands. A record with no
  `<flightPlan>` at all still leaves both pads alone. **Unverified against live XML:** no TAIS
  capture is in the repo, so "absent means cleared" rests on the STARS scope working with that
  rule. If a partial `<flightPlan>` ever omits the pads, this will show as A > (none) > A
  flicker in SP HISTORY, which is the thing to look for.
- **Dropped tracks vanished with their scratchpads.** `PurgeStaleTracks` removes a track 60 s after
  its last return, so a flight that landed or left the TRACON took its scratchpads with it. Purged
  tracks that ever carried a scratchpad are kept 30 min (cap 5,000) and returned with `dropped`
  set; STATE = DROPPED on the page, filterable like any column.
- **A recycled track number inherited the previous flight's history.** A different ACID on the same
  `trackNum` now resets the history (and counts toward RULES as a new flight's observation). Tracks
  with no callsign but a scratchpad are no longer skipped by the route.

`TaisScratchpadTests` pins all of the above. **Not run here** (no `dotnet` in the container that
made this change).

**What the page cannot fix: SwimServer sees only part of the STDDS queue.** `sfdps-eram` and
`swimreader-stdds` are competing consumers on one queue (see "Two of our own services share one
STDDS queue"); measured there, SwimServer's share was 149 msg/s against the neighbor's 496, i.e.
**~23% of STDDS messages** (all sub-services together; the TAIS-only split was not measured). A
scratchpad change carried in only one TAIS message therefore reaches this page roughly one time
in four; one repeated in N messages is seen with probability about 1 - 0.77^N. How often TAIS
repeats an unchanged `<flightPlan>` is not known here. The real fix is a second STDDS queue for
SwimServer, or reading scratchpads from the STARS service, which receives the other ~77%.
Suspected but not addressed: with `STDDS_FLOWS=3`, records can arrive out of order across flows,
so an older scratchpad could briefly overwrite a newer one; TaisBridge does not read `mrtTime`.
