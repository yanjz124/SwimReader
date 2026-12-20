namespace SwimServer;

/// <summary>
/// POST /api/tfm/ws/share stores a TMU workstation setup and returns its short code;
/// GET /api/tfm/ws/share/{id} returns it. See <see cref="WsShareStore"/>.
/// </summary>
static class WsShareRoutes
{
    public static void Register(WebApplication app, WsShareStore store)
    {
        app.MapPost("/api/tfm/ws/share", async (HttpContext c) =>
        {
            if (c.Request.ContentLength > WsShareStore.MaxBytes)
                return Results.BadRequest(new { error = "setup too large" });
            using var reader = new StreamReader(c.Request.Body);
            var buf = new char[WsShareStore.MaxBytes + 1];
            int n = await reader.ReadBlockAsync(buf, 0, buf.Length);
            if (n > WsShareStore.MaxBytes) return Results.BadRequest(new { error = "setup too large" });
            var (id, error) = store.Save(new string(buf, 0, n));
            return id is null ? Results.BadRequest(new { error }) : Results.Json(new { id });
        });

        app.MapGet("/api/tfm/ws/share/{id}", (string id) =>
        {
            var json = store.Load(id);
            return json is null ? Results.NotFound() : Results.Content(json, "application/json");
        });
    }
}
