using System.Text.RegularExpressions;
using SwimServer;
using Xunit;

namespace SwimServer.Tests;

public class PageUpdatesTests
{
    [Theory]
    [InlineData("eram/scope.js", "eram", true)]
    [InlineData("eram", "eram", true)]
    [InlineData("eramx/a.js", "eram", false)]
    [InlineData("tfm/advisories.js", "tfm/advisories", true)]
    [InlineData("tfm/advisories.html", "tfm/advisories", true)]
    [InlineData("tfm/advisoriesx.js", "tfm/advisories", false)]
    [InlineData("tfm/compliance.js", "tfm/advisories", false)]
    [InlineData("tbfm/report.js", "tbfm/report", true)]
    [InlineData("tbfm/tgui.js", "tbfm/report", false)]
    public void Matches_dir_or_file_stem(string rel, string key, bool expected)
        => Assert.Equal(expected, PageUpdates.Matches(rel, key));

    [Theory]
    [InlineData("eram", true)]
    [InlineData("tfm/advisories", true)]
    [InlineData("flight-table", true)]
    [InlineData("../etc", false)]
    [InlineData("a/b/c", false)]
    [InlineData("Eram", false)]
    [InlineData("", false)]
    public void Keys_are_narrow(string key, bool ok) => Assert.Equal(ok, PageUpdates.ValidKey(key));

    [Fact]
    public void Parse_takes_newest_commit_first_and_strips_prefix()
    {
        var text = "@2026-12-20T10:00:00+00:00\n\ntools/SwimServer/wwwroot/eram/a.js\n"
                 + "tools/SwimServer/Program.cs\n"
                 + "@2026-12-19T10:00:00+00:00\n\ntools/SwimServer/wwwroot/tfm/poet.js\n"
                 + "@2026-12-18T10:00:00+00:00\n\ntools/SwimServer/wwwroot/eram/b.js\n";
        var log = PageUpdates.Parse(text, "tools/SwimServer/wwwroot/");
        Assert.Equal(3, log.Count);
        Assert.Equal(new[] { "eram/a.js" }, log[0].Item2);
        Assert.Equal(20, log[0].Item1.Day);
        Assert.Equal("tfm/poet.js", log[1].Item2[0]);
    }

    /// <summary>
    /// Every home card's data-src must name something that exists, or its "updated" line is
    /// silently blank (or worse, matches nothing forever).
    /// </summary>
    [Fact]
    public void Every_home_card_source_exists()
    {
        var www = Www();
        var html = File.ReadAllText(Path.Combine(www, "home", "index.html"));
        var keys = Regex.Matches(html, @"data-src=""([^""]+)""").Select(m => m.Groups[1].Value).ToList();
        Assert.NotEmpty(keys);
        foreach (var key in keys)
        {
            Assert.True(PageUpdates.ValidKey(key), key);
            var full = Path.Combine(www, key.Replace('/', Path.DirectorySeparatorChar));
            var exists = Directory.Exists(full)
                || Directory.EnumerateFiles(Path.GetDirectoryName(full)!, Path.GetFileName(full) + ".*").Any();
            Assert.True(exists, $"home card data-src '{key}' names nothing under wwwroot");
        }
    }

    private static string Www()
    {
        var dir = AppContext.BaseDirectory;
        while (dir is not null && !File.Exists(Path.Combine(dir, "SwimReader.sln")))
            dir = Path.GetDirectoryName(dir);
        Assert.NotNull(dir);
        return Path.Combine(dir!, "tools", "SwimServer", "wwwroot");
    }
}
