using Microsoft.AspNetCore.Routing.Patterns;
using Xunit;

public class ApiDocsTests
{
    [Theory]
    [InlineData("/api/track/{callsign}", "/api/track/{callsign}")]
    [InlineData("/api/tdls/{airport:length(3,4)}/{id}", "/api/tdls/{airport}/{id}")]
    [InlineData("/api/files/{**path}", "/api/files/{path}")]
    [InlineData("/api/x/{name}.json", "/api/x/{name}.json")]
    public void OpenApiPath_drops_constraints_and_catch_all(string pattern, string expected)
        => Assert.Equal(expected, ApiDocs.OpenApiPath(RoutePatternFactory.Parse(pattern)));

    [Theory]
    [InlineData("/api/tbfm/center/{center}", "tbfm")]
    [InlineData("/api/Stats", "stats")]
    [InlineData("/api/{id}", "misc")]
    public void TagOf_is_first_segment_after_api(string path, string tag)
        => Assert.Equal(tag, ApiDocs.TagOf(path));

    [Theory]
    [InlineData("/api/stats", true)]
    [InlineData("/apistuff", false)]
    [InlineData("/heatmap", false)]
    public void Only_api_paths_are_documented(string path, bool api)
        => Assert.Equal(api, ApiDocs.IsApi(path));
}
