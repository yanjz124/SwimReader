# The home page rate was a lifetime average

"The website shows 44 msg/s but the portal shows 93 — where is half the feed going?" Nowhere.
`/api/stats` computes `Rate = total / elapsed-since-process-start`; the SCDS portal shows an
**instantaneous** rate. Different quantities, and they diverge badly on a long-running process
because SFDPS publisher volume roughly halves overnight, dragging the lifetime average down.

**`/api/feed` is the comparable number** (last 10 s per feed) and the one to quote, alongside the
two figures that distinguish "behind" from "fine": `lagSec` and `discardEvents`. Measured during
that question: 77-89 msg/s instantaneous, 2.3-3.0 s lag, **0 discards** — discards being
authoritative, since Solace flags `DiscardIndication` when it has actually thrown messages away.
The home page now shows the live sample, with the average, lag and discard count in the tooltip.

The failure mode that *does* lose messages is a second consumer on the same queue (see
`SWIM_FEED_HOST`) — distinguishable because lag grows and the portal's egress falls below ingress.
