using SwimServer;
using Xunit;

public class EdstTrialTests
{
    static ConflictProbe.Track T(double lat, double lon, double alt, double vx, double vy) =>
        new("AAL1", lat, lon, alt, null, vx, vy, false);

    [Fact]
    public void AltitudeChoicesStepByOneThousandBelowFl410()
    {
        Assert.Equal(new[] { 370, 360, 350, 340, 330 }, EdstTrial.AltitudeChoices(35000, 2));
    }

    [Fact]
    public void AltitudeChoicesStepByTwoThousandAboveFl410()
    {
        // FL430: up in 2,000 ft steps; down to FL410, then 1,000 ft steps.
        Assert.Equal(new[] { 470, 450, 430, 410, 400 }, EdstTrial.AltitudeChoices(43000, 2));
    }

    [Theory]
    [InlineData("450", 450)]
    [InlineData("M78", 449.6)]
    [InlineData(".78", 449.6)]
    [InlineData("78", 449.6)]
    public void ParsesKnotsAndMach(string entry, double tas)
    {
        Assert.Equal(tas, EdstTrial.ParseSpeed(entry, 35000)!.Value, 0);
    }

    [Theory]
    [InlineData("")]
    [InlineData("FAST")]
    [InlineData("1200")]
    public void RejectsWhatIsNotASpeed(string entry)
    {
        Assert.Null(EdstTrial.ParseSpeed(entry, 35000));
    }

    [Fact]
    public void SpeedTrialKeepsTheWind()
    {
        // 480 kt over the ground on a filed 450 TAS is a 30 kt tailwind; 400 TAS gives 430.
        var t = EdstTrial.WithSpeed(T(0, 0, 35000, 480, 0), 400, 450);
        Assert.Equal(430, t.Vx, 3);
        Assert.Equal(0, t.Vy, 3);
    }

    [Fact]
    public void SpeedTrialWithoutFiledSpeedTakesItAsGroundSpeed()
    {
        var t = EdstTrial.WithSpeed(T(0, 0, 35000, 0, 480), 400, null);
        Assert.Equal(400, t.Vy, 3);
    }

    [Fact]
    public void DirectToTurnsTowardTheFixAtTheSameSpeed()
    {
        var t = EdstTrial.DirectTo(T(0, 0, 35000, 480, 0), 1, 0);
        Assert.Equal(0, t.Vx, 3);
        Assert.Equal(480, t.Vy, 3);
    }

    [Fact]
    public void AheadSkipsFixesBehindTheAircraft()
    {
        var route = new List<NavPoint> { new("AAA", 0, 0), new("BBB", 0, 1), new("CCC", 0, 2) };
        var now = new DateTime(2026, 12, 20, 12, 0, 0, DateTimeKind.Utc);
        var a = EdstTrial.Ahead(route, 0, 0.5, 60, now);
        Assert.Equal(new[] { "BBB", "CCC" }, a.Select(x => x.Id));
        Assert.Equal(30, a[0].DistNm, 0);
        Assert.Equal(90, a[1].DistNm, 0);
        Assert.Equal(now.AddMinutes(30), a[0].Eta!.Value, TimeSpan.FromSeconds(30));
    }

    [Fact]
    public void AheadWithoutAPositionListsTheWholeRoute()
    {
        var route = new List<NavPoint> { new("KDCA", 0, 0), new("BBB", 0, 1) };
        var a = EdstTrial.Ahead(route, null, null, null, DateTime.UtcNow, origin: "KDCA");
        Assert.Equal(new[] { "BBB" }, a.Select(x => x.Id));
        Assert.Null(a[0].Eta);
    }

    [Fact]
    public void IndicatedKnotsBecomeTrueAirspeedAtAltitude()
    {
        // 280 KIAS at FL350 is about 476 KTAS by the 2% per 1,000 ft rule.
        Assert.Equal(476, EdstTrial.ParseSpeed("280", 35000, ias: true)!.Value, 0);
        Assert.Equal(280, EdstTrial.ParseSpeed("280", 35000)!.Value, 0);
    }

    [Fact]
    public void RouteTrialFliesThePathAndOnAlongTheLastLeg()
    {
        // At (0,0) heading east at 480 kt; the route turns north at (0,1) after joining it.
        var route = new List<(double Lat, double Lon)> { (0, -1), (0, 1), (2, 1) };
        var t = EdstTrial.ViaPath(T(0, 0, 35000, 480, 0), route)!;
        Assert.Equal(new[] { (0.0, 1.0), (2.0, 1.0) }, t.Path);
        // 60 NM in 7.5 min reaches (0,1); 15 min later it is 120 NM north of it at (2,1).
        var a = ConflictProbe.At(t, 450);
        Assert.Equal(0, a.Lat, 3); Assert.Equal(1, a.Lon, 3);
        var b = ConflictProbe.At(t, 1350);
        Assert.Equal(2, b.Lat, 3); Assert.Equal(1, b.Lon, 3);
        // Past the end it keeps flying north.
        var c = ConflictProbe.At(t, 1500);
        Assert.True(c.Lat > 2.3); Assert.Equal(1, c.Lon, 3);
    }

    [Fact]
    public void RouteTrialBehindTheAircraftIsNull()
    {
        var route = new List<(double Lat, double Lon)> { (0, 0.001) };
        Assert.Null(EdstTrial.ViaPath(T(0, 0, 35000, 480, 0), route));
    }

    [Fact]
    public void PathParameterParses()
    {
        Assert.Equal(new[] { (38.5, -77.25), (39.0, -76.0) }, EdstTrial.ParsePath("38.5,-77.25; 39,-76"));
        Assert.Null(EdstTrial.ParsePath("38.5"));
        Assert.Null(EdstTrial.ParsePath("95,0"));
        Assert.Null(EdstTrial.ParsePath(""));
    }
}
