namespace SwimServer.Tests;

/// <summary>Special activity airspace status. The message shape is the live feed's (2026-12-23).</summary>
public class SaaStatusTests
{
    static readonly DateTime Now = new(2026, 12, 24, 15, 0, 0, DateTimeKind.Utc);

    static string Msg(string status) => $"""
        <AIXMBasicMessage xmlns:gml="http://www.opengis.net/gml/3.2" xmlns="http://www.aixm.aero/schema/5.1"><hasMember><Airspace gml:id="SU_1"><timeSlice><AirspaceTimeSlice>
          <gml:validTime/><interpretation>SNAPSHOT</interpretation><designator>COUGAR L</designator>
          <geometryComponent><AirspaceGeometryComponent><theAirspaceVolume><AirspaceVolume><upperLimit>10900</upperLimit><lowerLimit>500</lowerLimit></AirspaceVolume></theAirspaceVolume></AirspaceGeometryComponent></geometryComponent>
          <activation><AirspaceActivation><status>{status}</status></AirspaceActivation></activation>
          <extension><SAAManualAltitudeActiveTypeExtension><saaManualActiveType>A</saaManualActiveType></SAAManualAltitudeActiveTypeExtension></extension>
        </AirspaceTimeSlice></timeSlice></Airspace></hasMember></AIXMBasicMessage>
        """;

    [Fact]
    public void Reads_status_and_altitudes_and_keeps_when_it_changed()
    {
        var s = new SaaStatus();
        Assert.True(s.Ingest(Msg("ACTIVE"), "ZKC", Now));
        s.Ingest(Msg("ACTIVE"), "ZKC", Now.AddHours(1));
        var e = Assert.Single(s.All(Now.AddHours(1)));
        Assert.Equal(("COUGAR L", "ZKC", "ON", "500", "10900"), (e.Name, e.Facility, e.State, e.LowFt, e.HighFt));
        Assert.Equal((Now, Now.AddHours(1)), (e.Since, e.Seen));
        s.Ingest(Msg("INACTIVE"), "ZKC", Now.AddHours(2));
        Assert.Equal("OFF", Assert.Single(s.All(Now.AddHours(2))).State);
        Assert.Empty(s.All(Now.AddHours(27)));
    }

    [Fact]
    public void Reads_each_scheduled_period_with_its_own_ceiling()
    {
        static string Vol(int hi) => $"<AirspaceVolume><upperLimit>{hi}</upperLimit><lowerLimit nil=\"true\"/></AirspaceVolume>";
        static string Ext(string a, string b) => $"<SAAScheduleExtension><ID>ZLA3</ID><type>S</type><activationDateTime>{a}</activationDateTime><deactivationDateTime>{b}</deactivationDateTime></SAAScheduleExtension>";
        var s = new SaaStatus();
        s.Ingest("<A><AirspaceTimeSlice><designator>R2503B</designator>" + Vol(5000) + Vol(15000)
            + "<AirspaceActivation><status>AVBL_FOR_ACTIVATION</status></AirspaceActivation>"
            + Ext("241400", "250800") + Ext("311400", "010800") + "</AirspaceTimeSlice></A>", "ZLA", Now);
        var e = Assert.Single(s.All(Now));
        Assert.Equal("OFF", e.State);
        var a = e.Ahead(Now);
        Assert.Equal(("S", "5000", new DateTime(2026, 12, 25, 8, 0, 0, DateTimeKind.Utc)), (a[0].Type, a[0].HighFt, a[0].To));
        Assert.Equal(("15000", new DateTime(2027, 1, 1, 8, 0, 0, DateTimeKind.Utc)), (a[1].HighFt, a[1].To));
        Assert.Single(e.Ahead(Now.AddDays(2)));
    }

    [Fact]
    public void A_message_without_an_activation_is_not_an_SAA()
    {
        var s = new SaaStatus();
        Assert.False(s.Ingest("<A><AirspaceTimeSlice><designator>ZOB20</designator></AirspaceTimeSlice></A>", "ZOB", Now));
        Assert.False(s.Ingest("not xml", "ZOB", Now));
    }

    [Theory]
    [InlineData("COUGAR L", "COUGAR LOW MOA, KS")]
    [InlineData("R2508", "R-2508")]
    [InlineData("W386A", "W-386A")]
    public void Names_meet_in_one_spelling(string eram, string layer) => Assert.Equal(SaaStatus.Key(eram), SaaStatus.Key(layer));
}
