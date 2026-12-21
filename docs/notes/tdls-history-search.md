# TDLS History Search (all days, by callsign)

`GET /api/tdls/history?q={callsign}` searches **every recorded day**, newest first — `date` is
optional and only narrows to one day. Searching a single day was useless in practice: you rarely know
which day a flight was on.

**There is no date filter in the TDLS history UI at all.** Both pages dropped it: having a day
selector beside an all-days search was just confusing, and a day is never what you know. The
**airport page** shows that airport's most recent traffic, and typing a callsign re-queries the
server across every day. The **directory's** history grid totals every airport across the whole
archive — `GET /api/tdls/history/airports` with no `date` answers from the callsign index without
reading a file, which is what made dropping the picker possible. `date` still works on the API.

The flight table's **TDLS HISTORY** button links to `/tdls?mode=history&q={callsign}`, which prefills
and runs the search — useful for a historical flight, where live TDLS has nothing left to show.

Landing on an airport's history from a callsign search is not a dead end: the page shows a strip of
every day/airport that callsign appears at (current one marked and scrolled into view), each a direct
link, plus a **SEARCH** link back to the results. It comes from the callsign index, so it costs
nothing and reads no history file. The `?q=` is applied **before** the first history fetch — applying
it after meant the server returned the airport's recent traffic and the flight only appeared if it
happened to be in the newest few hundred messages.

The archive makes this non-trivial: ~6.5 MB/day over 128 days (**1.5 GB, ~2.4M lines**) and growing.
A blind all-days scan is ~30 s of SD-card reads on the Pi. Four things keep it interactive:

1. **`TdlsCallsignIndex`** maps callsign → the **byte offsets of its lines**, so a lookup reads one
   line per occurrence and its cost tracks the number of matches, not the size of history. Built in
   the background on first use (never blocking a request), persisted to `tdls-history/.callsign-index`
   (binary), and kept live by `Note()` on every append. On restart only files whose size changed are
   re-scanned.

   > A first version indexed callsign → **days**, assuming a callsign occupies a day or two. True of
   > GA tails, false of what people actually search: a scheduled flight number flies daily, so
   > UAL1862 hit **110 of 128 days** and the "narrowed" search still read ~715 MB and took **4-5 s**
   > on the Pi. Offsets took the same query to **~6 ms**. Don't go back to day granularity.
2. **Raw-line pre-filter before the JSON parse.** Parsing is reserved for lines that could match,
   which is what makes scanning a whole file cheap.
3. **Streaming + bounded memory.** Files are read with `ReadLines`, never `ReadAllLines`, and only the
   newest `limit` matches are held, so memory tracks the result cap, not file size.
4. **A wall-clock budget** on anything the index can't answer (free text, or the index still warming),
   reported back as `truncated` rather than hanging.

An **empty** index hit is treated as a miss, not as "no results" — the index only knows `aircraftId`
while the search also matches gate, runway and clearance text, so an unrecognized token still gets
scanned. The deliberate converse: when the index *does* know the callsign, only its days are read, so
another day's clearance text that merely mentions it won't be returned. This is a callsign lookup;
paying a 1.5 GB scan to catch that would defeat the point.

**`GET /api/tdls/history/callsign?q=` answers from the index alone — no file reads.** It returns
day + airport + count, which is all the directory's search renders. This matters because *reading*
the messages is the expensive part: a daily flight number spans ~110 day files, and opening 110 cold
files on the Pi's contended SD card measured **54 s** (vs milliseconds once cached). Offsets fixed
the warm case; not touching files at all fixes the cold one.

Each occurrence also carries its **airport**, so the airport page's search drops hits at other
airports *before* opening anything, and a known callsign filtered to an airport it never visited
returns empty without a scan.

**LADD records are never indexed.** The `"ladd":true` flag is stamped at write time and outlives the
live list (which is why the message reader masks on it) — indexing those would let the summary
endpoint confirm a blocked aircraft's movements even after the list stopped covering it. They fall
back to a scan, which masks correctly.

Response carries `truncated`, `scannedDays`, `indexed` and `indexState` so the UI can distinguish "no
matches" from "still indexing". LADD masking still happens **before** filtering, so a callsign search
can never find a hidden flight by its real id.
