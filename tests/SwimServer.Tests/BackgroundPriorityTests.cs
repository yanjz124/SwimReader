using Xunit;

namespace SwimServer.Tests;

public class BackgroundPriorityTests
{
    // IOPRIO_PRIO_VALUE(IOPRIO_CLASS_IDLE, 0) from linux/ioprio.h: class 3 shifted by 13.
    [Fact]
    public void IdleClassEncodesLikeTheKernelHeader() => Assert.Equal(24576, BackgroundPriority.IdleIoPrio);

    [Fact]
    public void DemoteNeverThrows()
    {
        string result = "";
        var t = new Thread(() => result = BackgroundPriority.Demote());
        t.Start();
        t.Join();
        Assert.False(string.IsNullOrEmpty(result));
    }
}
