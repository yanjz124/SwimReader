using Xunit;

namespace SwimServer.Tests;

/// <summary>
/// The EDST Aircraft List and Departure List (/eram/edst). Every rule here renders as a
/// plausible list when it is wrong (a flight posted to the wrong sector, an altitude in the
/// wrong notation), so they are pinned directly.
/// </summary>
public class EdstListsTests
{
    static readonly DateTime Now = new(2026, 12, 20, 12, 0, 0, DateTimeKind.Utc);
    static readonly HashSet<string> Sec07 = new(StringComparer.OrdinalIgnoreCase) { "7" };

    [Theory]
    [InlineData("07", "7")]
    [InlineData("7", "7")]
    [InlineData("00", "0")]
    [InlineData(" 1a ", "1A")]
    [InlineData(null, "")]
    public void NormSectorDropsLeadingZeros(string? raw, string want) =>
        Assert.Equal(want, EdstLists.NormSector(raw));

    [Fact]
    public void OwnedWhenSfdpsSaysThisSectorControls()
    {
        Assert.Equal("owned", EdstLists.PostReason("ZDC", Sec07, "ZDC", "07", null, null, null, null, null, Now, 20));
        // Same number in another center is not ours.
        Assert.Null(EdstLists.PostReason("ZDC", Sec07, "ZNY", "07", null, null, null, null, null, Now, 20));
    }

    [Fact]
    public void HandoffPostsUnlessRetracted()
    {
        Assert.Equal("handoff", EdstLists.PostReason("ZDC", Sec07, "ZDC", "12", "INITIATION", "ZDC/07", null, null, null, Now, 20));
        Assert.Null(EdstLists.PostReason("ZDC", Sec07, "ZDC", "12", "RETRACTION", "ZDC/07", null, null, null, Now, 20));
    }

    [Fact]
    public void PointOutPostsAtBothEnds()
    {
        Assert.Equal("pointout", EdstLists.PostReason("ZDC", Sec07, "ZDC", "12", null, null, "ZDC/34,ZDC/07", "ZDC/12", null, Now, 20));
        Assert.Equal("pointout", EdstLists.PostReason("ZDC", Sec07, "ZDC", "12", null, null, "ZDC/34", "ZDC/07", null, Now, 20));
    }

    [Fact]
    public void PredictionPostsOnlyInsideTheHorizon()
    {
        Assert.Equal("predicted", EdstLists.PostReason("ZDC", Sec07, "ZNY", "10", null, null, null, null, Now.AddMinutes(19), Now, 20));
        Assert.Null(EdstLists.PostReason("ZDC", Sec07, "ZNY", "10", null, null, null, null, Now.AddMinutes(21), Now, 20));
    }

    [Theory]
    [InlineData(35000.0, false, null, null, null, "350")]
    [InlineData(3000.0, false, null, null, null, "030")]
    [InlineData(null, false, 18000.0, 22000.0, null, "180B220")]
    [InlineData(null, true, null, null, null, "VFR")]
    [InlineData(10500.0, true, null, null, null, "VFR/105")]
    [InlineData(24000.0, false, null, null, 11000.0, "110T240")]
    public void AltitudeFieldUsesDataBlockNotation(double? asg, bool vfr, double? lo, double? hi, double? interim, string want) =>
        Assert.Equal(want, EdstLists.AltField(asg, vfr, lo, hi, interim));

    [Fact]
    public void TypeFieldCarriesWakePrefixAndEquipment()
    {
        Assert.Equal("H/B763/L", EdstLists.TypeField("B763", "H", "L"));
        Assert.Equal("B738/L", EdstLists.TypeField("b738", "M", "L"));
        Assert.Equal("J/A388", EdstLists.TypeField("A388", "J", null));
        Assert.Equal("", EdstLists.TypeField(null, "H", "L"));
    }

    [Fact]
    public void AdsbAndRvsmAreUnknownWithoutCodes()
    {
        Assert.Null(EdstLists.HasAdsb(null));
        Assert.True(EdstLists.HasAdsb("LB1"));
        Assert.True(EdstLists.HasAdsb("U2"));
        Assert.False(EdstLists.HasAdsb("S"));
        Assert.Null(EdstLists.IsRvsm(null, ""));
        Assert.True(EdstLists.IsRvsm("SDE3FGHIJ1RWXY", null));
        Assert.False(EdstLists.IsRvsm("SDFG", "GR"));
    }

    [Fact]
    public void NonRvsmFlagOnlyInsideRvsmAirspace()
    {
        Assert.True(EdstLists.NonRvsmFlag(false, 33000, false));
        Assert.False(EdstLists.NonRvsmFlag(false, 27000, false));
        Assert.False(EdstLists.NonRvsmFlag(null, 33000, false));
        Assert.False(EdstLists.NonRvsmFlag(true, 33000, false));
        Assert.False(EdstLists.NonRvsmFlag(false, 33000, true));
    }

    [Fact]
    public void PointOutColumnShowsTheOtherEnd()
    {
        string? L(string f) => f == "ZNY" ? "N" : null;
        // We originated: list the receivers, intra-facility as the bare sector.
        Assert.Equal(new[] { "34", "N21" }, EdstLists.PoEntries("ZDC", "ZDC/34,ZNY/21", "ZDC/07", Sec07, L));
        // We received: list the originator; an unknown letter falls back to the facility.
        Assert.Equal(new[] { "ZOB05" }, EdstLists.PoEntries("ZDC", "ZDC/07", "ZOB/05", Sec07, L));
    }

    [Fact]
    public void DepartureListWindow()
    {
        Assert.True(EdstLists.OnDepList("PROPOSED", false, false, Now.AddMinutes(29), Now));
        Assert.False(EdstLists.OnDepList("PROPOSED", false, false, Now.AddMinutes(31), Now));
        Assert.True(EdstLists.OnDepList("PROPOSED", false, false, Now.AddMinutes(-60), Now));
        Assert.False(EdstLists.OnDepList("PROPOSED", false, false, Now.AddMinutes(-121), Now));
        Assert.False(EdstLists.OnDepList("PROPOSED", true, false, Now, Now));
        Assert.False(EdstLists.OnDepList("PROPOSED", false, true, Now, Now));
        Assert.False(EdstLists.OnDepList("CANCELLED", false, false, Now, Now));
        Assert.False(EdstLists.OnDepList("PROPOSED", false, false, null, Now));
    }

    [Fact]
    public void PickCopyPrefersTheControllingCenter()
    {
        var copies = new[]
        {
            (Ctl: "ZNY", Rep: "ZNY", Seen: Now),
            (Ctl: "ZDC", Rep: "ZNY", Seen: Now.AddMinutes(-1)),
            (Ctl: "ZOB", Rep: "ZDC", Seen: Now),
        };
        Assert.Equal("ZDC", EdstLists.PickCopy(copies, "ZDC", c => c.Ctl, c => c.Rep, c => c.Seen).Ctl);
        Assert.Equal("ZOB", EdstLists.PickCopy(new[] { copies[0], copies[2] }, "ZDC", c => c.Ctl, c => c.Rep, c => c.Seen).Ctl);
    }
}
