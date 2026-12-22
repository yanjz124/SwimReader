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
        // TI 6191.409 §2.12 / Fig. 2-20: field 3 cycles altitude, scratchpad 1, scratchpad 2 ("+" in
        // field 4); field 5 cycles speed, type, requested altitude. No destination fallback.
        Assert.Contains("const fdb2line2 = `${yscratch}${handoffchar}${type}`;", src);
        Assert.Contains("const fdb3line2 = `${yscratch2}${sp2 ? f4sp2 : handoffchar}${reqalt}`;", src);
        Assert.Contains("const yscratch = sp1 ?? altstring;", src);
        Assert.DoesNotContain("destination = fp.Destination", src);
    }

    [Fact]
    public void AssociatedTracksOwnedElsewhereGetAPartialDataBlock()
    {
        var src = ScopeJs();
        // TI 6191.409 Fig. 2-19: ground speed, then V for VFR, then the aircraft category.
        Assert.Contains("? `${speed10}${pdbRules || \" \"}${pdbCat}`", src);
        // Field 1 time-shares with scratchpad 1 only; scratchpad 2 is an FDB field.
        var pdb = src[src.IndexOf("} else if (isPdb) {", StringComparison.Ordinal)..];
        pdb = pdb[..pdb.IndexOf("} else {", StringComparison.Ordinal)];
        Assert.DoesNotContain("Scratchpad2", pdb);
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
    public void NoBeaconTargetsShowByDefaultAndTheAuxToggleLivesInTheUrl()
    {
        var src = ScopeJs();
        Assert.Contains("HideNoBeaconTargets: false,", src);
        // Written to and read from the URL; not in the localStorage snapshot, which would
        // keep hiding targets on a URL that doesn't ask for it.
        Assert.Contains("setOrDel(\"nobcn\", prefSet.HideNoBeaconTargets ? 1 : null, null);", src);
        Assert.Contains("prefSet.HideNoBeaconTargets = q.get(\"nobcn\") === \"1\";", src);
        Assert.DoesNotContain("HideNoBeaconTargets: prefSet.HideNoBeaconTargets", src);
        Assert.Contains("case \"NO_BCN\":", src);
        // Hidden from both the draw pass and click picking.
        Assert.Equal(2, Regex.Matches(src, @"prefSet\.HideNoBeaconTargets && isNoBeaconTarget\(").Count);
    }

    [Fact]
    public void PrimaryReturnsAreHiddenByNoBcnAndNeverGetADataBlock()
    {
        // NO BCN hides primary-only returns too (owner's choice; DGScope always draws them).
        // When shown, one gets a data block only if FDB or Associated (RadarWindow.cs:6657).
        var src = ScopeJs();
        var start = src.IndexOf("function isNoBeaconTarget(", StringComparison.Ordinal);
        var body = src.Substring(start, src.IndexOf('}', start) - start);
        Assert.DoesNotContain("isPrimaryOnly", body);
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
        Assert.Contains("if (t.Squawk) lines.push(t.Ident ? `${t.Squawk} ID` : t.Squawk);", ScopeJs());
    }

    [Fact]
    public void PdbGroundSpeedIsAPersistedAuxToggle()
    {
        var src = ScopeJs();
        // The PDB drops the speed when the toggle is off...
        Assert.Contains(": `${pdbRules}${pdbCat}`;", src);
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

    // ── TI 6191.409 (STARS operator manual) §2.11-2.13 ────────────────────────────────────────
    // CRC is silent on each of these, so the manual decides them. Each renders as a plausible
    // block when wrong, which is why they are pinned.

    [Fact]
    public void LimitedDataBlockLine2IsAltitudeThenGroundSpeed()
    {
        // Fig. 2-20: "2234 / 120 15" — field 3 altitude, field 4 two blanks, field 5 speed.
        Assert.Contains("const ldbLine2 = `${modeCAlt}  ${speed10}`;", ScopeJs());
    }

    [Fact]
    public void Field0AlertsAreSeparatedByAVirguleAndColoredByKind()
    {
        var src = ScopeJs();
        Assert.Contains("const PRIMARY_SPC = new Set([\"HJ\", \"RF\", \"EM\", \"LL\"]);", src);
        Assert.Contains("ctx.fillText(\"/\", textX + col * cw, y);", src);
        Assert.DoesNotContain("all.join(\" \")", src);
    }

    [Fact]
    public void CoastingAndAlertTracksShowWhatTheManualSays()
    {
        var src = ScopeJs();
        Assert.Contains("> 24000;", src);                                  // coast after 24 s
        Assert.Contains("coasting ? \"CST\" : (adbShown(t) ? \"ADB\" : (pilotAlt ?? (modeCOff ? \"***\" : modeCAlt)));", src);  // field 3: CST, then ADB, then a pilot-reported altitude (409 Table 5-15), *** with Mode C turned off (5.6.14)
        Assert.Contains("const sp1 = (!altPinned && fp?.Scratchpad1)", src);  // LA/CA pin the altitude
        // field 2: "*" MSAW inhibited, "Δ" CA or MCI inhibited, "+" both
        Assert.Contains("line1 += t._msawInhibited ? (caInh ? \"+\" : \"*\") : \"Δ\";", src);
    }

    [Fact]
    public void UnassociatedPositionSymbolsFollowTable2_11()
    {
        var src = ScopeJs();
        var fn = src[src.IndexOf("function positionSymbolText(", StringComparison.Ordinal)..];
        fn = fn[..fn.IndexOf("\nfunction ", 1, StringComparison.Ordinal)];
        Assert.Contains("if (altUnknown) return selected ? \"Δ\" : \"+\";", fn);
        // 1200 supersedes a selected code.
        Assert.True(fn.IndexOf("return \"V\";", StringComparison.Ordinal)
                  < fn.IndexOf("selectedBeaconCodes", StringComparison.Ordinal));
    }

    [Fact]
    public void SystemStatusAreaListsActiveSpcCodes()
    {
        var dir = AppContext.BaseDirectory;
        while (dir is not null && !File.Exists(Path.Combine(dir, "SwimReader.sln")))
            dir = Path.GetDirectoryName(dir);
        var ssa = File.ReadAllText(Path.Combine(dir!, "tools", "SwimServer", "wwwroot", "stars", "ssa.js"));
        Assert.Contains("const spcs = activeSpcCodes();", ssa);
        Assert.Contains("if (window.starsState?.MSAWActive === false) off.push(\"MSAW\");", ssa);
        Assert.Contains("if (off.length) lines.push(off.join(\" \"));", ssa);
    }
}
