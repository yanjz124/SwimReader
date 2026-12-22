using System.Collections.Concurrent;

namespace SwimServer;

/// <summary>
/// Runs a report that re-reads day files in the background, one at a time, and keeps the answer.
///
/// <para><b>Why:</b> four day files took over 100 seconds to read cold off the Pi's SD card
/// (2026-12-22) and Cloudflare gives up at 100, so the first visitor got an error, and each retry
/// started the same read again. Here a request waits only the given patience; after that
/// it is told the report is still building and the page asks again. An answer past
/// its fresh time is still served while its replacement is built, unless it is older than
/// <paramref name="staleLimit"/>.</para>
/// </summary>
sealed class SlowReports(TimeSpan fresh, TimeSpan patience, int keep = 60, TimeSpan? staleLimit = null)
{
    private sealed class Entry { public object? Body; public DateTime At; public Task? Running; public Exception? Error; }

    private readonly ConcurrentDictionary<string, Entry> _entries = new();
    private readonly SemaphoreSlim _one = new(1, 1);

    /// <summary>The report, or null when it is still being built.</summary>
    public async Task<object?> Get(string key, Func<object> build)
    {
        if (_entries.Count > keep)
            foreach (var (k, old) in _entries.OrderBy(kv => kv.Value.At).Take(keep / 2).ToList())
                if (old.Running == null) _entries.TryRemove(k, out _);

        var e = _entries.GetOrAdd(key, _ => new Entry());
        Task? run;
        lock (e)
        {
            if (e.Body != null && DateTime.UtcNow - e.At < fresh) return e.Body;
            if (staleLimit is { } max && DateTime.UtcNow - e.At > max) e.Body = null;
            run = e.Running ??= Task.Run(() => Build(e, build));
            if (e.Body != null) return e.Body;
        }
        await Task.WhenAny(run, Task.Delay(patience));
        lock (e)
        {
            if (e.Body != null) return e.Body;
            if (e.Error is { } x) { e.Error = null; throw new InvalidOperationException("report failed: " + x.Message, x); }
            return null;
        }
    }

    /// <summary>Drop an answer that should not be reused.</summary>
    public void Forget(string key) => _entries.TryRemove(key, out _);

    private async Task Build(Entry e, Func<object> build)
    {
        await _one.WaitAsync();
        object? body = null;
        Exception? error = null;
        try { body = build(); }
        catch (Exception ex) { error = ex; }
        finally { _one.Release(); }
        lock (e)
        {
            if (body != null) { e.Body = body; e.At = DateTime.UtcNow; }
            e.Error = error;
            e.Running = null;
        }
    }
}
