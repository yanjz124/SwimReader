using Xunit;

namespace SwimServer.Tests;

public class RouteDiversionTests
{
    const string Filed = "KDFW.AKUNA9.MLC..SGF..BDF..SSM..JOVIE..CUDDY..5730N/05000W..TUTOV.TUTOV1B.EDDF/0856";

    [Fact]   // issue #351: emergency diversion, route amended to KORD, destination left as EDDF
    public void An_arrival_into_another_airport_ahead_of_the_destination_is_flagged()
    {
        Assert.Equal("KORD", RouteDiversion.DivertTo("KDFW./.BAE180020..WYNDE.WYNDE3.KORD.EDDF", Filed, "EDDF"));
        // The arrival procedure is evidence enough for a center that never saw the filed route.
        Assert.Equal("KORD", RouteDiversion.DivertTo("KDFW./.BAE180020..WYNDE.WYNDE3.KORD.EDDF/0120", null, "EDDF"));
    }

    [Fact]
    public void A_direct_diversion_needs_the_earlier_route()
    {
        const string now = "KDFW./.BAE180020..KORD..EDDF";
        Assert.Equal("KORD", RouteDiversion.DivertTo(now, Filed, "EDDF"));
        Assert.Null(RouteDiversion.DivertTo(now, null, "EDDF"));
        Assert.Null(RouteDiversion.DivertTo(now, now, "EDDF"));
    }

    [Fact]
    public void An_air_return_names_the_origin()
        => Assert.Equal("KDFW", RouteDiversion.DivertTo("KDFW./.MLC..KDFW..EDDF", Filed, "EDDF"));

    [Fact]
    public void An_airport_filed_as_a_waypoint_is_not_a_diversion()
    {
        Assert.Null(RouteDiversion.DivertTo("KSQL./.OSI..KHAF..KMRY", "KSQL..OSI..KHAF..KMRY", "KMRY"));
        Assert.Null(RouteDiversion.DivertTo("KSQL..KHAF..KMRY", "KSQL..KHAF..KMRY", "KMRY"));
    }

    [Theory]
    [InlineData("KDFW.AKUNA9.MLC..SGF.TUTOV1B.EDDF/0856")]        // normal route
    [InlineData("KDFW./.JNC..BKE..PDT.CHINS5.KSEA/0833")]         // destination is not the one asked about
    [InlineData("KDFW.EDDF")]                                      // origin and destination only
    [InlineData("KDFW./.WYNDE.WYNDE3.EDDF.EDDF")]                  // the same airport twice
    [InlineData("KDFW./.MLC..DOOMS..EDDF")]                        // five-letter fix, not an airport
    [InlineData("")]
    public void Ordinary_routes_are_not_flagged(string route)
        => Assert.Null(RouteDiversion.DivertTo(route, Filed, "EDDF"));

    [Fact]
    public void The_destination_must_be_the_last_element()
        => Assert.Null(RouteDiversion.DivertTo("KDFW./.WYNDE.WYNDE3.KORD.EDDF", Filed, "KORD"));
}
