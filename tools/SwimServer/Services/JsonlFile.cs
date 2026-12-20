using System.Text;

namespace SwimServer;

/// <summary>
/// Appends to the JSONL day files (flight history, TDLS history, flow/EDCT/post-ops outcomes,
/// compliance reasons, pins, identity splits) in a way that survives a crash.
///
/// <para>A crash, a watchdog reboot or a SIGKILL during an append can leave the file ending in
/// half a line. A plain append then glues the next record onto that fragment, so one torn
/// record becomes two unreadable ones, and in an offset-indexed file the new record's offset
/// points into the middle of garbage. Writing a newline first keeps the damage to the torn line
/// alone, which every reader already skips.</para>
/// </summary>
static class JsonlFile
{
    /// <summary>Append <paramref name="bytes"/> (whole lines, each ending in '\n') and return the
    /// offset where they start, after any newline written to close a torn last line.</summary>
    public static long Append(string path, ReadOnlySpan<byte> bytes)
    {
        using var fs = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.Read);
        long len = fs.Length;
        if (len > 0)
        {
            fs.Position = len - 1;
            if (fs.ReadByte() != '\n')
            {
                fs.Position = len;
                fs.WriteByte((byte)'\n');
                len++;
            }
        }
        fs.Position = len;
        fs.Write(bytes);
        return len;
    }

    /// <summary>Text form of <see cref="Append(string, ReadOnlySpan{byte})"/> (UTF-8, no BOM, as
    /// File.AppendAllText wrote).</summary>
    public static long Append(string path, string text) => Append(path, Encoding.UTF8.GetBytes(text));

    /// <summary>One copy per key, the first one read. A crash between appending a closed record
    /// and saving the pending state it came from restores that record on restart and closes it
    /// again, so the same flight can be in a day file twice. Readers drop the repeat.</summary>
    public static IEnumerable<T> DistinctBy<T>(IEnumerable<T> items, Func<T, string> key)
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var it in items)
            if (seen.Add(key(it))) yield return it;
    }
}
