using System.Text.Json;

namespace SwimServer;

/// <summary>One volume changing hands. Null means no position owned it.</summary>
public sealed record SplitMove(string Volume, string? From, string? To);

/// <summary>One sentence of a change, with the volumes it is about.</summary>
public sealed record SplitLine(string Text, string[] Volumes);

/// <summary>
/// What differed between two consecutive assignment snapshots of one facility. <see cref="Since"/>
/// is set only when the earlier snapshot came off disk: the server was not listening in between, so
/// the change happened at some unknown time after it rather than at <see cref="At"/>.
/// </summary>
public sealed record SplitChange(string Facility, DateTime At, DateTime? Since, SplitLine[] Lines, SplitMove[] Moves);

/// <summary>
/// Log of sector combines and splits, derived by comparing each AIXM snapshot with the one before.
/// The moves are complete, so the map at any logged time can be rebuilt by undoing the later ones.
/// </summary>
sealed class SplitHistory
{
    internal const int MaxPerFacility = 500;
    internal static readonly TimeSpan Retention = TimeSpan.FromHours(48);
    const string FileName = "split-changes.jsonl";

    readonly object _lock = new();
    readonly Dictionary<string, List<SplitChange>> _log = new(StringComparer.OrdinalIgnoreCase);   // oldest first
    string? _path;

    /// <summary>Volume id (five digits) to owning position. The feed lists most positions twice.</summary>
    internal static Dictionary<string, string> Owners(IEnumerable<SplitPosition> positions)
    {
        var own = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in positions)
            foreach (var v in p.FavNumbers)
                own[AirspaceBridge.FavToKmlSectorId(v)] = p.PrimarySector;
        return own;
    }

    internal static SplitChange? Diff(string facility, SplitPosition[] before, SplitPosition[] after,
                                      DateTime at, DateTime? since = null)
    {
        var a = Owners(before);
        var b = Owners(after);
        var moves = a.Keys.Union(b.Keys, StringComparer.OrdinalIgnoreCase)
            .Select(v => new SplitMove(v, a.GetValueOrDefault(v), b.GetValueOrDefault(v)))
            .Where(m => !string.Equals(m.From, m.To, StringComparison.OrdinalIgnoreCase))
            .OrderBy(m => m.Volume, StringComparer.Ordinal)
            .ToArray();
        if (moves.Length == 0) return null;
        return new SplitChange(facility, at, since, Describe(moves, a.Values, b.Values), moves);
    }

    static SplitLine[] Describe(SplitMove[] moves, IEnumerable<string> before, IEnumerable<string> after)
    {
        var was = before.ToHashSet(StringComparer.OrdinalIgnoreCase);
        var now = after.ToHashSet(StringComparer.OrdinalIgnoreCase);
        var lines = new List<SplitLine>();

        void Add(string text, IEnumerable<SplitMove> ms) =>
            lines.Add(new SplitLine(text, ms.Select(m => m.Volume).ToArray()));

        foreach (var g in moves.Where(m => m.From is not null).GroupBy(m => m.From!)
                               .OrderBy(g => g.Key, SectorIdComparer.Instance))
        {
            var from = g.Key;
            var closed = !now.Contains(from);
            var given = g.Where(m => m.To is not null).ToArray();
            var opened = given.Where(m => !was.Contains(m.To!)).ToArray();
            var existing = given.Where(m => was.Contains(m.To!)).ToArray();

            if (opened.Length > 0)
            {
                var into = opened.Select(m => m.To!).Distinct(StringComparer.OrdinalIgnoreCase)
                    .OrderBy(s => s, SectorIdComparer.Instance).ToList();
                if (!closed) into.Insert(0, from);
                Add(into.Count == 1 ? $"{from} became {into[0]}" : $"{from} split into {List(into)}", opened);
            }

            var targets = existing.GroupBy(m => m.To!).OrderBy(t => t.Key, SectorIdComparer.Instance).ToArray();
            if (closed && opened.Length == 0 && targets.Length > 0)
                Add($"{from} combined into {List(targets.Select(t => t.Key).ToList())}", existing);
            else
                foreach (var t in targets)
                    Add($"{Sectors(t)} moved from {from} to {t.Key}", t);

            var dropped = g.Where(m => m.To is null).ToArray();
            if (dropped.Length > 0)
                Add(closed && given.Length == 0 ? $"{from} closed" : $"{Sectors(dropped)} dropped by {from}", dropped);
        }

        foreach (var g in moves.Where(m => m.From is null).GroupBy(m => m.To!)
                               .OrderBy(g => g.Key, SectorIdComparer.Instance))
            Add(was.Contains(g.Key) ? $"{g.Key} picked up {Sectors(g)}" : $"{g.Key} opened with {Sectors(g)}", g);

        return lines.ToArray();
    }

    /// <summary>The sectors a set of volumes belongs to: a volume id is {sector:3}{volume:2}.</summary>
    static string Sectors(IEnumerable<SplitMove> moves)
    {
        var ids = moves.Select(m => m.Volume.Length == 5 ? m.Volume[..3] : m.Volume).Distinct().ToList();
        return (ids.Count == 1 ? "sector " : "sectors ") + List(ids);
    }

    static string List(IReadOnlyList<string> xs) => xs.Count switch
    {
        0 => "",
        1 => xs[0],
        _ => string.Join(", ", xs.Take(xs.Count - 1)) + " and " + xs[^1],
    };

    public void Add(SplitChange change)
    {
        lock (_lock)
        {
            if (!_log.TryGetValue(change.Facility, out var list)) _log[change.Facility] = list = new();
            list.Add(change);
            Trim(list, change.At);
            if (_path is null) return;
            try { File.AppendAllText(_path, JsonSerializer.Serialize(change) + "\n"); }
            catch (Exception ex) { Console.Error.WriteLine($"[AIRSPACE] split log append failed: {ex.Message}"); }
        }
    }

    /// <summary>Newest first.</summary>
    public SplitChange[] Get(string facility, TimeSpan window, DateTime now)
    {
        lock (_lock)
            return _log.TryGetValue(facility.Trim(), out var list)
                ? list.Where(c => c.At >= now - window).Reverse().ToArray()
                : Array.Empty<SplitChange>();
    }

    static void Trim(List<SplitChange> list, DateTime now)
    {
        list.RemoveAll(c => c.At < now - Retention);
        if (list.Count > MaxPerFacility) list.RemoveRange(0, list.Count - MaxPerFacility);
    }

    /// <summary>Load the log, then rewrite it without what retention has dropped; appends never shrink it.</summary>
    public void Load(string dir, DateTime now)
    {
        lock (_lock)
        {
            _log.Clear();
            try
            {
                Directory.CreateDirectory(dir);
                _path = Path.Combine(dir, FileName);
                if (!File.Exists(_path)) return;
                foreach (var line in File.ReadLines(_path))
                {
                    SplitChange? c;
                    try { c = JsonSerializer.Deserialize<SplitChange>(line); }
                    catch (JsonException) { continue; }   // a line cut short by a hard stop
                    if (c?.Facility is null || c.Moves is null || c.Lines is null) continue;
                    if (!_log.TryGetValue(c.Facility, out var list)) _log[c.Facility] = list = new();
                    list.Add(c);
                }
                foreach (var list in _log.Values) Trim(list, now);
                var tmp = _path + ".tmp";
                File.WriteAllLines(tmp, _log.Values.SelectMany(l => l).OrderBy(c => c.At)
                    .Select(c => JsonSerializer.Serialize(c)));
                File.Move(tmp, _path, overwrite: true);
            }
            catch (Exception ex) { Console.Error.WriteLine($"[AIRSPACE] split log load failed: {ex.Message}"); }
        }
    }
}
