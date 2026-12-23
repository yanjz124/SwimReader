using System.Text.RegularExpressions;

namespace SwimServer.Tests;

/// <summary>
/// No page may put an integrity checksum on a file this site serves itself. The checksum of a
/// CDN's copy does not match ours (git stores LF line endings), and the browser then drops the file
/// without a visible error: ITWS lost Leaflet's stylesheet that way and its map tiles scattered
/// over the page (2026-12-23).
/// </summary>
public class LocalAssetIntegrityTests
{
    [Fact]
    public void Own_files_carry_no_integrity_checksum()
    {
        var dir = AppContext.BaseDirectory;
        while (dir is not null && !File.Exists(Path.Combine(dir, "SwimReader.sln")))
            dir = Path.GetDirectoryName(dir);
        Assert.NotNull(dir);
        var www = Path.Combine(dir!, "tools", "SwimServer", "wwwroot");

        var bad = new List<string>();
        foreach (var f in Directory.EnumerateFiles(www, "*.html", SearchOption.AllDirectories))
        {
            foreach (Match tag in Regex.Matches(File.ReadAllText(f), @"<(?:link|script)\b[^>]*\bintegrity=[^>]*>"))
            {
                if (!Regex.IsMatch(tag.Value, @"\b(?:href|src)=""(?:https?:)?//"))
                    bad.Add(Path.GetRelativePath(www, f) + ": " + tag.Value);
            }
        }
        Assert.Empty(bad);
    }
}
