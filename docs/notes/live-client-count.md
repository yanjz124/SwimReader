# Live Client Count (`/api/system`)

`wsClients` is the **sum across every feed**, with a `wsByFeed: [{feed, count}]` breakdown of the ones
that currently have someone on them (idle feeds are omitted). The home page's SERVER STATUS card shows
the total in its collapsed line and `total (SFDPS 1 · STARS 1 · …)` in the Clients row.

The counts come from each feed's own registry — `ctx.Clients` (`/ws`: ERAM scope + flight table),
`AsdexBridge/TaisBridge/TdlsBridge/TfdmBridge/TfmsBridge/ItwsBridge.ClientCount`,
`ReplayServer.ClientCount` (all replay sockets funnel through one `RunReplaySession`), and
`DgScopeRoutes.ActiveClients`. **STARS is not a WebSocket** — the scope streams newline-delimited JSON
from `/dstars/{facility}/updates`, proxied to SwimReader.Server on :5000, so it is counted around the
proxy's body copy and nowhere else. Add a feed → add its count to the array in `EramRoutes`
(`/api/system`), or it silently reads as zero, which is exactly the bug this replaced: the number was
`ctx.Clients.Count` alone, so a room full of ASDE-X/STARS/TDLS/TAIS/TFDM/ITWS viewers reported **0**.

These are connections, not people — one person with the scope and the flight table open counts as 2.
`app.UseWebSockets()` runs with the default 2-minute keepalive and the receive loops have no
application-level idle timeout, so a silently dropped connection can linger in the count for a
couple of minutes before the ping fails.
