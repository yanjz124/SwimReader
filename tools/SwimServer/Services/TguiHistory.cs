namespace SwimServer;

/// <summary>
/// One airport's recorded metered flights over a time range, for the TGUI's Traffic Count
/// history (TI 6480.10G 2.3.63, "traffic count data from the past 24-hour period can be printed or
/// viewed") and its Delay Reporting (2.3.15, 2.3.40). Reads the flow-outcomes day files plus the
/// flights still being scheduled, so the last minutes are there too.
///
/// <para>No recorder of its own: <see cref="FlowOutcomeRecorder"/> already keeps every metered
/// flight's hold at first sight and at its peak, and now its last meter fix and runway STAs. The
/// delay periods and counts are worked out in the page (<c>TguiModel.delayPeriods</c> and
/// <c>TguiModel.countBins</c>), because the threshold and closeout are each TGUI user's settings and
/// the same rule runs on the live board.</para>
/// </summary>
static class TguiHistory
{
    /// <summary>The time a flight crossed (or will cross) the reference that the range is cut
    /// on: the terminal meter fix when known, else the runway, else the last time TBFM had it.</summary>
    public static DateTime CrossAt(FlowOutcome o) => o.StaMfxLast ?? o.StaRwyLast ?? o.Last;

    /// <summary>Rows for <paramref name="apt"/> whose crossing or landing falls in
    /// [<paramref name="from"/>, <paramref name="to"/>). Finished flights win over a stale open
    /// copy of the same flight.</summary>
    public static object[] Rows(IEnumerable<FlowOutcome> done, IEnumerable<FlowOutcome> open, string apt,
                                DateTime from, DateTime to, Func<string, string> mask)
    {
        var seen = new HashSet<string>();
        var rows = new List<(DateTime At, object Row)>();
        foreach (var (o, live) in done.Select(o => (o, false)).Concat(open.Select(o => (o, true))))
        {
            if (!string.Equals(o.Apt, apt, StringComparison.OrdinalIgnoreCase)) continue;
            var at = CrossAt(o);
            var land = o.On ?? o.StaRwyLast;
            bool inRange = (at >= from && at < to) || (land is { } l && l >= from && l < to);
            if (!inRange) continue;
            if (!seen.Add(o.Aid + "|" + o.First.Ticks)) continue;
            rows.Add((at, new
            {
                aid = mask(o.Aid), type = o.Type, mfx = o.Mfx, rwy = o.Rwy, live,
                first = o.First, last = o.Last,
                firstMin = o.FirstMin, peakMin = o.PeakMin, peakAt = o.PeakAt, peakCtr = o.PeakCtr,
                lastMin = o.LastMin,
                staMfx = o.StaMfxLast, etaMfx = o.EtaMfxLast, staRwy = o.StaRwyLast, etaRwy = o.EtaRwyLast,
                on = o.On,
            }));
        }
        return rows.OrderBy(r => r.At).Select(r => r.Row).ToArray();
    }

    /// <summary>The UTC day files that can hold a flight crossing inside [from, to): a flight is
    /// filed under the day it landed, so the day after <paramref name="to"/> is read as well.</summary>
    public static List<string> DayFiles(DateTime from, DateTime to)
    {
        var list = new List<string>();
        for (var d = from.Date; d <= to.Date.AddDays(1); d = d.AddDays(1))
            list.Add(d.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture));
        return list;
    }
}
