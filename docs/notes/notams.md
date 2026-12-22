# NOTAMs from SWIM (`NotamBridge`, `/api/notams`, EDST NOTAMS view)

**Source.** FAA NOTAM Management Service publication ("AIM NMS Publication") on SWIM: its own broker
(`ems4`) and VPN (`AIM_FNS`), not the SCDS brokers the other feeds use. Credentials are `NOTAM_USER`,
`NOTAM_PASS`, `NOTAM_QUEUE`, with `NOTAM_HOST` and `NOTAM_VPN` defaulting to the published values.
They live only in the host's `.env`. The bridge starts inside the `FeedGuard` block like every queue
consumer, and is off when `NOTAM_USER` is empty.

**Why not public data.** The public NOTAM Search site has no supported API, and the NMS-API needs a
separate access request by email. The SWIM subscription was free and already ours to ask for.

**It sends changes, not a snapshot.** The publication carries new, replaced and cancelled NOTAMs as
they happen. Nothing replays the NOTAMs already in force, so after a fresh start the list holds only
what was issued since, and fills over days. `notam-cache/notams.json` (written every 2 minutes when
something changed, atomically) keeps the store across restarts; expired entries are dropped on load
and every 2 minutes.

**Parsing is defensive on purpose.** Written before a single live message was seen. Fields are found
by lowercase local name anywhere in the message (XML or JSON), so an AIXM 5.1 event message and a
flatter JSON both work. A cancel (`type C`) removes the NOTAM it names and itself; a replace (`R`)
removes the one it names. `GET /api/notams/debug` returns counters, the root element names seen and
the last 10 raw bodies: **check it on the host after the first deploy** and adjust the parser to the
real shape before trusting the counts.

**Which NOTAMs a center sees** (`/api/notams?center=ZDC`): location or FIR equal to the center (with or
without the K), or an airport whose NASR ARTCC is the center.

**EDST view** (TI 6110.101 ch. 8): ledger rows in `docs/fidelity/edst.md`. The NOT button grays when
`enabled` is false. Title-bar spans that must take a click carry `data-nodrag`, or WinMgr's
`pointerdown` (which calls `preventDefault`) swallows the `mousedown`; that is why SIG PRINT never
acknowledged anything before this change.
