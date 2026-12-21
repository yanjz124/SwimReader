using System.Runtime.InteropServices;

namespace SwimServer;

/// <summary>
/// Puts the calling thread at the back of the line for both the disk and the CPU, on Linux.
///
/// <para><b>Why.</b> On the Pi everything lives on one SD card, and it measured 100% busy while
/// moving only ~1.3 MB/s (2026-12-21): the recorder appends to ~190 files at once, and two
/// background readers, the replay compactor and the airline-research index, kept a disk request
/// queued at every sample. When the card falls behind, any thread that touches it stalls, and
/// that included the request path: the public site answered a 40-byte robots.txt in 4.5 s, and
/// Kestrel logged its heartbeat running 10 to 113 s late ("thread pool starvation") dozens of
/// times a day.</para>
///
/// <para><b>What it does.</b> Sets the thread's I/O class to <c>idle</c> (the Pi uses the BFQ
/// scheduler, which honors it: an idle-class request is served only when no other request is
/// waiting) and its nice value to 19. Both are per-thread on Linux, and lowering one's own
/// priority needs no privilege. <see cref="ThreadPriority.BelowNormal"/> does neither: .NET on
/// Linux ignores thread priorities unless it runs as root, so the compactor's BelowNormal never
/// did anything there.</para>
///
/// <para>Use it only on a dedicated <see cref="Thread"/>, never on a thread-pool thread, which
/// would keep the demotion for whatever work it picks up next. Elsewhere (Windows, macOS, an
/// unknown architecture) it does nothing.</para>
/// </summary>
static class BackgroundPriority
{
    private const int IoprioWhoProcess = 1;     // with a thread id, this addresses one thread
    private const int IoprioClassIdle = 3;
    private const int IoprioClassShift = 13;
    private const int PrioProcess = 0;          // setpriority(PRIO_PROCESS, tid, ...) is per-thread on Linux
    private const int Nice = 19;

    // ioprio_set has no glibc wrapper, so it goes through syscall(2), whose numbers are per architecture.
    private static readonly (long GetTid, long IoprioSet)? Numbers = RuntimeInformation.ProcessArchitecture switch
    {
        Architecture.Arm64 => (178, 30),
        Architecture.X64 => (186, 251),
        _ => null,
    };

    [DllImport("libc", EntryPoint = "syscall", SetLastError = true)]
    private static extern long Syscall(long number, long a1, long a2, long a3);

    [DllImport("libc", EntryPoint = "setpriority", SetLastError = true)]
    private static extern int SetPriority(int which, int who, int prio);

    internal static int IdleIoPrio => IoprioClassIdle << IoprioClassShift;

    /// <summary>Demotes the calling thread. Returns what it managed, for the startup log.</summary>
    public static string Demote()
    {
        if (!OperatingSystem.IsLinux() || Numbers is not { } n) return "unsupported";
        try
        {
            var tid = Syscall(n.GetTid, 0, 0, 0);
            if (tid <= 0) return "no tid";
            bool io = Syscall(n.IoprioSet, IoprioWhoProcess, tid, IdleIoPrio) == 0;
            bool cpu = SetPriority(PrioProcess, (int)tid, Nice) == 0;
            return $"io {(io ? "idle" : "unchanged")}, nice {(cpu ? Nice.ToString() : "unchanged")}";
        }
        catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException)
        {
            return "unsupported";
        }
    }
}
