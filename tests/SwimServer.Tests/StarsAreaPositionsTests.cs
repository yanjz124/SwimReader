using System.Text.Json;

namespace SwimServer.Tests;

/// <summary>
/// StarsBridge.AreaPositions: the scope needs an area's positions to know which map group the
/// area uses. PCT's tower areas are worked by positions that vNAS lists under DCA, BWI and so on,
/// so reading only PCT's own positions left every tower area on another area's maps.
/// </summary>
public class StarsAreaPositionsTests
{
    private const string Tree = """
        {"id":"ZDC","childFacilities":[
          {"id":"PCT","starsConfiguration":{"areas":[{"id":"mtv"},{"id":"dcaTower"}]},
           "positions":[{"starred":true,"starsConfiguration":{"areaId":"mtv","tcpId":"t1J"}}],
           "childFacilities":[
             {"id":"DCA","positions":[
               {"starred":false,"starsConfiguration":{"areaId":"dcaTower","tcpId":"t19"}},
               {"starred":false,"starsConfiguration":null},
               {"starred":false}]}]},
          {"id":"ORF","starsConfiguration":{"areas":[{"id":"orf"}]},
           "positions":[{"starred":true,"starsConfiguration":{"areaId":"orf","tcpId":"t1N"}}]}]}
        """;

    [Fact]
    public void IncludesPositionsOfOtherFacilitiesThatWorkTheseAreas()
    {
        var root = JsonDocument.Parse(Tree).RootElement;
        var sc = root.GetProperty("childFacilities")[0].GetProperty("starsConfiguration");
        Assert.Equal(new[]
        {
            new StarsBridge.AreaPosition("mtv", "t1J", true),
            new StarsBridge.AreaPosition("dcaTower", "t19", false),
        }, StarsBridge.AreaPositions(root, sc));
    }

    [Fact]
    public void NoStarsConfig_IsEmpty() =>
        Assert.Empty(StarsBridge.AreaPositions(JsonDocument.Parse(Tree).RootElement, null));
}
