namespace SwimServer.Tests;

/// <summary>
/// The EDCT outcome recorder and the RT-FSA style compliance report. Every rule here renders as a
/// plausible percentage when wrong, so the tests pin them: compliance is measured against the CTD
/// held AT DEPARTURE (not the first or the latest EDCT), the window is two-sided and inclusive,
/// international and undeparted flights are left out, a departed flight SFDPS keeps showing is
/// recorded once, and copies of one leg merge.
/// </summary>
public class ComplianceTests
{
    private static readonly DateTime T0 = new(2026, 12, 19, 14, 0, 0, DateTimeKind.Utc);

    private static string TempDir()
    {
        var d = Path.Combine(Path.GetTempPath(), "ctltest-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(d);
        return d;
    }

    private static CtlOutcomeRecorder Rec(string? dir = null) =>
        new(dir ?? TempDir(), lid => lid switch
        {
            "DCA" or "ATL" or "SFO" or "ORD" => (lid == "ATL" ? "ZTL" : lid == "SFO" ? "ZOA" : lid == "ORD" ? "ZAU" : "ZDC", true),
            _ => (null, false),
        });

    private static CtlSample S(string aid, DateTime edct, DateTime? atd = null, string dep = "KATL", string apt = "KSFO", string? fca = null) =>
        new(aid, dep, apt, "B738", edct, atd, null, "ACTIVE", fca);

    // ── recorder ─────────────────────────────────────────────────────────────

    [Fact]
    public void Ctd_IsTheEdctHeldAtDeparture_NotTheFirstOrALaterOne()
    {
        var r = Rec();
        r.Observe(new[] { S("DAL1", T0.AddMinutes(60)) }, T0);
        r.Observe(new[] { S("DAL1", T0.AddMinutes(90)) }, T0.AddMinutes(1));          // revised
        r.Observe(new[] { S("DAL1", T0.AddMinutes(90), T0.AddMinutes(92)) }, T0.AddMinutes(93));
        r.Observe(new[] { S("DAL1", T0.AddMinutes(120), T0.AddMinutes(92)) }, T0.AddMinutes(94)); // amended after takeoff
        var o = r.TakeSettled(T0.AddMinutes(94) + CtlOutcomeRecorder.SettleAfter).Single();
        Assert.Equal(T0.AddMinutes(90), o.Ctd);
        Assert.True(o.CtdPre);
        Assert.Equal(2, o.Edcts);
        Assert.Equal(T0.AddMinutes(60), o.EdctFirst);
        Assert.Equal(T0.AddMinutes(92), o.Atd);
        Assert.Equal("ATL", o.Dep);
        Assert.Equal("ZTL", o.Dctr);
        Assert.False(o.Intl);
    }

    [Fact]
    public void FirstSeenAirborne_KeepsThatEdct_ButFlagsIt()
    {
        var r = Rec();
        r.Observe(new[] { S("DAL2", T0, T0.AddMinutes(3)) }, T0.AddMinutes(4));
        var o = r.TakeSettled(T0.AddMinutes(4) + CtlOutcomeRecorder.SettleAfter).Single();
        Assert.Equal(T0, o.Ctd);
        Assert.False(o.CtdPre);
    }

    [Fact]
    public void AnEdctRevisedAfterTakeoffButBeforeTheDepartureMessage_IsNotTheOneHeld()
    {
        var r = Rec();
        r.Observe(new[] { S("DAL359", T0.AddMinutes(10)) }, T0);
        // Took off at +12; revised at +14; SFDPS says it departed at +15.
        r.Observe(new[] { S("DAL359", T0.AddMinutes(40)) }, T0.AddMinutes(14));
        r.Observe(new[] { S("DAL359", T0.AddMinutes(40), T0.AddMinutes(12)) with { Held = true } }, T0.AddMinutes(15));
        var o = r.TakeSettled(T0.AddMinutes(15) + CtlOutcomeRecorder.SettleAfter).Single();
        Assert.Equal(T0.AddMinutes(10), o.Ctd);
        Assert.True(o.CtdPre);
        Assert.Null(o.Steps);
    }

    [Fact]
    public void AnEdctFirstSeenAfterTakeoffIsLeftOut_UnlessSfdpsHeldItToTheDepartureMessage()
    {
        var r = Rec();
        r.Observe(new[] { S("DAL7", T0, T0.AddMinutes(3)), S("DAL8", T0, T0.AddMinutes(3)) with { Held = true } }, T0.AddMinutes(4));
        var done = r.TakeSettled(T0.AddMinutes(4) + CtlOutcomeRecorder.SettleAfter);
        Assert.False(done.Single(o => o.Aid == "DAL7").CtdPre);
        Assert.True(done.Single(o => o.Aid == "DAL8").CtdPre);
        var rep = ComplianceReport.Build(done, Array.Empty<CtlOutcome>(), new ComplianceReport.Query(), T0.AddHours(1));
        Assert.Equal(2, rep.Departed);
        Assert.Equal(1, rep.Measured);
        Assert.Equal(1, rep.CtdAfterDep);
    }

    [Fact]
    public void ADepartedFlightIsSampledOnTheEdctItLeftWith()
    {
        var f = new FlightState { Callsign = "ASA17", Origin = "KEWR", Destination = "KSEA" };
        f.SetRunwayTimes(null, "2026-12-22T00:43:00Z");
        f.SetRunwayTimes("2026-12-22T01:02:00Z", null);
        var s = Assert.Single(CtlOutcomeRecorder.FromFlights(new[] { f }, null, null));
        Assert.Equal(new DateTime(2026, 12, 22, 0, 43, 0, DateTimeKind.Utc), s.Edct);
        Assert.True(s.Held);
        Assert.NotNull(s.Atd);
    }

    [Fact]
    public void Settles_OnlyAfterDepartureHasStood_OrTheFlightIsGone()
    {
        var r = Rec();
        r.Observe(new[] { S("DAL3", T0.AddMinutes(30), T0.AddMinutes(31)), S("DAL4", T0.AddMinutes(60)) }, T0.AddMinutes(32));
        Assert.Empty(r.TakeSettled(T0.AddMinutes(40)));
        // DAL4 keeps being seen on the ground; DAL3 is settled 20 min after its departure appeared.
        r.Observe(new[] { S("DAL4", T0.AddMinutes(60)) }, T0.AddMinutes(51));
        var done = r.TakeSettled(T0.AddMinutes(52));
        Assert.Equal("DAL3", Assert.Single(done).Aid);
        // DAL4 vanishes from SFDPS (cancelled / purged): closed with no departure.
        var gone = r.TakeSettled(T0.AddMinutes(51) + CtlOutcomeRecorder.SettleAfter);
        Assert.Null(Assert.Single(gone).Atd);
    }

    [Fact]
    public void ADepartedLegSfdpsStillHolds_IsNotRecordedTwice()
    {
        var r = Rec();
        r.Observe(new[] { S("DAL5", T0, T0.AddMinutes(2)) }, T0.AddMinutes(3));
        Assert.Single(r.TakeSettled(T0.AddMinutes(3) + CtlOutcomeRecorder.SettleAfter));
        // SFDPS keeps the departed record (and a sibling copy without the departure) for up to an hour.
        r.Observe(new[] { S("DAL5", T0, T0.AddMinutes(2)), S("DAL5", T0) }, T0.AddMinutes(40));
        Assert.Equal(0, r.OpenCount);
        // Tomorrow's flight of the same number is a new record.
        r.Observe(new[] { S("DAL5", T0.AddDays(1)) }, T0.AddMinutes(41).AddHours(13));
        Assert.Equal(1, r.OpenCount);
    }

    [Fact]
    public void UnknownOrigin_IsInternational()
    {
        var r = Rec();
        r.Observe(new[] { S("ACA7", T0, T0, dep: "CYYZ", apt: "KORD") }, T0.AddMinutes(1));
        var o = r.TakeSettled(T0.AddHours(1)).Single();
        Assert.True(o.Intl);
        Assert.Null(o.Dctr);
    }

    [Fact]
    public void Tick_WritesByCtdDay_AndReadsBack()
    {
        var dir = TempDir();
        var r = Rec(dir);
        var late = new DateTime(2026, 12, 19, 23, 58, 0, DateTimeKind.Utc);
        r.Tick(new[] { S("DAL6", late, late.AddMinutes(10)) }, late.AddMinutes(11));
        r.Tick(Array.Empty<CtlSample>(), late.AddMinutes(11) + CtlOutcomeRecorder.SettleAfter);
        Assert.Equal(new[] { "2026-12-19" }, r.Days(7));
        var back = r.Read(r.Days(7)).Single();
        Assert.Equal(late, back.Ctd);
        Assert.Equal(late.AddMinutes(10), back.Atd);
    }

    [Fact]
    public void PendingSurvivesARestart()
    {
        var dir = TempDir();
        var r = Rec(dir);
        r.Observe(new[] { S("DAL8", T0.AddMinutes(60)) }, T0);
        r.SavePending(dir);
        var r2 = Rec(dir);
        r2.LoadPending(dir);
        r2.Observe(new[] { S("DAL8", T0.AddMinutes(60), T0.AddMinutes(70)) }, T0.AddMinutes(71));
        var o = r2.TakeSettled(T0.AddMinutes(71) + CtlOutcomeRecorder.SettleAfter).Single();
        Assert.True(o.CtdPre);
        Assert.Equal(T0, o.First);
    }

    // ── sampling from SFDPS ──────────────────────────────────────────────────

    private static FlightState F(string gufi, string cs, string? edct, string? atd, string origin = "KATL", string dest = "KSFO") => new()
    {
        Gufi = gufi, Callsign = cs, Origin = origin, Destination = dest, AircraftType = "A321",
        EdctTime = edct, ActualDepartureTime = atd, FlightStatus = "ACTIVE",
    };

    [Fact]
    public void FromFlights_MergesCopiesOfOneLeg_AndSkipsFlightsWithNoEdct()
    {
        var e = T0.ToString("o");
        var flights = new[]
        {
            F("g1", "DAL9", e, null),
            F("g2", "DAL9", e, T0.AddMinutes(4).ToString("o")),   // another center's copy has the departure
            F("g3", "DAL10", null, null),
            F("g4", "DAL11", e, null, dest: "KORD"),
        };
        var s = CtlOutcomeRecorder.FromFlights(flights, null, cs => cs == "DAL11" ? "FCA_ORD" : null);
        Assert.Equal(2, s.Count);
        var d9 = s.Single(x => x.Aid == "DAL9");
        Assert.Equal(T0.AddMinutes(4), d9.Atd);
        Assert.Equal("ATL", d9.Dep);
        Assert.Equal("FCA_ORD", s.Single(x => x.Aid == "DAL11").Fca);
    }

    [Fact]
    public void FromFlights_FallsBackToTfmsForTheDepartureTime()
    {
        var s = CtlOutcomeRecorder.FromFlights(new[] { F("g1", "DAL12", T0.ToString("o"), null) },
            (cs, dep) => cs == "DAL12" && dep == "ATL" ? T0.AddMinutes(7) : null, null);
        Assert.Equal(T0.AddMinutes(7), s.Single().Atd);
    }

    // ── report ───────────────────────────────────────────────────────────────

    private static CtlOutcome O(string aid, double? diffMin, string dep = "ATL", string apt = "SFO", string? dctr = "ZTL",
                                bool intl = false, string? fca = null, bool pre = true)
    {
        return new CtlOutcome
        {
            Aid = aid, Dep = dep, Apt = apt, Dctr = dctr, Intl = intl, Fca = fca, CtdPre = pre,
            Ctd = T0, Atd = diffMin is { } d ? T0.AddMinutes(d) : null, First = T0.AddHours(-2), Last = T0,
        };
    }

    [Fact]
    public void Window_IsTwoSidedAndInclusive()
    {
        var r = ComplianceReport.Build(new[]
        {
            O("A1", -5), O("A2", 5), O("A3", -6), O("A4", 6), O("A5", 0),
        }, Array.Empty<CtlOutcome>(), new ComplianceReport.Query(), T0);
        Assert.Equal(5, r.Measured);
        Assert.Equal(3, r.Compliant);
        Assert.Equal(1, r.EarlyCount);
        Assert.Equal(1, r.LateCount);
        Assert.Equal(60.0, r.CompliantPct);
        Assert.Equal(new[] { "A3", "A4" }, r.Flights.Select(f => f.Aid).OrderBy(x => x));
    }

    [Fact]
    public void Window_CanBeChanged()
    {
        var r = ComplianceReport.Build(new[] { O("A1", -8), O("A2", 12) }, Array.Empty<CtlOutcome>(),
            new ComplianceReport.Query(Early: 10, Late: 15), T0);
        Assert.Equal(2, r.Compliant);
    }

    [Fact]
    public void International_AndUndeparted_AreLeftOut_ButCounted()
    {
        var r = ComplianceReport.Build(new[] { O("A1", 0), O("ACA1", 30, dep: "CYYZ", dctr: null, intl: true), O("A3", null) },
            Array.Empty<CtlOutcome>(), new ComplianceReport.Query(), T0);
        Assert.Equal(3, r.Controlled);
        Assert.Equal(2, r.Departed);
        Assert.Equal(1, r.Measured);
        Assert.Equal(1, r.Intl);
        Assert.Equal(1, r.NoDeparture);
    }

    [Fact]
    public void Groups_ByCenterOriginCarrierElementAndHour()
    {
        var r = ComplianceReport.Build(new[]
        {
            O("DAL1", 0), O("DAL2", 20), O("N123AB", -9, dep: "DCA", dctr: "ZDC"), O("UAL3", 1, apt: "EWR", fca: "FCA_A08"),
        }, Array.Empty<CtlOutcome>(), new ComplianceReport.Query(), T0);
        var ztl = r.ByDctr.Single(x => x.Key == "ZTL");
        Assert.Equal((3, 2, 0, 1), (ztl.Measured, ztl.Compliant, ztl.Early, ztl.Late));
        Assert.Equal(1, r.ByCarrier.Single(x => x.Key == "GA/OTHER").Early);
        Assert.Equal(2, r.ByCarrier.Single(x => x.Key == "DAL").Measured);
        Assert.Contains(r.ByElement, x => x.Key == "FCA_A08");
        Assert.Equal(1, r.Afp);
        // By departure hour (RT-FSA groups by it): N123AB left at 1351.
        Assert.Equal(3, r.ByHour[14].Measured);
        Assert.Equal(1, r.ByHour[13].Measured);
    }

    [Fact]
    public void Filters_MatchElementByDestinationOrFca()
    {
        var all = new[] { O("A1", 0, apt: "SFO"), O("A2", 0, apt: "EWR", fca: "FCA_A08"), O("A3", 0, dep: "ORD", apt: "BOS", dctr: "ZAU") };
        int N(ComplianceReport.Query q) => ComplianceReport.Build(all, Array.Empty<CtlOutcome>(), q, T0).Measured;
        Assert.Equal(1, N(new(Apt: "KSFO")));
        Assert.Equal(1, N(new(Apt: "FCA_A08")));
        Assert.Equal(1, N(new(Dctr: "ZAU")));
        Assert.Equal(1, N(new(Dep: "KORD")));
    }

    [Fact]
    public void OpenFlights_DepartedCountNow_OnTheGroundPastTheWindowAreOverdue()
    {
        var open = new[]
        {
            O("A1", 2),                                         // departed, not yet settled: measured
            new CtlOutcome { Aid = "A2", Dep = "ATL", Apt = "SFO", Ctd = T0.AddMinutes(-20), CtdPre = true },
            new CtlOutcome { Aid = "A3", Dep = "ATL", Apt = "SFO", Ctd = T0.AddMinutes(-3), CtdPre = true },
        };
        var r = ComplianceReport.Build(Array.Empty<CtlOutcome>(), open, new ComplianceReport.Query(), T0);
        Assert.Equal(1, r.Measured);
        var od = Assert.Single(r.Overdue);
        Assert.Equal("A2", od.Aid);
        Assert.Equal(20.0, od.DiffMin);
    }

    [Fact]
    public void Times_AreComparedToTheWholeMinute()
    {
        // 1405:30 against a 1400 CTD is +5 (ADL times carry no seconds); 1354:30 is -6.
        var r = ComplianceReport.Build(new[] { O("A1", 5.5), O("A2", -5.5) }, Array.Empty<CtlOutcome>(),
            new ComplianceReport.Query(), T0);
        Assert.Equal(1, r.Compliant);
        Assert.Equal(1, r.EarlyCount);
        Assert.Equal(-6.0, Assert.Single(r.Flights).DiffMin);
    }

    // ── ground stops (RT-FSA 9.0, "How RT-FSA Measures Compliance") ──────────

    private static readonly DateTime GsStart = T0.AddMinutes(-60), GsEnd = T0.AddMinutes(-1);

    /// <summary>A GS flight: the stop ran GsStart..GsEnd and assigned CTD = end + 1 = T0.</summary>
    private static CtlOutcome Gs(string aid, double diffMin, DateTime? ctd = null)
    {
        var o = O(aid, null);
        o.Ctl = "GS";
        o.GsCtd = T0;
        o.GsStart = GsStart;
        o.GsEnd = GsEnd;
        o.Ctd = ctd ?? T0;
        o.Atd = T0.AddMinutes(diffMin);
        return o;
    }

    [Fact]
    public void GroundStop_IsCompliantAtOrAfterItsCtd_WithNoLateBound()
    {
        var r = ComplianceReport.Build(new[] { Gs("G1", 0), Gs("G2", 95), Gs("G3", -1) },
            Array.Empty<CtlOutcome>(), new ComplianceReport.Query(), T0);
        Assert.Equal(3, r.Gs);
        Assert.Equal(2, r.Compliant);
        Assert.Equal(1, r.EarlyCount);
        Assert.Equal(0, r.LateCount);
        var f = Assert.Single(r.Flights);
        Assert.Equal("GS", f.Ctl);
        Assert.True(f.GsRule);
    }

    [Fact]
    public void GroundStop_SubstitutionInsideTheStop_IsStillMeasuredOnTheStopsCtd()
    {
        // The airline moved it to a CTD inside the stop; it left 40 min after that, which is still
        // after the stop's CTD: compliant.
        var r = ComplianceReport.Build(new[] { Gs("G1", 10, ctd: T0.AddMinutes(-30)) },
            Array.Empty<CtlOutcome>(), new ComplianceReport.Query(), T0);
        Assert.Equal(1, r.Compliant);
    }

    [Fact]
    public void GroundStop_UpdateOutsideTheStop_IsMeasuredOnTheUpdateWithTheWindow()
    {
        // An EDCT update to 1430 (after the stop): measured against 1430 with (-5,5), still shows GS.
        var r = ComplianceReport.Build(new[] { Gs("G1", 45, ctd: T0.AddMinutes(30)), Gs("G2", 32, ctd: T0.AddMinutes(30)) },
            Array.Empty<CtlOutcome>(), new ComplianceReport.Query(), T0);
        Assert.Equal(1, r.Compliant);
        Assert.Equal(1, r.LateCount);
        var f = Assert.Single(r.Flights);
        Assert.Equal("GS", f.Ctl);
        Assert.False(f.GsRule);
        Assert.True(f.GsUpdate);
        Assert.Equal(15.0, f.DiffMin);
    }

    [Fact]
    public void GroundStop_FlightsOnTheGround_AreNeverOverdue()
    {
        var g = Gs("G1", 0);
        g.Atd = null;
        var r = ComplianceReport.Build(Array.Empty<CtlOutcome>(), new[] { g }, new ComplianceReport.Query(), T0.AddHours(3));
        Assert.Empty(r.Overdue);
    }

    [Fact]
    public void Recorder_TakesTheControlTypeFromTheCtdItHeld()
    {
        var r = Rec();
        // Held in a ground stop, then given a later EDCT no program explains (an update): stays GS
        // and keeps the stop's CTD for the ground stop rule.
        r.Observe(new[] { S("DAL20", T0) with { Ctl = "GS", GsStart = GsStart, GsEnd = GsEnd } }, T0.AddMinutes(-30));
        r.Observe(new[] { S("DAL20", T0.AddMinutes(30)) }, T0.AddMinutes(-20));
        r.Observe(new[] { S("DAL20", T0.AddMinutes(30), T0.AddMinutes(31)) }, T0.AddMinutes(32));
        var o = r.TakeSettled(T0.AddMinutes(32) + CtlOutcomeRecorder.SettleAfter).Single();
        Assert.Equal("GS", o.Ctl);
        Assert.Equal(T0, o.GsCtd);
        Assert.Equal(T0.AddMinutes(30), o.Ctd);
        // A flight on an FCA list is AFP, anything else GDP.
        r.Observe(new[] { S("DAL21", T0, fca: "FCA_A08"), S("DAL22", T0) }, T0);
        var open = r.OpenSnapshot();
        Assert.Equal("AFP", open.Single(x => x.Aid == "DAL21").Ctl);
        Assert.Equal("GDP", open.Single(x => x.Aid == "DAL22").Ctl);
    }

    [Fact]
    public void FromFlights_MarksAGroundStopsCtd()
    {
        var gsEnd = T0.AddMinutes(-1);
        var s = CtlOutcomeRecorder.FromFlights(new[] { F("g1", "DAL23", T0.ToString("o"), null) }, null, null,
            (apt, ctd) => apt == "SFO" && ctd == T0 ? (GsStart, gsEnd) : null);
        var x = s.Single();
        Assert.Equal("GS", x.Ctl);
        Assert.Equal(gsEnd, x.GsEnd);
    }

    // ── data anomalies (RT-FSA 9.0 Appendix B) ───────────────────────────────

    [Fact]
    public void DepartureTimeChangedAfterItWasReceived_IsAnAnomaly_AndLeftOut()
    {
        var r = Rec();
        r.Observe(new[] { S("DAL24", T0, T0.AddMinutes(2)) }, T0.AddMinutes(3));
        r.Observe(new[] { S("DAL24", T0, T0.AddMinutes(3)) }, T0.AddMinutes(4));     // within tolerance
        var ok = r.OpenSnapshot().Single();
        Assert.Null(ok.Anomaly);
        r.Observe(new[] { S("DAL24", T0, T0.AddMinutes(25)) }, T0.AddMinutes(26));
        var o = r.TakeSettled(T0.AddMinutes(3) + CtlOutcomeRecorder.SettleAfter).Single();
        Assert.NotNull(o.Anomaly);
        var rep = ComplianceReport.Build(new[] { o, O("A1", 0) }, Array.Empty<CtlOutcome>(), new ComplianceReport.Query(), T0);
        Assert.Equal(1, rep.Anomaly);
        Assert.Equal(1, rep.Measured);
    }

    // ── non-compliance reasons ───────────────────────────────────────────────

    [Fact]
    public void Reasons_RequireEveryField_AndTheLastOneShows()
    {
        var now = T0;
        var key = ComplianceReport.ReasonKey(O("DAL1", 20));
        Assert.NotNull(ComplianceReasons.Validate(key, "Volume", "x", "ZTL", "AB", now).Error);   // 8.x reason, not in 9.0
        Assert.NotNull(ComplianceReasons.Validate(key, "Weather", "", "ZTL", "AB", now).Error);
        Assert.NotNull(ComplianceReasons.Validate(key, "Weather", "x", "", "AB", now).Error);
        Assert.NotNull(ComplianceReasons.Validate(key, "Weather", "x", "ZTL", "", now).Error);
        Assert.NotNull(ComplianceReasons.Validate("nokey", "Weather", "x", "ZTL", "AB", now).Error);

        var dir = TempDir();
        var store = new ComplianceReasons(dir);
        store.Save(ComplianceReasons.Validate(key, "weather", "storms at ATL", "atl", "ab", now).Entry!);
        store.Save(ComplianceReasons.Validate(key, "Aircraft Operator", "late boarding", "A80", "CD", now.AddMinutes(5)).Entry!);
        var back = new ComplianceReasons(dir).For(key);
        Assert.Equal(2, back.Length);
        Assert.Equal("Weather", back[0].Reason);
        Assert.Equal("ATL", back[0].Facility);

        var r = ComplianceReport.Build(new[] { O("DAL1", 20) }, Array.Empty<CtlOutcome>(), new ComplianceReport.Query(), T0,
            reasons: store.For);
        var f = Assert.Single(r.Flights);
        Assert.Equal("Aircraft Operator", f.Reason);
        Assert.Equal("late boarding", f.Comments);
        Assert.Equal(2, f.Reasons);
    }

    [Theory]
    [InlineData(-31, 0)]
    [InlineData(-30, 1)]
    [InlineData(-5, 6)]
    [InlineData(0, 7)]
    [InlineData(59.9, 18)]
    [InlineData(60, 19)]
    public void Histogram_Bins(double d, int bin) => Assert.Equal(bin, ComplianceReport.Bin(d));
}
