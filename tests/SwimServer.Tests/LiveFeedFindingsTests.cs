using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace SwimServer.Tests;

/// <summary>What the first check against the live feed (2026-12-22) found broken, pinned.</summary>
public class LiveFeedFindingsTests
{
    static readonly DateTime T = new(2026, 12, 22, 1, 0, 0, DateTimeKind.Utc);

    static string ProgramCs()
    {
        var d = new DirectoryInfo(AppContext.BaseDirectory);
        while (d != null && !File.Exists(Path.Combine(d.FullName, "SwimReader.sln"))) d = d.Parent;
        return File.ReadAllText(Path.Combine(d!.FullName, "tools", "SwimServer", "Program.cs"));
    }

    // A timer nothing refers to after it is made is collected in Release and stops, silently.
    [Fact]
    public void EveryTimerIsKeptReachable()
    {
        var src = ProgramCs();
        var made = Regex.Matches(src, @"^var (\w+) = [^;{]*?new Timer\(", RegexOptions.Multiline).Select(m => m.Groups[1].Value).ToList();
        Assert.True(made.Count > 30, "found only " + made.Count);
        var kept = Regex.Match(src, @"var allTimers = new\[\] \{(.*?)\};", RegexOptions.Singleline).Groups[1].Value;
        kept = Regex.Replace(kept, @"/\*.*?\*/", "");
        var names = kept.Split(',').Select(s => s.Trim()).ToHashSet();
        names.Add("nasFusionTimer");   // nullable, disposed by name in the shutdown step
        Assert.Contains("nasFusionTimer?.Dispose()", src);
        Assert.Empty(made.Where(m => !names.Contains(m)));
    }

    [Fact]
    public void ArrivalWatchSaysNothingIsCoveredBeforeItsFirstPass()
    {
        var w = new ArrivalWatch();
        Assert.Null(w.WatchingSince);
        var j = System.Text.Json.JsonSerializer.SerializeToElement(w.Snapshot("ATL", T));
        Assert.Equal(0, j.GetProperty("landings").GetProperty("covered").GetDouble());
        Assert.All(j.GetProperty("landings").GetProperty("slots").EnumerateArray(),
            s => Assert.Equal(0, s.GetProperty("covered").GetDouble()));
    }

    [Fact]
    public void TheDepartureMessageDropsTheEdct_SoItIsKept()
    {
        var f = new FlightState();
        f.SetRunwayTimes(null, "2026-12-22T00:43:00Z");
        f.SetRunwayTimes("2026-12-22T01:02:00Z", null);
        Assert.Null(f.EdctTime);
        Assert.Equal("2026-12-22T00:43:00Z", f.EdctAtDeparture);
        Assert.Equal("2026-12-22T01:02:00Z", f.ActualDepartureTime);
        f.SetRunwayTimes("2026-12-22T01:02:00Z", null);   // repeated
        Assert.Equal("2026-12-22T00:43:00Z", f.EdctAtDeparture);
        Assert.Equal(f.EdctAtDeparture, FlightState.FromSnapshot(f.ToSnapshot()).EdctAtDeparture);
    }

    [Fact]
    public void AFlightReleasedFromItsProgramDepartsWithNoEdct()
    {
        var f = new FlightState();
        f.SetRunwayTimes(null, "2026-12-22T00:43:00Z");
        f.SetRunwayTimes(null, null);
        f.SetRunwayTimes("2026-12-22T01:02:00Z", null);
        Assert.Null(f.EdctAtDeparture);
    }

    [Fact]
    public void ScheduleTimesDaysApartAreNotADelay()
    {
        Assert.Equal(25, TbfmBridge.DelayOf(T.AddMinutes(25), T));
        Assert.Null(TbfmBridge.DelayOf(T, T.AddMinutes(-11985385.9)));
        var o = FlowOutcomeRecorder.DropBadDelays(new FlowOutcome { FirstMin = 3, PeakMin = 11985385.9, RwyPeakMin = 4 });
        Assert.Null(o.PeakMin);
        Assert.Equal(3, o.FirstMin);
        Assert.Equal(4, o.RwyPeakMin);
    }

    [Theory]
    [InlineData("NO_DIVERSION", null, null)]
    [InlineData(null, null, null)]
    [InlineData("AIRBORN_NOCTL", "A", "destination changed in flight")]
    [InlineData("GROUND_NOCTL", "G", "destination changed before departure")]
    [InlineData("SOMETHING_NEW", null, "SOMETHING_NEW")]
    public void DiversionIndicator(string? v, string? letter, string? text)
    {
        Assert.Equal(letter, DemandChart.Dvrec(v));
        Assert.Equal(text, DemandChart.DiversionText(v));
    }

    [Fact]
    public void AnAreaLongerThanADayDefaultsToAFourHourProgram()
    {
        Assert.Equal(T.AddHours(6), AfpModel.DefaultEnd(T.AddHours(6), T));
        Assert.Equal(T.AddHours(4), AfpModel.DefaultEnd(T.AddDays(5), T));
        Assert.Equal(T.AddHours(4), AfpModel.DefaultEnd(null, T));
    }

    [Fact]
    public void AFlightOnSeveralAreasGetsEachAreasOwnEntry()
    {
        var x = XElement.Parse("""
            <fxaFlightData>
              <fxaFlight><fxaId><fcaId>A.1</fcaId><fcaName>ONE</fcaName></fxaId><entryTm>1</entryTm></fxaFlight>
              <fxaFlight><fxaId><fcaId>A.2</fcaId><fcaName>TWO</fcaName></fxaId><entryTm>2</entryTm></fxaFlight>
            </fxaFlightData>
            """);
        Assert.Contains("TWO", TfmsBridge.FxaFlightFor(x, "A.2")!.Value);
        Assert.Null(TfmsBridge.FxaFlightFor(x, "A.3"));
        var lone = XElement.Parse("<d><fxaFlight><fxaId><fcaName>ONE</fcaName></fxaId></fxaFlight></d>");
        Assert.NotNull(TfmsBridge.FxaFlightFor(lone, "A.1"));
    }
}
