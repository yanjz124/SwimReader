using System.Globalization;
using System.Text;
using System.Text.Json;

namespace SwimServer;

/// <summary>
/// FCA/FEA history for POET's FCA/FEA Data Viewer and its two FCA/FEA airspace-based searches
/// (POET v2.2 User Guide pp 15-19, 63-67). TFMS holds a flow area only while it is live
/// (TfmsBridge.PurgeFlow drops it two hours after it ends), so this keeps a copy: once a minute
/// every area whose definition changed since its last copy is appended to fca-history/{day}.jsonl.
/// History starts at deploy. The areas' primary filters (Figure 16) are not in the TFMS feed.
/// </summary>
sealed class FcaHistory
{
    public const int KeepDays = 90;

    public sealed record Rec(string Id, string? Name, string? Type, string? Reason, string? Status, string? Facility,
        DateTime? Start, DateTime? End, int? FloorFt, int? CeilingFt, string? Shape, List<double[]>? Points,
        int Flights, DateTime Updated);

    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    private readonly string _dir;
    private readonly Dictionary<string, string> _sig = new();
    private DateTime _lastPrune = DateTime.MinValue;

    public FcaHistory(string dir) { _dir = dir; }

    private static string Sig(Rec r) =>
        string.Join("|", r.Name, r.Type, r.Reason, r.Status, r.Facility, r.Start?.Ticks, r.End?.Ticks, r.FloorFt, r.CeilingFt, r.Shape,
            r.Points == null ? "" : string.Join(";", r.Points.Select(p => $"{p[0]:F4},{p[1]:F4}")), r.Flights);

    /// <summary>Appends the areas that are new or changed. Returns how many were written.</summary>
    public int Record(IEnumerable<Rec> areas, DateTime now)
    {
        var sb = new StringBuilder();
        int n = 0;
        lock (_sig)
            foreach (var a in areas)
            {
                var sig = Sig(a);
                if (_sig.TryGetValue(a.Id, out var old) && old == sig) continue;
                _sig[a.Id] = sig;
                sb.Append(JsonSerializer.Serialize(a, Json)).Append('\n');
                n++;
            }
        if (n == 0) return 0;
        try
        {
            Directory.CreateDirectory(_dir);
            JsonlFile.Append(Path.Combine(_dir, now.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) + ".jsonl"), sb.ToString());
            Prune(now);
        }
        catch (Exception ex) { Console.WriteLine($"[FCA] history write failed: {ex.Message}"); }
        return n;
    }

    private void Prune(DateTime now)
    {
        if (now - _lastPrune < TimeSpan.FromHours(6)) return;
        _lastPrune = now;
        var cut = now.AddDays(-KeepDays).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        foreach (var f in Directory.EnumerateFiles(_dir, "*.jsonl"))
            if (string.CompareOrdinal(Path.GetFileNameWithoutExtension(f), cut) < 0)
                try { File.Delete(f); } catch { }
    }

    /// <summary>The first day on file, or null.</summary>
    public string? FirstDay() =>
        Directory.Exists(_dir) ? Directory.EnumerateFiles(_dir, "*.jsonl").Select(Path.GetFileNameWithoutExtension).Min() : null;

    /// <summary>The latest copy of each area in force at some time in [from, to] whose name
    /// matches (case-insensitive, * wildcards; blank = all), newest update first. An area is
    /// read from the days its copies were written, which run from a day before from.</summary>
    public List<Rec> Find(string? name, DateTime from, DateTime to)
    {
        var latest = new Dictionary<string, Rec>();
        if (!Directory.Exists(_dir)) return new();
        var lo = from.AddDays(-7).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var hi = to.AddDays(1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        foreach (var f in Directory.EnumerateFiles(_dir, "*.jsonl").OrderBy(x => x))
        {
            var day = Path.GetFileNameWithoutExtension(f);
            if (string.CompareOrdinal(day, lo) < 0 || string.CompareOrdinal(day, hi) > 0) continue;
            foreach (var line in File.ReadLines(f))
            {
                Rec? r;
                try { r = JsonSerializer.Deserialize<Rec>(line, Json); } catch (JsonException) { continue; }
                if (r == null) continue;
                if (!latest.TryGetValue(r.Id, out var o) || r.Updated >= o.Updated) latest[r.Id] = r;
            }
        }
        var rx = string.IsNullOrWhiteSpace(name) ? null
            : new System.Text.RegularExpressions.Regex("^" + System.Text.RegularExpressions.Regex.Escape(name.Trim()).Replace(@"\*", ".*") + "$",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        return latest.Values
            .Where(r => (r.Start ?? DateTime.MinValue) <= to && (r.End ?? r.Updated) >= from)
            .Where(r => rx == null || rx.IsMatch(r.Name ?? "") || rx.IsMatch(r.Id))
            .OrderByDescending(r => r.Updated).ToList();
    }

    /// <summary>An area as it was defined at <paramref name="at"/>: its last copy written at or
    /// before then, else its first copy after.</summary>
    public Rec? AsOf(string id, DateTime at)
    {
        if (!Directory.Exists(_dir)) return null;
        var lo = at.AddDays(-7).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var hi = at.AddDays(7).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        Rec? before = null, after = null;
        foreach (var f in Directory.EnumerateFiles(_dir, "*.jsonl"))
        {
            var day = Path.GetFileNameWithoutExtension(f);
            if (string.CompareOrdinal(day, lo) < 0 || string.CompareOrdinal(day, hi) > 0) continue;
            foreach (var line in File.ReadLines(f))
            {
                if (!line.Contains(id, StringComparison.OrdinalIgnoreCase)) continue;
                Rec? r;
                try { r = JsonSerializer.Deserialize<Rec>(line, Json); } catch (JsonException) { continue; }
                if (r == null || !r.Id.Equals(id, StringComparison.OrdinalIgnoreCase)) continue;
                if (r.Updated <= at) { if (before == null || r.Updated >= before.Updated) before = r; }
                else if (after == null || r.Updated < after.Updated) after = r;
            }
        }
        return before ?? after;
    }

    /// <summary>One area by id, its latest copy in force in [from, to].</summary>
    public Rec? Get(string id, DateTime from, DateTime to) =>
        Find(null, from, to).FirstOrDefault(r => r.Id.Equals(id, StringComparison.OrdinalIgnoreCase));
}
