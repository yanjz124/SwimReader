using System.IO.Compression;

namespace SwimServer;

/// <summary>
/// The large periodic saves (flights, aircraft), written compressed as <c>&lt;name&gt;.gz</c>. The Pi's
/// SD card was over 90% busy and the 55 MB flight save took up to 12 minutes on it (2026-12-26).
///
/// <para>Two copies can exist: the plain file older builds wrote, and the compressed one. Readers take
/// the newer and fall back to the other, so an upgrade needs no conversion. A build from before this
/// class reads only the plain file. So <c>deploy/</c>, before starting one, unpacks the saves and
/// creates the file <c>plain-saves</c> in the working directory; while it exists, saves are written
/// plain, the one made during shutdown included.</para>
/// </summary>
static class SaveFile
{
    public const string PlainMarker = "plain-saves";

    /// <summary>Replace the save atomically: temp file, then rename.</summary>
    public static string Write(string path, Action<Stream> body, bool? plain = null)
    {
        var final = plain ?? File.Exists(PlainMarker) ? path : path + ".gz";
        var tmp = final + ".tmp";
        using (var file = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.Read, 1 << 16))
        {
            if (final == path) body(file);
            else
            {
                using var gz = new GZipStream(file, CompressionLevel.Fastest);
                body(gz);
            }
        }
        File.Move(tmp, final, overwrite: true);
        return final;
    }

    /// <summary>The copies that exist, newest first.</summary>
    public static List<string> Copies(string path) =>
        new[] { path + ".gz", path }.Where(File.Exists).OrderByDescending(File.GetLastWriteTimeUtc).ToList();

    /// <summary>Open either kind. Told apart by content, since an archived copy loses its extension.
    /// Reading past the end of a compressed save that was cut short throws.</summary>
    public static Stream OpenRead(string copy)
    {
        var file = File.OpenRead(copy);
        var packed = file.ReadByte() == 0x1f && file.ReadByte() == 0x8b;
        if (!packed) { file.Position = 0; return file; }
        // A gzip file ends with the length of what it holds.
        Span<byte> tail = stackalloc byte[4];
        file.Position = Math.Max(0, file.Length - 4);
        file.ReadExactly(tail);
        file.Position = 0;
        return new Whole(new GZipStream(file, CompressionMode.Decompress),
            System.Buffers.Binary.BinaryPrimitives.ReadUInt32LittleEndian(tail));
    }

    /// <summary>GZipStream reports a truncated file as a normal end, which would pass half a save off as
    /// all of it. This checks the length at the end instead.</summary>
    private sealed class Whole(Stream inner, uint length) : Stream
    {
        private long _read;

        public override int Read(Span<byte> buffer)
        {
            var n = inner.Read(buffer);
            _read += n;
            if (n == 0 && buffer.Length > 0 && (uint)_read != length)
                throw new InvalidDataException($"cut short: {_read} bytes unpacked");
            return n;
        }

        public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));
        protected override void Dispose(bool disposing) { if (disposing) inner.Dispose(); base.Dispose(disposing); }
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => _read; set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
