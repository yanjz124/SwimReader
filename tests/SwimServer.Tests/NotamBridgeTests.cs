using Xunit;

public class NotamBridgeTests
{
    // AIXM 5.1 Event with the FAA extension, trimmed to the fields the bridge reads.
    const string Xml = """
        <AIXMBasicMessage xmlns="http://www.aixm.aero/schema/5.1/message" xmlns:aixm="http://www.aixm.aero/schema/5.1" xmlns:event="http://www.aixm.aero/schema/5.1/event" xmlns:fnse="http://www.faa.aero/fnse">
          <hasMember><event:Event><aixm:timeSlice><event:EventTimeSlice><event:textNOTAM><event:NOTAM>
            <event:series>A</event:series><event:number>45</event:number><event:year>2026</event:year>
            <event:type>N</event:type><event:issued>2026-12-22T13:00:00.000Z</event:issued>
            <event:affectedFIR>KZDC</event:affectedFIR><event:selectionCode>QMRLC</event:selectionCode>
            <event:location>DCA</event:location><event:effectiveStart>209912221300</event:effectiveStart>
            <event:effectiveEnd>209912230200</event:effectiveEnd><event:text>RWY 01/19 CLSD</event:text>
            <event:extension><fnse:NOTAMExtension><fnse:classification>DOM</fnse:classification>
              <fnse:accountId>DCA</fnse:accountId><fnse:icaoLocation>KDCA</fnse:icaoLocation>
              <fnse:simpleText>!DCA 12/045 DCA RWY 01/19 CLSD 9912221300-9912230200</fnse:simpleText>
            </fnse:NOTAMExtension></event:extension>
          </event:NOTAM></event:textNOTAM></event:EventTimeSlice></aixm:timeSlice></event:Event></hasMember>
        </AIXMBasicMessage>
        """;

    [Fact]
    public void ReadsTheFieldsOfAnAixmNotam()
    {
        var b = new NotamBridge("", "", "", "", "");
        Assert.Equal(1, b.Ingest(Xml));
        var n = Assert.Single(b.All);
        Assert.Equal("!DCA 12/045", n.Id);
        Assert.Equal("RWY 01/19 CLSD", n.Text);
        Assert.Equal("KZDC", n.Fir);
        Assert.Equal("KDCA", n.IcaoLocation);
        Assert.Equal(new DateTime(2099, 12, 22, 13, 0, 0, DateTimeKind.Utc), n.Start);
    }

    [Fact]
    public void ACancelRemovesTheNotam()
    {
        var b = new NotamBridge("", "", "", "", "");
        b.Ingest(Xml);
        b.Ingest(Xml.Replace("<event:type>N</event:type>", "<event:type>C</event:type>"));
        Assert.Empty(b.All);
    }

    [Fact]
    public void AnExpiredNotamIsNotKept()
    {
        var b = new NotamBridge("", "", "", "", "");
        b.Ingest(Xml.Replace("209912230200", "202001010000"));
        Assert.Empty(b.All);
    }

    [Fact]
    public void ReadsJsonToo()
    {
        var b = new NotamBridge("", "", "", "", "");
        Assert.Equal(1, b.Ingest("""{"notam":{"number":"7","year":"2026","series":"A","location":"IAD","text":"TWY B CLSD","effectiveEnd":"PERM"}}"""));
        var n = Assert.Single(b.All);
        Assert.True(n.Perm);
        Assert.Equal("TWY B CLSD", n.Text);
    }
}
