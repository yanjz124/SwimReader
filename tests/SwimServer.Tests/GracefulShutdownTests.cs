namespace SwimServer.Tests;

public class GracefulShutdownTests
{
    [Fact]
    public void A_stuck_step_does_not_stop_the_ones_after_it()
    {
        using var never = new ManualResetEventSlim();
        var ran = new System.Collections.Concurrent.ConcurrentQueue<string>();
        var sw = System.Diagnostics.Stopwatch.StartNew();
        GracefulShutdown.Run(TimeSpan.FromMilliseconds(1500), TimeSpan.FromMilliseconds(100),
            ("stuck", () => { never.Wait(); ran.Enqueue("stuck"); }
        ),
            ("throws", () => throw new IOException("disk")),
            ("late", () => { Thread.Sleep(400); ran.Enqueue("late"); }
        ),
            ("quick", () => ran.Enqueue("quick")));
        sw.Stop();
        Assert.Equal(["quick", "late"], ran.ToArray());   // "late" was waited for, "stuck" was not
        Assert.InRange(sw.ElapsedMilliseconds, 1300, 5000);
        never.Set();
    }
}
