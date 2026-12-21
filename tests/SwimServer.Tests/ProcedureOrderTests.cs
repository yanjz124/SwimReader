using SwimServer;
using Xunit;

namespace SwimServer.Tests;

public class ProcedureOrderTests
{
    // BWI CONLE5 as the live NASR gave it: the SCOOB transition comes out CONLE first, so the
    // old blanket reverse drew BWI OHSSS SCOOB COLIN AMEEE CONLE, backtracking.
    [Fact]
    public void SidTransitionEndsAtItsOwnFix()
    {
        var dir = Directory.CreateTempSubdirectory("nasrdp").FullName;
        try
        {
            File.WriteAllLines(Path.Combine(dir, "DP_BASE.csv"), new[]
            {
                "DP_COMPUTER_CODE,SERVED_ARPT",
                "CONLE5.CONLE,BWI",
            });
            File.WriteAllLines(Path.Combine(dir, "DP_RTE.csv"), new[]
            {
                "DP_COMPUTER_CODE,ROUTE_PORTION_TYPE,ROUTE_NAME,TRANSITION_COMPUTER_CODE,POINT_SEQ,POINT",
                "CONLE5.CONLE,BODY,RW10,,1,OHSSS",
                "CONLE5.CONLE,TRANSITION,SCOOB,CONLE5.SCOOB,1,CONLE",
                "CONLE5.CONLE,TRANSITION,SCOOB,CONLE5.SCOOB,2,AMEEE",
                "CONLE5.CONLE,TRANSITION,SCOOB,CONLE5.SCOOB,3,COLIN",
                "CONLE5.CONLE,TRANSITION,SCOOB,CONLE5.SCOOB,4,SCOOB",
            });
            var procs = NasrService.ParseProcedureCsvs(dir, "DP", out _);
            var p = procs["CONLE5"][0];
            Assert.Equal(new[] { "CONLE", "AMEEE", "COLIN", "SCOOB" }, p.Transitions["SCOOB"]);

            var n = new NasrData();
            n.Airports["BWI"] = new NavPoint("BWI", 39.18, -76.67);
            n.Navaids["BWI"] = new() { new NavPoint("BWI", 39.18, -76.67) };
            foreach (var (id, lat) in new[] { ("OHSSS", 38.85), ("CONLE", 38.69), ("AMEEE", 38.41), ("COLIN", 38.10), ("SCOOB", 37.59) })
                n.Fixes[id] = new() { new NavPoint(id, lat, -76.6) };
            n.Procedures["CONLE5"] = procs["CONLE5"];
            var (pts, _) = NasrService.ResolveNamed("BWI CONLE5 SCOOB", "KBWI", null, n);
            var lats = pts.Select(x => x.Lat).ToList();
            Assert.Equal(lats.OrderByDescending(x => x), lats);   // always heading south, no backtrack
        }
        finally { Directory.Delete(dir, true); }
    }
}
