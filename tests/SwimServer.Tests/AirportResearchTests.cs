using System.Text.Json;
using SwimServer;
using Xunit;

namespace SwimServer.Tests;

public class AirportResearchTests
{
    private const long Now = 1_800_000_000;   // 2027-01-15T08:00:00Z

    private static readonly Dictionary<string, AirportDirectory.Airport> Apts = new(StringComparer.OrdinalIgnoreCase)
    {
        ["KDFW"] = new("KDFW", "Dallas Fort Worth", "Dallas", "US", 32.9, -97.04, "large_airport", "US-TX"),
        ["KAUS"] = new("KAUS", "Austin", "Austin", "US", 30.19, -97.67, "large_airport", "US-TX"),
        ["KORD"] = new("KORD", "Chicago O'Hare", "Chicago", "US", 41.98, -87.9, "large_airport", "US-IL"),
        ["MMMX"] = new("MMMX", "Mexico City", "Mexico City", "MX", 19.44, -99.07, "large_airport", "MX-DIF"),
    };

    private static AirlineResearch Make(Dictionary<string, (string Type, bool Blocked)> tails)
    {
        var dir = Path.Combine(Path.GetTempPath(), "aptres-" + Guid.NewGuid().ToString("N"));
        var log = new AircraftFlightLog(dir, dir);
        return new AirlineResearch(log,
            key => tails.TryGetValue(key, out var t) ? new AirlineResearch.TailMeta(key, key, key, t.Type, null, t.Blocked) : null,
            code => code != null && Apts.TryGetValue(code, out var a) ? a
                  : code != null && Apts.TryGetValue("K" + code, out a) ? a : null,
            WriteCatalog(dir), 90, () => Now);
    }

    private static string WriteCatalog(string dir)
    {
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, "carriers.json");
        File.WriteAllText(path, """
            {"asOf":"test","carriers":[
              {"icao":"AAL","name":"American Airlines","category":"mainline"},
              {"icao":"FDX","name":"FedEx","category":"cargo"}]}
            """);
        return path;
    }

    private static AircraftFlightLog.Entry Leg(long dep, long last, string cs, string o, string d) =>
        new(dep, dep, last, cs, o, d);

    private static JsonElement Airport(AirlineResearch r, string code, bool reveal = false) =>
        JsonDocument.Parse(r.AirportJson(code, 7, reveal)!).RootElement;

    /// <summary>The index keeps flights packed; reading a tail back must give what merging the plain
    /// rows gives, also when rows arrive out of order, repeat, or are added after a read.</summary>
    [Theory]
    [InlineData(1, false)]
    [InlineData(2, true)]
    [InlineData(3, true)]
    public void PackedTailsReadBackLikeThePlainMerge(int seed, bool repeats)
    {
        var rnd = new Random(seed);
        string[] apts = ["KDFW", "KAUS", "KORD", "MMMX"];
        var rows = new List<AircraftFlightLog.Entry>();
        for (var i = 0; i < 60; i++)
        {
            var first = Now - 80 * 86400L + i * 86400L + rnd.Next(40_000);
            var dep = rnd.Next(4) == 0 ? 0 : first + 600;
            var e = new AircraftFlightLog.Entry(dep, first, first + 7200, $"AAL{i}", apts[i % 4], apts[(i + 1) % 4], "AAL");
            rows.Add(e);
            if (repeats && i % 5 == 0) rows.Add(e with { Dep = first + 660, Last = first + 9000 });
        }
        rows = rows.OrderBy(_ => rnd.Next()).ToList();

        var r = Make(new() { ["A1"] = ("B738", false) });
        for (var i = 0; i < rows.Count; i++)
        {
            r.AddForTest("A1", rows[i]);
            if (i % 17 == 0) r.TailJson("A1", 90, false);
        }

        var got = JsonDocument.Parse(r.TailJson("A1", 90, false)!).RootElement.GetProperty("flights").EnumerateArray()
            .Select(f => (f.GetProperty("dep").GetInt64(), f.GetProperty("first").GetInt64(),
                f.GetProperty("last").GetInt64(), f.GetProperty("cs").GetString(),
                f.GetProperty("o").GetString(), f.GetProperty("d").GetString())).ToList();
        var want = AircraftFlightLog.Merge(rows.ToList()).Select(e => (e.Dep, e.First, e.Last, (string?)e.Cs, (string?)e.O, (string?)e.D)).ToList();
        Assert.Equal(60, want.Count);
        Assert.Equal(want, got);
    }

    [Fact]
    public void EveryCarrierAtTheAirportIsCountedAndOtherAirportsAreNot()
    {
        var r = Make(new() { ["A1"] = ("B738", false), ["B1"] = ("A321", false) });
        long t = Now - 86400;
        r.AddForTest("A1", Leg(t, t + 3600, "AAL100", "KDFW", "KAUS"));
        r.AddForTest("A1", Leg(t + 7200, t + 10800, "AAL101", "KAUS", "KDFW"));
        r.AddForTest("B1", Leg(t, t + 9000, "UAL200", "KORD", "KDFW"));
        r.AddForTest("B1", Leg(t + 12000, t + 20000, "UAL201", "KORD", "KAUS"));   // never touches DFW

        var j = Airport(r, "DFW");
        var carriers = j.GetProperty("carriers").EnumerateArray().Select(c => c.GetProperty("icao").GetString()).ToList();
        Assert.Equal(new[] { "AAL", "UAL" }, carriers.OrderBy(x => x));
        long dep = 0, arr = 0;
        foreach (var c in j.GetProperty("combos").EnumerateArray()) { dep += c.GetProperty("dep").GetInt64(); arr += c.GetProperty("arr").GetInt64(); }
        Assert.Equal(1, dep);
        Assert.Equal(2, arr);
        var routes = j.GetProperty("routes").EnumerateArray().Select(x => x.GetProperty("code").GetString()).OrderBy(x => x).ToList();
        Assert.Equal(new[] { "KAUS", "KORD" }, routes);
    }

    [Fact]
    public void RouteTuplesSplitOutAndInByCarrierAndType()
    {
        var r = Make(new() { ["A1"] = ("B738", false) });
        long t = Now - 86400;
        r.AddForTest("A1", Leg(t, t + 3600, "AAL100", "KDFW", "KAUS"));
        r.AddForTest("A1", Leg(t + 7200, t + 10800, "AAL101", "KAUS", "KDFW"));
        r.AddForTest("A1", Leg(t + 14400, t + 18000, "AAL102", "KDFW", "KAUS"));

        var aus = Airport(r, "KDFW").GetProperty("routes").EnumerateArray().Single();
        var by = aus.GetProperty("by").EnumerateArray().Single().EnumerateArray().Select(x => x.GetInt64()).ToArray();
        Assert.Equal(2, by[2]);   // out to AUS
        Assert.Equal(1, by[3]);   // in from AUS
        Assert.Equal(3, aus.GetProperty("total").GetInt64());
    }

    [Fact]
    public void BanksAreInTheAirportsLocalHour()
    {
        var r = Make(new() { ["A1"] = ("B738", false) });
        // 2027-01-14 14:00Z departure = 08:00 CST at DFW.
        long dep = new DateTimeOffset(2027, 1, 14, 14, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();
        r.AddForTest("A1", Leg(dep, dep + 3600, "AAL100", "KDFW", "KAUS"));
        var j = Airport(r, "DFW");
        Assert.Equal("America/Chicago", j.GetProperty("tz").GetString());
        var h = j.GetProperty("combos").EnumerateArray().Single().GetProperty("depH").EnumerateArray().Select(x => x.GetInt64()).ToArray();
        Assert.Equal(1, h[8]);
        Assert.Equal(1, h.Sum());
    }

    [Fact]
    public void TurnsAndNightsAreCountedOnlyAtThisAirport()
    {
        var r = Make(new() { ["A1"] = ("B738", false) });
        long t = Now - 3 * 86400;
        r.AddForTest("A1", Leg(t, t + 3600, "AAL1", "KAUS", "KDFW"));
        r.AddForTest("A1", Leg(t + 3600 + 2700, t + 10000, "AAL2", "KDFW", "KAUS"));   // 45 min turn at DFW
        r.AddForTest("A1", Leg(t + 12000, t + 15000, "AAL3", "KAUS", "KDFW"));         // short ground at AUS: not ours
        r.AddForTest("A1", Leg(t + 15000 + 10 * 3600, t + 60000, "AAL4", "KDFW", "KORD")); // night at DFW
        var c = Airport(r, "DFW").GetProperty("combos").EnumerateArray().Single();
        Assert.Equal(1, c.GetProperty("turns").GetInt64());
        Assert.Equal(2700, c.GetProperty("turnSum").GetInt64());
        Assert.Equal(1, c.GetProperty("nights").GetInt64());
    }

    [Fact]
    public void BlockedTailsAndRegistrationCallsignsAreLeftOut()
    {
        var r = Make(new() { ["A1"] = ("B738", false), ["X1"] = ("GLF5", true), ["N1"] = ("C172", false) });
        long t = Now - 86400;
        r.AddForTest("A1", Leg(t, t + 3600, "AAL100", "KDFW", "KAUS"));
        r.AddForTest("X1", Leg(t, t + 3600, "EJA500", "KDFW", "KAUS"));
        r.AddForTest("N1", Leg(t, t + 3600, "N12345", "KDFW", "KAUS"));
        var j = Airport(r, "DFW");
        Assert.Equal(new[] { "AAL" }, j.GetProperty("carriers").EnumerateArray().Select(c => c.GetProperty("icao").GetString()));
        Assert.Equal(1, j.GetProperty("nonAirline").GetInt64());
        var revealed = Airport(r, "DFW", reveal: true);
        Assert.Equal(2, revealed.GetProperty("carriers").GetArrayLength());
    }

    [Fact]
    public void DirectoryClassifiesUsAirportsByShareAndForeignAsIntl()
    {
        var r = Make(new() { ["A1"] = ("B738", false) });
        long t = Now - 86400;
        for (int i = 0; i < 10; i++)
        {
            r.AddForTest("A1", Leg(t + i * 3000, t + i * 3000 + 1500, "AAL" + (100 + i), "KDFW", i % 2 == 0 ? "KAUS" : "MMMX"));
        }
        var j = JsonDocument.Parse(r.AirportDirectoryJson(7, false)).RootElement;
        var rows = j.GetProperty("airports").EnumerateArray().ToDictionary(a => a.GetProperty("code").GetString()!, a => a);
        Assert.Equal("large", rows["KDFW"].GetProperty("hub").GetString());
        Assert.Equal("intl", rows["MMMX"].GetProperty("hub").GetString());
        // US denominator only: DFW 10 of 15 US movements.
        Assert.Equal(66.667, rows["KDFW"].GetProperty("sharePct").GetDouble(), 3);
    }

    [Fact]
    public void HubShareCountsOnlyCatalogPassengerCarriers()
    {
        // EJA (NetJets) files an airline-style callsign but isn't a passenger airline; FDX is cargo.
        var r = Make(new() { ["A1"] = ("B738", false), ["J1"] = ("C68A", false), ["F1"] = ("B763", false) });
        long t = Now - 86400;
        for (int i = 0; i < 4; i++) r.AddForTest("A1", Leg(t + i * 4000, t + i * 4000 + 1800, "AAL" + (10 + i), "KDFW", "KAUS"));
        for (int i = 0; i < 6; i++) r.AddForTest("J1", Leg(t + i * 4000, t + i * 4000 + 1800, "EJA" + (10 + i), "KORD", "KAUS"));
        for (int i = 0; i < 6; i++) r.AddForTest("F1", Leg(t + i * 4000, t + i * 4000 + 1800, "FDX" + (10 + i), "KORD", "KAUS"));
        var rows = JsonDocument.Parse(r.AirportDirectoryJson(7, false)).RootElement.GetProperty("airports").EnumerateArray()
            .ToDictionary(a => a.GetProperty("code").GetString()!, a => a);
        Assert.Equal(50.0, rows["KDFW"].GetProperty("sharePct").GetDouble(), 3);   // 4 of the 8 AAL movements
        Assert.Equal(0.0, rows["KORD"].GetProperty("sharePct").GetDouble(), 3);    // NetJets and FedEx only
        Assert.Equal("nonhub", rows["KORD"].GetProperty("hub").GetString());
    }

    [Theory]
    [InlineData(0.012, "large")]
    [InlineData(0.01, "large")]
    [InlineData(0.004, "medium")]
    [InlineData(0.0025, "medium")]
    [InlineData(0.001, "small")]
    [InlineData(0.0004, "nonhub")]
    public void HubThresholdsAreTheFaas(double share, string hub) => Assert.Equal(hub, AirlineResearch.HubClass(share));

    [Theory]
    [InlineData("US", "US-GA", 33.64, -84.43, "America/New_York")]       // ATL
    [InlineData("US", "US-TN", 36.12, -86.68, "America/Chicago")]        // BNA
    [InlineData("US", "US-TN", 35.81, -83.99, "America/New_York")]       // TYS
    [InlineData("US", "US-FL", 30.47, -87.19, "America/Chicago")]        // PNS
    [InlineData("US", "US-FL", 28.43, -81.31, "America/New_York")]       // MCO
    [InlineData("US", "US-TX", 31.81, -106.38, "America/Denver")]        // ELP
    [InlineData("US", "US-AZ", 33.43, -112.01, "America/Phoenix")]
    [InlineData("US", "US-IN", 39.72, -86.29, "America/Indiana/Indianapolis")]
    [InlineData("US", "US-IN", 38.04, -87.53, "America/Chicago")]        // EVV
    [InlineData("PR", "PR-U-A", 18.44, -66.0, "America/Puerto_Rico")]
    [InlineData("MX", "MX-DIF", 19.44, -99.07, null)]
    public void TimeZoneFromStateAndLongitude(string country, string region, double lat, double lon, string? tz) =>
        Assert.Equal(tz, AirportTimeZone.For(country, region, lat, lon));
}
