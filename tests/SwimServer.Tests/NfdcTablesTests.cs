namespace SwimServer.Tests;

/// <summary>The RMT NFDC Tool tables built from NASR CSVs (synthetic files, NASR column names).</summary>
public class NfdcTablesTests
{
    static Func<string, TextReader?> Files(Dictionary<string, string> files) =>
        f => files.TryGetValue(f, out var s) ? new StringReader(s) : null;

    static readonly Func<string, (double Lat, double Lon)?> Loc = id => id switch
    {
        "AAA" => (38.5, -77.25),
        "BBB" => (39.0, -76.5),
        _ => null,
    };

    static Func<string, string?> Q(params (string K, string V)[] kv) =>
        k => kv.FirstOrDefault(x => x.K == k).V;

    [Fact]
    public void AirportsReadTheBaseFileAndSearchByField()
    {
        var t = NfdcTables.Build("airports", Files(new()
        {
            ["APT_BASE.csv"] = "ARPT_ID,ARPT_NAME,LAT_DECIMAL,LONG_DECIMAL,ELEV,CITY,STATE_CODE,RESP_ARTCC_ID\n" +
                "DCA,RONALD REAGAN WASHINGTON NATIONAL,38.85208,-77.03772,14.6,ARLINGTON,VA,ZDC\n" +
                "IAD,WASHINGTON DULLES INTL,38.94453,-77.45581,312.8,DULLES,VA,ZDC\n" +
                "BOS,GENERAL EDWARD LAWRENCE LOGAN INTL,42.36294,-71.00639,19.1,BOSTON,MA,ZBW\n",
        }), Loc, "2026-12-03");
        Assert.Empty(t.Missing);
        Assert.Equal(3, t.Rows.Count);
        var (rows, n) = NfdcTables.Search(t, Q(("center", "ZDC"), ("name", "*WASHINGTON*")), 50);
        Assert.Equal(2, n);
        Assert.Equal("15", rows[0][4]); // elevation rounded to whole feet
        var (one, _) = NfdcTables.Search(t, Q(("airport", "DCA|BOS")), 50);
        Assert.Equal(new[] { "DCA", "BOS" }, one.Select(r => r[0]));
    }

    [Fact]
    public void AMissingColumnIsReportedAndLeftBlank()
    {
        var t = NfdcTables.Build("navaids", Files(new()
        {
            ["NAV_BASE.csv"] = "NAV_ID,LAT_DECIMAL,LONG_DECIMAL,NAV_TYPE\nAML,38.93,-77.47,VORTAC\n",
        }), Loc, "c");
        Assert.Single(t.Rows);
        Assert.Contains("PITCH_FLAG", t.Missing);
        Assert.Equal("", t.Rows[0][Array.IndexOf(t.Cols, "pitch")]);
        var missingFile = NfdcTables.Build("fixes", Files(new()), Loc, "c");
        Assert.Empty(missingFile.Rows);
        Assert.Contains("FIX_BASE.csv", missingFile.Missing);
    }

    [Fact]
    public void FixUseIsSpelledOutAndCategoryFollowsIt()
    {
        var t = NfdcTables.Build("fixes", Files(new()
        {
            ["FIX_BASE.csv"] = "FIX_ID,STATE_CODE,LAT_DECIMAL,LONG_DECIMAL,ARTCC_ID_HIGH,FIX_USE_CODE,PITCH_FLAG,CATCH_FLAG,SUA_ATCAA_FLAG\n" +
                "SWANN,MD,39.0,-76.5,ZDC,WP,N,N,N\nMILFX,VA,38.0,-77.0,ZDC,MR,N,N,Y\n",
        }), Loc, "c");
        int use = Array.IndexOf(t.Cols, "use"), cat = Array.IndexOf(t.Cols, "category");
        Assert.Equal("WAYPOINT", t.Rows[0][use]);
        Assert.Equal("FIX", t.Rows[0][cat]);
        Assert.Equal("MIL-REP-PT", t.Rows[1][use]);
        Assert.Equal("MIL", t.Rows[1][cat]);
    }

    [Fact]
    public void AirwaysExpandToOneRowPerFixWithSequenceAndRnav()
    {
        var t = NfdcTables.Build("airways", Files(new()
        {
            ["AWY_BASE.csv"] = "AWY_ID,AIRWAY_STRING,AWY_LOCATION\nJ6,AAA BBB,H\nQ80,AAA CCC,H\n",
        }), Loc, "c");
        Assert.Equal(4, t.Rows.Count);
        Assert.Equal(new[] { "J6", "38.5000", "-77.2500", "", "AAA", "H", "", "10" }, t.Rows[0]);
        Assert.Equal("20", t.Rows[1][7]);
        Assert.Equal("R", t.Rows[2][6]);
        Assert.Equal("", t.Rows[3][1]); // CCC has no position
    }

    [Fact]
    public void ProceduresNumberTransitionsCommonRouteFirst()
    {
        var t = NfdcTables.Build("stars", Files(new()
        {
            ["STAR_BASE.csv"] = "STAR_COMPUTER_CODE,STAR_NAME\nBBB.FRDMM6,FREDDIE MAC SIX\n",
            ["STAR_RTE.csv"] = "STAR_COMPUTER_CODE,ROUTE_PORTION_TYPE,ROUTE_NAME,TRANSITION_COMPUTER_CODE,POINT_SEQ,POINT,POINT_TYPE\n" +
                "BBB.FRDMM6,TRANSITION,BBB TRANSITION,BBB.FRDMM6,10,BBB,NAVAID\n" +
                "BBB.FRDMM6,BODY,FRDMM6,,20,AAA,FIX\n" +
                "BBB.FRDMM6,BODY,FRDMM6,,10,BBB,NAVAID\n",
        }), Loc, "c");
        Assert.Empty(t.Missing);
        Assert.Equal(3, t.Rows.Count);
        Assert.All(t.Rows, r => Assert.Equal("FRDMM6", r[0]));
        Assert.Equal("1", t.Rows[0][1]); // the body first
        Assert.Equal("BBB", t.Rows[0][6]); // in point order
        Assert.Equal("AAA", t.Rows[1][6]);
        Assert.Equal("2", t.Rows[2][1]);
        Assert.StartsWith("FREDDIE MAC SIX", t.Rows[0][7]);
    }

    [Fact]
    public void LocIdJoinsAirportsAndNavaidsSorted()
    {
        var t = NfdcTables.Build("locid", Files(new()
        {
            ["APT_BASE.csv"] = "ARPT_ID,ARPT_NAME,SITE_TYPE_CODE,CITY,STATE_CODE,RESP_ARTCC_ID\nDCA,REAGAN NATIONAL,A,ARLINGTON,VA,ZDC\n",
            ["NAV_BASE.csv"] = "NAV_ID,NAME,NAV_TYPE,CITY,STATE_CODE,ARTCC_ID\nAML,ARMEL,VORTAC,WASHINGTON,DC,ZDC\n",
        }), Loc, "c");
        Assert.Equal(new[] { "AML", "DCA" }, t.Rows.Select(r => r[0]));
        Assert.Equal("REAGAN NATIONAL AIRPORT", t.Rows[1][1]);
        Assert.Equal("ARLINGTON, VA", t.Rows[1][2]);
    }
}
