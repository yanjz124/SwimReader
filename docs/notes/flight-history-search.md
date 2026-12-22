# Flight history search — what's indexed decides what's findable

`GET /api/history?q=&date=` searches one day of `flight-history/{date}.jsonl`; the flight table
fires one request per date across the `HIST_MAX_DATES` (7) most recent days as you type, and merges
the hits in beside the live flights.

**The per-day `.idx` carries callsign, computerId, origin, destination, registration and
aircraftType** — plus the byte offset/length of the record. A clause on an indexed field filters the
index (instant) and only those records are read. Anything else is *residual*.

**Residual clauses used to be answered from the first page of the day.** The old path took the
first 500 index entries, read 200 of them and filtered those — so `type:B752` returned **1** result
on a day whose file holds **844** B752 records, and the same was true of `route:`, `rmk:`,
`op:`, and of mixed queries like `op:FDX type:B763`. It looked like a thin day, not a bug.

Now any query with a residual clause goes to `ScanDay`, which streams the whole file:
- a **literal pre-filter** — every no-wildcard pattern ≥3 chars must appear verbatim in the raw
  line before the JSON is parsed, which is what keeps a 300 MB day at ~1-2 s;
- an **8 s budget**, so a pathological query degrades to partial results instead of hanging;
- a **`SemaphoreSlim(2)` gate**, because the table fires ~7 of these at once while you type and the
  SWIM parse threads must not lose CPU to a search on a 4-core Pi;
- the newest `limit` matches are kept (records are appended as flights purge, so the tail is recent).

**A bare token matches aircraftType too**, matching `DEFAULT_FIELDS_ALL` in the live table. The
asymmetry was the original report: typing `b752` found the two live B752s and nothing historical.

**Adding a searchable field means adding it to the index**, or it silently takes the scan path. The
`.idx` is versioned with a leading `#fhidx\tv2` line; an older file is deleted and rebuilt from the
`.jsonl` rather than read with the new column missing, which would make those searches quietly
empty. Bump `IdxVersion` whenever the column layout changes.

## The Route Finder search (`/api/dispatch/search`)

- **The arrival gate guess read far too much.** It read every leg flown by every
  tail in the results, on every day in the window, then threw away all but the turn. Each one is a
  seek and a read on the SD card. The index already has origin, so `NextLegs` now reads only legs
  leaving the airport the tail arrived at, on the arrival day or the next. It also stops after
  `ArrGateBudget` (3 s): a row without an arrival gate beats a search that never answers.
- **A search the page gave up on kept running.** The page aborts after 30 s and on every new search,
  but the server never looked, so retries stacked up on a busy card. It checks `RequestAborted` now.
- **Aircraft type is filtered from the index** before any record is read.
- **`GetOrBuild` hands out a copy for a day that can still grow.** It used to return the live list,
  and a flight purged mid-search threw "Collection was modified".
- **Opening the page never repeats a search** (owner, 2026-12-22). Two things did it: `dispatch.last`
  in localStorage, and the home desktop reopening its saved window at the address it last had. A
  `/dispatch?orig=...` link in a tab of its own still runs, because following it is asking for it.
- **Measured on the Pi, 2026-12-22, before the fix:** 3 of 4 city-pair searches had no answer after
  120 s. The box was the other half of it: load 14-24 on 4 cores, swap full, about 131 ms per SD card
  read, and `/api/stats` itself took 12 s. "Collection was modified" was in the log that morning. A
  search over 2 s now logs `[Dispatch] slow search` with the time per stage; read that first.
- **The main cost was the TDLS gate lookup** (found by that log, same day): 77% of the time, up to
  168 s in one search. `TdlsGateIndex` read three whole ~30 MB day files per flight inside the request,
  forgot them on restart, and read today's again every 2 minutes. Now a background thread keeps them:
  a lookup answers from memory only, and each day has a small `{date}.gates` file so a restart does not
  read the big ones. **Keep `Find` free of disk reads.**
- **The day indexes cost up to 75 s**, because `File.ReadLines` makes many small requests and each one
  waits on a busy card. They are read in one go, outside the global lock for finished days, and warmed
  at startup.
- **After the gate index: no search timed out, but a first search still took 18-37 s,** nearly all of it
  reading 4-25 records one after another (32 s for 20). `ReadMatching` now reads them eight at a time,
  in order. The page waits 60 s, not 30, before giving up.
- After a restart the first gate build took 464 s and the day indexes 81 s on the loaded card.
