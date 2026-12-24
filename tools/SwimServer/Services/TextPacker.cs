using System.IO.Compression;
using System.Text;

namespace SwimServer;

/// <summary>
/// Compresses one message for keeping in memory. Brotli at its fastest quality with a small window,
/// through the one-shot encoder: a stream per message would allocate far more than it saves.
/// </summary>
static class TextPacker
{
    private const int Quality = 1, Window = 16;

    // First byte says how the rest is stored.
    private const byte Plain = 0, Packed = 1;

    public static byte[] Pack(string text)
    {
        var pool = System.Buffers.ArrayPool<byte>.Shared;
        var raw = pool.Rent(Encoding.UTF8.GetMaxByteCount(text.Length));
        var n = Encoding.UTF8.GetBytes(text, raw);
        var buf = pool.Rent(BrotliEncoder.GetMaxCompressedLength(n));
        try
        {
            var ok = BrotliEncoder.TryCompress(raw.AsSpan(0, n), buf, out var written, Quality, Window) && written < n;
            var kept = ok ? buf.AsSpan(0, written) : raw.AsSpan(0, n);
            var result = new byte[1 + 4 + kept.Length];
            result[0] = ok ? Packed : Plain;
            BitConverter.TryWriteBytes(result.AsSpan(1), n);
            kept.CopyTo(result.AsSpan(5));
            return result;
        }
        finally { pool.Return(raw); pool.Return(buf); }
    }

    public static string Unpack(byte[] packed)
    {
        var body = packed.AsSpan(5);
        if (packed[0] == Plain) return Encoding.UTF8.GetString(body);
        var raw = new byte[BitConverter.ToInt32(packed, 1)];
        if (!BrotliDecoder.TryDecompress(body, raw, out var n) || n != raw.Length)
            throw new InvalidDataException("stored message could not be unpacked");
        return Encoding.UTF8.GetString(raw);
    }
}
