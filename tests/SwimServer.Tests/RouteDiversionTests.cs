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

public class DestinationFollowsRouteTests
{
    const string Filed = "KDFW.AKUNA9.MLC..SGF..SSM..TUTOV.TUTOV1B.EDDF/0856";

    static FlightState Airborne()
    {
        var f = new FlightState { Route = Filed, OriginalRoute = Filed, ActualDepartureTime = "2026-12-25T21:07:00Z" };
        f.UpdateDestination("EDDF");
        return f;
    }

    [Fact]   // AAL70, 2026-12-25 (issue #351), both steps
    public void The_route_moves_the_destination_and_the_feed_catching_up_keeps_the_mark()
    {
        var f = Airborne();
        Assert.Equal("EDDF", f.Destination);
        Assert.Null(f.DivertedFrom);

        f.Route = "KDFW./.PMM087023..WYNDE.WYNDE3.KORD.EDDF";
        f.UpdateDestination();
        Assert.Equal("KORD", f.Destination);
        Assert.Equal("EDDF", f.SfdpsDestination);
        Assert.Equal("EDDF", f.DivertedFrom);

        f.Route = "KDFW./.PMM087023..BLUTO..KORD";
        f.UpdateDestination("KORD");
        Assert.Equal("KORD", f.Destination);
        Assert.Equal("KORD", f.SfdpsDestination);
        Assert.Equal("EDDF", f.DivertedFrom);
    }

    [Fact]
    public void Going_back_to_the_first_destination_clears_the_mark()
    {
        var f = Airborne();
        f.UpdateDestination("KORD");
        Assert.Equal("EDDF", f.DivertedFrom);
        f.UpdateDestination("KJFK");
        Assert.Equal("EDDF", f.DivertedFrom);
        f.UpdateDestination("EDDF");
        Assert.Equal("EDDF", f.Destination);
        Assert.Null(f.DivertedFrom);
    }

    [Fact]
    public void A_change_before_departure_is_a_refile()
    {
        var f = new FlightState { Route = Filed, OriginalRoute = Filed };
        f.UpdateDestination("EDDF");
        f.UpdateDestination("EDDM");
        Assert.Equal("EDDM", f.Destination);
        Assert.Null(f.DivertedFrom);
    }

    [Fact]
    public void A_record_saved_before_the_feed_value_was_kept_still_works()
    {
        var f = new FlightState { Destination = "EDDF", Route = Filed, OriginalRoute = Filed, Latitude = 41.0 };
        f.Route = "KDFW./.PMM087023..WYNDE.WYNDE3.KORD.EDDF";
        f.UpdateDestination();
        Assert.Equal("KORD", f.Destination);
        Assert.Equal("EDDF", f.DivertedFrom);
    }
}
