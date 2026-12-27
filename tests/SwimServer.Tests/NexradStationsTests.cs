namespace SwimServer.Tests;

public sealed class NexradStationsTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("nexrad-").FullName;
    private string Saved => Path.Combine(_dir, "nexrad-cache", "nexrad-stations.txt");
    private DateTime _now = new(2026, 12, 27, 1, 0, 0, DateTimeKind.Utc);
    private int _fetches;

    public void Dispose() => Directory.Delete(_dir, true);

    private static string Row(string icao, double lat, double lon)
    {
        var c = new string(' ', 190).ToCharArray();
        void Put(int at, string v) => v.CopyTo(0, c, at, v.Length);
        Put(0, "30001795"); Put(9, icao); Put(20, "STERLING"); Put(72, "VA");
        Put(106, lat.ToString("0.00000", System.Globalization.CultureInfo.InvariantCulture));
        Put(116, lon.ToString("0.00000", System.Globalization.CultureInfo.InvariantCulture));
        Put(127, "400"); Put(140, "NEXRAD");
        return new string(c);
    }

    private NexradStations Make(Func<Task<string>> fetch, Func<Task<string>>? backup = null) =>
        new(Saved, backup is null ? [Counted(fetch)] : [Counted(fetch), backup], () => _now);

    private Func<Task<string>> Counted(Func<Task<string>> fetch) => () => { _fetches++; return fetch(); };

    // Shape and Sterling values as api.weather.gov sent them on 2026-12-26, unused fields left out.
    private const string WeatherGov = """
        {"features":[
        {"geometry":{"type":"Point","coordinates":[-77.4875,38.9761]},"properties":{"id":"KLWX","name":"Sterling","stationType":"WSR-88D","elevation":{"unitCode":"wmoUnit:m","value":88.54}}},
        {"geometry":{"type":"Point","coordinates":[-77.0,38.9]},"properties":{"id":"TDCA","name":"Terminal","stationType":"TDWR"}},
        {"geometry":{"type":"Point","coordinates":[-77.0,38.9]},"properties":{"id":"PROF","name":"Wind","stationType":"Profiler"}}]}
        """;

    private static Task<string> Good() => Task.FromResult(Row("KLWX", 38.97628, -77.48751));
    private static Task<string> Down() => Task.FromException<string>(new TaskCanceledException("timeout"));

    [Fact]
    public async Task ARestartWhileNoaaIsDownUsesTheSavedCopy()
    {
        await Make(Good).EnsureAsync();
        _now = _now.AddDays(3);

        var restarted = Make(Down);
        await restarted.EnsureAsync();

        Assert.Equal("KLWX", restarted.Nearest(38.9, -77.0)?.Icao);
        Assert.Equal(_now.AddDays(-3), restarted.LoadedAt);
    }

    [Fact]
    public async Task AnOldCopyIsServedWithoutWaitingAndReplacedWhenNoaaAnswers()
    {
        await Make(Good).EnsureAsync();
        _now = _now.AddDays(2);
        var answer = new TaskCompletionSource<string>();
        var s = Make(() => answer.Task);

        Assert.True(s.EnsureAsync().IsCompleted);
        Assert.Equal("KLWX", s.All.Single().Icao);

        answer.SetResult(Row("KDOX", 38.82, -75.44));
        for (var i = 0; i < 200 && !File.ReadAllText(Saved).Contains("KDOX"); i++) await Task.Delay(10);
        Assert.Equal("KDOX", s.All.Single().Icao);
        Assert.Contains("KDOX", File.ReadAllText(Saved));
        Assert.Equal(_now, s.LoadedAt);
    }

    [Fact]
    public async Task AFreshTableIsNotFetchedAgain()
    {
        await Make(Good).EnsureAsync();
        await Make(Good).EnsureAsync();
        Assert.Equal(1, _fetches);
    }

    [Fact]
    public async Task FailedTriesAreAMinuteApart()
    {
        var s = Make(Down);
        await s.EnsureAsync();
        await s.EnsureAsync();
        Assert.Equal(1, _fetches);
        _now = _now.AddMinutes(2);
        await s.EnsureAsync();
        Assert.Equal(2, _fetches);
        Assert.Null(s.Nearest(38.9, -77.0));
    }

    [Fact]
    public async Task AnAnswerWithNoStationsDoesNotReplaceTheTable()
    {
        await Make(Good).EnsureAsync();
        _now = _now.AddDays(2);
        var s = Make(() => Task.FromResult("<html>maintenance</html>"));
        await s.EnsureAsync();
        Assert.Equal("KLWX", s.All.Single().Icao);
        Assert.Contains("KLWX", File.ReadAllText(Saved));
    }

    [Fact]
    public async Task TheWeatherGovListStandsInWhenNoaaIsDownAndSurvivesARestart()
    {
        await Make(Down, () => Task.FromResult(WeatherGov)).EnsureAsync();

        var restarted = Make(Down);
        Assert.Equal(["KLWX", "TDCA"], restarted.All.Select(x => x.Icao));
        var nearest = restarted.Nearest(38.9, -77.0)!;   // the terminal radar is closer but not preferred
        Assert.Equal(("KLWX", 38.9761, -77.4875, 290), (nearest.Icao, nearest.Lat, nearest.Lon, nearest.ElevFt));
    }

    [Fact]
    public async Task TheBackupIsNotAskedWhenNoaaAnswers()
    {
        var asked = false;
        await Make(Good, () => { asked = true; return Task.FromResult(WeatherGov); }).EnsureAsync();
        Assert.False(asked);
    }
}
