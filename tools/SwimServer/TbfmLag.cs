/// <summary>
/// Where TBFM's lag is spent, split into the two hops a message crosses, per center.
///
/// <para><c>/api/feed</c>'s TBFM <c>lagSec</c> is receipt minus the Solace <c>SenderTimestamp</c>,
/// which only covers SCDS's publish to our receipt. Every TBFM document also carries the time its
/// own TBFM system (one per ARTCC) created it, <c>&lt;env envTime&gt;</c>. With both stamps a
/// message's age splits cleanly:</para>
/// <list type="bullet">
///   <item><b>upstream</b> = SenderTimestamp - envTime: inside the FAA, from that center's TBFM
///   to the SCDS publisher. Nothing we run can change it.</item>
///   <item><b>delivery</b> = receipt - SenderTimestamp: the broker queue, the network, and our
///   own receivers. Flows, CPU starvation on the Pi and a backed-up queue all land here.</item>
/// </list>
///
/// <para>Per center is the other half of the diagnosis. All 20 centers share one queue, which
/// is FIFO, so anything on our side (the queue's backlog, transport, the Pi) delays every center
/// the same. A delay that only some centers show, or that is in <c>upstream</c>, is in the FAA's
/// pipeline. A sawtooth that rises and falls in step for every center, in <c>delivery</c>, is
/// ours or the broker's.</para>
///
/// <para><b>Ours or the broker's?</b> <c>delivery</c> alone cannot say. A process that is not being
/// scheduled (CPU starvation, a GC pause, swapping) also reads its messages late, and
/// <c>busyPct</c> does not see it. So a probe thread sleeps 100 ms at a time and reports how late it
/// woke (<c>stallMaxMs</c>), beside the GC pause time of the same window (<c>gcPauseMs</c>).
/// Delivery lag of seconds with a stall of milliseconds did not come from this process.</para>
///
/// <para><b>Old documents are counted, not averaged.</b> ZDC publishes messages stamped tens of
/// minutes back (24-48 min mean, 2026-12-22, every other center under 1 s), and a few of those own
/// any mean they are in. Past <see cref="StaleSec"/> upstream a message is only counted in
/// <c>staleMsgs</c>; its delivery time is still good and still counts.</para>
///
/// <para>The two stamps come from different clocks (each TBFM system's, SCDS's, ours). A small
/// constant offset is clock skew; a value that swings by 10 s within minutes is not.</para>
/// </summary>
partial class TbfmBridge
{
    private sealed class LagAcc
    {
        public double SrcSum, HopSum, DelSum, SrcMax;
        public long N, SrcN, HopN, DelN, Stale;
        public void Reset() { SrcSum = HopSum = DelSum = SrcMax = 0; N = SrcN = HopN = DelN = Stale = 0; }
    }

    /// <summary>One 10 s window of mean lag components, seconds. NaN = no sample.</summary>
    internal readonly record struct LagWindow(DateTime At, long Msgs, double Src, double Hop, double Del, double SrcMax,
        double StallMaxMs = 0, double GcPauseMs = 0, long Stale = 0);

    internal const double StaleSec = 120;

    // Written under _processGate (Process is always called under it in production, and on one
    // thread in tests); swapped out by SampleLag under _lagLock.
    private readonly object _lagLock = new();
    private readonly Dictionary<string, LagAcc> _lagCur = new(StringComparer.Ordinal);
    private readonly Dictionary<string, List<LagWindow>> _lagHist = new(StringComparer.Ordinal);
    private const string AllCenters = "ALL";
    private const int LagHistoryLen = 60;     // 10 minutes of 10 s windows
    private Timer? _lagTimer;

    private long _stallMaxMs;                 // worst probe overrun this window
    private TimeSpan _prevGcPause = GC.GetTotalPauseDuration();

    private void StartLagSampler()
    {
        if (_lagTimer != null) return;
        _lagTimer = new Timer(_ => SampleLag(), null, 10_000, 10_000);
        new Thread(ProbeStalls) { IsBackground = true, Name = "TbfmStallProbe" }.Start();
    }

    private void ProbeStalls()
    {
        const int intervalMs = 100;
        while (true)
        {
            var t0 = System.Diagnostics.Stopwatch.GetTimestamp();
            Thread.Sleep(intervalMs);
            NoteStall((long)System.Diagnostics.Stopwatch.GetElapsedTime(t0).TotalMilliseconds - intervalMs);
        }
    }

    internal void NoteStall(long overrunMs)
    {
        lock (_lagLock) _stallMaxMs = Math.Max(_stallMaxMs, overrunMs);
    }

    /// <summary>
    /// Record one message's age. <paramref name="senderTsMs"/> is the Solace SenderTimestamp in
    /// Unix ms, 0 when the publisher did not set one.
    /// </summary>
    internal void NoteLag(string? ctr, DateTime? envTime, long senderTsMs, DateTime receivedUtc)
    {
        if (envTime is not { } t) return;
        var src = (receivedUtc - t).TotalMilliseconds;
        // A malformed or wildly skewed stamp would poison the mean (same guard as FeedHealth).
        if (src < -5_000 || src > 6 * 3600_000) return;
        double? hop = null, del = null;
        if (senderTsMs > 0)
        {
            var sender = DateTimeOffset.FromUnixTimeMilliseconds(senderTsMs).UtcDateTime;
            hop = (sender - t).TotalMilliseconds;
            del = (receivedUtc - sender).TotalMilliseconds;
        }
        lock (_lagLock)
        {
            Add(AllCenters);
            if (ctr != null) Add(ctr);
        }

        void Add(string key)
        {
            if (!_lagCur.TryGetValue(key, out var a)) _lagCur[key] = a = new LagAcc();
            a.N++;
            if (del is { } d) { a.DelN++; a.DelSum += d; }
            // Without a sender stamp the whole age is all there is to judge by.
            if ((hop ?? src) > StaleSec * 1000) { a.Stale++; return; }
            a.SrcN++;
            a.SrcSum += src;
            if (src > a.SrcMax) a.SrcMax = src;
            if (hop is { } h) { a.HopN++; a.HopSum += h; }
        }
    }

    /// <summary>Close the current 10 s window. Called by the timer; internal so tests can drive it.</summary>
    internal void SampleLag(DateTime? at = null)
    {
        var now = at ?? DateTime.UtcNow;
        lock (_lagLock)
        {
            var gcPause = GC.GetTotalPauseDuration();
            var gcMs = (gcPause - _prevGcPause).TotalMilliseconds;
            _prevGcPause = gcPause;
            var stall = _stallMaxMs;
            _stallMaxMs = 0;
            foreach (var (key, a) in _lagCur)
            {
                // A center that sent nothing this window keeps its last real reading rather than
                // reporting null; the feed-wide row still records the empty window.
                if (a.N == 0 && key != AllCenters) continue;
                var w = new LagWindow(now, a.N,
                    a.SrcN > 0 ? a.SrcSum / a.SrcN / 1000.0 : double.NaN,
                    a.HopN > 0 ? a.HopSum / a.HopN / 1000.0 : double.NaN,
                    a.DelN > 0 ? a.DelSum / a.DelN / 1000.0 : double.NaN,
                    a.SrcN > 0 ? a.SrcMax / 1000.0 : double.NaN,
                    stall, gcMs, a.Stale);
                if (!_lagHist.TryGetValue(key, out var h)) _lagHist[key] = h = new List<LagWindow>();
                h.Add(w);
                if (h.Count > LagHistoryLen) h.RemoveRange(0, h.Count - LagHistoryLen);
                a.Reset();
            }
        }
    }

    /// <summary>
    /// GET /api/tbfm/lag. For the feed (ALL) and each center: the latest window, the floor and
    /// peak of each component over the retained 10 minutes, and the feed-wide window history.
    /// </summary>
    public object LagSnapshot()
    {
        static double? R(double v) => double.IsNaN(v) ? null : Math.Round(v, 1);
        static object Summary(List<LagWindow> h)
        {
            var last = h.Count > 0 ? h[^1] : new LagWindow(default, 0, double.NaN, double.NaN, double.NaN, double.NaN);
            double Min(Func<LagWindow, double> f) => h.Select(f).Where(v => !double.IsNaN(v)).DefaultIfEmpty(double.NaN).Min();
            double Max(Func<LagWindow, double> f) => h.Select(f).Where(v => !double.IsNaN(v)).DefaultIfEmpty(double.NaN).Max();
            return new
            {
                windows = h.Count,
                msgs = last.Msgs, staleMsgs = last.Stale,
                totalSec = R(last.Src), upstreamSec = R(last.Hop), deliverySec = R(last.Del),
                totalFloorSec = R(Min(w => w.Src)), totalPeakSec = R(Max(w => w.Src)),
                upstreamFloorSec = R(Min(w => w.Hop)), upstreamPeakSec = R(Max(w => w.Hop)),
                deliveryFloorSec = R(Min(w => w.Del)), deliveryPeakSec = R(Max(w => w.Del)),
            };
        }
        lock (_lagLock)
        {
            _lagHist.TryGetValue(AllCenters, out var all);
            all ??= new List<LagWindow>();
            return new
            {
                note = "totalSec = receipt - envTime (the center's TBFM). upstreamSec = SCDS SenderTimestamp - envTime " +
                       "(FAA side). deliverySec = receipt - SenderTimestamp (broker, network, our receivers). " +
                       "stallMaxMs = the longest this process went unscheduled in the window; gcPauseMs = its GC pauses. " +
                       "staleMsgs = messages stamped over 2 min before SCDS published them, left out of total and upstream. " +
                       "Means over 10 s windows; floor/peak over the retained windows.",
                feed = Summary(all),
                centers = _lagHist.Where(kv => kv.Key != AllCenters).OrderBy(kv => kv.Key)
                    .Select(kv => new { ctr = kv.Key, lag = Summary(kv.Value) }).ToArray(),
                history = all.Select(w => new
                {
                    at = w.At.ToString("HH:mm:ss"), msgs = w.Msgs, staleMsgs = w.Stale,
                    totalSec = R(w.Src), upstreamSec = R(w.Hop), deliverySec = R(w.Del),
                    stallMaxMs = R(w.StallMaxMs), gcPauseMs = R(w.GcPauseMs),
                }).ToArray(),
            };
        }
    }
}
