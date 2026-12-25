namespace SwimServer.Tests;

public class MemoryLogTests
{
    private static readonly DateTime T0 = new(2026, 12, 25, 12, 0, 0, DateTimeKind.Utc);

    private static MemoryLog.Sample At(int seconds, long rss, long peak) =>
        new(T0.AddSeconds(seconds), rss, peak, 0, 0, 0, 0, 0, 0, 0, 0, "/api/x 3s", "/api/y x2");

    [Fact]
    public void Logs_highs_and_one_line_every_ten_minutes()
    {
        MemoryLog.ResetForTest();
        Assert.Contains("NEW HIGH", MemoryLog.Record(At(0, 1000, 1000)));
        Assert.Null(MemoryLog.Record(At(15, 1100, 1100)));                     // under 200 MB more
        var high = MemoryLog.Record(At(30, 900, 1300));                        // spiked between samples
        Assert.Contains("NEW HIGH rss=900 peak=1300", high);
        Assert.Contains("running=[/api/x 3s]", high);
        Assert.Null(MemoryLog.Record(At(45, 900, 1300)));
        var plain = MemoryLog.Record(At(631, 900, 1300));
        Assert.NotNull(plain);
        Assert.DoesNotContain("NEW HIGH", plain);

        var (highs, minutes) = MemoryLog.Snapshot();
        Assert.Equal(2, highs.Length);
        Assert.Equal(2, minutes.Length);   // 0 s and 631 s; the rest were inside the same minute
    }

    [Fact]
    public void A_real_sample_has_a_size()
    {
        var s = MemoryLog.Take();
        Assert.True(s.RssMB > 0);
        Assert.True(s.PeakMB >= s.RssMB);
    }
}
