using System.Text.Json;

namespace SwimServer.Tests;

/// <summary>TFDM publishes KATL; the airport tab strip links to /tfdm/atl. Both must find the field.</summary>
public class TfdmAirportKeyTests
{
    static JsonElement Snapshot(TfdmBridge b, string apt) =>
        JsonSerializer.SerializeToElement(b.GetSnapshot(apt));

    static TfdmBridge With(string icao)
    {
        var b = new TfdmBridge("", "", "", "", "", new JsonSerializerOptions());
        b.Process($"""
            <NasMessage><flight><flightIdentification aircraftIdentification="TST123">
              <tfdmId>1</tfdmId><tfdmIdCreatorAirport locationIndicator="{icao}"/>
            </flightIdentification></flight></NasMessage>
            """);
        return b;
    }

    [Theory]
    [InlineData("KATL", "KATL")]
    [InlineData("KATL", "ATL")]
    [InlineData("PANC", "PANC")]
    public void Board_is_found_by_either_id(string published, string asked)
    {
        var s = Snapshot(With(published), asked);
        Assert.Equal(published, s.GetProperty("airport").GetString());
        Assert.Equal(1, s.GetProperty("flights").GetArrayLength());
    }

    [Fact]
    public void An_airport_TFDM_does_not_have_stays_empty()
    {
        var s = Snapshot(With("PANC"), "ANC");
        Assert.Equal("ANC", s.GetProperty("airport").GetString());
        Assert.Equal(0, s.GetProperty("flights").GetArrayLength());
    }
}
