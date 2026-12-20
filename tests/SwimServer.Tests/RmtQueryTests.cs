namespace SwimServer.Tests;

/// <summary>
/// The Route Management Tool's query rules (RMT 1.50 User's Guide, "Enter Search Parameters",
/// "Wildcard Characters"). Rows are shaped like codedswap_db.csv and prefroutes_db.csv; the
/// values are made up.
/// </summary>
public class RmtQueryTests
{
    static CdrRow Cdr(string code = "BOSDCA1N", string orig = "KBOS", string dest = "KDCA", string route = "KBOS PATSS SWANN KDCA",
        string dctr = "ZBW", string actr = "ZDC", string centers = "ZBW ZNY ZDC", string depfix = "PATSS") =>
        new(code, orig, dest, depfix, route, dctr, actr, centers, "N", "", "");

    static Func<string, string?> Q(params (string k, string v)[] kv) =>
        k => kv.FirstOrDefault(p => p.k == k).v;

    [Fact]
    public void BlankQueryMatchesEverything() => Assert.True(RmtQuery.Cdr(Cdr(), Q()));

    [Fact]
    public void StarAndQuestionMarkAreWildcards()
    {
        Assert.True(RmtQuery.Cdr(Cdr(), Q(("code", "BOS*"))));
        Assert.True(RmtQuery.Cdr(Cdr(), Q(("code", "BOSDCA?N"))));
        Assert.False(RmtQuery.Cdr(Cdr(), Q(("code", "BOS?"))));
        Assert.True(RmtQuery.Cdr(Cdr(), Q(("code", "bosdca1n"))));
    }

    [Fact]
    public void AirportMatchesWithOrWithoutK()
    {
        Assert.True(RmtQuery.Cdr(Cdr(), Q(("orig", "BOS"))));
        Assert.True(RmtQuery.Cdr(Cdr(orig: "BOS"), Q(("orig", "KBOS"))));
        Assert.False(RmtQuery.Cdr(Cdr(), Q(("orig", "JFK"))));
    }

    [Fact]
    public void OriginFieldAlsoMatchesTheDepartureCenter()
    {
        Assert.True(RmtQuery.Cdr(Cdr(), Q(("orig", "ZBW"))));
        Assert.True(RmtQuery.Cdr(Cdr(), Q(("dest", "ZDC"))));
        Assert.False(RmtQuery.Cdr(Cdr(), Q(("dest", "ZBW"))));
    }

    [Fact]
    public void RouteMatchesAnyElementAndEveryWordTyped()
    {
        Assert.True(RmtQuery.Cdr(Cdr(), Q(("route", "SWANN"))));
        Assert.True(RmtQuery.Cdr(Cdr(route: "KBOS.PATSS.J79.SWANN.KDCA"), Q(("route", "J79 SWANN"))));
        Assert.False(RmtQuery.Cdr(Cdr(), Q(("route", "SWA"))));
        Assert.True(RmtQuery.Cdr(Cdr(), Q(("route", "SWA*"))));
        Assert.False(RmtQuery.Cdr(Cdr(), Q(("route", "SWANN J48"))));
    }

    [Fact]
    public void TraversedCentersMustAllBePresent()
    {
        Assert.True(RmtQuery.Cdr(Cdr(), Q(("tcntr", "ZNY ZDC"))));
        Assert.False(RmtQuery.Cdr(Cdr(), Q(("tcntr", "ZNY ZOB"))));
    }

    [Fact]
    public void PreferredRouteFields()
    {
        var r = new PrefRouteRow("BOS", "PATSS SWANN", "DCA", "", "H", "NE CORRIDOR", "FL180-FL350", "JETS", "SOUTH", "1", "ZBW", "ZDC");
        Assert.True(RmtQuery.Pref(r, Q(("orig", "KBOS"), ("dest", "DCA"), ("type", "H"))));
        Assert.True(RmtQuery.Pref(r, Q(("area", "corridor"))));
        Assert.False(RmtQuery.Pref(r, Q(("type", "L"))));
        Assert.True(RmtQuery.Pref(r, Q(("orig", "ZBW"))));
    }
}
