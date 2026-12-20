using SwimServer;
using Xunit;

namespace SwimServer.Tests;

/// <summary>The fly.faa.gov status colors (rules ported from vatflow's airportStatus).</summary>
public class AirportStatusTests
{
    static (string, string) C(bool closed = false, bool gs = false, int edcts = 0, double d = 0)
        => AirportStatus.Classify(new AirportStatus.Input(closed, gs, edcts, d));

    [Fact]
    public void ColorsFollowTheFlyFaaGovBands()
    {
        Assert.Equal(("green", "NORMAL"), C());
        Assert.Equal(("green", "NORMAL"), C(d: 15));
        Assert.Equal(("yellow", "DELAYS 16 MIN"), C(d: 15.6));
        Assert.Equal(("yellow", "DELAYS 45 MIN"), C(d: 45));
        Assert.Equal(("red", "DELAYS 46 MIN"), C(d: 46));
        Assert.Equal(("blue", "CLOSED"), C(closed: true, d: 90));
    }

    [Fact]
    public void DeparturePointDelaysAreOrangeButHeavyHoldingStaysRed()
    {
        Assert.Equal(("orange", "GROUND STOP"), C(gs: true, d: 20));
        Assert.Equal("orange", C(edcts: AirportStatus.EdctMin).Item1);
        Assert.Equal("green", C(edcts: AirportStatus.EdctMin - 1).Item1);
        Assert.Equal("red", C(gs: true, d: 60).Item1);
    }

    [Theory]
    [InlineData("GS", null, true)]
    [InlineData("GROUND_STOP", null, true)]
    [InlineData(null, "Ground Stop", true)]
    [InlineData("MIT", "GSO", false)]
    [InlineData("APREQ", null, false)]
    public void GroundStopIsReadLoosely(string? type, string? cat, bool want)
        => Assert.Equal(want, AirportStatus.IsGroundStop(type, cat));

    [Fact]
    public void AirportsAreLidsAndPacificCodesKeepTheirP()
    {
        Assert.Equal(["EWR", "LGA", "PHNL"], AirportStatus.RestrictionAirports("KEWR LGA", "PHNL").ToArray());
        Assert.Equal("PANC", AirportStatus.Lid("panc"));
    }
}
