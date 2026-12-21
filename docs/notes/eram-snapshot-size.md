# The ERAM scope's opening snapshot (why it used to take forever)

`/ws` sends every flight with its full plan on connect: ~6,900 flights, **17.6 MB of JSON, 5.3 s
over loopback** and much worse through the Cloudflare tunnel, before the browser has parsed a byte.
Two things fixed it; both are measurements worth keeping.

**`permessage-deflate` was never enabled on any socket in this repo.** This payload deflates
**7.2x — 17.8 MB to 2.08 MB**. It is one argument on `AcceptWebSocketAsync` and needs no client
change, since browsers negotiate the extension automatically. Verify with the handshake, not by
guessing: the response must carry `Sec-WebSocket-Extensions: permessage-deflate`. Note the API is
named `DangerousEnableCompression` — that is about CRIME/BREACH, where a secret shares a
compression stream with attacker-chosen data. `/ws` carries the same public telemetry to every
client and no per-client token, so it does not apply here; **don't copy it onto a socket that
echoes caller input back beside anything sensitive.**

**`history` was 39% of the payload and half of it was undrawable.** The server stored and shipped
`MaxPosHistory` = 20 points per flight, but the scope truncates to `MAX_HISTORY` the instant a
batch lands (slider max **10**, default 5) and its render cutoff is `MAX_HISTORY x 12 s` on top of
that — so points 11-20 could not be drawn at any setting. 36,816 of 74,229 points were parsed and
discarded. `ToSummary(historyMax:)` caps it at the WS call site only; `ToDetail` (one flight on
demand) and the flight-history archive keep the full trail.

Result: 17.6 MB -> 14.7 MB raw, **~2.1 MB on the wire**. If this needs more later, the next lever
is that the scope and the flight table share `/ws` and the scope needs far fewer fields — but they
share it deliberately, so that is a real design change, not a tweak.
