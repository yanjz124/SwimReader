using System.Collections;
using System.Reflection;
using System.Runtime.CompilerServices;

namespace SwimReader.Core.Diagnostics;

/// <summary>One collection a service keeps, with its entry count and estimated size.</summary>
public sealed record StoreSize(string Store, long Count, long Bytes);

/// <summary>
/// Names what holds the managed heap, in a running server, without a dump. GC counters say how much
/// is held and never by whom, and a dump of a multi-GB heap on the Pi can push it out of memory.
///
/// Starts from the given objects plus every static field of their assemblies, finds each collection
/// reachable through our own types, and sizes it by SAMPLING: up to 48 entries are walked by
/// reflection and the average is multiplied by the count. The results are estimates. An object
/// shared by two stores is charged to the first one that reaches it. Unmanaged memory and anything
/// held only by the framework or a running stack frame is not seen.
/// </summary>
public static class StoreSizes
{
    private const int Sample = 48;          // entries walked per top-level store
    private const int NestedSample = 128;   // entries walked in a collection inside an entry
    private const int MaxObjects = 150_000; // per store, so one odd graph cannot stall the server
    private const int MaxDepth = 24;

    private static readonly Dictionary<Type, FieldInfo[]> FieldCache = new();
    private static readonly object Gate = new();

    public static List<StoreSize> Measure(params object?[] roots)
    {
        // One walk at a time: it is reflection-heavy and the field cache is not concurrent.
        lock (Gate)
        {
            var walk = new Walk(roots);
            return walk.Run(roots);
        }
    }

    private sealed class Walk(object?[] roots)
    {
        private readonly HashSet<Assembly> _ours = roots.Where(r => r is not null)
            .Select(r => r!.GetType().Assembly).Append(typeof(StoreSizes).Assembly).ToHashSet();
        private readonly HashSet<object> _owners = new(ReferenceEqualityComparer.Instance);
        private readonly HashSet<object> _seen = new(ReferenceEqualityComparer.Instance);
        private readonly List<StoreSize> _found = [];
        private int _objects;

        public List<StoreSize> Run(object?[] starts)
        {
            // The roots and FieldCache itself are not stores.
            _seen.Add(FieldCache);
            foreach (var r in starts) if (r is not null) Owner(r, r.GetType().Name, 0);
            foreach (var type in _ours.SelectMany(TypesOf))
            {
                if (type.ContainsGenericParameters || type == typeof(StoreSizes)) continue;
                foreach (var f in type.GetFields(BindingFlags.Static | BindingFlags.Public
                             | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
                {
                    if (f.IsLiteral || f.FieldType.IsPrimitive) continue;
                    object? v;
                    try { v = f.GetValue(null); } catch { continue; }
                    Field(v, $"{type.Name}.{Clean(f.Name)}", 0);
                }
            }
            return _found.OrderByDescending(s => s.Bytes).ToList();
        }

        private static Type[] TypesOf(Assembly a)
        {
            try { return a.GetTypes(); }
            catch (ReflectionTypeLoadException ex) { return ex.Types.Where(t => t is not null).ToArray()!; }
        }

        private void Owner(object o, string name, int depth)
        {
            if (depth > 8 || !_owners.Add(o)) return;
            foreach (var f in FieldsOf(o.GetType()))
            {
                object? v;
                try { v = f.GetValue(o); } catch { continue; }
                Field(v, $"{name}.{Clean(f.Name)}", depth + 1);
            }
        }

        private void Field(object? v, string path, int depth)
        {
            if (v is null) return;
            // A lambda's captured variables: how the locals of Program.cs are reached.
            if (v is Delegate d)
            {
                foreach (var t in d.GetInvocationList().Select(x => x.Target))
                    if (t is not null && IsOurs(t.GetType())) Owner(t, t.GetType().Name, depth);
                return;
            }
            if (IsCollection(v) || v is string || IsChannel(v.GetType()))
            {
                if (_seen.Contains(v)) return;
                _objects = 0;
                var bytes = SizeOf(v, 0, Sample);
                _found.Add(new StoreSize(path, IsCollection(v) ? CountOf(v) : 1, bytes));
                return;
            }
            if (IsOurs(v.GetType())) Owner(v, v.GetType().Name, depth);
        }

        private bool IsOurs(Type t) => _ours.Contains(t.Assembly);

        /// <summary>Estimated bytes of an object and everything it alone keeps alive.</summary>
        private long SizeOf(object? o, int depth, int sample)
        {
            if (o is null || depth > MaxDepth || _objects > MaxObjects) return 0;
            var type = o.GetType();
            if (!type.IsValueType)
            {
                if (Skipped(type) || !_seen.Add(o)) return 0;
                _objects++;
            }
            if (o is string s) return 22 + 2L * s.Length;
            if (IsCollection(o)) return Collection(o, type, depth, sample);

            long size = type.IsValueType ? 0 : 16;   // a struct's own bytes are counted by its holder
            foreach (var f in FieldsOf(type))
            {
                if (!type.IsValueType) size += Width(f.FieldType);
                if (!HoldsReferences(f.FieldType)) continue;
                object? v;
                try { v = f.GetValue(o); } catch { continue; }
                size += SizeOf(v, depth + 1, sample == Sample && IsChannel(type) ? Sample : NestedSample);
            }
            return size;
        }

        private long Collection(object o, Type type, int depth, int sample)
        {
            long count = CountOf(o);
            var item = ItemType(type);
            // Per-entry cost of the container itself: a ConcurrentDictionary allocates a node per
            // entry and a bucket slot, the hashed ones carry a hash and a link, the rest are arrays.
            var overhead = type.Name.StartsWith("ConcurrentDictionary", StringComparison.Ordinal) ? 40
                : type.Name.StartsWith("Dictionary", StringComparison.Ordinal)
                  || type.Name.StartsWith("HashSet", StringComparison.Ordinal) ? 12 : 0;
            var size = 24 + count * (Width(item) + overhead);
            if (count == 0 || !HoldsReferences(item)) return size;

            long sampled = 0, bytes = 0;
            try
            {
                if (o is IList list && count > sample)
                {
                    // Spread over the list: the ends of a time-ordered log are not typical of it.
                    for (var i = 0; i < sample; i++, sampled++)
                        bytes += SizeOf(list[(int)(i * count / sample)], depth + 1, NestedSample);
                }
                else
                {
                    foreach (var e in (IEnumerable)o)
                    {
                        bytes += SizeOf(e, depth + 1, NestedSample);
                        if (++sampled >= sample) break;
                    }
                }
            }
            catch { /* changed under us: use what was sampled so far */ }
            return sampled == 0 ? size : size + (long)((double)bytes / sampled * count);
        }
    }

    private static string Clean(string field) =>
        field.StartsWith('<') && field.IndexOf('>') is > 1 and var end ? field[1..end] : field;

    private static bool IsChannel(Type t) => t.Namespace == "System.Threading.Channels";

    private static bool IsCollection(object o) => o is Array
        || (o is IEnumerable && o.GetType().Namespace?.StartsWith("System.Collections", StringComparison.Ordinal) == true
            && (o is ICollection || o.GetType().GetProperty("Count") is not null));

    private static long CountOf(object o)
    {
        try
        {
            return o is Array a ? a.LongLength
                : o is ICollection c ? c.Count
                : Convert.ToInt64(o.GetType().GetProperty("Count")!.GetValue(o));
        }
        catch { return 0; }
    }

    private static Type ItemType(Type t) => t.IsArray ? t.GetElementType()!
        : t.GetInterfaces().FirstOrDefault(i => i.IsGenericType
            && i.GetGenericTypeDefinition() == typeof(IEnumerable<>))?.GetGenericArguments()[0] ?? typeof(object);

    private static int Width(Type t) => t.IsValueType && !t.ContainsGenericParameters && !t.IsByRefLike
        ? RuntimeHelpers.SizeOf(t.TypeHandle) : IntPtr.Size;

    private static bool HoldsReferences(Type t) => !t.IsPointer && !t.IsByRefLike && !t.IsPrimitive && !t.IsEnum
        && t != typeof(DateTime) && t != typeof(decimal) && t != typeof(Guid) && t != typeof(TimeSpan)
        && (!t.IsValueType || FieldsOf(t).Any(f => HoldsReferences(f.FieldType)));

    /// <summary>Framework plumbing: large shared graphs that no store of ours owns.</summary>
    private static bool Skipped(Type t)
    {
        if (typeof(Delegate).IsAssignableFrom(t) || typeof(MemberInfo).IsAssignableFrom(t)) return true;
        var ns = t.Namespace ?? "";
        if (ns.StartsWith("System.Collections", StringComparison.Ordinal) || IsChannel(t)) return false;
        return ns.StartsWith("Microsoft.", StringComparison.Ordinal)
            || ns.StartsWith("SolaceSystems", StringComparison.Ordinal)
            || ns.StartsWith("System.Threading", StringComparison.Ordinal)
            || ns.StartsWith("System.Net", StringComparison.Ordinal)
            || ns.StartsWith("System.Reflection", StringComparison.Ordinal)
            || ns.StartsWith("System.Globalization", StringComparison.Ordinal)
            || ns.StartsWith("System.Diagnostics", StringComparison.Ordinal);
    }

    private static FieldInfo[] FieldsOf(Type type)
    {
        if (FieldCache.TryGetValue(type, out var hit)) return hit;
        var fields = new List<FieldInfo>();
        for (var t = type; t is not null && t != typeof(object); t = t.BaseType)
            fields.AddRange(t.GetFields(BindingFlags.Instance | BindingFlags.Public
                | BindingFlags.NonPublic | BindingFlags.DeclaredOnly).Where(f => !f.FieldType.IsPointer));
        return FieldCache[type] = fields.ToArray();
    }
}
