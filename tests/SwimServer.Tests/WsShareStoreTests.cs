using System.Text.Json;
using System.Text.RegularExpressions;
using SwimServer;
using Xunit;

namespace SwimServer.Tests;

public class WsShareStoreTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "wsshare-" + Guid.NewGuid().ToString("N"));
    public void Dispose() { try { Directory.Delete(_dir, true); } catch (IOException) { } }

    private static string Body(params (string k, string v)[] keys) =>
        JsonSerializer.Serialize(new { keys = keys.ToDictionary(p => p.k, p => p.v) });

    [Fact]
    public void SaveThenLoadRoundTrips()
    {
        var store = new WsShareStore(_dir);
        var (id, err) = store.Save(Body(("tfmws.v1", "{\"wins\":[]}"), ("tsd2.settings", "x")));
        Assert.Null(err);
        Assert.Matches("^[0-9a-f]{8}$", id!);
        using var doc = JsonDocument.Parse(store.Load(id!)!);
        var keys = doc.RootElement.GetProperty("keys");
        Assert.Equal("{\"wins\":[]}", keys.GetProperty("tfmws.v1").GetString());
        Assert.Equal("x", keys.GetProperty("tsd2.settings").GetString());
    }

    [Fact]
    public void SameSetupGivesSameCodeWhateverTheKeyOrder()
    {
        var store = new WsShareStore(_dir);
        var a = store.Save(Body(("tfmws.v1", "a"), ("tgui.ss", "b"))).Id;
        var b = store.Save(Body(("tgui.ss", "b"), ("tfmws.v1", "a"))).Id;
        Assert.Equal(a, b);
        Assert.NotEqual(a, store.Save(Body(("tfmws.v1", "a"), ("tgui.ss", "c"))).Id);
    }

    [Fact]
    public void KeysOutsideThePrefixesAreDropped()
    {
        var store = new WsShareStore(_dir);
        var id = store.Save(Body(("tfmws.v1", "a"), ("laddKey", "secret"), ("cp.ini", "JY"), ("wsShareBackup.v1", "z"))).Id!;
        var json = store.Load(id)!;
        Assert.DoesNotContain("secret", json);
        Assert.DoesNotContain("cp.ini", json);
        Assert.DoesNotContain("wsShareBackup", json);
    }

    [Fact]
    public void RefusesBadSetups()
    {
        var store = new WsShareStore(_dir);
        Assert.NotNull(store.Save(Body(("tsd2.settings", "x"))).Error);                       // no layout
        Assert.NotNull(store.Save("{\"keys\":{\"tfmws.v1\":5}}").Error);                       // not a string
        Assert.NotNull(store.Save("not json").Error);
        Assert.NotNull(store.Save("[]").Error);
        Assert.NotNull(store.Save(Body(("tfmws.v1", new string('x', WsShareStore.MaxBytes)))).Error);
        var many = Enumerable.Range(0, WsShareStore.MaxKeys + 1).Select(i => ($"tsd2.k{i}", "v")).Append(("tfmws.v1", "a")).ToArray();
        Assert.NotNull(store.Save(Body(many)).Error);
    }

    [Theory]
    [InlineData("")]
    [InlineData("../../etc/passwd")]
    [InlineData("abc")]
    [InlineData("ZZZZZZZZ")]
    [InlineData("0123456789abcdef0")]
    public void BadCodesLoadNothing(string id) => Assert.Null(new WsShareStore(_dir).Load(id));

    [Fact]
    public void PrunesTheLeastRecentlyUsed()
    {
        var store = new WsShareStore(_dir, maxFiles: 2);
        var a = store.Save(Body(("tfmws.v1", "a"))).Id!;
        File.SetLastWriteTimeUtc(Path.Combine(_dir, a + ".json"), DateTime.UtcNow.AddDays(-2));
        var b = store.Save(Body(("tfmws.v1", "b"))).Id!;
        File.SetLastWriteTimeUtc(Path.Combine(_dir, b + ".json"), DateTime.UtcNow.AddDays(-1));
        store.Save(Body(("tfmws.v1", "c")));
        Assert.Null(store.Load(a));
        Assert.NotNull(store.Load(b));
    }

    /// <summary>The workstation and the server must agree on what a share carries.</summary>
    [Fact]
    public void ClientPrefixListMatchesServer()
    {
        var dir = AppContext.BaseDirectory;
        while (dir is not null && !File.Exists(Path.Combine(dir, "SwimReader.sln")))
            dir = Path.GetDirectoryName(dir);
        Assert.NotNull(dir);
        var js = File.ReadAllText(Path.Combine(dir!, "tools", "SwimServer", "wwwroot", "tfmws", "ws.js"));
        var m = Regex.Match(js, @"const SHARE_PREFIXES = \[(.*?)\];", RegexOptions.Singleline);
        Assert.True(m.Success);
        var client = Regex.Matches(m.Groups[1].Value, "'([^']+)'").Select(x => x.Groups[1].Value).ToArray();
        Assert.Equal(WsShareStore.Prefixes, client);
    }
}
