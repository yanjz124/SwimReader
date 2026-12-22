using System.Text.Json;
using System.Xml.Linq;

namespace SwimServer.Tests;

/// <summary>
/// Planned flights TFMS has gone quiet about still count as demand (TfmsParked.cs), and stop
/// counting the moment they depart, are cancelled, come back under a new reference or run out.
/// </summary>
public class TfmsParkedTests
{
    private static readonly DateTime Now = DateTime.UtcNow;

    private static TfmsBridge New() => new("", "", "", "", "", new JsonSerializerOptions());

    private static string Z(DateTime t) => t.ToString("yyyy-MM-ddTHH:mm:ssZ");

    static void Send(TfmsBridge b, string flightRef, string status, double etdH, double etaH, string extra = "", string cs = "DAL1") =>
        b.ProcessFltdMessage(XElement.Parse($"<fltdMessage acid=\"{cs}\" airline=\"DAL\" depArpt=\"KATL\" arrArpt=\"KLGA\" flightRef=\"{flightRef}\">"
            + "<ncsmFlightModify><qualifiedAircraftId/><airlineData>"
            + $"<flightStatusAndSpec><flightStatus>{status}</flightStatus></flightStatusAndSpec>"
            + $"<etd timeValue=\"{Z(Now.AddHours(etdH))}\"/><eta timeValue=\"{Z(Now.AddHours(etaH))}\"/>{extra}"
            + "</airlineData></ncsmFlightModify></fltdMessage>"));

    static List<TfmsBridge.DemandFlight> Demand(TfmsBridge b, string apt) => b.DemandFlights(apt, Now.AddHours(-1), Now.AddHours(20), true);
    static int Items(TfmsBridge b) => b.AirportLoadItems(Now.AddHours(-1), Now.AddHours(20), null).Count;

    [Fact]
    public void A_quiet_planned_flight_still_counts_at_both_ends()
    {
        var b = New();
        Send(b, "1", "PLANNED", 5, 7);
        b.PurgeStale(Now.AddMinutes(45));
        Assert.Empty(b.AllFlightRecords());
        Assert.Equal(1, b.ParkedCount);
        Assert.Equal(DemandChart.Scheduled, Assert.Single(Demand(b, "ATL")).Cat);
        Assert.Equal("KATL", Assert.Single(Demand(b, "LGA")).Other);
        Assert.Equal(2, Items(b));
    }

    [Theory]
    [InlineData("CANCELED")]
    [InlineData("ACTIVE")]
    [InlineData("COMPLETED")]
    public void One_that_is_heard_from_again_leaves_the_parked_list(string status)
    {
        var b = New();
        Send(b, "1", "PLANNED", 5, 7);
        b.PurgeStale(Now.AddMinutes(45));
        Send(b, "1", status, 5, 7);
        Assert.Equal(0, b.ParkedCount);
        Assert.Equal(status == "CANCELED" ? 0 : 1, Demand(b, "ATL").Count);
        b.PurgeStale(Now.AddMinutes(90));
        Assert.Equal(0, b.ParkedCount);
    }

    [Fact]
    public void Its_first_radar_track_makes_it_airborne_with_its_times_kept()
    {
        var b = New();
        Send(b, "1", "PLANNED", 0.6, 3);
        b.PurgeStale(Now.AddMinutes(35));
        b.ProcessFltdMessage(XElement.Parse("<fltdMessage acid=\"DAL1\" flightRef=\"1\"><trackInformation><qualifiedAircraftId/></trackInformation></fltdMessage>"));
        var f = Assert.Single(b.AllFlightRecords());
        Assert.Null(f.FlightStatus);
        Assert.NotNull(f.Eta);
        f.Latitude = 34; f.Longitude = -84;
        Assert.Equal(DemandChart.Active, Assert.Single(Demand(b, "LGA")).Cat);
    }

    [Fact]
    public void A_reissue_replaces_it_but_tomorrows_flight_does_not()
    {
        var b = New();
        Send(b, "1", "PLANNED", 5, 7);
        b.PurgeStale(Now.AddMinutes(45));
        Send(b, "2", "PLANNED", 18, 20);
        b.SweepParked(Now);
        Assert.Equal(1, b.ParkedCount);
        Send(b, "3", "PLANNED", 5.5, 7.5);
        b.SweepParked(Now);
        Assert.Equal(0, b.ParkedCount);
    }

    [Fact]
    public void One_past_its_departure_time_expires()
    {
        var b = New();
        Send(b, "1", "PLANNED", 1, 3);
        b.PurgeStale(Now.AddMinutes(45));
        Assert.Equal(1, b.ParkedCount);
        b.PurgeStale(Now.AddMinutes(95));
        Assert.Equal(0, b.ParkedCount);
    }

    [Fact]
    public void A_restart_brings_back_parked_and_live_planned_flights()
    {
        var dir = Directory.CreateTempSubdirectory("parked").FullName;
        try
        {
            var b = New();
            Send(b, "1", "PLANNED", 5, 7);
            b.PurgeStale(Now.AddMinutes(45));
            Send(b, "2", "PLANNED", 6, 8, cs: "DAL2");
            b.SaveParked(dir);
            var c = New();
            c.LoadParked(dir);
            Assert.Equal(2, c.ParkedCount);
            Assert.Equal(2, Demand(c, "ATL").Count);
        }
        finally { Directory.Delete(dir, true); }
    }
}
