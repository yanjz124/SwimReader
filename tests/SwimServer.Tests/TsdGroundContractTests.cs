using System.Text.RegularExpressions;

namespace SwimServer.Tests;

/// <summary>
/// The TSD hides ground traffic, and must decide "on the ground" from held state rather than
/// from one sample. The first version hid a flight whenever its latest ground speed was under
/// 40 kt and asked the stream for EnRoute + Terminal only, so the server deleted a target the
/// moment ASDE-X called it Surface. STARS speed on a slow target near the surface, ASDE-X speed
/// on a high-speed exit, and a missing speed (sent as 0) all cross that line from one update to
/// the next, so traffic on and around the field blinked in and out. Nothing threw or logged;
/// only watching the airport view showed it.
/// </summary>
public class TsdGroundContractTests
{
    private static string TsdJs()
    {
        var dir = AppContext.BaseDirectory;
        while (dir is not null && !File.Exists(Path.Combine(dir, "SwimReader.sln")))
            dir = Path.GetDirectoryName(dir);
        Assert.NotNull(dir);
        var src = File.ReadAllText(Path.Combine(dir!, "tools", "SwimServer", "wwwroot", "tsd", "tsd.js"));
        return Regex.Replace(src, @"^\s*//.*$", "", RegexOptions.Multiline);
    }

    [Fact]
    public void StreamIncludesSurfaceSoAClassFlipIsNotADelete()
    {
        var m = Regex.Match(TsdJs(), @"cmd:\s*'view'[^\n]*cls:\s*\[([^\]]*)\]");
        Assert.True(m.Success, "sendView's view command not found");
        Assert.Contains("'Surface'", m.Groups[1].Value);
    }

    [Fact]
    public void VisibilityReadsHeldGroundStateNotTheRawSpeed()
    {
        var src = TsdJs();
        var body = Regex.Match(src, @"function visibleFlights\(\)\s*\{[\s\S]*?\n\}").Value;
        Assert.False(string.IsNullOrEmpty(body), "visibleFlights not found");
        Assert.Contains("f.gnd", body);
        Assert.DoesNotMatch(@"f\.gs\s*<", body);
    }

    [Fact]
    public void GroundStateChangesOnlyAfterAHold()
    {
        var src = TsdJs();
        Assert.Matches(@"GND_HOLD_MS\s*=\s*[1-9]\d{3,}", src);
        var step = Regex.Match(src, @"function groundStep\(f, now\)\s*\{[\s\S]*?\n\}").Value;
        Assert.Contains("GND_HOLD_MS", step);
        // Both the add and the update path must run it, or an update alone could not flip it.
        Assert.True(Regex.Matches(src, @"groundStep\(f, now\);").Count >= 2);
    }
}
