using SwimServer;

/// <summary>
/// Predicted sector and center load from TFMS traversal data, the Monitor Alert style matrix
/// behind <c>/tfm/sectors</c>.
///
/// <para>TFMS sends each flight's predicted sector and center crossings as seconds from ETD,
/// entry times only. A flight is taken to be in a sector from its entry until it enters the next
/// one, and in the last one until its ETA. The first sector usually has no time at all (live:
/// the departure terminal sector, <c>ZMEMEM</c> with no elapsedEntryTime): it is entered at
/// departure, so a missing time on the first crossing means ETD.</para>
///
/// <para><b>What is counted per bin</b> is every flight in the sector at any moment of that
/// quarter hour (<c>n</c>), and the most in it at once, sampled each minute (<c>peak</c>).
/// Monitor Alert Parameters (MAP), the per-sector thresholds a TMU compares these against,
/// are not in this feed, so the page takes one from the user.</para>
/// </summary>
internal static class SectorLoad
{
    public sealed record Span(string Name, DateTime In, DateTime Out);

    /// <summary>Longest dwell assumed in the last sector when there is no usable ETA.</summary>
    public const int LastDwellMin = 20;

    /// <summary>
    /// The predicted time in each sector (or center) along one flight's route. Consecutive
    /// entries of the same name are one span; a later re-entry is a span of its own. A crossing
    /// with no time past the first is skipped, so the span before it runs to the next timed one.
    /// </summary>
    public static List<Span> Spans(IReadOnlyList<TfmsSectorEntry>? src, DateTime? @base, DateTime? eta)
    {
        var outp = new List<Span>();
        if (src is null || src.Count == 0 || @base is null) return outp;
        var timed = new List<(string Name, DateTime In)>();
        for (var i = 0; i < src.Count; i++)
        {
            var e = src[i];
            if (string.IsNullOrWhiteSpace(e.Name)) continue;
            DateTime t;
            if (e.ElapsedEntryTime is int s) t = @base.Value.AddSeconds(s);
            else if (timed.Count == 0) t = @base.Value;
            else continue;
            if (timed.Count > 0 && string.Equals(timed[^1].Name, e.Name, StringComparison.OrdinalIgnoreCase)) continue;
            timed.Add((e.Name.Trim().ToUpperInvariant(), t));
        }
        for (var i = 0; i < timed.Count; i++)
        {
            var inT = timed[i].In;
            DateTime outT;
            if (i + 1 < timed.Count) outT = timed[i + 1].In;
            else if (eta is DateTime e && e > inT && e <= inT.AddHours(18)) outT = e;
            else outT = inT.AddMinutes(LastDwellMin);
            if (outT < inT) outT = inT;
            outp.Add(new Span(timed[i].Name, inT, outT));
        }
        return outp;
    }

    /// <summary>
    /// Whether a flight is still demand. Cancelled and completed flights are not, and neither is
    /// one with a runway arrival time: TFMS keeps all three for 30 minutes after their last
    /// message, and counting them would load sectors they will never cross.
    /// </summary>
    public static bool IsDemand(string? status, DateTime? rwyArr)
    {
        var s = (status ?? "").Trim().ToUpperInvariant();
        return s is not ("CANCELED" or "CANCELLED" or "COMPLETED") && rwyArr is null;
    }

    /// <summary>The ARTCC a TFMS sector name belongs to: ZDC29 and ZDCMT1 are ZDC. Anything
    /// not shaped like Zxx (Canadian, oceanic, military) is OTHER.</summary>
    public static string Artcc(string name)
    {
        var n = (name ?? "").Trim().ToUpperInvariant();
        return n.Length >= 3 && n[0] == 'Z' && char.IsAsciiLetter(n[1]) && char.IsAsciiLetter(n[2]) ? n[..3] : "OTHER";
    }

    /// <summary>The ERAM sector number in a TFMS sector name: <c>ZDC07</c> is 7, <c>ZNY102</c>
    /// is 102. Terminal and named sectors (<c>ZDCMT1</c>, <c>ZMEMEM</c>) have none.</summary>
    public static int? SectorNumber(string name)
    {
        var n = (name ?? "").Trim();
        if (n.Length < 4 || Artcc(n) == "OTHER") return null;
        var rest = n[3..];
        return rest.All(char.IsAsciiDigit) && int.TryParse(rest, out var v) ? v : null;
    }

    /// <summary>
    /// Which open position works each ERAM sector, from the AIXM position data
    /// (<see cref="AirspaceBridge"/>). A volume id is <c>{sector:3}{volume:2}</c>, so
    /// <c>00701</c> is sector 7, and it matches TFMS's <c>ZDC07</c>. The value is the position's
    /// primary sector. A sector whose volumes sit under two different positions is split
    /// between them and is left out, so it keeps a row of its own rather than being given to
    /// one of them by enumeration order.
    /// </summary>
    public static Dictionary<int, int> SectorOwners(IEnumerable<(string Primary, IEnumerable<string> Volumes)> positions)
    {
        var owner = new Dictionary<int, int>();
        var split = new HashSet<int>();
        foreach (var (primary, volumes) in positions)
        {
            if (!int.TryParse((primary ?? "").Trim(), out var p)) continue;
            foreach (var v in volumes)
            {
                var d = new string((v ?? "").Where(char.IsAsciiDigit).ToArray());
                if (d.Length < 4) continue;
                d = d.PadLeft(5, '0');
                if (!int.TryParse(d[..^2], out var sec)) continue;
                if (owner.TryGetValue(sec, out var had) && had != p) split.Add(sec);
                else owner[sec] = p;
            }
        }
        foreach (var s in split) owner.Remove(s);
        return owner;
    }

    /// <summary>The row a TFMS sector rolls up into: <c>ZDC07</c> worked by position 05 is
    /// <c>ZDC05</c>. A sector with no known owner, or no sector number, is its own row.</summary>
    public static string GroupOf(string name, IReadOnlyDictionary<int, int>? owners)
    {
        if (owners is null || SectorNumber(name) is not int n || !owners.TryGetValue(n, out var p)) return name;
        return name[..3].ToUpperInvariant() + p.ToString("00");
    }

    /// <summary>
    /// Hand-typed combinations, as the NAS Monitor's Combine Sectors dialog sends them:
    /// <c>ZDC:05=07,72;ZDC:10=11</c> puts ZDC 07 and 72 under 05, and 11 under 10. The parent is
    /// always a member of its own group. Per center, these replace the AIXM position data, so a
    /// TMU can model a combination that is planned rather than open now. A sector named under two
    /// parents is dropped, as a split sector is in <see cref="SectorOwners"/>.
    /// </summary>
    public static Dictionary<string, Dictionary<int, int>> ParseRules(string? rules)
    {
        var outp = new Dictionary<string, Dictionary<int, int>>(StringComparer.OrdinalIgnoreCase);
        var split = new HashSet<(string, int)>();
        foreach (var part in (rules ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var colon = part.IndexOf(':'); var eq = part.IndexOf('=');
            if (colon != 3 || eq < colon) continue;
            var artcc = part[..3].ToUpperInvariant();
            if (Artcc(artcc + "01") != artcc) continue;
            if (!int.TryParse(part[(colon + 1)..eq].Trim(), out var parent) || parent < 0) continue;
            if (!outp.TryGetValue(artcc, out var map)) outp[artcc] = map = new Dictionary<int, int>();
            var kids = part[(eq + 1)..].Split(new[] { ',', ' ' }, StringSplitOptions.RemoveEmptyEntries)
                .Select(k => int.TryParse(k, out var v) ? v : -1).Where(v => v >= 0).Append(parent);
            foreach (var k in kids)
            {
                if (map.TryGetValue(k, out var had) && had != parent) split.Add((artcc, k));
                else map[k] = parent;
            }
        }
        foreach (var (a, k) in split) outp[a].Remove(k);
        return outp;
    }

    /// <summary>
    /// One flight's spans inside one combined sector, joined where one ends as the next begins.
    /// Without it a flight crossing from sector 07 into 72, both worked by one position, would
    /// count as two entries and could be present twice at the boundary minute.
    /// </summary>
    public static List<Span> Merge(IEnumerable<Span> spans, string name)
    {
        var outp = new List<Span>();
        foreach (var s in spans.OrderBy(s => s.In))
        {
            if (outp.Count > 0 && s.In <= outp[^1].Out)
            {
                var last = outp[^1];
                outp[^1] = last with { Out = s.Out > last.Out ? s.Out : last.Out };
            }
            else outp.Add(new Span(name, s.In, s.Out));
        }
        return outp;
    }

    /// <summary>
    /// Per bin, how many distinct flights are in the sector at any moment of it (<c>N</c>), how
    /// many of those are airborne (<c>Air</c>), how many enter during it (<c>Entries</c>), and
    /// the most in it at once at any whole minute (<c>Peak</c>), and the most airborne flights in
    /// it at once (<c>PeakAir</c>). The TSD's Monitor Alert compares the peak 1-minute counts to
    /// the MAP: red when the active (airborne) peak is over it, yellow when the total peak is
    /// (TSD-C Reference Manual 9.6, Monitor Alert).
    /// </summary>
    public static (int[] N, int[] Air, int[] Entries, int[] Peak, int[] PeakAir) Bins(
        IReadOnlyList<(Span S, string Flight, bool Airborne)> spans, DateTime from, int bins, int binMin)
    {
        var n = new int[bins]; var air = new int[bins]; var ent = new int[bins]; var peak = new int[bins]; var peakAir = new int[bins];
        var seen = new HashSet<string>[bins];
        for (var b = 0; b < bins; b++) seen[b] = new HashSet<string>(StringComparer.Ordinal);
        var minutes = bins * binMin;
        var occ = new int[minutes]; var occAir = new int[minutes];
        foreach (var (s, f, a) in spans)
        {
            var i0 = (int)Math.Floor((s.In - from).TotalMinutes / binMin);
            // An exit exactly on a bin edge does not count toward the bin that starts there.
            var i1 = (int)Math.Ceiling((s.Out - from).TotalMinutes / binMin) - 1;
            if (s.Out == s.In) i1 = i0;
            for (var b = Math.Max(0, i0); b <= Math.Min(bins - 1, i1); b++)
                if (seen[b].Add(f)) { n[b]++; if (a) air[b]++; }
            if (i0 >= 0 && i0 < bins) ent[i0]++;
            // Present at minute m if in at that instant: In <= m < Out.
            var m0 = (int)Math.Ceiling((s.In - from).TotalMinutes);
            var m1 = (int)Math.Ceiling((s.Out - from).TotalMinutes) - 1;
            for (var m = Math.Max(0, m0); m <= Math.Min(minutes - 1, m1); m++) { occ[m]++; if (a) occAir[m]++; }
        }
        for (var m = 0; m < minutes; m++)
        {
            var b = m / binMin;
            if (occ[m] > peak[b]) peak[b] = occ[m];
            if (occAir[m] > peakAir[b]) peakAir[b] = occAir[m];
        }
        return (n, air, ent, peak, peakAir);
    }
}

/// <summary>Sector spans rolled up into the positions working them (see
/// <see cref="SectorLoad.SectorOwners"/>): the merged spans, each combined row's member sectors,
/// and when each center's AIXM data last changed.</summary>
internal sealed record SectorCombine(List<TfmsBridge.LoadSpan> Spans,
    Dictionary<string, SortedSet<string>> Members, List<object> Aixm);

partial class TfmsBridge
{
    public sealed record LoadSpan(SectorLoad.Span S, string Key, string? Callsign, string? Type,
        string? Dep, string? Arr, int? Alt, bool Airborne, string? Status);

    /// <summary>
    /// Every predicted sector (or, with <paramref name="centers"/>, center) span overlapping
    /// [from, to), for flights still in the demand. LADD callsigns are masked; <c>Key</c> is the
    /// flight reference, so a masked flight still counts once per bin.
    /// </summary>
    public List<LoadSpan> SectorLoadSpans(DateTime from, DateTime to, bool centers, bool reveal)
    {
        var outp = new List<LoadSpan>();
        foreach (var f in _flights.Values)
        {
            var src = centers ? f.Centers : f.Sectors;
            if (src is null || !SectorLoad.IsDemand(f.FlightStatus, f.RunwayArrival)) continue;
            var spans = SectorLoad.Spans(src, f.TraversalBase ?? f.Etd, f.Eta);
            if (spans.Count == 0) continue;
            var s0 = (f.FlightStatus ?? "").Trim().ToUpperInvariant();
            var airborne = s0 == "ACTIVE" || f.RunwayDeparture.HasValue
                || (s0.Length == 0 && (f.Latitude != 0 || f.Longitude != 0));
            string? cs = null;
            foreach (var s in spans)
            {
                if (s.Out < from || s.In >= to) continue;
                cs ??= LaddService.MaskCallsign(f.Callsign, null, reveal);
                outp.Add(new LoadSpan(s, f.FlightRef, cs, f.AircraftType, f.DepArpt, f.ArrArpt,
                    f.RequestedAltitude ?? f.Altitude, airborne, f.FlightStatus));
            }
        }
        return outp;
    }
}

/// <summary>
/// Live TRACON load for <c>/tfm/sectors</c>: STARS targets at or below a ceiling. Pure so the
/// rules are pinned: a target counts only while its radar is current, a pseudo track is a
/// controller placeholder and not traffic, and a target with no Mode C is reported apart
/// rather than assumed low.
/// </summary>
internal static class TraconLoad
{
    public const int FreshSec = 30;
    public readonly record struct Target(int? AltFt, string? Callsign, bool Pseudo, bool Positioned, DateTime LastSeen);
    public readonly record struct Result(int N, int Tagged, int Above, int NoAlt);

    public static Result Count(IEnumerable<Target> targets, int ceilingFt, DateTime now)
    {
        int n = 0, tagged = 0, above = 0, noAlt = 0;
        foreach (var t in targets)
        {
            if (t.Pseudo || !t.Positioned || (now - t.LastSeen).TotalSeconds > FreshSec) continue;
            if (t.AltFt is not int a) { noAlt++; continue; }
            if (a > ceilingFt) { above++; continue; }
            n++;
            if (!string.IsNullOrWhiteSpace(t.Callsign)) tagged++;
        }
        return new Result(n, tagged, above, noAlt);
    }
}
