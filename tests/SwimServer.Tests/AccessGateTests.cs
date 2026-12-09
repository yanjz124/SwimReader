using System.Text;
using Microsoft.AspNetCore.Http;
using SwimServer;
using Xunit;

/// <summary>
/// The private gate. Everything here fails open or shut silently when wrong: a public path
/// that matches too much publishes the site, a cookie that verifies too easily is a bypass,
/// and an open redirect turns the login form into a phishing link.
/// </summary>
public class AccessGateTests
{
    static readonly AccessGate Gate = new("swim.example.org", "jy", "s3cret");

    static string Basic(string u, string p) =>
        "Basic " + Convert.ToBase64String(Encoding.UTF8.GetBytes(u + ":" + p));

    [Fact]
    public void Basic_AcceptsRightLogin_UserCaseInsensitive()
    {
        Assert.True(Gate.CheckBasic(Basic("jy", "s3cret")));
        Assert.True(Gate.CheckBasic(Basic("JY", "s3cret")));
        Assert.False(Gate.CheckBasic(Basic("jy", "S3CRET")));
        Assert.False(Gate.CheckBasic(Basic("other", "s3cret")));
        Assert.False(Gate.CheckBasic("Basic !!notbase64"));
        Assert.False(Gate.CheckBasic(null));
        Assert.False(Gate.CheckBasic("Bearer x"));
    }

    [Fact]
    public void Cookie_IsBoundToThePassword()
    {
        var token = AccessGate.Token("jy", "s3cret");
        Assert.True(Gate.CheckCookie(token));
        Assert.False(Gate.CheckCookie(AccessGate.Token("jy", "changed")));
        Assert.False(Gate.CheckCookie(AccessGate.Token("someoneelse", "s3cret")));
        Assert.False(Gate.CheckCookie(""));
        Assert.False(Gate.CheckCookie(null));
        // The token is not the password and does not contain it.
        Assert.DoesNotContain("s3cret", token);
    }

    [Theory]
    [InlineData("/manifest.webmanifest", true)]
    [InlineData("/sw.js", true)]
    [InlineData("/offline.html", true)]
    [InlineData("/icons/icon-192.png", true)]
    [InlineData("/gate/login", true)]
    [InlineData("/", false)]
    [InlineData("/api/stats", false)]
    [InlineData("/track", false)]
    [InlineData("/sw.js.map", false)]
    [InlineData("/icons/../api/stats", false)]
    [InlineData("/api/icons/x", false)]
    [InlineData("/shared/pwa.js", false)]
    [InlineData(null, false)]
    public void PublicPaths_AreExact(string? path, bool expected) =>
        Assert.Equal(expected, AccessGate.IsPublic(path));

    [Theory]
    [InlineData("/track/AAL1?x=1", "/track/AAL1?x=1")]
    [InlineData("//evil.example", "/")]
    [InlineData("/\\evil.example", "/")]
    [InlineData("https://evil.example/", "/")]
    [InlineData("", "/")]
    [InlineData(null, "/")]
    public void ReturnPath_StaysOnSite(string? r, string expected) =>
        Assert.Equal(expected, AccessGate.SafeReturn(r));

    [Fact]
    public void OnlyTheAppGetsTheLoginForm()
    {
        var app = new DefaultHttpContext();
        app.Request.Headers.UserAgent = "Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile SwimReaderApp";
        Assert.True(AccessGate.WantsLoginPage(app.Request));

        var browser = new DefaultHttpContext();
        browser.Request.Headers.UserAgent = "Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile";
        Assert.False(AccessGate.WantsLoginPage(browser.Request));
    }

    [Fact]
    public void Applies_OnlyToTheGatedHost()
    {
        var on = new DefaultHttpContext(); on.Request.Host = new HostString("SWIM.example.org");
        var off = new DefaultHttpContext(); off.Request.Host = new HostString("127.0.0.1", 5001);
        Assert.True(Gate.Applies(on));
        Assert.False(Gate.Applies(off));
    }

    [Fact]
    public void LoginPage_EncodesTheReturnPath()
    {
        var html = AccessGate.LoginHtml("/x\"><script>alert(1)</script>", false);
        Assert.DoesNotContain("<script>alert(1)", html);
    }
}
