namespace SwimServer;

/// <summary>
/// The Departure Spacing Program tower screen at <c>/dsp/{apt}</c>, a period replica of the PHL
/// DSP touch screen (see docs/fidelity/dsp.md). The page reads existing APIs (FDIO terminal
/// strips, TDLS, TFDM, the airport's runways); this file only serves it.
/// </summary>
static class DspRoutes
{
    public static void Register(WebApplication app, ServerContext ctx)
    {
        Task Page(HttpContext c) => AssetVersion.ServePage(c, ctx.WebRootPath, "dsp/index.html");
        app.MapGet("/dsp", Page);
        app.MapGet("/dsp/{apt:length(3,4)}", (HttpContext c, string apt) => Page(c));
    }
}
