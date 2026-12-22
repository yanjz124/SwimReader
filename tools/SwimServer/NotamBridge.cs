using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using SolaceSystems.Solclient.Messaging;
using SwimServer;

/// <summary>
/// NOTAMs from the FAA NOTAM Management Service over SWIM ("AIM NMS Publication", SCDS VPN
/// AIM_FNS). Feeds the EDST NOTAMS view (TI 6110.101 ch. 8).
///
/// The publication sends each NOTAM as it is issued, replaced or cancelled; it does not replay the
/// NOTAMs already in force when the queue was created or when this process starts. So the store is
/// saved to disk and reloaded, and it fills in over the days after the subscription starts.
///
/// The message shape is AIXM 5.1 with the FAA's event extension (NOTAM series, number, year, type,
/// location, effective times, text, simple text). Fields are read by local element name wherever
/// they sit, and the same names are looked for in JSON, so a change of wrapper or namespace does not
/// lose them. The last raw messages are kept for /api/notams/debug, to check the parse against the
/// real feed.
/// </summary>
class NotamBridge
{
    private readonly string _user, _pass, _queue, _host, _vpn;
    private readonly ConcurrentDictionary<string, Notam> _notams = new();
    private readonly ConcurrentQueue<string> _samples = new();
    private readonly ConcurrentDictionary<string, long> _roots = new();
    private readonly object _processGate = new();
    private string? _cachePath;
    private volatile bool _dirty;

    public long MessageCount;
    public long ParsedCount;
    public long CancelCount;
    public long ParseErrors;
    public DateTime? LastMessageAt { get; private set; }
    public bool Connected { get; private set; }
    public bool Enabled => !string.IsNullOrEmpty(_user);

    public sealed class Notam
    {
        public string Key { get; set; } = "";
        public string? Id { get; set; }            // "!DCA 12/045" or "FDC 6/1234" as written
        public string? Series { get; set; }
        public string? Number { get; set; }
        public string? Year { get; set; }
        public string? Type { get; set; }          // N new, R replace, C cancel
        public string? Classification { get; set; } // DOM, FDC, INTL, MIL, LMIL...
        public string? Location { get; set; }      // accountable location (LID)
        public string? IcaoLocation { get; set; }
        public string? Fir { get; set; }
        public string? Keyword { get; set; }
        public string? Code { get; set; }          // Q-code / selection code
        public string? Text { get; set; }          // the E) text
        public string? Simple { get; set; }        // the whole domestic-format NOTAM
        public string? Status { get; set; }
        public DateTime? Issued { get; set; }
        public DateTime? Start { get; set; }
        public DateTime? End { get; set; }
        public bool Perm { get; set; }
        public bool Est { get; set; }
        public DateTime Received { get; set; }
    }

    public NotamBridge(string user, string pass, string queue, string host, string vpn)
    {
        _user = user; _pass = pass; _queue = queue; _host = host; _vpn = vpn;
    }

    public int Count => _notams.Count;
    public IEnumerable<Notam> All => _notams.Values;
    public IEnumerable<string> Samples => _samples.ToArray();
    public IReadOnlyDictionary<string, long> Roots => _roots;

    // ── Disk cache ───────────────────────────────────────────────────────────

    public void SetCacheDir(string dir)
    {
        try
        {
            Directory.CreateDirectory(dir);
            _cachePath = Path.Combine(dir, "notams.json");
            if (File.Exists(_cachePath))
            {
                var list = JsonSerializer.Deserialize<List<Notam>>(File.ReadAllText(_cachePath)) ?? new();
                var now = DateTime.UtcNow;
                foreach (var n in list)
                    if (!string.IsNullOrEmpty(n.Key) && !Expired(n, now)) _notams[n.Key] = n;
                Console.WriteLine($"[NOTAM] Loaded {_notams.Count} NOTAMs from {_cachePath}");
            }
        }
        catch (Exception ex) { Console.Error.WriteLine("[NOTAM] cache load: " + ex.Message); }

        new Thread(() =>
        {
            while (true)
            {
                Thread.Sleep(120_000);
                try { Prune(); if (_dirty) Save(); }
                catch (Exception ex) { Console.Error.WriteLine("[NOTAM] cache save: " + ex.Message); }
            }
        })
        { IsBackground = true, Name = "NotamCache" }.Start();
    }

    private void Save()
    {
        if (_cachePath is null) return;
        _dirty = false;
        var tmp = _cachePath + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(_notams.Values.ToList()));
        File.Move(tmp, _cachePath, overwrite: true);
    }

    private static bool Expired(Notam n, DateTime now) =>
        !n.Perm && n.End is DateTime e && e < now
        || (n.Status ?? "").Contains("CANC", StringComparison.OrdinalIgnoreCase)
        || (n.Status ?? "").Contains("EXPIR", StringComparison.OrdinalIgnoreCase);

    private void Prune()
    {
        var now = DateTime.UtcNow;
        foreach (var (k, n) in _notams)
            if (Expired(n, now) && _notams.TryRemove(k, out _)) _dirty = true;
    }

    // ── Solace ───────────────────────────────────────────────────────────────

    public void Start()
    {
        if (!Enabled)
        {
            Console.WriteLine("[NOTAM] No credentials configured — NOTAMs disabled");
            return;
        }
        FeedHealth.Register("NOTAM", 1);
        new Thread(Run) { IsBackground = true, Name = "NotamReceiver" }.Start();
    }

    private void Run()
    {
        while (true)
        {
            try
            {
                using var context = ContextFactory.Instance.CreateContext(new ContextProperties(), null);
                var sessionProps = new SessionProperties
                {
                    Host = _host, VPNName = _vpn, UserName = _user, Password = _pass,
                    ReconnectRetries = 100, ReconnectRetriesWaitInMsecs = 5000,
                    SSLValidateCertificate = false,
                    CompressionLevel = 1,  // FAA SCDS requires compressed data
                };
                using var session = context.CreateSession(sessionProps, null,
                    (_, e) => Console.WriteLine($"[NOTAM] {e.Event} - {e.Info}"));
                var rc = session.Connect();
                if (rc != ReturnCode.SOLCLIENT_OK)
                {
                    Console.Error.WriteLine($"[NOTAM] Connect returned {rc}, retrying...");
                    Thread.Sleep(30000);
                    continue;
                }
                Console.WriteLine("[NOTAM] Connected to AIM_FNS");
                Connected = true;

                var solQueue = ContextFactory.Instance.CreateQueue(_queue);
                using var flow = session.CreateFlow(SolaceTuning.Flow(), solQueue, null,
                    (_, msgArgs) =>
                    {
                        using var m = msgArgs.Message;
                        using var h = FeedHealth.Track("NOTAM", m);
                        lock (_processGate) { h.Locked(); ProcessMessage(m); }
                    },
                    (_, flowArgs) => Console.WriteLine($"[NOTAM Flow] {flowArgs.Event} - {flowArgs.Info}"));
                flow.Start();
                Console.WriteLine("[NOTAM] Listening on the NOTAM queue");

                // NOTAMs come a few a minute at most, so silence is normal: no silence watchdog.
                // The session reconnects by itself; log the state every 10 minutes.
                while (true)
                {
                    Thread.Sleep(600_000);
                    Console.WriteLine($"[NOTAM] {_notams.Count} in force, {Interlocked.Read(ref MessageCount)} msgs, " +
                        $"{Interlocked.Read(ref ParsedCount)} parsed, {Interlocked.Read(ref ParseErrors)} unparsed");
                }
            }
            catch (Exception ex) { Console.Error.WriteLine($"[NOTAM] Error: {ex.Message}"); }
            Connected = false;
            FeedHealth.NoteReconnect("NOTAM");
            Thread.Sleep(30000);
        }
    }

    private void ProcessMessage(IMessage message)
    {
        string? body =
            message.BinaryAttachment is { Length: > 0 } ? Encoding.UTF8.GetString(message.BinaryAttachment) :
            message.XmlContent is { Length: > 0 } ? Encoding.UTF8.GetString(message.XmlContent) : null;
        if (body is null) return;
        Interlocked.Increment(ref MessageCount);
        LastMessageAt = DateTime.UtcNow;
        _samples.Enqueue(body.Length > 20000 ? body[..20000] : body);
        while (_samples.Count > 30) _samples.TryDequeue(out _);
        try { Ingest(body); }
        catch (Exception ex)
        {
            Interlocked.Increment(ref ParseErrors);
            Console.Error.WriteLine("[NOTAM] parse: " + ex.Message);
        }
    }

    // ── Parsing ──────────────────────────────────────────────────────────────

    /// <summary>Parses one message (XML or JSON) and applies every NOTAM in it. Returns how many.</summary>
    internal int Ingest(string body)
    {
        var t = body.TrimStart();
        List<Dictionary<string, string>> recs;
        if (t.StartsWith('{') || t.StartsWith('['))
        {
            using var doc = JsonDocument.Parse(t);
            _roots.AddOrUpdate("json", 1, (_, v) => v + 1);
            recs = JsonRecords(doc.RootElement);
        }
        else
        {
            var doc = XDocument.Parse(t);
            _roots.AddOrUpdate(doc.Root?.Name.LocalName ?? "?", 1, (_, v) => v + 1);
            recs = XmlRecords(doc);
        }
        int n = 0;
        foreach (var r in recs) if (Apply(r)) n++;
        if (n == 0) Interlocked.Increment(ref ParseErrors);
        return n;
    }

    // Local names that carry the fields, lowercased. First match wins.
    private static readonly string[] Fields =
    {
        "series", "number", "year", "type", "issued", "affectedfir", "selectioncode", "location",
        "effectivestart", "effectiveend", "text", "classification", "accountid", "icaolocation",
        "simpletext", "traditionalmessage", "traditionalmessagefrom4thword", "keyword", "status",
        "notamid", "id", "referredseries", "referrednumber", "referredyear", "lastupdated",
        "notamnumber", "startdate", "enddate", "estimatedend", "icaomessage", "domesticmessage",
    };
    private static readonly HashSet<string> FieldSet = new(Fields);

    private static List<Dictionary<string, string>> XmlRecords(XDocument doc)
    {
        var outList = new List<Dictionary<string, string>>();
        // One record per NOTAM element; a message without one is read as a single record.
        var notams = doc.Descendants().Where(e => e.Name.LocalName.Equals("NOTAM", StringComparison.OrdinalIgnoreCase)).ToList();
        var scopes = notams.Count > 0 ? notams.Select(e => e.Parent ?? e).Distinct().ToList() : new List<XElement> { doc.Root! };
        foreach (var s in scopes)
        {
            var d = new Dictionary<string, string>();
            foreach (var e in s.Descendants())
            {
                var k = e.Name.LocalName.ToLowerInvariant();
                if (!FieldSet.Contains(k) || d.ContainsKey(k) || e.HasElements) continue;
                var v = e.Value.Trim();
                if (v.Length > 0) d[k] = v;
            }
            if (d.Count > 0) outList.Add(d);
        }
        return outList;
    }

    private static List<Dictionary<string, string>> JsonRecords(JsonElement root)
    {
        var outList = new List<Dictionary<string, string>>();
        void Walk(JsonElement el, Dictionary<string, string>? cur)
        {
            if (el.ValueKind == JsonValueKind.Array) { foreach (var x in el.EnumerateArray()) Walk(x, cur); return; }
            if (el.ValueKind != JsonValueKind.Object) return;
            // An object holding a NOTAM's own fields starts a record.
            bool isNotam = el.EnumerateObject().Any(p => p.Name.Equals("number", StringComparison.OrdinalIgnoreCase))
                && el.EnumerateObject().Any(p => p.Name.Equals("text", StringComparison.OrdinalIgnoreCase)
                    || p.Name.Equals("location", StringComparison.OrdinalIgnoreCase));
            var rec = isNotam ? new Dictionary<string, string>() : cur;
            foreach (var p in el.EnumerateObject())
            {
                var k = p.Name.ToLowerInvariant();
                if (rec != null && FieldSet.Contains(k) && !rec.ContainsKey(k) &&
                    p.Value.ValueKind is JsonValueKind.String or JsonValueKind.Number)
                {
                    var v = p.Value.ToString().Trim();
                    if (v.Length > 0) rec[k] = v;
                }
                else Walk(p.Value, rec);
            }
            if (isNotam && rec!.Count > 0) outList.Add(rec);
        }
        Walk(root, null);
        return outList;
    }

    private bool Apply(Dictionary<string, string> d)
    {
        string? G(params string[] ks) { foreach (var k in ks) if (d.TryGetValue(k, out var v)) return v; return null; }
        var simple = G("simpletext", "traditionalmessage", "domesticmessage", "icaomessage");
        var number = G("number", "notamnumber");
        var year = G("year");
        var series = G("series");
        var acct = G("accountid", "location", "icaolocation");
        if (number is null && simple is null) return false;

        var n = new Notam
        {
            Series = series, Number = number, Year = year,
            Type = G("type")?.ToUpperInvariant(),
            Classification = G("classification")?.ToUpperInvariant(),
            Location = G("location", "accountid"),
            IcaoLocation = G("icaolocation"),
            Fir = G("affectedfir"),
            Keyword = G("keyword"),
            Code = G("selectioncode"),
            Text = G("text"),
            Simple = simple,
            Status = G("status"),
            Issued = Time(G("issued")),
            Start = Time(G("effectivestart", "startdate")),
            Received = DateTime.UtcNow,
        };
        var end = G("effectiveend", "enddate");
        n.Perm = end != null && end.Trim().ToUpperInvariant().StartsWith("PERM");
        n.End = n.Perm ? null : Time(end);
        n.Est = end != null && end.TrimEnd().EndsWith("EST", StringComparison.OrdinalIgnoreCase) || G("estimatedend") is "true" or "Y";
        n.Id = IdOf(n);
        n.Key = KeyOf(series, number, year, acct, n.Id);

        // A cancel names the NOTAM it cancels (referred*), or carries the same number.
        if (n.Type == "C")
        {
            var rk = KeyOf(G("referredseries") ?? series, G("referrednumber") ?? number, G("referredyear") ?? year, acct, null);
            _notams.TryRemove(rk, out _);
            _notams.TryRemove(n.Key, out _);
            Interlocked.Increment(ref CancelCount);
            _dirty = true;
            return true;
        }
        if (n.Type == "R" && (G("referrednumber") is { } rn))
            _notams.TryRemove(KeyOf(G("referredseries") ?? series, rn, G("referredyear") ?? year, acct, null), out _);
        if (Expired(n, DateTime.UtcNow)) { _notams.TryRemove(n.Key, out _); _dirty = true; return true; }

        _notams[n.Key] = n;
        Interlocked.Increment(ref ParsedCount);
        _dirty = true;
        return true;
    }

    private static string KeyOf(string? series, string? number, string? year, string? acct, string? id) =>
        number != null ? $"{(acct ?? "").ToUpperInvariant()}|{series}{number}/{year}" : "ID|" + id;

    // "!DCA 12/045" / "FDC 6/1234": the simple text's first two words when it has them.
    private static string? IdOf(Notam n)
    {
        if (n.Simple is { } s)
        {
            var w = s.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (w.Length >= 2 && w[1].Contains('/')) return w[0] + " " + w[1];
        }
        if (n.Number is null) return null;
        var yy = n.Year is { Length: 4 } y ? y[2..] : n.Year;
        var no = n.Classification == "FDC" ? $"{yy?.TrimStart('0')}/{n.Number}" : $"{n.Series}{n.Number}/{yy}";
        return (n.Classification == "FDC" ? "FDC" : "!" + (n.Location ?? "")) + " " + no;
    }

    private static readonly string[] TimeFormats = { "yyyyMMddHHmm", "yyMMddHHmm", "yyyy-MM-ddTHH:mm:ssZ", "yyyy-MM-ddTHH:mm:ss.fffZ", "yyyy-MM-ddTHH:mmZ" };
    internal static DateTime? Time(string? s)
    {
        if (string.IsNullOrWhiteSpace(s)) return null;
        s = s.Trim();
        if (s.EndsWith("EST", StringComparison.OrdinalIgnoreCase)) s = s[..^3].Trim();
        if (DateTime.TryParseExact(s, TimeFormats, CultureInfo.InvariantCulture,
                DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var t)) return t;
        if (DateTime.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out t)) return t;
        return null;
    }
}
