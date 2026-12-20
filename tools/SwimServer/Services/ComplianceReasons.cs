using System.Text;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// Non-compliance reasons for the compliance report, the way RT-FSA's Compliance Remarks window
/// keeps them (User's Guide for Real-Time FSA 9.0, "Compliance Remarks"): one of five reasons,
/// comments, the facility id and operator initials, all required, stamped with the Zulu time.
/// A reason cannot be edited; a later one is added and the last one entered is what the report
/// shows. Stored one JSON line each in <c>ctl-outcomes/reasons.jsonl</c>, keyed by
/// <see cref="ComplianceReport.ReasonKey"/>.
/// </summary>
sealed class ComplianceReasons
{
    /// <summary>The five reasons in RT-FSA 9.0's list, in its order.</summary>
    public static readonly string[] Allowed = { "Aircraft Operator", "Equipment", "TMI", "Weather", "Other" };
    public const int MaxComments = 500;

    public sealed record Entry(string Key, string Reason, string Comments, string Facility, string Initials, DateTime At);

    private readonly string _path;
    private readonly Dictionary<string, List<Entry>> _byKey = new(StringComparer.Ordinal);
    private readonly object _lock = new();

    public ComplianceReasons(string dir)
    {
        Directory.CreateDirectory(dir);
        _path = Path.Combine(dir, "reasons.jsonl");
        if (!File.Exists(_path)) return;
        foreach (var line in File.ReadLines(_path))
        {
            Entry? e = null;
            try { e = JsonSerializer.Deserialize<Entry>(line, CtlOutcomeRecorder.Json); } catch { }
            if (e != null && !string.IsNullOrEmpty(e.Key)) Add(e);
        }
    }

    private void Add(Entry e)
    {
        if (!_byKey.TryGetValue(e.Key, out var l)) _byKey[e.Key] = l = new();
        l.Add(e);
    }

    public Entry[] For(string key)
    {
        lock (_lock) return _byKey.TryGetValue(key, out var l) ? l.ToArray() : Array.Empty<Entry>();
    }

    /// <summary>Checks and normalizes a submission. Returns the error, or null and the entry.</summary>
    public static (string? Error, Entry? Entry) Validate(string? key, string? reason, string? comments,
                                                         string? facility, string? initials, DateTime now)
    {
        key = (key ?? "").Trim();
        if (key.Length is 0 or > 64 || key.Count(c => c == '|') != 3 || key.Any(char.IsControl)) return ("bad flight key", null);
        var r = Allowed.FirstOrDefault(a => string.Equals(a, reason?.Trim(), StringComparison.OrdinalIgnoreCase));
        if (r is null) return ("choose a reason", null);
        comments = Clean(comments, MaxComments);
        facility = Clean(facility, 8)?.ToUpperInvariant();
        initials = Clean(initials, 4)?.ToUpperInvariant();
        if (string.IsNullOrEmpty(comments) || string.IsNullOrEmpty(facility) || string.IsNullOrEmpty(initials))
            return ("all fields are required", null);
        if (!facility.All(char.IsLetterOrDigit) || !initials.All(char.IsLetter)) return ("facility id or initials not valid", null);
        return (null, new Entry(key, r, comments, facility, initials, now));
    }

    private static string? Clean(string? s, int max)
    {
        if (s is null) return null;
        var sb = new StringBuilder();
        foreach (var c in s.Trim()) if (!char.IsControl(c) || c == '\n') sb.Append(c);
        var t = sb.ToString().Trim();
        return t.Length > max ? t[..max] : t;
    }

    public void Save(Entry e)
    {
        lock (_lock)
        {
            File.AppendAllText(_path, JsonSerializer.Serialize(e, CtlOutcomeRecorder.Json) + "\n");
            Add(e);
        }
    }
}
