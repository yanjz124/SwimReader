using Xunit;

namespace SwimServer.Tests;

public class FdioStripsTests
{
    private static readonly DateTime T0 = new(2026, 12, 20, 18, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void PrintRoute_splits_dots_drops_origin_and_ete()
    {
        Assert.Equal("CVG285010 JHW Q82 PONCT JFUND2 KBOS",
            FdioStrips.PrintRoute("KBNA./.CVG285010..JHW.Q82.PONCT.JFUND2.KBOS/2221", "KBNA", keepOrigin: false)
                .Replace("./. ", ""));
        Assert.Equal("KBNA ./. CVG285010 JHW Q82 PONCT JFUND2 KBOS",
            FdioStrips.PrintRoute("KBNA./.CVG285010..JHW.Q82.PONCT.JFUND2.KBOS/2221", "KBNA", keepOrigin: true));
    }

    [Theory]
    [InlineData("A320", "L", "F/A320/L")]   // owner's photo
    [InlineData("E55P", "L", "H/E55P/L")]   // owner's photo
    [InlineData("e75s", "l", "G/E75S/L")]
    [InlineData("A320", null, "F/A320")]
    [InlineData("ZZZZ", "L", "ZZZZ/L")]     // not in JO 7360.1: no category is guessed
    [InlineData(null, "L", "")]
    public void TermType_leads_with_the_cwt_category(string? type, string? equip, string expected) =>
        Assert.Equal(expected, FdioStrips.TermType(type, equip));

    [Fact]
    public void PrintRoute_drops_origin_by_lid_and_collapses_repeats()
    {
        Assert.Equal("FOLZZ3 ALYRA ROWSY KJFK", FdioStrips.PrintRoute("MIA..FOLZZ3..ALYRA..ALYRA..ROWSY..KJFK", "KMIA", false));
        Assert.Equal("", FdioStrips.PrintRoute(null, "KMIA", false));
    }

    [Theory]
    [InlineData(33000.0, "330")]
    [InlineData(5000.0, "050")]
    [InlineData(2800.0, "028")]
    [InlineData(null, "")]
    [InlineData(0.0, "")]
    public void Hundreds_is_three_digits(double? ft, string want) => Assert.Equal(want, FdioStrips.Hundreds(ft));

    [Fact]
    public void Strip_prints_lead_minutes_before_its_event_and_stays_an_hour()
    {
        var p = T0.AddMinutes(40);
        var at = FdioStrips.PrintAt(p, 30);
        Assert.Equal(T0.AddMinutes(10), at);
        Assert.True(FdioStrips.InWindow(at, p, T0));
        Assert.True(FdioStrips.InWindow(at, p, p.AddMinutes(59)));
        Assert.False(FdioStrips.InWindow(at, p, p.AddMinutes(61)));
        // Far-future strips are not returned at all.
        var far = T0.AddHours(6);
        Assert.False(FdioStrips.InWindow(FdioStrips.PrintAt(far, 30), far, T0));
        // The lead is clamped.
        Assert.Equal(p.AddMinutes(-FdioStrips.MaxLeadMin), FdioStrips.PrintAt(p, 999));
    }

    private static List<FdioStrips.Fix> Route() =>
        FdioStrips.RouteFixes(new[]
        {
            new TfmsRouteFix { Name = "KIAD", SequenceNumber = 1, ElapsedTime = 0 },
            new TfmsRouteFix { Name = "JERES", SequenceNumber = 2, ElapsedTime = 600 },
            new TfmsRouteFix { Name = "nottm", SequenceNumber = 3, ElapsedTime = 1500 },
            new TfmsRouteFix { Name = "NOTTM", SequenceNumber = 4, ElapsedTime = 1500 },
            new TfmsRouteFix { Name = "UNTIMED", SequenceNumber = 5 },
            new TfmsRouteFix { Name = "SPA", SequenceNumber = 6, ElapsedTime = 3000 },
            new TfmsRouteFix { Name = "KATL", SequenceNumber = 7, ElapsedTime = 5400 },
        }, T0);

    [Fact]
    public void RouteFixes_resolves_times_and_drops_repeats()
    {
        var r = Route();
        Assert.Equal(new[] { "KIAD", "JERES", "NOTTM", "UNTIMED", "SPA", "KATL" }, r.Select(f => f.Name));
        Assert.Equal(T0.AddMinutes(25), r[2].At);
        Assert.Null(r[3].At);
    }

    [Fact]
    public void PostedFix_is_first_timed_fix_inside_the_sector()
    {
        var (prev, posted, next) = FdioStrips.PostedFix(Route(), T0.AddMinutes(20), T0.AddMinutes(45));
        Assert.Equal("NOTTM", posted!.Name);
        Assert.Equal("JERES", prev!.Name);
        Assert.Equal("SPA", next!.Name);
    }

    [Fact]
    public void PostedFix_falls_back_to_the_fix_before_entry()
    {
        // No timed fix between 30 and 45 min: the strip posts at the last one before entry.
        var (_, posted, next) = FdioStrips.PostedFix(Route(), T0.AddMinutes(30), T0.AddMinutes(45));
        Assert.Equal("NOTTM", posted!.Name);
        Assert.Equal("SPA", next!.Name);
        var none = FdioStrips.PostedFix(Route(), T0.AddMinutes(-30), T0.AddMinutes(-20));
        Assert.Null(none.Posted);
    }

    [Fact]
    public void ArrivalCoord_uses_the_arrival_fix_else_the_destination()
    {
        var r = Route();
        var (prev, coord) = FdioStrips.ArrivalCoord(r, "SPA", null, "KATL", T0.AddMinutes(90));
        Assert.Equal("SPA", coord.Name);
        Assert.Equal(T0.AddMinutes(50), coord.At);
        Assert.Equal("UNTIMED", prev!.Name);

        var (p2, c2) = FdioStrips.ArrivalCoord(r, null, null, "KATL", T0.AddMinutes(90));
        Assert.Equal("ATL", c2.Name);
        Assert.Equal(T0.AddMinutes(90), c2.At);
        Assert.Equal("SPA", p2!.Name);

        var (_, c3) = FdioStrips.ArrivalCoord(r, "SPA", T0.AddMinutes(52), "KATL", null);
        Assert.Equal(T0.AddMinutes(52), c3.At);
    }

    [Fact]
    public void Overflight_starts_at_the_first_timed_fix_inside_and_runs_to_the_exit()
    {
        var r = Route();   // KIAD JERES NOTTM UNTIMED SPA KATL
        var inside = new HashSet<string> { "NOTTM", "UNTIMED" };
        var o = FdioStrips.Overflight(r, inside.Contains);
        Assert.NotNull(o);
        var (prev, coord, through) = o!.Value;
        Assert.Equal("JERES", prev!.Name);
        Assert.Equal("NOTTM", coord.Name);
        Assert.Equal(T0.AddMinutes(25), coord.At);
        Assert.Equal(new[] { "NOTTM", "UNTIMED", "SPA" }, through);

        // Only an untimed fix inside: no time to print, so no strip.
        Assert.Null(FdioStrips.Overflight(r, n => n == "UNTIMED"));
        Assert.Null(FdioStrips.Overflight(r, _ => false));
    }

    [Fact]
    public void NextCenter_is_the_center_after_this_one()
    {
        var c = new (string, int?)[] { ("ZMA", 0), ("KZJX", 1800), ("ZDC", 4000), ("ZNY", 6000) };
        Assert.Equal("ZDC", FdioStrips.NextCenter(c, "ZJX"));
        Assert.Equal("ZNY", FdioStrips.NextCenter(c, "ZDC"));
        Assert.Null(FdioStrips.NextCenter(c, "ZNY"));
        Assert.Null(FdioStrips.NextCenter(c, "ZOB"));
        Assert.Null(FdioStrips.NextCenter(null, "ZDC"));
    }

    [Fact]
    public void Revision_counts_amendments_only()
    {
        var key = FdioStrips.KeyOf("dep", "TEST" + Guid.NewGuid().ToString("N"), "KIAD", "KATL");
        var a = FdioStrips.Signature("B738/L", "2341", 450, "350", "", "JERES SPA KATL", null);
        var b = FdioStrips.Signature("B738/L", "2341", 450, "370", "", "JERES SPA KATL", null);
        Assert.Equal(1, FdioStrips.Revision(key, a, T0));
        Assert.Equal(1, FdioStrips.Revision(key, a, T0.AddMinutes(1)));
        Assert.Equal(2, FdioStrips.Revision(key, b, T0.AddMinutes(2)));
        Assert.Equal(3, FdioStrips.Revision(key, a, T0.AddMinutes(3)));
    }

    [Fact]
    public void SurfaceBeacon_takes_a_fresh_discrete_code()
    {
        Assert.Equal("4521", Sb([Leg("4521", T0.AddSeconds(-5))]));
        Assert.Null(Sb([Leg("4521", T0.AddSeconds(-90))]));   // stale
        Assert.Null(Sb([Leg("1200", T0)]));                    // VFR, not assigned
        Assert.Null(Sb([Leg("2000", T0)]));                    // non-discrete block code
        Assert.Null(Sb([Leg("4529", T0)]));                    // not octal
        Assert.Equal("3312", Sb([Leg("1200", T0), Leg("3312", T0.AddSeconds(-20))]));
    }

    private static FdioStrips.SurfaceTrack Leg(string sq, DateTime seen, string dep = "KATL", string dest = "KMCO") =>
        new(sq, seen, null, dep, dest);
    private static string? Sb(FdioStrips.SurfaceTrack[] t) => FdioStrips.SurfaceBeacon(t, T0, "KATL", "KMCO", "G1");

    [Fact]
    public void SurfaceBeacon_takes_only_this_leg()
    {
        // The inbound leg taxiing in under the same callsign (MCO-ATL) never gives its code.
        Assert.Null(Sb([Leg("4521", T0, "KMCO", "KATL")]));
        Assert.Null(Sb([Leg("4521", T0, "KATL", "KBOS")]));                 // another leg out of ATL
        Assert.Null(Sb([new("4521", T0)]));                                 // says nothing: not used
        Assert.Equal("4521", Sb([new("4521", T0, "G1")]));                  // the flight's own GUFI
        Assert.Equal("4521", Sb([Leg("4521", T0, "ATL", "MCO")]));          // FAA ids match ICAO
    }

    [Fact]
    public void ALateBeaconCodeIsNotANewRevision()
    {
        var key = "late-beacon-" + Guid.NewGuid();
        var blank = FdioStrips.Signature("B738/L", null, 450, "350", "", "JERES SPA KATL", null);
        var coded = FdioStrips.Signature("B738/L", "2341", 450, "350", "", "JERES SPA KATL", null);
        var recoded = FdioStrips.Signature("B738/L", "5512", 450, "350", "", "JERES SPA KATL", null);
        Assert.Equal(1, FdioStrips.Revision(key, blank, T0));
        Assert.Equal(1, FdioStrips.Revision(key, coded, T0.AddMinutes(1)));    // filled in, same strip
        Assert.Equal(2, FdioStrips.Revision(key, recoded, T0.AddMinutes(2)));  // a changed code is an amendment
        Assert.False(FdioStrips.BeaconFilledIn(blank,
            FdioStrips.Signature("B738/L", "2341", 450, "370", "", "JERES SPA KATL", null)));
    }

    [Fact]
    public void KeyOf_is_stable_and_case_blind()
    {
        Assert.Equal(FdioStrips.KeyOf("dep", "AAL1", "KDFW"), FdioStrips.KeyOf("DEP", "aal1", "kdfw"));
        Assert.NotEqual(FdioStrips.KeyOf("dep", "AAL1", "KDFW"), FdioStrips.KeyOf("arr", "AAL1", "KDFW"));
        Assert.Equal(16, FdioStrips.KeyOf("x").Length);
    }

    [Theory]
    [InlineData("KDCA", "DCA", true)]
    [InlineData("DCA", "dca", true)]
    [InlineData("PANC", "ANC", false)]
    [InlineData(null, "DCA", false)]
    public void SameAirport_strips_only_a_leading_K(string? a, string b, bool same) =>
        Assert.Equal(same, FdioStrips.SameAirport(a, b));

    private static FdioStrips.TdlsMsg Pdc(DateTime t, string? bcn, string? body = null, string? dest = "KMKE") =>
        new("CPDLC", t, bcn, body, dest, null);

    [Fact]
    public void PdcBeacon_takes_the_newest_clearance_code()
    {
        var msgs = new[] { Pdc(T0.AddMinutes(-90), "1111"), Pdc(T0.AddMinutes(-20), "5315") };
        Assert.Equal("5315", FdioStrips.PdcBeacon(msgs, "SKW5196", "KMKE", T0));
    }

    [Fact]
    public void PdcBeacon_reads_the_body_when_the_element_is_missing()
    {
        var msgs = new[] { Pdc(T0.AddMinutes(-20), null, "001 SKW5196 5315 KMKE E75L/L P1145 ...") };
        Assert.Equal("5315", FdioStrips.PdcBeacon(msgs, "SKW5196", "KMKE", T0));
        Assert.Null(FdioStrips.PdcBeacon(msgs, "SKW9999", "KMKE", T0));
    }

    [Fact]
    public void PdcBeacon_skips_other_legs_and_old_clearances()
    {
        // Wrong destination, too old, or followed by a takeoff (an earlier leg's clearance).
        Assert.Null(FdioStrips.PdcBeacon(new[] { Pdc(T0.AddMinutes(-20), "5315", dest: "KORD") }, "SKW5196", "KMKE", T0));
        Assert.Null(FdioStrips.PdcBeacon(new[] { Pdc(T0.AddHours(-7), "5315") }, "SKW5196", "KMKE", T0));
        var used = new[] { Pdc(T0.AddMinutes(-120), "5315"), new FdioStrips.TdlsMsg("DEPART", T0.AddMinutes(-80), null, null, null, T0.AddMinutes(-85)) };
        Assert.Null(FdioStrips.PdcBeacon(used, "SKW5196", "KMKE", T0));
        Assert.Equal("5315", FdioStrips.PdcBeacon(new[] { Pdc(T0.AddMinutes(-20), "5315", dest: "MKE") }, "SKW5196", "KMKE", T0));
    }

    [Fact]
    public void PdcBeacon_must_be_this_legs_clearance()
    {
        // No destination anywhere on the clearance, or on the flight: cannot be shown to be this leg.
        Assert.Null(FdioStrips.PdcBeacon(new[] { Pdc(T0.AddMinutes(-20), "5315", dest: null) }, "SKW5196", "KMKE", T0));
        Assert.Null(FdioStrips.PdcBeacon(new[] { Pdc(T0.AddMinutes(-20), "5315") }, "SKW5196", null, T0));
        // The body names the destination when the element is missing.
        Assert.Equal("5315", FdioStrips.PdcBeacon(new[] { Pdc(T0.AddMinutes(-20), "5315", "001 SKW5196 5315 KMKE E75L/L P1145", null) },
            "SKW5196", "KMKE", T0));
        Assert.Null(FdioStrips.PdcBeacon(new[] { Pdc(T0.AddMinutes(-20), "5315", "001 SKW5196 5315 KORD E75L/L P1145", null) },
            "SKW5196", "KMKE", T0));
        // Same route, another day or leg: too far from this flight's proposed time.
        var p = T0.AddHours(4);
        Assert.Null(FdioStrips.PdcBeacon(new[] { Pdc(T0.AddMinutes(-20), "5315") }, "SKW5196", "KMKE", T0, p));
        Assert.Equal("5315", FdioStrips.PdcBeacon(new[] { Pdc(T0.AddMinutes(-20), "5315") }, "SKW5196", "KMKE", T0, T0.AddMinutes(10)));
    }

    [Theory]
    [InlineData("|ADSB", "ADSB")]
    [InlineData("TCAS|ADSB ", "TCAS ADSB")]
    [InlineData("|", null)]
    public void RemarksPrintWithoutPipes(string raw, string? want) =>
        Assert.Equal(want, FdioStrips.CleanRemarks(raw));
}
