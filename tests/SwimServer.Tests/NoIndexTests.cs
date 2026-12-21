using Microsoft.AspNetCore.Http;
using SwimServer;

/// <summary>
/// Nothing the public site serves may be indexed. The header is the part that removes a URL
/// from search results, so it must be on every response, and robots.txt must answer before
/// the gate (a crawler cannot sign in).
/// </summary>
public class NoIndexTests
{
    static async Task<(DefaultHttpContext ctx, bool calledNext, string body)> Run(string method, string path)
    {
        var ctx = new DefaultHttpContext();
        ctx.Request.Method = method;
        ctx.Request.Path = path;
        var ms = new MemoryStream();
        ctx.Response.Body = ms;
        var called = false;
        await NoIndex.Handle(ctx, () => { called = true; return Task.CompletedTask; });
        return (ctx, called, System.Text.Encoding.UTF8.GetString(ms.ToArray()));
    }

    [Theory]
    [InlineData("GET", "/")]
    [InlineData("GET", "/eram.html")]
    [InlineData("GET", "/api/flights")]
    [InlineData("POST", "/gate/login")]
    public async Task EveryResponse_CarriesNoindex_AndPassesThrough(string method, string path)
    {
        var (ctx, next, _) = await Run(method, path);
        Assert.True(next);
        Assert.Equal("noindex, nofollow, noarchive", ctx.Response.Headers["X-Robots-Tag"].ToString());
    }

    [Theory]
    [InlineData("/robots.txt")]
    [InlineData("/ROBOTS.TXT")]
    public async Task RobotsTxt_DisallowsEverything_WithoutReachingTheGate(string path)
    {
        var (ctx, next, body) = await Run("GET", path);
        Assert.False(next);
        Assert.Equal("User-agent: *\nDisallow: /\n", body);
        Assert.StartsWith("text/plain", ctx.Response.ContentType);
        Assert.Equal("noindex, nofollow, noarchive", ctx.Response.Headers["X-Robots-Tag"].ToString());
    }

    [Fact]
    public async Task RobotsTxt_Head_HasNoBody()
    {
        var (_, next, body) = await Run("HEAD", "/robots.txt");
        Assert.False(next);
        Assert.Equal("", body);
    }
}
