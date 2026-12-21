using SwimServer;
using Xunit;

namespace SwimServer.Tests;

public class IdsSatellitesTests
{
    static AirportInfo A(string lid, double lat, double lon, string twr = "ATCT", string use = "PU", string status = "O") =>
        new(lid, "K" + lid, lid, "", "", lat, lon, null, null, "ZLA", twr, "A", use, status);

    [Fact]
    public void PicksNearestToweredPublicFieldsWithinRange()
    {
        var bur = A("BUR", 34.20, -118.36);
        var all = new[]
        {
            bur,
            A("VNY", 34.21, -118.49),                    // ~6 nm, towered
            A("WHP", 34.26, -118.41),                    // ~4 nm, towered
            A("SMO", 34.02, -118.45),                    // ~12 nm, towered
            A("L12", 34.10, -118.30, twr: "NON-ATCT"),   // untowered
            A("MIL", 34.15, -118.35, use: "PR"),         // private
            A("OLD", 34.18, -118.37, status: "CI"),      // closed
            A("SAN", 32.73, -117.19),                    // too far
        };
        var s = IdsRoutes.Satellites(bur, all, 3);
        Assert.Equal(new[] { "WHP", "VNY", "SMO" }, s.Select(x => x.A.Lid).ToArray());
    }

    [Fact]
    public void HonorsTheLimit()
    {
        var bur = A("BUR", 34.20, -118.36);
        var s = IdsRoutes.Satellites(bur, new[] { bur, A("VNY", 34.21, -118.49), A("WHP", 34.26, -118.41) }, 1);
        Assert.Single(s);
    }

    /// <summary>While the IDS is shelved, its page, static files and API are all off, and nothing
    /// that merely starts with the letters (an /idsX route) is caught.</summary>
    [Theory]
    [InlineData("/ids", true)]
    [InlineData("/ids/", true)]
    [InlineData("/IDS/bur", true)]
    [InlineData("/ids/ids.js", true)]
    [InlineData("/api/ids/BUR", true)]
    [InlineData("/idsx", false)]
    [InlineData("/api/idsx", false)]
    [InlineData("/tdls/bur", false)]
    public void ShelvedPathsAreOff(string path, bool off) => Assert.Equal(off, IdsRoutes.IsIdsPath(path));
}
