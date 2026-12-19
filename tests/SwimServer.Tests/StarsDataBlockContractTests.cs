using System.Text.RegularExpressions;

namespace SwimServer.Tests;

/// <summary>
/// The STARS data block layout follows the CRC STARS docs ("Data Blocks", Figs. 29-34 and
/// Table 9), measured off the figures in character columns. None of it can fail loudly: a block
/// one column off, or a leader to the wrong corner, still renders as a plausible data block.
///
/// <para>Line 2 is <c>[left 3][handoff][speed 2][rules][category]</c> — a real STARS handoff
/// reads "027Q08VI" — and the type phase is the same shape, <c>[left 3][handoff][type]</c>
/// ("BOS E145").</para>
///
/// <para>The leader ends at the vertical middle of line 1 with the block beside it (to the
/// right for N/S, as every CRC figure is drawn), and the char advance is MEASURED: the old code
/// assumed 0.55 em while FixedDemiBold's is 0.75 em, so every block was wider than the box it
/// was placed and collision-tested with.</para>
/// </summary>
public class StarsDataBlockContractTests
{
    private static string ScopeJs()
    {
        var dir = AppContext.BaseDirectory;
        while (dir is not null && !File.Exists(Path.Combine(dir, "SwimReader.sln")))
            dir = Path.GetDirectoryName(dir);
        Assert.NotNull(dir);
        return File.ReadAllText(Path.Combine(dir!, "tools", "SwimServer", "wwwroot", "stars", "scope.js"));
    }

    [Fact]
    public void Line2PutsTheHandoffCharRightAfterTheAltitude()
    {
        var src = ScopeJs();
        Assert.Contains("const fdb1line2 = `${altstring}${handoffchar}${speed10}${vfrchar}${catchar}`;", src);
        Assert.Contains("const fdb2line2 = `${yscratch}${handoffchar}${reqalt}`;", src);
        Assert.Contains("fdb3line2 = `${yscratch}${handoffchar}${type}`;", src);
    }

    [Fact]
    public void AssociatedTracksOwnedElsewhereGetAPartialDataBlock()
    {
        var src = ScopeJs();
        Assert.Contains("? `${left}${handoffchar}${speed10}`", src);
    }

    [Fact]
    public void LayersAreTrailsThenSymbolsThenBlocks()
    {
        var src = ScopeJs();
        var history = src.IndexOf("for (const d of layered) if (d.showHistory) drawHistory(d.t);", StringComparison.Ordinal);
        var blocks = src.IndexOf("for (const d of layered) if (d.showBlock) drawDataBlockAndLeader(", StringComparison.Ordinal);
        var symbols = src.IndexOf("for (const d of layered) drawPosition(", StringComparison.Ordinal);
        Assert.True(history > 0 && blocks > history);
        Assert.True(blocks > symbols);   // data blocks draw above target symbols
    }

    [Fact]
    public void CapHeightIsMeasuredOnTheAlphabeticBaseline()
    {
        // Measured on "top" (the canvas's usual state) the ascent is ~0 and the leader
        // lands on the bottom of line 1 instead of its middle.
        var src = ScopeJs();
        var set = src.IndexOf("ctx.textBaseline = \"alphabetic\";\n  const cap = ctx.measureText(\"D\")", StringComparison.Ordinal);
        if (set < 0) set = src.IndexOf("ctx.textBaseline = \"alphabetic\";\r\n  const cap = ctx.measureText(\"D\")", StringComparison.Ordinal);
        Assert.True(set > 0);
    }

    [Fact]
    public void NoBeaconTargetsAreAPersistedAuxToggleThatDefaultsHidden()
    {
        var src = ScopeJs();
        Assert.Contains("ShowNoBeaconTargets: false,", src);
        Assert.Contains("ShowNoBeaconTargets: prefSet.ShowNoBeaconTargets,", src);
        Assert.Contains("case \"NO_BCN\":", src);
        // Hidden from both the draw pass and click picking.
        Assert.Equal(2, Regex.Matches(src, @"!prefSet\.ShowNoBeaconTargets && isNoBeaconTarget\(").Count);
    }

    [Fact]
    public void PrimaryReturnsAlwaysDrawAndNeverGetADataBlock()
    {
        // DGScope: a PrimaryOnly target always draws its return and diamond, and gets a
        // data block only if FDB or Associated (RadarWindow.cs:6657), F1 or not.
        var src = ScopeJs();
        var start = src.IndexOf("function isNoBeaconTarget(", StringComparison.Ordinal);
        var body = src.Substring(start, src.IndexOf('}', start) - start);
        Assert.Contains("if (isPrimaryOnly(t)) return false;", body);
        Assert.Contains("&& (isFdb || (!!fp && Object.keys(fp).length > 0) || !isPrimaryOnly(t));", src);
    }

    [Fact]
    public void HoldingF1DoesNotRevealHiddenNoBeaconTargets()
    {
        // F1 sets ShowCallsignWithNoSquawk on every track. If that exempted a target from
        // the no-beacon filter, holding F1 brought back every hidden blip as an empty
        // readout ("000" and nothing else). Only a callsign to reveal keeps one.
        var src = ScopeJs();
        var start = src.IndexOf("function isNoBeaconTarget(", StringComparison.Ordinal);
        Assert.True(start > 0);
        var body = src.Substring(start, src.IndexOf('}', start) - start);
        Assert.Contains("t.ShowCallsignWithNoSquawk && t.Callsign", body);
        Assert.DoesNotContain("|| t.ShowCallsignWithNoSquawk", body);
    }

    [Fact]
    public void LdbWithNoBeaconCodeHasNoEmptyFirstLine()
    {
        Assert.Contains("if (t.Squawk) lines.push(t.Squawk);", ScopeJs());
    }

    [Fact]
    public void PdbGroundSpeedIsAPersistedAuxToggle()
    {
        var src = ScopeJs();
        // The PDB drops the speed when the toggle is off...
        Assert.Contains(": `${left}${handoffchar}`);", src);
        // ...the toggle is handled, defaults on (CRC's default) and survives a reload...
        Assert.Contains("case \"PDB_SPD\":", src);
        Assert.Contains("PdbGroundSpeed: true,", src);
        Assert.Contains("PdbGroundSpeed: prefSet.PdbGroundSpeed,", src);
        // ...and the AUX menu has the button.
        var dir = AppContext.BaseDirectory;
        while (dir is not null && !File.Exists(Path.Combine(dir, "SwimReader.sln")))
            dir = Path.GetDirectoryName(dir);
        var dcb = File.ReadAllText(Path.Combine(dir!, "tools", "SwimServer", "wwwroot", "stars", "dcb.js"));
        Assert.Contains("btn(\"PDB_SPD\"", dcb);
    }

    [Fact]
    public void BlockGeometryComesFromOneMeasuredLayout()
    {
        var src = ScopeJs();
        Assert.Contains("ctx.measureText(\"0\").width", src);              // advance measured, not assumed
        Assert.Contains("const baseline1 = ey + m.cap / 2;", src);          // leader → middle of line 1
        Assert.DoesNotContain("fontSize * 0.55", src);
        // Both the draw and auto-offset go through dbLayout, so they cannot disagree.
        Assert.True(Regex.Matches(src, @"dbLayout\(").Count >= 4);
        Assert.DoesNotContain("function blockOrigin(", src);
    }
}
