namespace SwimServer;

/// <summary>
/// NOTAMs from the SWIM NOTAM publication (NotamBridge), for the EDST NOTAMS view.
///   GET /api/notams?center=ZDC[&amp;loc=DCA,IAD]  NOTAMs in force for a center: its own (location or
///       affected FIR), and those of airports NASR places in it; loc= limits to those locations.
///   GET /api/notams/debug                    feed counters and the last raw messages, to check the
///       parse against the live feed.
/// </summary>
static class NotamRoutes
{
    public static void Register(WebApplication app, ServerContext ctx, NotamBridge notams)
    {
        app.MapGet("/api/notams", (HttpContext c) =>
        {
            var center = (c.Request.Query["center"].ToString() ?? "").Trim().ToUpperInvariant();
            var locs = (c.Request.Query["loc"].ToString() ?? "").ToUpperInvariant()
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToHashSet();
            var nasr = ctx.GetNasr();
            var artccCache = new Dictionary<string, string?>();
            string? ArtccOf(string? id)
            {
                if (string.IsNullOrEmpty(id)) return null;
                if (artccCache.TryGetValue(id, out var a)) return a;
                a = AirportOpsRoutes.Lookup(nasr, id.ToUpperInvariant())?.Artcc;
                artccCache[id] = string.IsNullOrEmpty(a) ? null : a;
                return artccCache[id];
            }
            static string Lid(string? s) => s is { Length: 4 } && s[0] == 'K' ? s[1..] : s ?? "";
            var now = DateTime.UtcNow;
            var list = notams.All.Where(n =>
            {
                if (!n.Perm && n.End is DateTime e && e < now) return false;
                var loc = (n.Location ?? n.IcaoLocation ?? "").ToUpperInvariant();
                if (locs.Count > 0 && !locs.Contains(loc) && !locs.Contains(Lid(n.IcaoLocation?.ToUpperInvariant()))) return false;
                if (center.Length == 0) return true;
                if (loc == center || Lid(loc) == center) return true;
                if ((n.Fir ?? "").ToUpperInvariant().Split(' ', ',').Any(f => Lid(f) == center)) return true;
                return string.Equals(ArtccOf(n.IcaoLocation ?? n.Location), center, StringComparison.OrdinalIgnoreCase);
            })
            .OrderByDescending(n => n.Issued ?? n.Received)
            .Take(2000)
            .Select(n => new
            {
                key = n.Key, id = n.Id, cls = n.Classification, type = n.Type, loc = n.Location, icao = n.IcaoLocation,
                fir = n.Fir, keyword = n.Keyword, code = n.Code, text = n.Text, simple = n.Simple,
                issued = n.Issued, start = n.Start, end = n.End, perm = n.Perm, est = n.Est, received = n.Received,
            })
            .ToList();
            return Results.Json(new
            {
                enabled = notams.Enabled, connected = notams.Connected, total = notams.Count,
                lastMessageAt = notams.LastMessageAt, notams = list,
            }, ctx.JsonOpts);
        });

        app.MapGet("/api/notams/debug", () => Results.Json(new
        {
            enabled = notams.Enabled, connected = notams.Connected, total = notams.Count,
            messages = Interlocked.Read(ref notams.MessageCount), parsed = Interlocked.Read(ref notams.ParsedCount),
            cancels = Interlocked.Read(ref notams.CancelCount), unparsed = Interlocked.Read(ref notams.ParseErrors),
            lastMessageAt = notams.LastMessageAt, roots = notams.Roots,
            samples = notams.Samples.Reverse().Take(10),
        }, ctx.JsonOpts));
    }
}
