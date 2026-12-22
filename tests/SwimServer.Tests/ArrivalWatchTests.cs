using System.Text.Json;

namespace SwimServer.Tests;

/// <summary>
/// Holding and landing detection (ArrivalWatch, rules ported from vatflow). A wrong rule here
/// renders as a plausible list (an aircraft on a downwind shown holding, or a landing that never
/// happened), so these are the check.
/// </summary>
public class ArrivalWatchTests
{
    static readonly DateTime T0 = new(2026, 12, 20, 18, 0, 0, DateTimeKind.Utc);
    static readonly ArrivalWatch.Field Phl = new(40.0, -75.0, 36);
    static ArrivalWatch.Field? Fields(string id) => id == "PHL" ? Phl : null;

    /// <summary>Flies a track: each step is 12 s at gs knots, turning turnPerStep degrees.</summary>
    sealed class Pilot
    {
        public double Lat, Lon, Hdg, Alt = 9000, Gs = 210;
        public DateTime T = T0;
        public ArrivalWatch.Sample Step(double turnPerStep = 0, double dt = 12)
        {
            Hdg = (Hdg + turnPerStep + 360) % 360;
            var nm = Gs * dt / 3600;
            Lat += nm / 60 * Math.Cos(Hdg * Math.PI / 180);
            Lon += nm / 60 * Math.Sin(Hdg * Math.PI / 180) / Math.Cos(Lat * Math.PI / 180);
            T = T.AddSeconds(dt);
            return Sample();
        }
        public ArrivalWatch.Sample Sample(bool completed = false) => new("AAL1", "KPHL", Lat, Lon, Alt, Gs,
            Gs * Math.Sin(Hdg * Math.PI / 180), Gs * Math.Cos(Hdg * Math.PI / 180), T, completed, "KORD", "A321", "BOJID4");
    }

    static JsonElement Snap(ArrivalWatch w, DateTime now) =>
        JsonDocument.Parse(JsonSerializer.Serialize(w.Snapshot("PHL", now))).RootElement;

    [Fact]
    public void ARacetrackFiftyMilesOutIsAHold()
    {
        var w = new ArrivalWatch();
        var p = new Pilot { Lat = 40.9, Lon = -75.0, Hdg = 180 };
        // Two standard-rate-ish orbits: 18 degrees per 12 s is a full turn every 4 minutes.
        for (int i = 0; i < 45; i++) w.Update(new[] { p.Step(18) }, Fields, p.T);
        var s = Snap(w, p.T);
        Assert.Equal(1, s.GetProperty("holding").GetArrayLength());
        var h = s.GetProperty("holding")[0];
        Assert.Equal("AAL1", h.GetProperty("cs").GetString());
        Assert.Equal("N", h.GetProperty("dir").GetString());
        Assert.InRange(h.GetProperty("nm").GetDouble(), 45, 60);
        Assert.Equal("ORD", h.GetProperty("dep").GetString());
    }

    [Fact]
    public void LandingsFromBeforeTheWatchBeganAreNotCountedAgainstItsMinutes()
    {
        // Restored from the flight cache: last fix low over the field, ten minutes before the first pass.
        var w = new ArrivalWatch();
        var p = new Pilot { Lat = 40.02, Lon = -75.0, Alt = 800 };
        var old = p.Sample();
        w.Update(new[] { old }, Fields, T0.AddMinutes(10));
        var l = Snap(w, T0.AddMinutes(11)).GetProperty("landings");
        Assert.Equal(1, l.GetProperty("recent").GetArrayLength());
        Assert.Equal(0, l.GetProperty("last60").GetInt32());
    }

    [Fact]
    public void HoldingNowListsEveryFieldsHoldsAndHonorsTheHidePredicate()
    {
        var w = new ArrivalWatch();
        var p = new Pilot { Lat = 40.9, Lon = -75.0, Hdg = 180 };
        for (int i = 0; i < 45; i++) w.Update(new[] { p.Step(18) }, Fields, p.T);
        var all = JsonDocument.Parse(JsonSerializer.Serialize(w.HoldingNow(p.T))).RootElement;
        Assert.Equal(1, all.GetArrayLength());
        Assert.Equal("AAL1", all[0].GetProperty("cs").GetString());
        Assert.Equal("PHL", all[0].GetProperty("apt").GetString());
        Assert.Empty(w.HoldingNow(p.T, cs => cs == "AAL1"));
    }

    [Fact]
    public void AHoldEndsAfterFourMinutesStraightAndIsKept()
    {
        var w = new ArrivalWatch();
        var p = new Pilot { Lat = 40.9, Lon = -75.0, Hdg = 180 };
        for (int i = 0; i < 45; i++) w.Update(new[] { p.Step(18) }, Fields, p.T);
        for (int i = 0; i < 25; i++) w.Update(new[] { p.Step(0) }, Fields, p.T);
        var s = Snap(w, p.T);
        Assert.Equal(0, s.GetProperty("holding").GetArrayLength());
        Assert.Equal(1, s.GetProperty("holds").GetArrayLength());
        Assert.InRange(s.GetProperty("holds")[0].GetProperty("min").GetDouble(), 4, 10);
    }

    [Fact]
    public void ATrafficPatternInsideTwentyFiveMilesIsNotAHold()
    {
        var w = new ArrivalWatch();
        // Downwind, base and final close in: 270 degrees of turning, then more circling at 15 nm.
        var p = new Pilot { Lat = 40.2, Lon = -75.0, Hdg = 90, Gs = 180, Alt = 3000 };
        for (int i = 0; i < 60; i++) w.Update(new[] { p.Step(18) }, Fields, p.T);
        Assert.Equal(0, Snap(w, p.T).GetProperty("holding").GetArrayLength());
    }

    [Fact]
    public void LessThan330DegreesIsNotAHold()
    {
        var w = new ArrivalWatch();
        var p = new Pilot { Lat = 40.9, Lon = -75.0, Hdg = 180 };
        // A 270-degree heading change (a long vector), then straight.
        for (int i = 0; i < 10; i++) w.Update(new[] { p.Step(30) }, Fields, p.T);
        for (int i = 0; i < 40; i++) w.Update(new[] { p.Step(0) }, Fields, p.T);
        Assert.Equal(0, Snap(w, p.T).GetProperty("holding").GetArrayLength());
        Assert.Equal(0, Snap(w, p.T).GetProperty("holds").GetArrayLength());
    }

    [Fact]
    public void RadarStoppingLowAndCloseIsALanding()
    {
        var w = new ArrivalWatch();
        var p = new Pilot { Lat = 40.1, Lon = -75.0, Hdg = 180, Alt = 1500, Gs = 140 };
        for (int i = 0; i < 5; i++) w.Update(new[] { p.Step() }, Fields, p.T);
        var last = p.T;
        // No more positions; three minutes later the track has stopped.
        w.Update(Array.Empty<ArrivalWatch.Sample>(), Fields, last.AddMinutes(3));
        var l = Snap(w, last.AddMinutes(3)).GetProperty("landings");
        Assert.Equal(1, l.GetProperty("last60").GetInt32());
        Assert.Equal("RADAR", l.GetProperty("recent")[0].GetProperty("how").GetString());
    }

    [Fact]
    public void RadarStoppingHighOrFarIsNotALanding()
    {
        var w = new ArrivalWatch();
        var p = new Pilot { Lat = 40.1, Lon = -75.0, Hdg = 180, Alt = 9000 };
        for (int i = 0; i < 5; i++) w.Update(new[] { p.Step() }, Fields, p.T);
        w.Update(Array.Empty<ArrivalWatch.Sample>(), Fields, p.T.AddMinutes(3));
        Assert.Equal(0, Snap(w, p.T.AddMinutes(3)).GetProperty("landings").GetProperty("last60").GetInt32());
    }

    [Fact]
    public void CompletedCountsOnceEvenWhenRepeated()
    {
        var w = new ArrivalWatch();
        var p = new Pilot { Lat = 40.15, Lon = -75.0, Hdg = 180, Alt = 2000, Gs = 150 };
        w.Update(new[] { p.Step() }, Fields, p.T);
        for (int i = 0; i < 4; i++) w.Update(new[] { p.Sample(completed: true) }, Fields, p.T.AddSeconds(10 * i));
        w.Update(Array.Empty<ArrivalWatch.Sample>(), Fields, p.T.AddMinutes(5));
        var l = Snap(w, p.T.AddMinutes(5)).GetProperty("landings");
        Assert.Equal(1, l.GetProperty("last60").GetInt32());
        Assert.Equal("COMPLETED", l.GetProperty("recent")[0].GetProperty("how").GetString());
    }

    [Fact]
    public void FinalsLoadCountsByTenMileBand()
    {
        var w = new ArrivalWatch();
        var near = new Pilot { Lat = 40.08, Lon = -75.0, Hdg = 180 };    // ~5 nm
        var mid = new Pilot { Lat = 40.4, Lon = -75.0, Hdg = 180 };      // ~24 nm
        var s = new[] { near.Step(), mid.Step() with { Callsign = "UAL2" } };
        w.Update(s, Fields, near.T);
        var f = Snap(w, near.T).GetProperty("finals");
        Assert.Equal(2, f.GetProperty("total").GetInt32());
        Assert.Equal(1, f.GetProperty("bands")[0].GetProperty("n").GetInt32());
        Assert.Equal(1, f.GetProperty("bands")[2].GetProperty("n").GetInt32());
    }

    [Fact]
    public void TurnIsSignedShortestWay()
    {
        Assert.Equal(20.0, ArrivalWatch.Turn(350, 10), 6);
        Assert.Equal(-20.0, ArrivalWatch.Turn(10, 350), 6);
        Assert.Equal("SW", ArrivalWatch.Dir(225));
    }
}
