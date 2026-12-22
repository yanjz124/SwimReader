using System.Collections.Concurrent;
using System.Text;

namespace SwimServer;

/// <summary>
/// Makes <c>Console.Out</c> and <c>Console.Error</c> never block the caller.
///
/// <para><b>Why.</b> Under systemd, stdout is a pipe to journald, and journald writes to the Pi's
/// SD card. When the card falls behind (measured 2026-12-21/22: 83-100% busy at ~1.4 MB/s, up to
/// 1.9 s per write, journald and jbd2 in D state, once hung long enough for systemd to kill it),
/// the 64 KB pipe fills and every <c>Console.WriteLine</c> blocks. Console writes are serialized
/// by a lock, so one blocked writer holds up every thread that logs: the Solace receivers, the
/// thread pool, Kestrel. The whole process then froze for 2-66 s with data sitting unread in its
/// sockets and almost no CPU in use.</para>
///
/// <para><b>What it does.</b> Writes go into a bounded in-memory queue and one background thread
/// copies them to the real stream. If the queue is full, the line is dropped and counted, and the
/// count is reported once the stream drains. Losing a few log lines during a disk stall is far
/// cheaper than stopping the feed.</para>
/// </summary>
static class NonBlockingConsole
{
    private static long _dropped;
    public static long Dropped => Interlocked.Read(ref _dropped);

    public static void Install()
    {
        if (Environment.GetEnvironmentVariable("SWIM_BLOCKING_CONSOLE") == "1") return;
        Console.SetOut(new QueuedWriter(Console.OpenStandardOutput(), "stdout"));
        Console.SetError(new QueuedWriter(Console.OpenStandardError(), "stderr"));
    }

    internal sealed class QueuedWriter : TextWriter
    {
        // ~4 MB of typical lines; more than a minute of the server's normal output.
        internal const int Capacity = 20_000;
        private readonly BlockingCollection<string> _queue = new(new ConcurrentQueue<string>(), Capacity);
        private readonly StreamWriter _out;
        private readonly ThreadLocal<StringBuilder> _partial = new(() => new StringBuilder());
        private long _droppedHere, _reported;

        public QueuedWriter(Stream stream, string name)
        {
            _out = new StreamWriter(stream, new UTF8Encoding(false)) { AutoFlush = false };
            new Thread(Drain) { IsBackground = true, Name = "console-" + name }.Start();
        }

        public override Encoding Encoding => Encoding.UTF8;

        // Text is collected per thread until a newline, so lines from different threads never interleave.
        public override void Write(char value)
        {
            var sb = _partial.Value!;
            sb.Append(value);
            if (value == '\n') Emit(sb);
        }

        public override void Write(string? value)
        {
            if (string.IsNullOrEmpty(value)) return;
            var sb = _partial.Value!;
            sb.Append(value);
            if (value[^1] == '\n') Emit(sb);
        }

        public override void Write(char[] buffer, int index, int count) => Write(new string(buffer, index, count));

        public override void WriteLine(string? value)
        {
            var sb = _partial.Value!;
            sb.Append(value).Append('\n');
            Emit(sb);
        }

        public override void Flush() { }

        private void Emit(StringBuilder sb)
        {
            var line = sb.ToString();
            sb.Clear();
            if (sb.Capacity > 4096) _partial.Value = new StringBuilder();
            if (!_queue.TryAdd(line))
            {
                Interlocked.Increment(ref _droppedHere);
                Interlocked.Increment(ref _dropped);
            }
        }

        internal bool TryTake(out string line) => _queue.TryTake(out line!);

        private void Drain()
        {
            foreach (var line in _queue.GetConsumingEnumerable())
            {
                try
                {
                    long d = Interlocked.Read(ref _droppedHere);
                    if (d != _reported)
                    {
                        _out.Write($"[CONSOLE] {d - _reported} line(s) dropped while the log could not keep up\n");
                        _reported = d;
                    }
                    _out.Write(line);
                    if (_queue.Count == 0) _out.Flush();
                }
                catch { /* a broken pipe must not kill the drain thread */ }
            }
        }
    }
}
