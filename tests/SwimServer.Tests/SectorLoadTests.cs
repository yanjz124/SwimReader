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
        var (n, air, ent, _, _) = SectorLoad.Bins(
            [Sp("A", 5, 15), Sp("B", 10, 40, air: false), Sp("A", 20, 25)], Etd, 4, 15);
        Assert.Equal(new[] { 2, 2, 1, 0 }, n);
        Assert.Equal(new[] { 1, 1, 0, 0 }, air);
        Assert.Equal(new[] { 2, 1, 0, 0 }, ent);
    }

    /// <summary>Peak is the most present at one minute, not the bin's total.</summary>
    [Fact]
    public void PeakIsSimultaneousNotCumulative()
    {
        var (n, _, _, peak, _) = SectorLoad.Bins(
            [Sp("A", 0, 5), Sp("B", 6, 10), Sp("C", 11, 14), Sp("D", 2, 13)], Etd, 1, 15);
        Assert.Equal(4, n[0]);
        Assert.Equal(2, peak[0]);
    }

    /// <summary>The Monitor Alert's red test uses the airborne (active) peak, its yellow test
    /// the total peak; the two peaks need not fall on the same minute.</summary>
    [Fact]
    public void PeakAirCountsOnlyAirborneFlights()
    {
        var (_, _, _, peak, peakAir) = SectorLoad.Bins(
            [Sp("A", 0, 10), Sp("B", 2, 8, air: false), Sp("C", 3, 6, air: false), Sp("D", 9, 14)], Etd, 1, 15);
        Assert.Equal(3, peak[0]);      // A, B, C at minutes 3-5
        Assert.Equal(2, peakAir[0]);   // A and D at minute 9
    }

    [Fact]
    public void SpansOutsideTheWindowAreClipped()
    {
        var (n, _, ent, _, _) = SectorLoad.Bins([Sp("A", -20, 5), Sp("B", 50, 90)], Etd, 3, 15);
        Assert.Equal(new[] { 1, 0, 0 }, n);
        Assert.Equal(new[] { 0, 0, 0 }, ent);
    }

    // ── combined sectors (AIXM) ─────────────────────────────────────────────

    static (string, IEnumerable<string>) P(string primary, params string[] volumes) => (primary, volumes);

    [Theory]
    [InlineData("ZDC07", 7)]
    [InlineData("ZNY102", 102)]
    [InlineData("ZDCMT1", null)]
    [InlineData("ZMEMEM", null)]
    [InlineData("CZYZ12", null)]
    public void SectorNumberReadsOnlyNumericErams(string name, int? want) =>
        Assert.Equal(want, SectorLoad.SectorNumber(name));

    /// <summary>Live ZDC: position 05 owned volumes 00101..02901; 07 owned 00701, 00702, 07201.
    /// Each position appears twice in the feed, which must not matter.</summary>
    [Fact]
    public void VolumesRollUpToThePositionWorkingThem()
    {
        var o = SectorLoad.SectorOwners([
            P("05", "00101", "00201", "00501", "02901", "09912"),
            P("07", "00701", "00702", "07201"),
            P("07", "00701", "00702", "07201"),
        ]);
        Assert.Equal("ZDC05", SectorLoad.GroupOf("ZDC01", o));
        Assert.Equal("ZDC05", SectorLoad.GroupOf("ZDC29", o));
        Assert.Equal("ZDC07", SectorLoad.GroupOf("ZDC72", o));
        Assert.Equal("ZDC07", SectorLoad.GroupOf("ZDC07", o));
        Assert.Equal("ZDC33", SectorLoad.GroupOf("ZDC33", o));     // not in the data: its own row
        Assert.Equal("ZDCMT1", SectorLoad.GroupOf("ZDCMT1", o));   // terminal: its own row
        Assert.Equal("ZDC07", SectorLoad.GroupOf("ZDC07", null));  // no AIXM data at all
    }

    /// <summary>A sector whose volumes are worked by two positions is not given to either.</summary>
    [Fact]
    public void ASectorSplitBetweenPositionsKeepsItsOwnRow()
    {
        var o = SectorLoad.SectorOwners([P("05", "01501"), P("12", "01502")]);
        Assert.Equal("ZDC15", SectorLoad.GroupOf("ZDC15", o));
    }

    /// <summary>07 then 72, both worked by 07: one entry and never two at once.</summary>
    [Fact]
    public void AFlightCrossingInsideACombinedSectorCountsOnce()
    {
        var a = new SectorLoad.Span("ZDC07", Etd, Etd.AddMinutes(10));
        var b = new SectorLoad.Span("ZDC72", Etd.AddMinutes(10), Etd.AddMinutes(25));
        var m = SectorLoad.Merge([b, a], "ZDC07");
        Assert.Single(m);
        Assert.Equal(Etd, m[0].In);
        Assert.Equal(Etd.AddMinutes(25), m[0].Out);
        var (_, _, ent, peak, _) = SectorLoad.Bins([(m[0], "F1", true)], Etd, 2, 15);
        Assert.Equal(new[] { 1, 0 }, ent);
        Assert.Equal(new[] { 1, 1 }, peak);
    }

    [Fact]
    public void SeparateVisitsStaySeparate()
    {
        var m = SectorLoad.Merge([
            new SectorLoad.Span("ZDC07", Etd, Etd.AddMinutes(10)),
            new SectorLoad.Span("ZDC72", Etd.AddMinutes(30), Etd.AddMinutes(40))], "ZDC07");
        Assert.Equal(2, m.Count);
    }

    // ── live TRACON load ────────────────────────────────────────────────────

    [Fact]
    public void TraconLoadCountsFreshRealTargetsAtOrBelowTheCeiling()
    {
        var now = Etd;
        var r = TraconLoad.Count([
            new(17000, "AAL1", false, true, now),              // at the ceiling: counts
            new(3000, null, false, true, now.AddSeconds(-5)),   // untagged: counts, not tagged
            new(17100, "DAL2", false, true, now),               // above
            new(null, "N1", false, true, now),                  // no Mode C: reported apart
            new(5000, "SWA3", true, true, now),                 // pseudo: not traffic
            new(5000, "UAL4", false, false, now),               // no position
            new(5000, "JBU5", false, true, now.AddSeconds(-31)),// stale
        ], 17000, now);
        Assert.Equal(new TraconLoad.Result(2, 1, 1, 1), r);
    }

    // ── hand-typed combine rules ────────────────────────────────────────────

    [Fact]
    public void ParseRulesPutsChildrenAndTheParentUnderTheParent()
    {
        var r = SectorLoad.ParseRules("ZDC:05=07,72; zdc:10 = 11 ;ZNY:42=");
        Assert.Equal(new Dictionary<int, int> { [7] = 5, [72] = 5, [5] = 5, [11] = 10, [10] = 10 }, r["ZDC"]);
        Assert.Equal(new Dictionary<int, int> { [42] = 42 }, r["ZNY"]);
        Assert.Equal("ZDC05", SectorLoad.GroupOf("ZDC72", r["ZDC"]));
        Assert.Equal("ZDCMT1", SectorLoad.GroupOf("ZDCMT1", r["ZDC"]));
    }

    [Fact]
    public void ParseRulesDropsASectorNamedUnderTwoParentsAndIgnoresJunk()
    {
        var r = SectorLoad.ParseRules("ZDC:05=07;ZDC:10=07;KDC:01=02;ZDC05=06;ZDC:x=1;;");
        Assert.False(r["ZDC"].ContainsKey(7));
        Assert.Equal(5, r["ZDC"][5]);
        Assert.Single(r);
        Assert.Empty(SectorLoad.ParseRules(null));
    }
}
