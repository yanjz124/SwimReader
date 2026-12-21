namespace SwimServer.Tests;

/// <summary>
/// The what-if GDP's slot allocation. Every rule here renders as a plausible delay number when
/// wrong (a flight ordered by ETA instead of schedule, an airborne flight delayed, a ceiling that
/// still consumes the slot), so these are the only check that can see it.
/// </summary>
public class GdpModelTests
{
    static readonly DateTime Now = new(2026, 12, 20, 14, 0, 0, DateTimeKind.Utc);
    static readonly DateTime T0 = new(2026, 12, 20, 16, 0, 0, DateTimeKind.Utc);
    static readonly DateTime T1 = T0.AddHours(2);

    static GdpModel.Params P(params int[] rates) =>
        new(T0, T1, rates, 60, Now, 45, null, null, null);

    /// <summary>A proposed flight departing at etd with an en route time of ete minutes.</summary>
    static GdpModel.Flight F(string key, DateTime eta, int ete = 60, DateTime? orig = null,
                             bool air = false, string? ctr = "ZDC", double? dist = null) =>
        new(key, eta, eta.AddMinutes(-ete), orig, air, ctr, dist);

    [Fact]
    public void SlotsAreEvenlySpacedAtTheHourlyRate()
    {
        var s = GdpModel.Slots(T0, T1, new[] { 4, 2 });
        Assert.Equal(new[] { T0, T0.AddMinutes(15), T0.AddMinutes(30), T0.AddMinutes(45),
                             T0.AddMinutes(60), T0.AddMinutes(90) }, s);
    }

    [Fact]
    public void ARateOfZeroIsAStop()
    {
        var s = GdpModel.Slots(T0, T1, new[] { 0, 2 });
        Assert.All(s, t => Assert.True(t >= T0.AddHours(1)));
        Assert.Equal(2, s.Count);
    }

    [Fact]
    public void LastRateCarriesThroughTheRemainingHours()
    {
        Assert.Equal(6, GdpModel.Slots(T0, T0.AddHours(3), new[] { 2 }).Count);
    }

    /// <summary>Rationing is by SCHEDULE: a flight that was already late does not keep its place.</summary>
    [Fact]
    public void ControlledFlightsAreOrderedByOriginalArrivalNotEta()
    {
        // One slot an hour. "late" was scheduled for 16:00 (earlier) but is now estimated at
        // 16:05; "ontime" is scheduled for 16:10 and estimated at 16:00.
        var late = F("late", T0.AddMinutes(5), orig: T0);
        var ontime = F("ontime", T0, orig: T0.AddMinutes(10));
        var r = GdpModel.Run(new[] { ontime, late }, P(1));
        var a = r.Flights.ToDictionary(f => f.Key);
        Assert.Equal(T0.AddMinutes(60), a["late"].Cta);   // first free slot at or after its 16:05 ETA
        Assert.Equal(T0, a["ontime"].Cta);
        // Swap the schedule and the order flips.
        var r2 = GdpModel.Run(new[] { F("a", T0, orig: T0.AddMinutes(10)), F("b", T0, orig: T0) }, P(1));
        var b = r2.Flights.ToDictionary(f => f.Key);
        Assert.Equal(T0, b["b"].Cta);
        Assert.Equal(T0.AddHours(1), b["a"].Cta);
    }

    /// <summary>FSM v8.4 C.3 Step 2g: scheduled to arrive before the program but delayed into
    /// it is exempt, "to avoid double penalty". It still holds a slot.</summary>
    [Fact]
    public void ScheduledBeforeStartButDelayedInIsExempt()
    {
        var r = GdpModel.Run(new[] { F("late", T0.AddMinutes(5), orig: T0.AddMinutes(-30)), F("ctl", T0, orig: T0) }, P(1));
        var a = r.Flights.ToDictionary(f => f.Key);
        Assert.Equal(GdpModel.ExSchedule, a["late"].Exempt);
        Assert.Equal(0, a["late"].DelayMin);
        Assert.Equal(T0.AddMinutes(5), a["late"].Cta);  // exempt: keeps its ETA
        Assert.Null(a["ctl"].Exempt);
        Assert.Equal(T0, a["ctl"].Cta);
        Assert.Equal(1, r.Exempt[GdpModel.ExSchedule]);
    }

    /// <summary>Step 1c: a flight scheduled inside the window is in the program even when its
    /// ETA has slipped past the end.</summary>
    [Fact]
    public void IncludedByScheduledArrivalEvenWithEtaPastTheEnd()
    {
        var f = F("slip", T1.AddMinutes(10), orig: T1.AddMinutes(-30));
        Assert.True(GdpModel.InProgram(f, P(1)));
        var a = GdpModel.Run(new[] { f }, P(1)).Flights.Single();
        Assert.True(a.Included);
        Assert.Null(a.Exempt);
        Assert.False(GdpModel.InProgram(F("out", T1.AddMinutes(10), orig: T1.AddMinutes(5)), P(1)));
    }

    /// <summary>Step 6a: slots come from the program rate less the pop-up factor.</summary>
    [Fact]
    public void PopupFactorReservesCapacity()
    {
        Assert.Equal(new[] { 3, 1 }, GdpModel.EffectiveRates(new[] { 4, 2 }, new[] { 1 }));
        Assert.Equal(new[] { 0, 2 }, GdpModel.EffectiveRates(new[] { 1, 4 }, new[] { 3, 2 }));
        Assert.Equal(new[] { 4 }, GdpModel.EffectiveRates(new[] { 4 }, null));
        // Rate 4 less a pop-up factor of 2 leaves slots every 30 minutes.
        var p = P(4) with { PopupRates = new[] { 2 } };
        var r = GdpModel.Run(new[] { F("a", T0, orig: T0), F("b", T0, orig: T0.AddMinutes(1)), F("c", T0, orig: T0.AddMinutes(2)) }, p);
        var a = r.Flights.ToDictionary(f => f.Key);
        Assert.Equal(T0, a["a"].Cta);
        Assert.Equal(T0.AddMinutes(30), a["b"].Cta);
        Assert.Equal(T0.AddMinutes(60), a["c"].Cta);
    }

    /// <summary>FSM's smallest slot increment is one minute.</summary>
    [Fact]
    public void SlotsFallOnWholeMinutes()
    {
        var s = GdpModel.Slots(T0, T0.AddHours(1), new[] { 7 });
        Assert.Equal(new[] { 0, 8, 17, 25, 34, 42, 51 }, s.Select(t => (int)(t - T0).TotalMinutes).ToArray());
        Assert.All(s, t => Assert.Equal(0, t.Second));
    }

    [Fact]
    public void AirborneAndSoonDepartingFlightsAreExemptButHoldCapacity()
    {
        var air = F("air", T0, air: true);
        var soon = F("soon", T0, ete: 150);              // ETD 13:30, before now + 45 min
        var ctl = F("ctl", T0);                          // ETD 15:00, controlled
        var r = GdpModel.Run(new[] { air, soon, ctl }, P(1));
        var a = r.Flights.ToDictionary(f => f.Key);
        Assert.Equal(GdpModel.ExActive, a["air"].Exempt);
        Assert.Equal(GdpModel.ExDeparting, a["soon"].Exempt);
        Assert.Equal(0, a["air"].DelayMin);
        Assert.Equal(0, a["soon"].DelayMin);
        Assert.Null(a["ctl"].Exempt);
        // Both program slots went to the exempt flights, so the controlled one spills past the end.
        Assert.Equal(T1, a["ctl"].Cta);
        Assert.Equal(120, a["ctl"].DelayMin);
        Assert.Equal(1, r.PastEnd);
        Assert.Equal(1, r.Exempt[GdpModel.ExActive]);
        Assert.Equal(1, r.Exempt[GdpModel.ExDeparting]);
    }

    [Fact]
    public void EdctIsTheSlotMinusEnRouteTime()
    {
        var a = F("a", T0, ete: 60);
        var b = F("b", T0, ete: 60);
        var r = GdpModel.Run(new[] { a, b }, P(2));
        var x = r.Flights.Single(f => f.Key == "b");
        Assert.Equal(T0.AddMinutes(30), x.Cta);
        Assert.Equal(T0.AddMinutes(-30), x.Edct);
        Assert.Equal(30, x.DelayMin);
        Assert.Equal(30, r.TotalDelayMin);
        Assert.Equal(30, r.MaxDelayMin);
        Assert.Equal(1, r.Delayed);
        Assert.Equal(2, r.Controlled);
    }

    [Fact]
    public void ScopeExemptsDeparturesOutsideTheChosenCentersOrDistance()
    {
        var p = P(1) with { Centers = new HashSet<string> { "ZNY" } };
        var r = GdpModel.Run(new[] { F("in", T0, ctr: "ZNY"), F("out", T0, ctr: "ZLA") }, p);
        Assert.Null(r.Flights.Single(f => f.Key == "in").Exempt);
        Assert.Equal(GdpModel.ExScope, r.Flights.Single(f => f.Key == "out").Exempt);

        var pd = P(1) with { DistanceNm = 500 };
        var rd = GdpModel.Run(new[] { F("near", T0, dist: 300), F("far", T0, dist: 900), F("unknown", T0) }, pd);
        Assert.Null(rd.Flights.Single(f => f.Key == "near").Exempt);
        Assert.Equal(GdpModel.ExScope, rd.Flights.Single(f => f.Key == "far").Exempt);
        // No position for the origin (foreign field) means outside a distance scope.
        Assert.Equal(GdpModel.ExScope, rd.Flights.Single(f => f.Key == "unknown").Exempt);
    }

    /// <summary>A capped flight does not take the slot, so the next flight can use it: the
    /// ceiling over-subscribes the rate, as FSM's does.</summary>
    [Fact]
    public void DelayCeilingCapsDelayAndFreesTheSlot()
    {
        var p = P(1) with { DelayCeilingMin = 30 };
        var r = GdpModel.Run(new[] { F("a", T0, orig: T0), F("b", T0, orig: T0.AddMinutes(1)), F("c", T0, orig: T0.AddMinutes(2)) }, p);
        var a = r.Flights.ToDictionary(f => f.Key);
        Assert.Equal(T0, a["a"].Cta);
        Assert.True(a["b"].Capped);
        Assert.Equal(30, a["b"].DelayMin);
        Assert.True(a["c"].Capped);
        Assert.Equal(30, a["c"].DelayMin);
    }

    [Fact]
    public void ArrivalsAfterTheEndHoldTheirSlotsAheadOfTheSpill()
    {
        // One program slot, after-rate 1/h: "a" gets 16:00, "b" spills; "late" planned for 18:00
        // keeps 18:00, so "b" lands at 19:00.
        var p = new GdpModel.Params(T0, T1, new[] { 1, 0 }, 1, Now, 45, null, null, null);
        var r = GdpModel.Run(new[] { F("a", T0, orig: T0), F("b", T0, orig: T0.AddMinutes(1)), F("late", T1) }, p);
        var a = r.Flights.ToDictionary(f => f.Key);
        Assert.Equal(GdpModel.ExAfter, a["late"].Exempt);
        Assert.False(a["late"].Included);
        Assert.Equal(T1, a["late"].Cta);
        Assert.Equal(T1.AddHours(1), a["b"].Cta);
        Assert.Equal(2, r.Included);
    }

    [Fact]
    public void ParsesHhmmAsTheNextOccurrenceAndRateLists()
    {
        Assert.Equal(T0, GdpModel.ParseTime("1600", Now));
        Assert.Equal(T0, GdpModel.ParseTime("1600Z", Now));
        // 12:30 is within two hours behind now, so today; 09:00 is tomorrow.
        Assert.Equal(Now.AddMinutes(-90), GdpModel.ParseTime("1230", Now));
        Assert.Equal(Now.Date.AddDays(1).AddHours(9), GdpModel.ParseTime("0900", Now));
        Assert.Null(GdpModel.ParseTime("2561", Now));
        Assert.Equal(new[] { 30, 30, 36 }, GdpModel.ParseRates("30/30/36"));
        Assert.Equal(new[] { 30, 0 }, GdpModel.ParseRates("30, 0"));
        Assert.Null(GdpModel.ParseRates("30,x"));
        Assert.Null(GdpModel.ParseRates("400"));
    }

    // ── Revisions: flights already holding an EDCT (FSM v8.4 C.3 Q2) ─────────────────────────

    /// <summary>A flight already controlled: base departure bd, EDCT ctd, en route ete; TFMS has
    /// moved its ETD to the EDCT, so its ETA carries the old delay.</summary>
    static GdpModel.Flight C(string key, DateTime baseEta, DateTime ctd, int ete = 60, DateTime? orig = null) =>
        new(key, ctd.AddMinutes(ete), ctd, orig ?? baseEta, false, "ZDC", null)
        { Ctd = ctd, BaseEtd = baseEta.AddMinutes(-ete) };

    [Fact]
    public void ARevisionKeepsPreviouslyControlledFlightsAheadOfNewOnes()
    {
        // One slot an hour. "old" can arrive at 16:00 (scheduled 16:20) and holds a 17:00 slot
        // (EDCT 16:00). "new" is scheduled for 16:00 and was never controlled. By schedule alone
        // new would go first; Q2 before Q3 gives old the 16:00 slot and new the next one.
        var old = C("old", T0, T0, orig: T0.AddMinutes(20));
        var fresh = F("new", T0, orig: T0);
        var r = GdpModel.Run(new[] { fresh, old }, P(1));
        var a = r.Flights.ToDictionary(f => f.Key);
        Assert.Equal(1, r.PrevControlled);
        Assert.Equal(T0, a["old"].Cta);
        Assert.Equal(T0.AddHours(1), a["new"].Cta);
        Assert.Equal(T0, a["old"].PrevEdct);
    }

    [Fact]
    public void AControlledFlightsDelayAndEarliestComeFromItsBaseNotItsDelayedEta()
    {
        // Base arrival 16:10, EDCT puts it at 17:10. A rate that has room at 16:10 hands the
        // delay back: the new slot is at its base arrival, with 0 delay, not 17:10.
        var f = C("x", T0.AddMinutes(10), T0.AddMinutes(10).AddMinutes(-60 + 60));
        var r = GdpModel.Run(new[] { f }, P(60));
        var a = Assert.Single(r.Flights);
        Assert.Null(a.Exempt);
        Assert.Equal(T0.AddMinutes(10), a.Cta);
        Assert.Equal(0, a.DelayMin);
        Assert.Equal(T0.AddMinutes(10).AddMinutes(-60), a.Edct);
    }

    [Fact]
    public void ExemptByDepartureTimeTestsTheEdctNotTheEtd()
    {
        // ETD is long past the plus window, but the EDCT is now + 20: exempt (Step 2b, CTD).
        var f = new GdpModel.Flight("x", T0.AddMinutes(10), Now.AddHours(1), null, false, "ZDC", null)
        { Ctd = Now.AddMinutes(20) };
        Assert.Equal(GdpModel.ExDeparting, GdpModel.ExemptReason(f, P(30)));
    }

    [Fact]
    public void AControlledFlightWhoseOldCtaWasBeforeTheStartIsNotPenalizedTwice()
    {
        // Old CTA 15:50, now due 16:20 (after a later delay): Step 2g with CTA as schedule.
        var f = new GdpModel.Flight("x", T0.AddMinutes(20), T0.AddMinutes(-40), T0.AddMinutes(-30), false, "ZDC", null)
        { Ctd = T0.AddMinutes(-70) };
        Assert.Equal(GdpModel.ExSchedule, GdpModel.ExemptReason(f, P(30)));
    }

    [Fact]
    public void AControlledFlightDueAfterTheEndIsStillInTheRevision()
    {
        // Step 1c-ii: holds a slot and its ETA is after t0, so it is included even past t1.
        var f = C("x", T1.AddMinutes(30), T1.AddMinutes(-30));
        Assert.True(GdpModel.InProgram(f, P(30)));
        Assert.False(GdpModel.InProgram(F("y", T1.AddMinutes(30)), P(30)));
    }

    [Fact]
    public void AFlightHeldByAnotherElementIsNotGivenQ2Priority()
    {
        // Same as the revision case, but old's EDCT came from an AFP: Q3 by its CTA (17:00),
        // so new (scheduled 16:00) goes first.
        var old = C("old", T0, T0, orig: T0.AddMinutes(20)) with { OtherElement = true };
        var r = GdpModel.Run(new[] { F("new", T0, orig: T0), old }, P(1));
        var a = r.Flights.ToDictionary(f => f.Key);
        Assert.Equal(T0, a["new"].Cta);
        Assert.Equal(T0.AddHours(1), a["old"].Cta);
    }

    // ── Include Only Options ─────────────────────────────────────────────────────────────────

    [Fact]
    public void IncludeOnlyOptionsLeaveOtherFlightsOutOfTheDemand()
    {
        var inc = ProgramFilter.From("ROBUC", "jet", "dal");
        Assert.NotNull(inc);
        Assert.True(inc!.Fits("robuc", "J", "DAL"));
        Assert.False(inc.Fits("CAPSS", "J", "DAL"));
        Assert.False(inc.Fits("ROBUC", "T", "DAL"));
        Assert.False(inc.Fits("ROBUC", null, "DAL"));   // unknown type does not fit "Jet Only"
        Assert.False(inc.Fits("ROBUC", "J", "SKW"));
        Assert.True(ProgramFilter.From(null, "PROP", null)!.Fits(null, "P", null));
        Assert.True(ProgramFilter.From(null, "Prop Only", null)!.Fits(null, "T", null));
        Assert.Null(ProgramFilter.From("ALL", "ALL", " "));
    }

    [Fact]
    public void AnExcludedFlightThatWouldBeExemptStillUsesItsSlot()
    {
        // One slot an hour, jet only. An airborne prop due 16:00 is excluded but exempt: it holds
        // the 16:00 slot and the slot is thrown away, so the jet gets 17:00 (C.3 Step 1e, 8a-i).
        var prop = F("prop", T0, air: true) with { };
        var jet = F("jet", T0.AddMinutes(1), orig: T0.AddMinutes(1));
        var flights = new[] { prop with { AcCat = "P" }, jet with { AcCat = "J" } };
        var p = P(1) with { Include = ProgramFilter.From(null, "JET", null) };
        var r = GdpModel.Run(flights, p);
        var a = r.Flights.ToDictionary(f => f.Key);
        Assert.False(a["prop"].Included);
        Assert.Equal(GdpModel.ExExcluded, a["prop"].Exempt);
        Assert.Equal(T0.AddHours(1), a["jet"].Cta);
        Assert.Equal(1, r.Included);
        Assert.Equal(1, r.Excluded);
        Assert.Empty(r.Exempt);
    }
}

/// <summary>FSM bar-graph status and the breakdown keys.</summary>
public class DemandFsmTests
{
    static readonly DateTime Now = new(2026, 12, 20, 14, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void StatusFollowsTheFsmLegend()
    {
        Assert.Equal(DemandChart.StArrived, DemandChart.FsmStatus("ACTIVE", true, Now, false, null, null, Now));
        Assert.Equal(DemandChart.StArrived, DemandChart.FsmStatus("COMPLETED", false, null, false, null, null, Now));
        Assert.Equal(DemandChart.StActive, DemandChart.FsmStatus("ACTIVE", true, null, false, Now, null, Now));
        Assert.Equal(DemandChart.StIrregular, DemandChart.FsmStatus("PLANNED", false, null, true, null, null, Now));
        Assert.Equal(DemandChart.StEdct, DemandChart.FsmStatus("PLANNED", false, null, false, Now.AddHours(1), Now.AddMinutes(-5), Now));
        Assert.Equal(DemandChart.StPastDep, DemandChart.FsmStatus("PLANNED", false, null, false, null, Now.AddMinutes(-5), Now));
        Assert.Equal(DemandChart.StDeparting, DemandChart.FsmStatus("PLANNED", false, null, false, null, Now.AddMinutes(5), Now));
    }

    [Fact]
    public void DiversionIndicatorNegativeIsNotADiversion()
    {
        Assert.False(DemandChart.IsDiverted("NO_DIVERSION"));
        Assert.False(DemandChart.IsDiverted(null));
        Assert.True(DemandChart.IsDiverted("DIVERSION_RECOVERY"));
    }

    [Fact]
    public void CategoriesNormalize()
    {
        Assert.Equal("C", DemandChart.UserCategory(null, "DAL123"));
        Assert.Equal("G", DemandChart.UserCategory(null, "N123AB"));
        Assert.Equal("F", DemandChart.UserCategory("FREIGHT_CARGO_CARRIER", "FDX1"));
        Assert.Equal("M", DemandChart.UserCategory("MILITARY", "RCH123"));
        Assert.Equal("J", DemandChart.AircraftCategory("JET", null));
        Assert.Equal("T", DemandChart.AircraftCategory(null, "TURBO"));
        Assert.Equal("P", DemandChart.AircraftCategory("PISTON", null));
        Assert.Null(DemandChart.AircraftCategory(null, null));
        Assert.Equal("UAL", DemandChart.Carrier(null, "UAL1"));
        Assert.Null(DemandChart.Carrier(null, "N12345"));
        Assert.Equal("SKW", DemandChart.Carrier("skw", "DAL3001"));
    }
}
