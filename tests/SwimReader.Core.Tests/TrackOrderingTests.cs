using System.Xml.Linq;
using Microsoft.Extensions.Logging.Abstractions;
using SwimReader.Core.Events;
using SwimReader.Parsers.Tais;
using SwimReader.Server.Adapters;
using Xunit;

namespace SwimReader.Core.Tests;

/// <summary>
/// With several Solace flows bound to one queue, a TAIS message can arrive after a newer one for
/// the same track. The adapter drops a position whose sensor time is older than the last one it
/// sent. Nothing errors when this is wrong: the target just jumps backward for a scan.
/// </summary>
public class TrackOrderingTests
{
    private static readonly DateTime T0 = new(2026, 12, 2, 17, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void OlderFixIsRejected() =>
        Assert.True(DgScopeAdapter.IsOlderFix(T0, T0.AddSeconds(-5)));

    [Fact]
    public void NewerAndEqualFixesPass()
    {
        Assert.False(DgScopeAdapter.IsOlderFix(T0, T0.AddSeconds(5)));
        Assert.False(DgScopeAdapter.IsOlderFix(T0, T0));    // a re-send of the same report
    }

    [Fact]
    public void MissingTimeNeverDrops()
    {
        Assert.False(DgScopeAdapter.IsOlderFix(null, T0));
        Assert.False(DgScopeAdapter.IsOlderFix(T0, null));
        Assert.False(DgScopeAdapter.IsOlderFix(null, null));
    }

    private static TrackPositionEvent ParseOne(string trackInner)
    {
        var xml = $"<TATrackAndFlightPlan><src>PCT</src><record><track>" +
                  $"<trackNum>1234</trackNum><lat>38.9</lat><lon>-77.0</lon>{trackInner}" +
                  "</track></record></TATrackAndFlightPlan>";
        var parser = new TaisMessageParser(NullLogger<TaisMessageParser>.Instance);
        return parser.Parse("TAIS", XDocument.Parse(xml), T0.AddMinutes(1))
                     .OfType<TrackPositionEvent>().Single();
    }

    [Fact]
    public void ParserReadsMrtTimeAsUtc()
    {
        var e = ParseOne("<mrtTime>2026-12-02T17:00:00Z</mrtTime>");
        Assert.Equal(T0, e.FixTime);
        Assert.Equal(DateTimeKind.Utc, e.FixTime!.Value.Kind);
        Assert.Equal(T0.AddMinutes(1), e.Timestamp);          // receipt time is unchanged
    }

    [Fact]
    public void ParserLeavesFixTimeNullWhenAbsent() =>
        Assert.Null(ParseOne("").FixTime);
}
