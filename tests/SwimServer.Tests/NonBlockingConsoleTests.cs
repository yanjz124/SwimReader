using System.Diagnostics;
using Xunit;

namespace SwimServer.Tests;

public class NonBlockingConsoleTests
{
    // A stream whose writes hang, like a stdout pipe to a journald stuck on the disk.
    private sealed class StuckStream : Stream
    {
        public readonly ManualResetEventSlim Release = new(false);
        public readonly MemoryStream Written = new();
        public override void Write(byte[] buffer, int offset, int count) { Release.Wait(); lock (Written) Written.Write(buffer, offset, count); }
        public override void Flush() { }
        public override bool CanRead => false;
        public override bool CanSeek => false;
        public override bool CanWrite => true;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
    }

    [Fact]
    public void WritersNeverWaitOnAStuckStream()
    {
        var stream = new StuckStream();
        var w = TextWriter.Synchronized(new NonBlockingConsole.QueuedWriter(stream, "test"));
        var sw = Stopwatch.StartNew();
        for (int i = 0; i < NonBlockingConsole.QueuedWriter.Capacity * 2; i++) w.WriteLine("line " + i);
        Assert.True(sw.ElapsedMilliseconds < 5000, $"took {sw.ElapsedMilliseconds} ms");
        stream.Release.Set();
    }

    [Fact]
    public void PartialWritesFormOneLine()
    {
        var stream = new StuckStream();
        stream.Release.Set();
        var w = new NonBlockingConsole.QueuedWriter(stream, "test");
        w.Write("a");
        w.Write('b');
        w.WriteLine("c");
        var deadline = DateTime.UtcNow.AddSeconds(5);
        string text = "";
        while (DateTime.UtcNow < deadline)
        {
            lock (stream.Written) text = System.Text.Encoding.UTF8.GetString(stream.Written.ToArray());
            if (text.Contains('\n')) break;
            Thread.Sleep(20);
        }
        Assert.Equal("abc\n", text);
    }
}
