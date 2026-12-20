using System.Text.RegularExpressions;

namespace SwimServer.Tests;

/// <summary>
/// Every page that simulates a real system must trace its features to real-world sources, or
/// say why not (owner's rule, 2026-12-20). The ledgers live in docs/fidelity and are indexed in
/// its README. This test keeps that from rotting: a new replica page (one marked data-sim, or one
/// of the scopes) with no ledger fails the build, and so does a ledger row whose status is not
/// one of the defined codes.
/// </summary>
public class FidelityLedgerTests
{
    // Replica pages that do not carry data-sim (the scopes and full-screen tools draw their own
    // chrome and never had the site frame).
    private static readonly string[] AlwaysReplicas =
    {
        "tsd/index.html", "tfmws/index.html", "stars/scope.html", "eram/scope.html",
        "edst/index.html", "asdex/scope.html", "fdio/index.html",
    };

    private static readonly HashSet<string> Statuses = new(StringComparer.Ordinal)
    {
        "REAL", "CRC", "GRAYED", "APPROX", "OURS", "OPEN", "REMOVED",
    };

    private static string Root()
    {
        var dir = AppContext.BaseDirectory;
        while (dir is not null && !File.Exists(Path.Combine(dir, "SwimReader.sln")))
            dir = Path.GetDirectoryName(dir);
        Assert.NotNull(dir);
        return dir!;
    }

    private static string FidelityDir() => Path.Combine(Root(), "docs", "fidelity");

    /// <summary>Page path (relative to wwwroot) to the ledger path it links, from the README index.</summary>
    private static Dictionary<string, string> Index()
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var line in File.ReadAllLines(Path.Combine(FidelityDir(), "README.md")))
        {
            var m = Regex.Match(line, @"^\|\s*`([^`]+\.html)`\s*\|[^|]*\|\s*\[[^\]]*\]\(([^)]+)\)");
            if (m.Success) map[m.Groups[1].Value] = m.Groups[2].Value;
        }
        return map;
    }

    private static IEnumerable<string> ReplicaPages()
    {
        var www = Path.Combine(Root(), "tools", "SwimServer", "wwwroot");
        var pages = new SortedSet<string>(AlwaysReplicas, StringComparer.Ordinal);
        foreach (var f in Directory.EnumerateFiles(www, "*.html", SearchOption.AllDirectories))
        {
            var head = File.ReadLines(f).Take(5);
            if (head.Any(l => Regex.IsMatch(l, @"<html\b[^>]*\bdata-sim\b")))
                pages.Add(Path.GetRelativePath(www, f).Replace('\\', '/'));
        }
        return pages;
    }

    [Fact]
    public void EveryReplicaPageHasALedger()
    {
        var index = Index();
        var missing = new List<string>();
        foreach (var page in ReplicaPages())
        {
            if (!index.TryGetValue(page, out var ledger))
                missing.Add(page + " (not in docs/fidelity/README.md)");
            else if (!File.Exists(Path.GetFullPath(Path.Combine(FidelityDir(), ledger))))
                missing.Add(page + " (ledger " + ledger + " not found)");
        }
        Assert.True(missing.Count == 0, "Replica pages without a fidelity ledger: " + string.Join(", ", missing));
    }

    [Fact]
    public void EveryLedgerRowHasAKnownStatus()
    {
        var bad = new List<string>();
        var rows = 0;
        foreach (var file in Directory.EnumerateFiles(FidelityDir(), "*.md"))
        {
            var col = -1;
            var lineNo = 0;
            foreach (var line in File.ReadLines(file))
            {
                lineNo++;
                if (!line.StartsWith('|')) { col = -1; continue; }
                var cells = line.Trim().Trim('|').Split('|').Select(c => c.Trim()).ToArray();
                if (col < 0)
                {
                    col = Array.IndexOf(cells, "Status");
                    if (col < 0) col = -2; // a table without a Status column: skip it
                    continue;
                }
                if (col == -2 || cells.All(c => Regex.IsMatch(c, @"^:?-+:?$"))) continue;
                rows++;
                var v = col < cells.Length ? cells[col] : "";
                if (!Statuses.Contains(v)) bad.Add($"{Path.GetFileName(file)}:{lineNo} '{v}'");
            }
        }
        Assert.True(rows > 50, "Too few ledger rows found; the table parser is broken (" + rows + ")");
        Assert.True(bad.Count == 0, "Unknown status values: " + string.Join(", ", bad));
    }
}
