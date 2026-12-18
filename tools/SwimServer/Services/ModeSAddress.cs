namespace SwimServer;

/// <summary>
/// Settles an SFDPS flight's Mode S code, which the feed does not report reliably.
///
/// <para><b>SFDPS's <c>ADSB_02M_52B</c> sometimes carries another aircraft's address.</b> Live
/// on 2026-12-18, one GUFI's record for N318TC alternated between A36635 (its own code; a US
/// tail's code follows from the registration) and AC8439, and N652SV's between A895CC (which the
/// terminal radar also reported) and ABA694. Writing the latest value straight into the state
/// flipped the code every few messages, and the NAS index, which correctly treats a different
/// Mode S as a different airplane, split the flight off under a new id each time: on the TSD a
/// delete plus an add every few seconds.</para>
///
/// <para>Two rules. A US N-number registration fixes the code outright (the FAA assigns it
/// from the tail), so a value that disagrees is ignored. Otherwise a new value replaces the
/// current one only after <see cref="Confirmations"/> consecutive messages carry it, so a stray
/// value never lands and a genuine change (an airframe swap) still does.</para>
/// </summary>
static class ModeSAddress
{
    /// <summary>Consecutive messages a new code must appear in before it replaces the current one.</summary>
    public const int Confirmations = 3;

    /// <summary>Apply one message's reported code to the flight.</summary>
    public static void Report(FlightState s, string hex)
    {
        hex = hex.ToUpperInvariant();
        if (FromNNumber(s.Registration) is { } fixedCode)
        {
            // The tail decides. A reported code that disagrees belongs to some other aircraft.
            s.ModeSCode = fixedCode; s.ModeSCandidate = null; s.ModeSCandidateCount = 0;
            return;
        }
        // A message carrying the CURRENT code resets any pending replacement, so a run of
        // stray values interrupted by the real one has to start over.
        if (s.ModeSCode is null || s.ModeSCode == hex)
        {
            s.ModeSCode = hex; s.ModeSCandidate = null; s.ModeSCandidateCount = 0;
            return;
        }
        if (s.ModeSCandidate == hex) s.ModeSCandidateCount++;
        else { s.ModeSCandidate = hex; s.ModeSCandidateCount = 1; }
        if (s.ModeSCandidateCount >= Confirmations)
        {
            s.ModeSCode = hex; s.ModeSCandidate = null; s.ModeSCandidateCount = 0;
        }
    }

    private const string Letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";   // 24: no I or O

    /// <summary>
    /// The ICAO 24-bit address the FAA assigns to a US registration (N1 is A00001, N99999 is
    /// ADF7C7), or null if this is not a well-formed N-number. N-numbers are one to five
    /// characters after the N: a digit 1-9, up to four more digits, and at most two trailing
    /// letters (no I or O), five characters in all.
    /// </summary>
    public static string? FromNNumber(string? reg)
    {
        if (string.IsNullOrEmpty(reg)) return null;
        var n = reg.Trim().ToUpperInvariant();
        if (n.Length < 2 || n.Length > 6 || n[0] != 'N' || n[1] < '1' || n[1] > '9') return null;
        n = n[1..];
        // Shape check: digits then at most two letters, letters only at the end.
        int digits = 0;
        while (digits < n.Length && char.IsAsciiDigit(n[digits])) digits++;
        var tail = n[digits..];
        if (tail.Length > 2 || tail.Any(c => Letters.IndexOf(c) < 0)) return null;
        if (tail.Length == 2 && digits == 5) return null;

        int addr = 0xA00001 + (n[0] - '1') * 101711;
        var rest = n[1..];
        foreach (var size in new[] { 10111, 951, 35 })
        {
            if (rest.Length == 0) return Hex(addr);
            if (char.IsAsciiLetter(rest[0])) return Hex(addr + Suffix(rest));
            addr += 601 + (rest[0] - '0') * size;
            rest = rest[1..];
        }
        if (rest.Length == 0) return Hex(addr);
        // Fifth character: a single letter or a digit.
        if (rest.Length > 1) return null;
        return Hex(char.IsAsciiLetter(rest[0]) ? addr + 1 + Letters.IndexOf(rest[0]) : addr + 25 + (rest[0] - '0'));
    }

    private static int Suffix(string s)
    {
        int off = 1 + Letters.IndexOf(s[0]) * 25;
        if (s.Length == 2) off += 1 + Letters.IndexOf(s[1]);
        return off;
    }

    private static string Hex(int a) => a.ToString("X6");
}
