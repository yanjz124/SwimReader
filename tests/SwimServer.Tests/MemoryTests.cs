using System.Collections.Concurrent;
using SwimReader.Core.Diagnostics;
using SwimServer;

namespace SwimServer.Tests;

public class MemoryTests
{
    private static string Message(int i) =>
        "<ns5:MessageCollection xmlns:ns5=\"http://www.faa.aero/nas/3.0\" xmlns:ns2=\"http://www.fixm.aero/base/3.0\"><message>"
        + string.Concat(Enumerable.Range(0, 20).Select(k => $"<ns2:nameValue name=\"KEY_{k}\" value=\"{i * 7919 + k}\"/>"))
        + "</message></ns5:MessageCollection>";

    [Theory]
    [InlineData("")]
    [InlineData("<a/>")]
    [InlineData("<rmk>caf\u00e9 \u2708 \ud83d\ude00</rmk>")]
    public void Packed_text_comes_back_unchanged(string text) =>
        Assert.Equal(text, TextPacker.Unpack(TextPacker.Pack(text)));

    [Fact]
    public void Stored_message_is_small_and_reads_back()
    {
        var xml = Message(1);
        var e = new FlightEvent { RawXml = xml };
        Assert.True(e.HasXml);
        Assert.Equal(xml, e.RawXml);
        Assert.True(e.XmlBytes < xml.Length, $"{e.XmlBytes} bytes for {xml.Length} characters");
        e.RawXml = null;
        Assert.False(e.HasXml);
        Assert.Null(e.RawXml);
    }

    [Fact]
    public void Only_the_newest_twenty_messages_are_kept()
    {
        var f = new FlightState();
        for (var i = 0; i < 30; i++) f.AddEvent(new FlightEvent { Source = "FH", RawXml = Message(i) });
        Assert.Equal(20, f.XmlHeld().Count);
        Assert.Null(f.GetEvent(9)!.RawXml);
        Assert.Equal(Message(29), f.GetEvent(29)!.RawXml);
    }

    private sealed class Holder
    {
        public readonly ConcurrentDictionary<string, string[]> Big = new();
        public readonly Dictionary<int, long> Small = new();
        public readonly System.Threading.Channels.Channel<string> Queue =
            System.Threading.Channels.Channel.CreateBounded<string>(10_000);
    }

    [Fact]
    public void Store_sizes_name_the_store_and_come_close()
    {
        var h = new Holder();
        for (var i = 0; i < 5000; i++) h.Big[$"k{i}"] = [new string('x', 1000), new string('y', 1000)];
        for (var i = 0; i < 100; i++) h.Small[i] = i;
        for (var i = 0; i < 2000; i++) h.Queue.Writer.TryWrite(new string('q', 500) + i);

        var stores = StoreSizes.Measure(h);

        var big = stores.Single(s => s.Store == "Holder.Big");
        Assert.Equal(5000, big.Count);
        Assert.InRange(big.Bytes, 20_000_000, 23_000_000);   // 5,000 x 2 x 1,000 UTF-16 characters
        Assert.InRange(stores.Single(s => s.Store == "Holder.Small").Bytes, 2_000, 5_000);
        Assert.InRange(stores.Single(s => s.Store == "Holder.Queue").Bytes, 1_800_000, 2_600_000);
    }
}
