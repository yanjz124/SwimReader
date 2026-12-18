using SwimServer;
using Xunit;

namespace SwimServer.Tests;

/// <summary>
/// SFDPS's ADSB_02M_52B sometimes carries another aircraft's Mode S code, and a flipping code
/// made the NAS index split the flight off under a new id every few seconds. See ModeSAddress.
/// </summary>
public class ModeSAddressTests
{
    [Theory]
    // N1 and N99999 are the ends of the US block; the rest were confirmed against live
    // reports (index, terminal radar) on 2026-12-18.
    [InlineData("N1", "A00001")]
    [InlineData("N99999", "ADF7C7")]
    [InlineData("N12345", "A061D9")]
    [InlineData("N25SJ", "A256BE")]
    [InlineData("N52ET", "A6870B")]
    [InlineData("N318TC", "A36635")]
    [InlineData("N652SV", "A895CC")]
    [InlineData("n652sv", "A895CC")]
    public void AnNNumberGivesTheFaaAssignedCode(string reg, string hex) =>
        Assert.Equal(hex, ModeSAddress.FromNNumber(reg));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("C-GABC")]
    [InlineData("N0123")]      // cannot start with 0
    [InlineData("N12I")]       // no I
    [InlineData("N1ABC")]      // at most two letters
    [InlineData("N1A2")]       // letters only at the end
    [InlineData("N123456")]    // too long
    public void AnythingElseIsNotAnNNumber(string? reg) => Assert.Null(ModeSAddress.FromNNumber(reg));

    [Fact]
    public void AUsTailFixesTheCodeWhateverTheFeedSays()
    {
        var s = new FlightState { Registration = "N318TC" };
        ModeSAddress.Report(s, "AC8439");     // another aircraft's code, as seen live
        Assert.Equal("A36635", s.ModeSCode);
        ModeSAddress.Report(s, "a36635");
        Assert.Equal("A36635", s.ModeSCode);
    }

    [Fact]
    public void AStrayCodeDoesNotReplaceTheCurrentOne()
    {
        var s = new FlightState { Registration = "C-GABC" };
        ModeSAddress.Report(s, "C01234");
        foreach (var hex in new[] { "AC8439", "C01234", "AC8439", "AC8439", "C01234", "AC8439" })
        {
            ModeSAddress.Report(s, hex);
            Assert.Equal("C01234", s.ModeSCode);
        }
    }

    [Fact]
    public void ARepeatedNewCodeDoesReplaceIt()
    {
        var s = new FlightState();
        ModeSAddress.Report(s, "C01234");
        for (int i = 1; i < ModeSAddress.Confirmations; i++)
        {
            ModeSAddress.Report(s, "C05678");
            Assert.Equal("C01234", s.ModeSCode);
        }
        ModeSAddress.Report(s, "C05678");
        Assert.Equal("C05678", s.ModeSCode);
    }
}
