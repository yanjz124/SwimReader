namespace SwimServer.Tests;

public class EtdPrefixTests
{
    static readonly DateTime T = new(2026, 12, 20, 15, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void DerivedEtdPrefixFollowsTheAdlOrder()
    {
        Assert.Equal(("A", false), DemandChart.EtdPrefix(null, T, true, true));
        Assert.Equal(("E", false), DemandChart.EtdPrefix(null, null, true, true));
        Assert.Equal(("P", false), DemandChart.EtdPrefix(null, null, false, true));
        Assert.Equal(("S", false), DemandChart.EtdPrefix(null, null, false, false));
    }

    [Fact]
    public void OnlyKnownFeedValuesAreMapped()
    {
        Assert.Equal(("A", true), DemandChart.EtdPrefix("actual", null, false, false));
        Assert.Equal(("M", true), DemandChart.EtdPrefix("METERED", null, false, true));
        Assert.Equal(("E", true), DemandChart.EtdPrefix("ESTIMATED", null, true, true));
        Assert.Equal(("P", false), DemandChart.EtdPrefix("ESTIMATED", null, false, true));   // E is airborne only
        Assert.Equal(("P", false), DemandChart.EtdPrefix("SOMETHING", null, false, true));
    }

    [Fact]
    public void EtaPrefix()
    {
        Assert.Equal(("A", false), DemandChart.EtaPrefix(null, "COMPLETED", null, true, false));
        Assert.Equal(("E", false), DemandChart.EtaPrefix(null, "ACTIVE", null, true, true));
        Assert.Equal(("C", false), DemandChart.EtaPrefix(null, "PLANNED", null, false, true));
        Assert.Equal(("E", false), DemandChart.EtaPrefix(null, "PLANNED", null, false, false));
        Assert.Equal(("A", true), DemandChart.EtaPrefix("ACTUAL", null, null, false, false));
    }

    [Fact]
    public void TheTypeAttributeIsRecordedRaw()
    {
        var f = new TfmsFlight();
        var el = System.Xml.Linq.XElement.Parse("<etd etdType=\"PROPOSED\" timeValue=\"2026-12-20T15:00:00Z\"/>");
        TfmsBridge.NoteTimeType(f, el, true);
        Assert.Equal("PROPOSED", f.EtdType);
        Assert.True(TfmsBridge.TimeTypeValues.ContainsKey("etd:etdType=PROPOSED"));
    }
}
