using System.Net;
using System.Text;
using System.Text.Json;

namespace SwimServer.Tests;

/// <summary>
/// How StarsBridge holds the vNAS ARTCC documents. They were kept parsed in memory; on the Pi the
/// first request for a center after a quiet spell took 31-45 s (2026-12-22). Now the document is
/// on disk and only a small facility index stays in memory.
/// </summary>
public sealed class StarsArtccCacheTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "stars-cache-" + Guid.NewGuid().ToString("N"));

    public void Dispose()
    {
        if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true);
    }

    private sealed class FakeVnas : HttpMessageHandler
    {
        public int DocFetches;
        public bool Down;
        public string PbiName = "Palm Beach ATCT";

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var path = request.RequestUri!.AbsolutePath;
            string body;
            if (path == "/") body = "{}";
            else if (path == "/api/artccs/") body = "[{\"id\":\"ZMA\"}]";
            else
            {
                DocFetches++;
                if (Down) return Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable));
                body = Doc();
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json"),
            });
        }

        private string Doc() => """
            {"id":"ZMA","videoMaps":[{"id":"m1","name":"One","lastUpdatedAt":"2026-01-01T00:00:00Z"}],
             "facility":{"id":"ZMA","name":"Miami ARTCC","type":"Artcc","starsConfiguration":null,"childFacilities":[
              {"id":"PBI","name":"NAME","type":"Tracon","childFacilities":[],"starsConfiguration":
                {"videoMapIds":["m1"],"internalAirports":["DJT"],"areas":[{"id":"a1","name":"North"},{"id":"a2","name":"South"}]}},
              {"id":"FLL","name":"Fort Lauderdale ATCT","type":"Atct","starsConfiguration":null,"childFacilities":[]}]}}
            """.Replace("NAME", PbiName);
    }

    private (StarsBridge bridge, FakeVnas vnas) Make()
    {
        var vnas = new FakeVnas();
        var bridge = new StarsBridge(new HttpClient(vnas), new JsonSerializerOptions(JsonSerializerDefaults.Web));
        bridge.SetCrcExportRoot(_root);
        return (bridge, vnas);
    }

    private static JsonElement Json(object? o)
        => JsonSerializer.SerializeToElement(o, new JsonSerializerOptions(JsonSerializerDefaults.Web));

    [Fact]
    public async Task ThePickerRowKeepsItsShape()
    {
        var (bridge, _) = Make();
        var list = Json(await bridge.GetStarsFacilitiesAsync("ZMA", (_, airports) => airports.Single()));
        Assert.Equal("ZMA", list.GetProperty("artccId").GetString());
        var row = Assert.Single(list.GetProperty("facilities").EnumerateArray());
        Assert.Equal("PBI", row.GetProperty("id").GetString());
        Assert.Equal("Palm Beach ATCT", row.GetProperty("name").GetString());
        Assert.Equal("Tracon", row.GetProperty("type").GetString());
        Assert.Equal("ZMA", row.GetProperty("parentId").GetString());
        Assert.Equal(1, row.GetProperty("videoMapCount").GetInt32());
        Assert.Equal(2, row.GetProperty("areaCount").GetInt32());
        Assert.Equal("South", row.GetProperty("areas")[1].GetProperty("name").GetString());
        Assert.Equal("DJT", row.GetProperty("feedFacilityId").GetString());
    }

    [Fact]
    public async Task ThePickerAndTheScopeRouteNeedNoDocumentOnceItIsIndexed()
    {
        var (bridge, vnas) = Make();
        await bridge.GetArtccAsync("ZMA");
        Directory.Delete(Path.Combine(_root, "_artccs"), recursive: true);

        Assert.NotNull(await bridge.GetStarsFacilitiesAsync("zma"));
        Assert.Equal(StarsBridge.StarsFacilityStatus.Ok, (await bridge.ResolveFacilityAsync("ZMA", "pbi")).Status);
        Assert.Equal(1, vnas.DocFetches);
    }

    [Fact]
    public async Task OpeningAScopeReadsTheSavedDocument_AndRefetchesIfItIsGone()
    {
        var (bridge, vnas) = Make();
        await bridge.GetArtccAsync("ZMA");
        var fac = Json(await bridge.GetFacilityAsync("ZMA", "PBI"));
        Assert.True(fac.GetProperty("hasStars").GetBoolean());
        Assert.Equal("m1", fac.GetProperty("videoMaps")[0].GetProperty("id").GetString());
        Assert.Equal(1, vnas.DocFetches);

        File.WriteAllText(Path.Combine(_root, "_artccs", "ZMA.json"), "{ truncated");
        Assert.NotNull(await bridge.GetFacilityAsync("ZMA", "PBI"));
        Assert.Equal(2, vnas.DocFetches);
    }

    [Fact]
    public async Task ARefreshPicksUpNewData_AndTheOldListServesUntilThen()
    {
        var (bridge, vnas) = Make();
        async Task<string?> Name() => Json(await bridge.GetStarsFacilitiesAsync("ZMA"))
            .GetProperty("facilities")[0].GetProperty("name").GetString();
        Assert.Equal("Palm Beach ATCT", await Name());

        vnas.PbiName = "Renamed";
        await bridge.RefreshOnce();
        vnas.Down = true;
        await bridge.GetArtccAsync("ZMA");
        Assert.Equal("Palm Beach ATCT", await Name());

        vnas.Down = false;
        await bridge.GetArtccAsync("ZMA");
        Assert.Equal("Renamed", await Name());
    }

    [Theory]
    [InlineData("../ZMA")]
    [InlineData("..\\ZMA")]
    [InlineData("")]
    public async Task AnIdThatIsNotAnIdNeverReachesVnasOrTheDisk(string id)
    {
        var (bridge, vnas) = Make();
        Assert.Null(await bridge.GetStarsFacilitiesAsync(id));
        Assert.Equal(0, vnas.DocFetches);
    }

    [Fact]
    public async Task ADocumentTheDiskRefusesIsHeldInMemory()
    {
        var (bridge, vnas) = Make();
        File.WriteAllText(Path.Combine(_root, "_artccs"), "a file where the folder should go");
        Assert.NotNull(await bridge.GetFacilityAsync("ZMA", "PBI"));
        Assert.NotNull(await bridge.GetFacilityAsync("ZMA", "PBI"));
        Assert.Equal(1, vnas.DocFetches);
    }
}
