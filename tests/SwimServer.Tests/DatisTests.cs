using System.Xml.Linq;
using SwimServer;
using Xunit;

namespace SwimServer.Tests;

/// <summary>
/// DatisStore reads DATISData by shape, because its element names are not known here. These
/// messages are made up in the shapes a schema plausibly takes; they pin the rules, not the
/// real schema.
/// </summary>
public class DatisTests
{
    static readonly DateTime Now = new(2026, 12, 20, 23, 0, 0, DateTimeKind.Utc);
    const string Body = "DCA ATIS INFO K 2252Z. 34010KT 10SM FEW250 07/M04 A3012. ILS RWY 1 APCH IN USE. "
        + "NOTAMS... TWY J CLSD. ...ADVS YOU HAVE INFO K.";

    [Fact]
    public void NamedElementsAreRead()
    {
        var x = XElement.Parse($"<DATISData><airport>KDCA</airport><atisType>ARR</atisType>"
            + $"<atisCode>K</atisCode><atisText>{Body}</atisText></DATISData>");
        var r = DatisStore.Read(x, "TDES/DATIS", Now)!;
        Assert.Equal("KDCA", r.Airport);
        Assert.Equal("ARR", r.Type);
        Assert.Equal("K", r.Letter);
        Assert.StartsWith("DCA ATIS INFO K", r.Text);
    }

    [Fact]
    public void UnknownNamesFallBackToTheTextAndTopic()
    {
        var x = XElement.Parse($"<DATISData><a1>x</a1><payload><b>{Body}</b></payload></DATISData>");
        var r = DatisStore.Read(x, "TDES/all/KDCA", Now)!;
        Assert.Equal("KDCA", r.Airport);
        Assert.Equal("COMBINED", r.Type);
        Assert.Equal("K", r.Letter);
        Assert.Equal(new DateTime(2026, 12, 20, 22, 52, 0, DateTimeKind.Utc), r.IssuedAt);
    }

    [Fact]
    public void HeaderGivesAirportAndTypeWhenNothingElseDoes()
    {
        var x = XElement.Parse("<DATISData><text>JFK DEP INFO S 1551Z. 31015G25KT 10SM BKN045 M02/M10 A3001. DEPG RWY 31L.</text></DATISData>");
        var r = DatisStore.Read(x, "TDES", Now)!;
        Assert.Equal("JFK", r.Airport);
        Assert.Equal("DEP", r.Type);
        Assert.Equal("S", r.Letter);
    }

    [Fact]
    public void HhmmzLaterThanNowIsYesterday()
    {
        var x = XElement.Parse("<DATISData><airport>KDCA</airport><text>DCA ATIS INFO A 2355Z. 34010KT 10SM A3012.</text></DATISData>");
        var r = DatisStore.Read(x, "TDES", Now)!;
        Assert.Equal(new DateTime(2026, 12, 19, 23, 55, 0, DateTimeKind.Utc), r.IssuedAt);
    }

    [Fact]
    public void NoTextIsRejected()
    {
        var store = new DatisStore();
        store.Process(XElement.Parse("<DATISData><airport>KDCA</airport></DATISData>"), "TDES", Now);
        Assert.Equal(0, store.Messages);
        Assert.Equal(1, store.Rejected);
    }

    [Fact]
    public void NewLetterMovesTheOldOneToHistoryAndLidMatchesIcao()
    {
        var store = new DatisStore();
        store.Process(XElement.Parse($"<DATISData><airport>KDCA</airport><text>{Body}</text></DATISData>"), "TDES", Now);
        store.Process(XElement.Parse($"<DATISData><airport>KDCA</airport><text>{Body.Replace("INFO K", "INFO L")}</text></DATISData>"), "TDES", Now.AddMinutes(30));
        store.Process(XElement.Parse($"<DATISData><airport>KDCA</airport><text>{Body.Replace("INFO K", "INFO L")}</text></DATISData>"), "TDES", Now.AddMinutes(31));
        var one = Assert.Single(store.ForAirport("DCA"));
        Assert.Equal("L", one.Latest.Letter);
        Assert.Equal("K", Assert.Single(one.History).Letter);
    }

    [Fact]
    public void PurgeDropsOldBroadcasts()
    {
        var store = new DatisStore();
        store.Process(XElement.Parse($"<DATISData><airport>KDCA</airport><text>{Body}</text></DATISData>"), "TDES", Now);
        store.Purge(Now.AddSeconds(DatisStore.PurgeSec + 1));
        Assert.Empty(store.All());
    }
}
