using Xunit;

namespace SwimServer.Tests;

/// <summary>
/// Predicted sector load (/tfm/sectors). Every rule here renders as a plausible count when it is
/// wrong, so the spans and the bin arithmetic are pinned directly.
/// </summary>
public class SectorLoadTests
{
    static readonly DateTime Etd = new(2026, 12, 15, 1, 0, 0, DateTimeKind.Utc);

    static TfmsSectorEntry E(string name, int? sec)
    {
        return new TfmsSectorEntry { Name = name, ElapsedEntryTime = sec };
    }

    /// <summary>Live: the departure terminal sector comes first with no time; it is entered at ETD.</summary>
    [Fact]
    public void FirstSectorWithNoTimeIsEnteredAtEtd()
    {
        var s = SectorLoad.Spans([E("ZMEMEM", null), E("ZME14", 900)], Etd, Etd.AddHours(2));
        Assert.Equal(2, s.Count);
        Assert.Equal(Etd, s[0].In);
        Assert.Equal(Etd.AddMinutes(15), s[0].Out);
    }

    [Fact]
    public void ExitIsTheNextEntryAndTheLastSectorRunsToEta()
    {
        var eta = Etd.AddMinutes(90);
        var s = SectorLoad.Spans([E("ZDC05", 600), E("ZDC03", 1200), E("ZDCMT1", 4800)], Etd, eta);
        Assert.Equal(Etd.AddMinutes(20), s[0].Out);
        Assert.Equal(Etd.AddMinutes(80), s[1].Out);
        Assert.Equal(eta, s[2].Out);
    }

    /// <summary>No ETA, or one before the last entry, must not make an open-ended or negative span.</summary>
    [Fact]
    public void LastSectorWithoutAUsableEtaGetsAFixedDwell()
    {
        var s = SectorLoad.Spans([E("ZDC05", 600)], Etd, null);
        Assert.Equal(Etd.AddMinutes(10 + SectorLoad.LastDwellMin), s[0].Out);
        s = SectorLoad.Spans([E("ZDC05", 600)], Etd, Etd.AddMinutes(5));
        Assert.Equal(Etd.AddMinutes(10 + SectorLoad.LastDwellMin), s[0].Out);
    }

    [Fact]
    public void RepeatsCollapseButALaterReentryIsItsOwnSpan()
    {
        var s = SectorLoad.Spans([E("ZDC05", 0), E("ZDC05", 60), E("ZDC03", 600), E("ZDC05", 1200)], Etd, Etd.AddHours(1));
        Assert.Equal(new[] { "ZDC05", "ZDC03", "ZDC05" }, s.Select(x => x.Name));
        Assert.Equal(Etd.AddMinutes(10), s[0].Out);
    }

    /// <summary>An untimed crossing past the first cannot be placed; the span before it runs on.</summary>
    [Fact]
    public void UntimedMiddleCrossingIsSkipped()
    {
        var s = SectorLoad.Spans([E("A", 0), E("B", null), E("C", 1200)], Etd, Etd.AddHours(1));
        Assert.Equal(new[] { "A", "C" }, s.Select(x => x.Name));
        Assert.Equal(Etd.AddMinutes(20), s[0].Out);
    }

    [Fact]
    public void CompletedCancelledAndLandedAreNotDemand()
    {
        Assert.False(SectorLoad.IsDemand("COMPLETED", null));
        Assert.False(SectorLoad.IsDemand("CANCELED", null));
        Assert.False(SectorLoad.IsDemand("ACTIVE", Etd));
        Assert.True(SectorLoad.IsDemand("ACTIVE", null));
        Assert.True(SectorLoad.IsDemand("PLANNED", null));
        Assert.True(SectorLoad.IsDemand(null, null));
    }

    [Fact]
    public void ArtccIsTheZPrefix()
    {
        Assert.Equal("ZDC", SectorLoad.Artcc("ZDCMT1"));
        Assert.Equal("ZDC", SectorLoad.Artcc("zdc29"));
        Assert.Equal("ZAK", SectorLoad.Artcc("ZAK00"));
        Assert.Equal("ZDC", SectorLoad.Artcc("ZDC"));
        Assert.Equal("OTHER", SectorLoad.Artcc("CYYZT"));
        Assert.Equal("OTHER", SectorLoad.Artcc("RF12"));
    }

    static (SectorLoad.Span, string, bool) Sp(string f, int inMin, int outMin, bool air = true)
    {
        return (new SectorLoad.Span("S", Etd.AddMinutes(inMin), Etd.AddMinutes(outMin)), f, air);
    }

    /// <summary>
    /// A flight counts in every bin it touches, once per bin even if it re-enters, but an exit
    /// exactly on a bin edge does not count toward the bin starting there.
    /// </summary>
    [Fact]
    public void BinsCountPresenceOncePerFlight()
    {
        var (n, air, ent, _) = SectorLoad.Bins(
            [Sp("A", 5, 15), Sp("B", 10, 40, air: false), Sp("A", 20, 25)], Etd, 4, 15);
        Assert.Equal(new[] { 2, 2, 1, 0 }, n);
        Assert.Equal(new[] { 1, 1, 0, 0 }, air);
        Assert.Equal(new[] { 2, 1, 0, 0 }, ent);
    }

    /// <summary>Peak is the most present at one minute, not the bin's total.</summary>
    [Fact]
    public void PeakIsSimultaneousNotCumulative()
    {
        var (n, _, _, peak) = SectorLoad.Bins(
            [Sp("A", 0, 5), Sp("B", 6, 10), Sp("C", 11, 14), Sp("D", 2, 13)], Etd, 1, 15);
        Assert.Equal(4, n[0]);
        Assert.Equal(2, peak[0]);
    }

    [Fact]
    public void SpansOutsideTheWindowAreClipped()
    {
        var (n, _, ent, _) = SectorLoad.Bins([Sp("A", -20, 5), Sp("B", 50, 90)], Etd, 3, 15);
        Assert.Equal(new[] { 1, 0, 0 }, n);
        Assert.Equal(new[] { 0, 0, 0 }, ent);
    }
}
