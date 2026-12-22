namespace SwimServer.Tests;

/// <summary>
/// The fly.faa.gov route parsers behind the TSD's reroutes, Playbook, CDRs and preferred routes.
/// The advisory texts follow the live ATCSCC layout (field names, the fixed-width tables, the
/// '&gt;' '&lt;' required-portion marks, the continuation rows with a blank first column); the
/// names, fixes and times are made up.
/// </summary>
public class FaaRouteParsersTests
{
    const string ThreeCol = """
NAME: TEST_SOUTH_PARTIAL
CONSTRAINED AREA: ZDC
REASON: VOLUME
INCLUDE TRAFFIC: KPHL/KTEB DEPARTURES TO KATL/KCLT/K
 MIA
FACILITIES INCLUDED: ZDC/ZNY
FLIGHT STATUS: ALL FLIGHTS
VALID: ETD 191400 TO 191800
PROBABILITY OF EXTENSION: LOW
REMARKS: TEST ONLY
ASSOCIATED RESTRICTIONS:
MODIFICATIONS:
ROUTES:

ORIG                DEST                 ROUTE
----                ----                 -----
PHL                 ATL CLT              >DITCH T224 LEEAH< ALLEX Q
                                         409 CRPLR
TEB                 MIA                  >RBV Q430 COPES< Q99

TMI ID: RRDCC999
191234-191800
""";

    const string FromTo = """
NAME: TEST_FLORIDA_TO_OHIO
CONSTRAINED AREA: ZJX
REASON: WEATHER
INCLUDE TRAFFIC: ZMA DEPARTURES TO KCLE/KCMH
FACILITIES INCLUDED: ZMA/ZJX/ZTL
FLIGHT STATUS: ALL FLIGHTS
VALID: ETD 302200 TO 010300
ROUTES:

FROM:
ORIG                ROUTE - ORIGIN SEGMENTS
----                -----------------------
MIA FLL             >WINCO Q79 OMN<
                    ATL

TO:
DEST                ROUTE - DESTINATION SEGMENTS
----                ----------------------------
CLE                 ATL J97 >APE< CLE
CMH                 ATL J91 APE

TMI ID: RRDCC998
""";

    [Fact]
    public void ParsesAThreeColumnReroute()
    {
        var r = FaaRouteParsers.ParseReroute("12192026", 76, "ATCSCC ADVZY 076 DCC 12/19/2026 ROUTE RQD /FL", ThreeCol)!;
        Assert.NotNull(r);
        Assert.Equal("TEST_SOUTH_PARTIAL", r.Name);
        Assert.Equal("RQD", r.Action);
        Assert.Equal("RRDCC999", r.TmiId);
        Assert.Equal("RRDCC999", r.Key);
        Assert.Equal("ETD", r.ValidKind);
        Assert.Equal(new DateTime(2026, 12, 19, 14, 0, 0, DateTimeKind.Utc), r.Start);
        Assert.Equal(new DateTime(2026, 12, 19, 18, 0, 0, DateTimeKind.Utc), r.End);
        // A field wrapped mid-word joins with no space.
        Assert.Equal("KPHL/KTEB DEPARTURES TO KATL/KCLT/KMIA", r.IncludeTraffic);
        Assert.Equal(new[] { "KPHL", "KTEB" }, r.Origins);
        Assert.Equal(new[] { "KATL", "KCLT", "KMIA" }, r.Dests);
        Assert.Equal(2, r.Routes.Count);
        var a = r.Routes[0];
        Assert.Equal("PHL", a.Orig);
        Assert.Equal("ATL CLT", a.Dest);
        Assert.Equal("full", a.Kind);
        // A continuation row joins its route to the row above; the marks come out.
        Assert.Equal("DITCH T224 LEEAH ALLEX Q 409 CRPLR", a.Text);
        Assert.Equal("DITCH T224 LEEAH", a.Required);
        Assert.Equal("RBV Q430 COPES Q99", r.Routes[1].Text);
    }

    [Fact]
    public void ParsesFromAndToTablesAndAWindowAcrossMonthEnd()
    {
        var r = FaaRouteParsers.ParseReroute("12302026", 12, "ATCSCC ADVZY 012 DCC 12/30/2026 ROUTE RQD", FromTo)!;
        Assert.Equal(new DateTime(2026, 12, 30, 22, 0, 0, DateTimeKind.Utc), r.Start);
        Assert.Equal(new DateTime(2027, 1, 1, 3, 0, 0, DateTimeKind.Utc), r.End);
        Assert.Equal(new[] { "ZMA" }, r.Origins);
        Assert.Equal(3, r.Routes.Count);
        Assert.Equal("orig", r.Routes[0].Kind);
        Assert.Equal("MIA FLL", r.Routes[0].Orig);
        Assert.Equal("WINCO Q79 OMN ATL", r.Routes[0].Text);
        Assert.Equal("dest", r.Routes[1].Kind);
        Assert.Equal("CLE", r.Routes[1].Dest);
        Assert.Equal("ATL J97 APE CLE", r.Routes[1].Text);
        Assert.Equal("APE", r.Routes[1].Required);
    }

    [Theory]
    [InlineData("RRDCC02401-", "RRDCC024")]
    [InlineData("GSEWR01 RRDCC52601-", "RRDCC526")]
    [InlineData("GSEWR01", null)]
    [InlineData(null, null)]
    public void ReadsTheAssignedRerouteFromSfdpsTmiIds(string? tmiIds, string? id)
    {
        Assert.Equal(id, FaaRouteParsers.AssignedReroutes(tmiIds).FirstOrDefault());
    }

    [Fact]
    public void PicksTheRouteForACityPair()
    {
        var r = FaaRouteParsers.ParseReroute("12192026", 76, "ATCSCC ADVZY 076 DCC 12/19/2026 ROUTE RQD /FL", ThreeCol)!;
        var a = FaaRouteParsers.RouteFor(r, "KPHL", "KCLT", _ => null)!.Value;
        Assert.Equal("DITCH T224 LEEAH ALLEX Q 409 CRPLR", a.route);
        Assert.Equal("DITCH T224 LEEAH", a.required);
        Assert.Equal("RBV Q430 COPES Q99", FaaRouteParsers.RouteFor(r, "KTEB", "KMIA", _ => null)!.Value.route);
        Assert.Null(FaaRouteParsers.RouteFor(r, "KBOS", "KMIA", _ => null));

        // An origin segment and a destination segment share ATL, written once.
        var f = FaaRouteParsers.ParseReroute("12302026", 12, "ATCSCC ADVZY 012 DCC 12/30/2026 ROUTE RQD", FromTo)!;
        var j = FaaRouteParsers.RouteFor(f, "KMIA", "KCLE", _ => null)!.Value;
        Assert.Equal("WINCO Q79 OMN ATL J97 APE CLE", j.route);
        Assert.Equal("WINCO Q79 OMN", j.required);
    }

    [Fact]
    public void NotAReroute()
    {
        Assert.Null(FaaRouteParsers.ParseReroute("12192026", 5, "ATCSCC ADVZY 005 DCC 12/19/2026 L453 ROUTE CLOSURE_RQD",
            "EVENT TIME: 191200 - 192359\nL453 IS CLOSED.\n"));
    }

    [Theory]
    [InlineData("REROUTE CANCELLATION", "TEST_SOUTH_PARTIAL HAS BEEN CANCELLED.\n\nREMARKS: CANCELS ADVZY 076", "TEST_SOUTH_PARTIAL", 76)]
    [InlineData("REROUTE CANCELLATION", "FCA011:NO_TEST_Y-RTES HAS BEEN CANCELLED.", "NO_TEST_Y-RTES", null)]
    public void ParsesCancellations(string header, string text, string name, int? adv)
    {
        var c = FaaRouteParsers.ParseCancellation(header, text)!;
        Assert.Equal(name, c.Name);
        Assert.Equal(adv, c.CancelsAdvisory);
    }

    [Fact]
    public void LaterAdvisoryReplacesEarlierAndCancellationRemoves()
    {
        var svc = new FaaRouteService(Path.Combine(Path.GetTempPath(), "faart-" + Guid.NewGuid()), () => null);
        svc.Apply("12192026", 76, "ATCSCC ADVZY 076 DCC 12/19/2026 ROUTE RQD", ThreeCol);
        svc.Apply("12192026", 80, "ATCSCC ADVZY 080 DCC 12/19/2026 ROUTE RQD MODIFIED", ThreeCol.Replace("191800", "192000"));
        // An older copy arriving late does not win.
        svc.Apply("12192026", 70, "ATCSCC ADVZY 070 DCC 12/19/2026 ROUTE RQD", ThreeCol);
        var only = Assert.Single(svc.Reroutes);
        Assert.Equal(80, only.Number);
        Assert.Equal(20, only.End!.Value.Hour);

        svc.Apply("12192026", 85, "REROUTE CANCELLATION", "TEST_SOUTH_PARTIAL HAS BEEN CANCELLED.");
        Assert.Empty(svc.Reroutes);
        // ...and an advisory from before the cancellation does not bring it back.
        svc.Apply("12192026", 80, "ATCSCC ADVZY 080 DCC 12/19/2026 ROUTE RQD", ThreeCol);
        Assert.Empty(svc.Reroutes);
    }

    [Fact]
    public void MatchesTrafficByAirportOrCenter()
    {
        var r = FaaRouteParsers.ParseReroute("12302026", 12, "ROUTE RQD", FromTo)!;
        string? Center(string apt) => apt is "KMIA" or "MIA" ? "ZMA" : apt is "KBOS" or "BOS" ? "ZBW" : null;
        Assert.True(FaaRouteParsers.InTraffic(r, "KMIA", "KCLE", Center));
        Assert.True(FaaRouteParsers.InTraffic(r, "KMIA", "CMH", Center));
        Assert.False(FaaRouteParsers.InTraffic(r, "KBOS", "KCLE", Center));
        Assert.False(FaaRouteParsers.InTraffic(r, "KMIA", "KORD", Center));
        // Traffic that could not be read claims no flight.
        var none = new FaaReroute { DateKey = "12192026" };
        Assert.False(FaaRouteParsers.InTraffic(none, "KMIA", "KCLE", Center));
    }

    [Fact]
    public void ArrivalsOnlyIsADestinationList()
    {
        var (o, d) = FaaRouteParsers.ParseInclude("KATL (EXCL KCLT) ARRIVALS");
        Assert.Empty(o);
        Assert.Equal(new[] { "KATL" }, d);
    }

    [Fact]
    public void ParsesTheAdvisoryListAndPage()
    {
        var list = FaaRouteParsers.ParseList("""
<table><tr><td><a href="/adv/adv_otherdis?adv_date=12192026&advn=76">ATCSCC ADVZY 076</a></td><td>ROUTE RQD /FL</td></tr>
<tr><td><a href="adv_otherdis?adv_date=12192026&amp;advn=77">ATCSCC ADVZY 077</a></td><td>REROUTE CANCELLATION</td></tr></table>
""");
        Assert.Equal(2, list.Count);
        Assert.Equal(76, list[0].Number);
        Assert.Contains("ROUTE RQD", list[0].Title);
        Assert.Equal(77, list[1].Number);

        var page = FaaRouteParsers.ParseAdvisoryPage("""
<table><tr><TH class=header colspan=2>ATCSCC&nbsp;ADVZY&nbsp;076&nbsp;DCC&nbsp;12/19/2026&nbsp;ROUTE RQD /FL</TH></tr>
<tr><TD class=nam>RAW TEXT:</TD><td><PRE>NAME: X_Y
VALID: ETD 191400 TO 191800</PRE><PRE>191400-191800</PRE></td></tr></table>
""")!.Value;
        Assert.Equal("ATCSCC ADVZY 076 DCC 12/19/2026 ROUTE RQD /FL", page.header);
        Assert.StartsWith("NAME: X_Y", page.text);
        Assert.DoesNotContain("191400-191800", page.text);
    }

    [Fact]
    public void ParsesThePlaybook()
    {
        var plays = FaaRouteParsers.ParsePlaybookMenu("""
<details><summary>Airports</summary>
<a class="playname" href="/playbook/playbook?playkey=101" target="main" >BOS NO TEST 1</a>
<a class="playname" href="/playbook/playbook?playkey=102" target="main" >ATL TEST</a></details>
<details><summary>East to West</summary><a class="playname" href="/playbook/playbook?playkey=201" target="main" >TEST WEST</a></details>
""");
        Assert.Equal(3, plays.Count);
        Assert.Equal(("101", "BOS NO TEST 1", "Airports"), (plays[0].Key, plays[0].Name, plays[0].Category));
        Assert.Equal("East to West", plays[2].Category);

        var p = FaaRouteParsers.ParsePlay("101", """
<h1>BOS NO TEST 1</h1><p>Impacted Area or Flow: BOS arrivals</p><p>Facilities Included: ZBW ZNY</p>
<table><tr><td>ORIGIN</td><td>FILTERS</td><td>ROUTE</td><td>DEST</td><td>REMARKS</td></tr>
<tr><td>ZDC</td><td></td><td>>BAL J150 JFK< ROBUC3</td><td>BOS</td><td>JETS</td></tr></table>
""");
        Assert.Equal("BOS NO TEST 1", p.Name);
        Assert.Equal("BOS arrivals", p.Impacted);
        Assert.Equal("ZBW ZNY", p.Facilities);
        var rt = Assert.Single(p.Routes);
        Assert.Equal(("ZDC", "BOS", "BAL J150 JFK ROBUC3", "BAL J150 JFK", "JETS"), (rt.Orig, rt.Dest, rt.Text, rt.Required, rt.Remarks));
    }

    [Fact]
    public void ParsesTheRmtFiles()
    {
        var cdrs = FaaRouteParsers.ParseCdrs("RCode,Orig,Dest,DepFix,Route String,DCNTR,ACNTR,TCNTRs,CoordReq,Play,NavEqp\n" +
            "ATLBOS1A,KATL,KBOS,TEST,\"KATL TEST J1, KBOS\",ZTL,ZBW,ZTL ZDC ZNY ZBW,N,,\n");
        var c = Assert.Single(cdrs);
        Assert.Equal("ATLBOS1A", c.Code);
        Assert.Equal("KATL TEST J1, KBOS", c.Route);

        var prefs = FaaRouteParsers.ParsePrefRoutes("Orig,Route String,Dest,Hours1,Hours2,Hours3,Type,Area,Altitude,Aircraft,Direction,Seq,DCNTR,ACNTR\n" +
            "ATL,TEST J1 TEST2,BOS,1100-0300,,,H,,FL180-FL450,JETS,,1,ZTL,ZBW\n");
        var r = Assert.Single(prefs);
        Assert.Equal(("ATL", "BOS", "1100-0300", "H"), (r.Orig, r.Dest, r.Hours, r.Type));
    }
}
