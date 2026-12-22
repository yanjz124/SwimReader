using System.Collections.Concurrent;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace SwimServer;

/// <summary>
/// Digital ATIS from STDDS TDES (<c>DATISData</c>), the broadcast text each tower publishes to
/// pilots over datalink.
///
/// <b>The rules were written without a sample.</b> The TDES message spec is on NSRR behind
/// registration. The real names, read live on 2026-12-22 with nothing misread, are airportID,
/// DATISTime, editType (A/D/C), atisCode, time, dataHeader and dataBody (docs/notes/datis.md).
/// <see cref="Read"/> works by shape rather than by name: the broadcast is the longest
/// text leaf, the airport a 3-4 letter value under an element whose name says airport or station
/// (else the topic), the type ARR/DEP from a type element or from the text ("DEP INFO"), and the
/// letter and time from a letter/time element or from the header ("INFO S 1551Z"). The raw XML of
/// each airport's latest message is kept, and <c>GET /api/datis/{apt}?raw=1</c> plus the existing
/// <c>/api/debug/stdds/TDES%2FDATISData</c> sample are how to confirm or tighten these rules.
///
/// Splitting the text into header, weather, runways and NOTAMs happens in the browser
/// (<c>shared/datis-parse.js</c>, ported from vatflow by Matt, github.com/djbrombizzle/vatflow).
///
/// Live state rebuilt from the feed, like every other bridge. Nothing is persisted.
/// </summary>
class DatisStore
{
    /// <summary>A broadcast older than this is reported but marked stale (ATIS is reissued at least hourly).</summary>
    public const int StaleSec = 90 * 60;
    /// <summary>An airport/type not reported for this long is dropped.</summary>
    public const int PurgeSec = 6 * 60 * 60;
    /// <summary>Earlier letters kept per airport/type.</summary>
    public const int HistoryMax = 8;

    public sealed record Report(string Airport, string Type, string? Letter, DateTime? IssuedAt,
        string Text, DateTime At, string Raw);

    private sealed class Slot
    {
        public Report? Latest;
        public readonly List<Report> History = [];
    }

    // airport (as read, ICAO or LID) → type → slot
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, Slot>> _state =
        new(StringComparer.OrdinalIgnoreCase);
    private long _messages, _rejected;

    public long Messages => Interlocked.Read(ref _messages);
    public long Rejected => Interlocked.Read(ref _rejected);

    public void Process(XElement root, string topic, DateTime? now = null)
    {
        var r = Read(root, topic, now ?? DateTime.UtcNow);
        if (r is null) { Interlocked.Increment(ref _rejected); return; }
        Interlocked.Increment(ref _messages);
        var slot = _state.GetOrAdd(r.Airport, _ => new(StringComparer.OrdinalIgnoreCase))
            .GetOrAdd(r.Type, _ => new Slot());
        lock (slot)
        {
            var prev = slot.Latest;
            // A new letter (or new text under the same letter, an amendment) goes to history.
            if (prev is not null && (prev.Letter != r.Letter || prev.Text != r.Text))
            {
                slot.History.Insert(0, prev);
                if (slot.History.Count > HistoryMax) slot.History.RemoveAt(slot.History.Count - 1);
            }
            slot.Latest = r;
        }
    }

    public void Purge(DateTime? now = null)
    {
        var cutoff = (now ?? DateTime.UtcNow).AddSeconds(-PurgeSec);
        foreach (var (apt, types) in _state)
        {
            foreach (var (type, slot) in types)
                if (slot.Latest is null || slot.Latest.At < cutoff) types.TryRemove(type, out _);
            if (types.IsEmpty) _state.TryRemove(apt, out _);
        }
    }

    /// <summary>Every airport's current broadcasts, newest first within each airport.</summary>
    public IReadOnlyList<(Report Latest, IReadOnlyList<Report> History)> All()
    {
        var list = new List<(Report, IReadOnlyList<Report>)>();
        foreach (var types in _state.Values)
            foreach (var slot in types.Values)
                lock (slot)
                    if (slot.Latest is { } l) list.Add((l, slot.History.ToList()));
        return list.OrderBy(x => x.Item1.Airport, StringComparer.Ordinal)
            .ThenBy(x => TypeOrder(x.Item1.Type)).ToList();
    }

    /// <summary>One airport, matched as ICAO or LID (KDCA and DCA are the same field).</summary>
    public IReadOnlyList<(Report Latest, IReadOnlyList<Report> History)> ForAirport(string id)
    {
        var want = Lid(id);
        return All().Where(x => Lid(x.Latest.Airport) == want).ToList();
    }

    public static object ToJson(Report r, IReadOnlyList<Report>? history, DateTime now, bool raw = false) => new
    {
        airport = r.Airport,
        type = r.Type,
        letter = r.Letter,
        issuedAt = r.IssuedAt,
        receivedAt = r.At,
        ageSec = (int)(now - r.At).TotalSeconds,
        stale = (now - r.At).TotalSeconds > StaleSec,
        text = r.Text,
        history = history?.Select(h => new { letter = h.Letter, issuedAt = h.IssuedAt, receivedAt = h.At, text = h.Text }),
        raw = raw ? r.Raw : null,
    };

    private static int TypeOrder(string t) => t switch { "COMBINED" => 0, "ARR" => 1, "DEP" => 2, _ => 3 };

    /// <summary>KDCA → DCA; leaves PANC, PHNL and three-letter ids alone.</summary>
    public static string Lid(string id)
    {
        var u = id.Trim().ToUpperInvariant();
        return u.Length == 4 && u[0] == 'K' ? u[1..] : u;
    }

    // ── reading a message whose schema is not known ─────────────────────────────

    private static readonly Regex AptValue = new(@"^[A-Z][A-Z0-9]{2,3}$", RegexOptions.Compiled);
    private static readonly Regex InfoLetter = new(@"\bINFO(?:RMATION)?\s+([A-Z])\b", RegexOptions.Compiled);
    private static readonly Regex HeaderTime = new(@"\b([0-2]\d)([0-5]\d)Z\b", RegexOptions.Compiled);
    private static readonly Regex HeaderApt = new(@"^\s*([A-Z][A-Z0-9]{2,3})\s+(?:ARR\s+|DEP\s+)?(?:ATIS|INFO)\b", RegexOptions.Compiled);

    internal static Report? Read(XElement root, string topic, DateTime now)
    {
        var leaves = root.DescendantsAndSelf()
            .Where(e => !e.HasElements && !string.IsNullOrWhiteSpace(e.Value))
            .Select(e => (Name: e.Name.LocalName.ToLowerInvariant(), Value: e.Value.Trim()))
            .ToList();
        // Attributes too: a schema may carry the airport or type there.
        var attrs = root.DescendantsAndSelf().SelectMany(e => e.Attributes())
            .Where(a => !a.IsNamespaceDeclaration && !string.IsNullOrWhiteSpace(a.Value))
            .Select(a => (Name: a.Name.LocalName.ToLowerInvariant(), Value: a.Value.Trim()));
        var fields = leaves.Concat(attrs).ToList();

        // The broadcast: the longest leaf that looks like a sentence, preferring a named one.
        static bool TextName(string n) => n.Contains("text") || n.Contains("atis") || n.Contains("body") || n.Contains("message") || n.Contains("content");
        var text = leaves.Where(l => TextName(l.Name) && l.Value.Length >= 20).OrderByDescending(l => l.Value.Length).Select(l => l.Value).FirstOrDefault()
            ?? leaves.Where(l => l.Value.Length >= 40 && l.Value.Contains(' ')).OrderByDescending(l => l.Value.Length).Select(l => l.Value).FirstOrDefault();
        if (text is null) return null;
        var norm = Regex.Replace(text, @"\s+", " ").Trim();
        var upper = norm.ToUpperInvariant();

        var apt = fields.Where(f => (f.Name.Contains("airport") || f.Name.Contains("station") || f.Name.Contains("icao") || f.Name.Contains("location"))
                                    && AptValue.IsMatch(f.Value.ToUpperInvariant()))
                        .Select(f => f.Value.ToUpperInvariant()).FirstOrDefault()
            ?? TopicAirport(topic)
            ?? (HeaderApt.Match(upper) is { Success: true } hm ? hm.Groups[1].Value : null);
        if (apt is null) return null;

        var typeRaw = fields.Where(f => f.Name.Contains("type") && f.Value.Length <= 20)
            .Select(f => f.Value.ToUpperInvariant()).FirstOrDefault();
        var type = Type(typeRaw) ?? Type(upper.Length > 60 ? upper[..60] : upper) ?? "COMBINED";

        var letter = fields.Where(f => (f.Name.Contains("letter") || f.Name.Contains("code") || f.Name.Contains("ident") || f.Name.Contains("info"))
                                       && f.Value.Length == 1 && char.IsLetter(f.Value[0]))
                           .Select(f => f.Value.ToUpperInvariant()).FirstOrDefault()
            ?? (InfoLetter.Match(upper) is { Success: true } lm ? lm.Groups[1].Value : null);

        DateTime? issued = null;
        foreach (var f in fields.Where(f => f.Name.Contains("time") || f.Name.Contains("date")))
            if (DateTime.TryParse(f.Value, CultureInfo.InvariantCulture,
                    DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t))
            { issued = t; break; }
        if (issued is null && HeaderTime.Match(upper) is { Success: true } tm)
        {
            // HHMMZ with no date: the most recent such instant at or before now (+5 min of skew).
            var cand = now.Date.AddHours(int.Parse(tm.Groups[1].Value)).AddMinutes(int.Parse(tm.Groups[2].Value));
            if (cand > now.AddMinutes(5)) cand = cand.AddDays(-1);
            if (int.Parse(tm.Groups[1].Value) < 24) issued = cand;
        }

        return new Report(apt, type, letter, issued, norm, now, root.ToString(SaveOptions.DisableFormatting));
    }

    private static string? Type(string? s)
    {
        if (string.IsNullOrEmpty(s)) return null;
        if (Regex.IsMatch(s, @"\b(ARR|ARRIVAL|ARRIVALS)\b|ARR INFO|^A$")) return "ARR";
        if (Regex.IsMatch(s, @"\b(DEP|DEPARTURE|DEPARTURES)\b|DEP INFO|^D$")) return "DEP";
        if (Regex.IsMatch(s, @"\b(COMBINED|COMB|BOTH)\b|^C$")) return "COMBINED";
        return null;
    }

    /// <summary>The last 3-4 letter segment of a topic that is not the service name
    /// (<c>TDES/.../KDCA</c>), or null.</summary>
    private static string? TopicAirport(string topic)
    {
        var parts = topic.Split('/', StringSplitOptions.RemoveEmptyEntries);
        for (var i = parts.Length - 1; i >= 1; i--)
        {
            var p = parts[i].ToUpperInvariant();
            if (AptValue.IsMatch(p) && p is not "TDES" and not "TDLS" and not "ALL" and not "TRUE" and not "FALSE" and not "DATIS")
                return p;
        }
        return null;
    }
}
