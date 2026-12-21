# The SYSTEM group is operator-only (`LaddService.OperatorView`)

Since 2026-12-21 the desktop's **Server Monitor** (`/sysmon`, System > Administration) is the
main reader of these endpoints; the SYSTEM cards remain on `/cards` for phones. The page itself is
public and shows a sign-in note on a 403.

The home page's **SYSTEM** group — THROUGHPUT, STORAGE & RETENTION, SERVER STATUS — and the four
endpoints behind it (`/api/feed`, `/api/feed/stdds`, `/api/system`, `/api/storage`) describe the
**deployment**, not air traffic: who is connected, what the box is called, how much disk is left,
how far behind each Solace queue we are and how many flows we bind. A visitor has no use for it and
it is the material an operator would rather not publish, so it follows the same sign-in that
reveals un-masked LADD identities. There is deliberately **one** notion of "the operator" here, not
a second password.

`LaddService.OperatorView(http)` is that predicate, and it is true in three cases:

| case | why |
|---|---|
| the `/login` sign-in cookie (`laddKey`, also accepted as `X-LADD-Key` / `?laddKey=`) | the operator, wherever they are |
| **`LADD_BYPASS_KEY` unset** | with no key, `Reveal` can never return true, so gating on it alone would hide this from the owner of a local or LAN deployment *with no way back in*. Unset = no gate, the same convention `SWIM_FEED_HOST` and `SWIM_GATE_HOST` use. `Init` logs which of the two states is live. |
| **loopback, with no proxy header** | `curl http://127.0.0.1:5001/api/feed` on the box is the documented way to check feed health, and anyone who can run it can already read `.env`. |

**The second half of that last row is the whole trap.** cloudflared dials **127.0.0.1**, and there
is no `UseForwardedHeaders` in this pipeline, so `RemoteIpAddress` is loopback for *every* public
request. A gate written as "signed in OR loopback" would let the entire internet through while
reading as a careful local-access carve-out — and nothing would look wrong from either side.
Requiring the absence of `CF-Connecting-IP` / `CF-Ray` / `CF-Visitor` / `X-Forwarded-*` /
`X-Real-IP` / `Forwarded` is what makes "local" mean local. `OperatorViewTests` pins each header
individually, because that is the half a later refactor is most likely to drop.

Verified against a local instance with the key set, all four endpoints: loopback unproxied **200**,
loopback + `CF-Connecting-IP` **403**, tunneled + the cookie **200**, tunneled + a wrong key
**403**; `/api/stats`, `/api/asdex`, `/api/tdls`, `/api/tfms/stats`, `/api/history/dates` and `/`
all still 200 for a visitor.

**The page hides it in CSS, and that is presentation only.** `frame.js` already adds `.op-signed`
to `<html>` from the non-secret `sv` cookie (the same signal behind the green build footer and the
exit chip); `home.css` carries `html:not(.op-signed) #systemGroup, html:not(.op-signed) #serverStat
{ display: none }`. Written as `:not()` rather than hide-then-restore so neither rule has to know
what display value those elements would otherwise have, and so a visitor never sees the group for a
frame while the deferred `frame.js` runs. Forging `sv=1` shows three cards that 403 — the server is
the gate. `home.js` reads the same cookie into `OPERATOR` purely to skip four requests per poll
that would only 403.

**One visible regression, accepted.** The status bar's SFDPS chip preferred `/api/feed`'s live 10 s
sample and now falls back, for visitors, to `/api/stats`'s **lifetime average** — the exact number
["The home page rate was a lifetime average"](home-page-rate.md) explains
is not comparable with the SCDS portal. The existing fallback tooltip says "average since start (no
live sample)", so it is labeled rather than misleading. Fixing it properly means putting one
instantaneous SFDPS rate into `/api/stats`; the per-feed table is what must stay private, not that
single number. The `SRV:` chip is hidden with the group rather than left reading `--`.

**Adding a card to the SYSTEM group needs nothing.** Adding an endpoint that reports deployment
state *does*: gate it with `LaddService.OperatorView` and return `LaddService.OperatorOnly()`,
which carries a one-line body so a hand `curl` reads as a gate rather than as a bug.

**The exit chip is phone-only (12-21).** On a desktop browser the GNOME home desktop's System >
Log Out signs the operator out, so `frame.js` no longer adds the "exit" chip there (user: "we can
get rid of the exit button for operator now for each page"). Phones and narrow screens, which get
the old card style and no desktop, keep it: `frame.js` uses `SwimGtk.mobile`, or the same UA and
width test as `shared/gtk.js` when gtk.js is not on the page. The green footer still shows the
signed-in state everywhere.
