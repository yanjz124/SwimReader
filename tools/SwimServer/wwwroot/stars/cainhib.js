// Conflict alert inhibit commands — TI 6191.409 §7.9-7.13 and §7.17-7.19 (controller), §8.1-8.2
// (supervisor). Pure: loads in node (globalThis.StarsCaInhibit) and in the page (window.StarsCaInhibit).
//
//   <CA> K <slew>  |  <CA> K␣ACID Enter     §7.9   toggle CA for an owned track           → Δ
//   <CA> <slew>                             §7.10  toggle the pair the owned track is in   → Δ
//   <CA> P <slew>  |  <CA> P␣ACID Enter     §7.11  inhibit the current pair of one track
//   <CA> P␣ACID <slew>                      §7.11 / §7.12  inhibit, or enable an inhibited pair
//   <CA> C [E|I] Enter                      §7.13  pairs where both tracks are ours  → SSA "CA INHIB"
//   <CA> M [code] <slew> | M␣ACID [code] Enter §7.17  MCI suppression against a beacon code  → Δ
//   <CA> A E|I Enter, <CA> M E|I Enter      §8.1 / §8.2  CA / MCI processing           → SSA "CA" / "MCI"
//   <CA> Q Q [apt] Enter | <CA> Q Q <slew>   §4.9.14 / §4.9.10  CA Suppression zone list: toggle / move
//   <CA> Q apt [zone] S|C Enter             §8.4   suppress / clear type 1 zones, or one type 2 zone
//   <CA> Q Z Enter                          §8.5   clear every zone                    → SSA "CA ZONE"
//
// Zones: the server tags each conflicting track with its type 1 / type 2 zone ("BOS 04R 2") and
// sends the facility's zone list; which zones are suppressed is kept here. Zone defaults are
// adaptation and not published: ours start with type 2 zones SET and type 1 zones CLR, the state
// the manual's Fig. 4-10 shows for BOS.
// SSA "CA ZONE" (§8.5) lights only for zones a controller set: type 1 zones, or a type 2 zone set
// again after CA Q Z. The default SET type 2 zones are our stand-in for adaptation and exist at
// every airport in the facility, so counting them lit the indicator on every scope at all times.
//
// The manual makes every one of these system-wide. Nothing here is sent back to the feed, so they
// act on this scope only. CA itself is DGScope's engine on the server (UpdateType 4); this module
// only decides which of its pairs are shown.
(function (root) {
  const MCI_DEFAULT = "0477";            // §7.17: "0477 or other adapted default code"

  const S = {
    track: new Set(),      // §7.9 CA-inhibited tracks (guid)
    pair: new Set(),       // §7.10-7.12 pair-wise inhibits ("a|b", sorted)
    mci: new Map(),        // §7.17 guid -> suppressed beacon code
    pos: false,            // §7.13 CA inhibited for pairs owned by this position
    caOn: true,            // §8.1
    mciOn: true,           // §8.2
    z1: new Map(),         // §8.4 airport -> type 1 zones suppressed (default false)
    z2: new Map(),         // §8.4 "APT RWY" -> type 2 zone suppressed (default z2Default)
    z2Default: true,
    tags: new Map(),       // guid -> "APT RWY T" (server, conflicting tracks only)
    zoneList: {},          // APT -> { Lat, Lon, Rwys: [...] } (server)
    listApt: null,         // airport whose CA Suppression zone list is shown, null = hidden
    lastApt: null,         // last airport named in CA Q Q (§4.9.10)
  };

  const pk = (a, b) => { a = String(a); b = String(b); return a < b ? a + "|" + b : b + "|" + a; };
  const has = (k, g) => { const [a, b] = k.split("|"); return a === String(g) || b === String(g); };
  const other = (k, g) => { const [a, b] = k.split("|"); return a === String(g) ? b : a; };

  const aptKey = a => { a = String(a || "").trim().toUpperCase(); return /^K[A-Z]{3}$/.test(a) ? a.slice(1) : a; };
  const z2Set = (apt, rwy) => { const k = apt + " " + rwy; return S.z2.has(k) ? S.z2.get(k) : S.z2Default; };
  // A track in a SET zone takes no CA or MCI alert (§8.4: "CA/MCI alerts in specified areas").
  function inSetZone(g) {
    const tag = S.tags.get(String(g));
    if (!tag) return false;
    const [apt, rwy, type] = tag.split(" ");
    return type === "1" ? !!S.z1.get(apt) : z2Set(apt, rwy);
  }
  function anyZoneSet() {
    for (const [apt, z] of Object.entries(S.zoneList)) {
      if (S.z1.get(apt)) return true;
      for (const r of z.Rwys || []) if (z2Set(apt, r)) return true;
    }
    return false;
  }
  function commandedZoneSet() {
    for (const v of S.z1.values()) if (v) return true;
    if (!S.z2Default) for (const v of S.z2.values()) if (v) return true;
    return false;
  }
  function setZones(tags, list) {
    if (tags) S.tags = new Map(Object.entries(tags));
    if (list) S.zoneList = list;
  }
  // Fig. 4-10: "BOS CA ZONE STATUS", "ARPT CLR" (type 1 zones), then each type 2 zone.
  function zoneListLines() {
    const z = S.listApt && S.zoneList[S.listApt];
    if (!z) return null;
    const st = on => on ? "SET" : "CLR";
    return [`${S.listApt} CA ZONE STATUS`, `ARPT  ${st(S.z1.get(S.listApt))}`,
      ...(z.Rwys || []).map(r => `${r.padEnd(5)} ${st(z2Set(S.listApt, r))}`)];
  }

  // ctx: owned(guid) -> bool, squawk(guid) -> "1234"|null
  function suppressed(p, ctx) {
    const [a, b, kind] = p;
    if (!S.caOn) return true;                                   // §8.1: MCI goes with it
    if (kind === "MCI" && !S.mciOn) return true;
    if (inSetZone(a) || inSetZone(b)) return true;
    if (S.track.has(String(a)) || S.track.has(String(b))) return true;
    if (S.pair.has(pk(a, b))) return true;
    if (S.pos && ctx.owned(a) && ctx.owned(b)) return true;
    if (kind === "MCI") {
      for (const [m, x] of [[a, b], [b, a]]) {
        const code = S.mci.get(String(m));
        if (code && ctx.squawk(x) === code) return true;
      }
    }
    return false;
  }
  function filter(pairs, ctx) { return (pairs || []).filter(p => !suppressed(p, ctx)); }

  // Δ in data block field 2 (Rev 30 Fig. 2-20): CA or MCI inhibited for this track.
  function delta(g) {
    g = String(g);
    if (S.track.has(g) || S.mci.has(g)) return true;
    for (const k of S.pair) if (has(k, g)) return true;
    return false;
  }

  // Automatic removal (§7.9-7.13 notes, §7.17): handoff, dropped / disassociated track, ownership
  // lost. MCI suppression survives a coast. ctx: alive(guid) -> bool, handoff(guid) -> bool,
  // owned(guid) -> bool.
  function sweep(ctx) {
    const gone = g => !ctx.alive(g) || ctx.handoff(g);
    for (const g of [...S.track]) if (gone(g) || !ctx.owned(g)) S.track.delete(g);
    for (const g of [...S.mci.keys()]) if (gone(g) || !ctx.owned(g)) S.mci.delete(g);
    for (const k of [...S.pair]) {
      const [a, b] = k.split("|");
      if (gone(a) || gone(b) || (!ctx.owned(a) && !ctx.owned(b))) S.pair.delete(k);
    }
  }

  function dropPairsOf(g) { for (const k of [...S.pair]) if (has(k, g)) S.pair.delete(k); }

  // Raw (unfiltered) pairs the given track is in, as partner guids.
  function partners(raw, g) {
    const out = new Set();
    for (const [a, b] of raw || []) {
      if (String(a) === String(g)) out.add(String(b));
      else if (String(b) === String(g)) out.add(String(a));
    }
    return [...out];
  }
  function inhibitedPartners(g) { return [...S.pair].filter(k => has(k, g)).map(k => other(k, g)); }

  // Run the text after the CA key. env:
  //   rest      text after "CA" (spaces kept)
  //   clicked   slewed track guid or null
  //   enter     true for the Enter path
  //   raw       unfiltered CA pairs [[a, b, kind], ...]
  //   owned(g), find(token) -> { guid } | { err }
  // Returns { response } (an error / informational message) or {}.
  function command(env) {
    const rest = String(env.rest || "").trim().toUpperCase();
    const parts = rest ? rest.split(/\s+/) : [];
    const verb = parts[0] || "";
    const g = env.clicked != null ? String(env.clicked) : null;
    const R = response => ({ response });
    const resolve = tok => { const r = env.find(tok); return r || { err: "NO TRK" }; };

    // §8.1 CA A E|I and §8.2 CA M E|I (Enter, nothing else on the line).
    if ((verb === "AE" || verb === "AI") && env.enter && parts.length === 1 && g == null) {
      const on = verb === "AE";
      if (S.caOn === on) return R("NO CHANGE");
      S.caOn = on; return {};
    }
    if (verb[0] === "A") return R("FORMAT");
    if ((verb === "ME" || verb === "MI") && env.enter && parts.length === 1 && g == null) {
      const on = verb === "ME";
      if (S.mciOn === on) return R("NO CHANGE");
      S.mciOn = on; return {};
    }

    // §4.9.10 / §4.9.14 / §8.4 / §8.5: CA Suppression zones.
    if (verb[0] === "Q") return zoneCommand(verb, parts, g, env, R);

    if (!S.caOn) return R("ILL FNCT - CA OFF");

    // §7.13 CA C [E|I] Enter.
    if (verb[0] === "C") {
      if (!env.enter || g != null || parts.length > 1 || !/^C[EI]?$/.test(verb)) return R("FORMAT");
      S.pos = verb === "C" ? !S.pos : verb === "CI";
      return {};
    }

    // §7.9 CA K <slew> | CA K ACID Enter.
    if (verb === "K") {
      let t = g;
      if (t == null) {
        if (!env.enter || parts.length !== 2) return R("FORMAT");
        const r = resolve(parts[1]); if (r.err) return R(r.err); t = r.guid;
      } else if (parts.length > 1) return R("FORMAT");
      if (!env.owned(t)) return R("ILL TRK");
      if (S.track.has(t)) { S.track.delete(t); return {}; }
      S.track.add(t); dropPairsOf(t); S.mci.delete(t);
      return {};
    }

    // §7.10 CA <slew>.
    if (!verb) {
      if (g == null) return R("FORMAT");
      if (!env.owned(g)) return R("ILL TRK");
      const inh = inhibitedPartners(g);
      if (inh.length > 1) return R("MULT CONFL");
      if (inh.length === 1) { S.pair.delete(pk(g, inh[0])); return {}; }
      const cur = partners(env.raw, g);
      if (cur.length > 1) return R("MULT CONFL");
      if (!cur.length) return R("ILL TRK");
      S.pair.add(pk(g, cur[0]));
      return {};
    }

    // §7.11 / §7.12 CA P.
    if (verb === "P") {
      if (parts.length > 2) return R("FORMAT");
      let a, b = null;
      if (parts.length === 2) {
        const r = resolve(parts[1]); if (r.err) return R(r.err); a = r.guid;
        if (g != null) b = g; else if (!env.enter) return R("FORMAT");
      } else {
        if (g == null) return R("FORMAT");
        a = g;
      }
      if (b == null) {                                           // one track: its single conflict
        const cur = partners(env.raw, a);
        if (cur.length > 1) return R("MULT CONFL");
        if (!cur.length) return R("ILL TRK");
        b = cur[0];
      }
      if (!env.owned(a) && !env.owned(b)) return R("ILL TRK");
      const k = pk(a, b);
      if (S.pair.has(k)) { S.pair.delete(k); return {}; }       // §7.12 enable
      if (!partners(env.raw, a).includes(String(b))) return R("ILL TRK");
      S.pair.add(k);
      return {};
    }

    // §7.17 CA M [code] <slew> | CA M ACID [code] Enter.
    if (verb[0] === "M") {
      let t, code = null;
      if (g != null) {
        if (parts.length > 1) return R("FORMAT");
        const c = verb.slice(1);
        if (c && !/^[0-7]{4}$/.test(c)) return R("FORMAT");
        t = g; code = c || null;
      } else {
        if (verb !== "M" || !env.enter || parts.length < 2 || parts.length > 3) return R("FORMAT");
        if (parts[2] && !/^[0-7]{4}$/.test(parts[2])) return R("FORMAT");
        const r = resolve(parts[1]); if (r.err) return R(r.err === "NO TRK" ? "NO FLIGHT" : r.err);
        t = r.guid; code = parts[2] || null;
      }
      if (!env.owned(t)) return R("ILL TRK");
      const cur = S.mci.get(t);
      if (cur && (!code || code === cur)) { S.mci.delete(t); return {}; }
      S.mci.set(t, code || MCI_DEFAULT);
      S.track.delete(t); dropPairsOf(t);
      return {};
    }

    return R("FORMAT");
  }

  // env.defaultApt(): the TCP's default airport (the zone airport nearest the scope's center here).
  // Returns { response } or { move: true } when the list should go to the slewed location.
  function zoneCommand(verb, parts, g, env, R) {
    const known = a => S.zoneList[a] && (S.zoneList[a].Rwys || []).length ? a : null;
    if (verb.startsWith("QQ")) {                                 // list
      let apt = verb.slice(2) || parts[1] || "";
      if (parts.length > (verb.length > 2 ? 1 : 2)) return R("FORMAT");
      if (env.clicked != null) return R("FORMAT");
      if (!env.enter) {                                          // §4.9.10: slew a location
        S.listApt = S.listApt || S.lastApt || known(aptKey(env.defaultApt?.()));
        return S.listApt ? { move: true } : R("ILL AIRPORT");
      }
      if (!apt) {
        if (S.listApt) { S.listApt = null; return {}; }
        apt = env.defaultApt?.() || "";
      }
      const a = known(aptKey(apt));
      if (!a) return R("ILL AIRPORT");
      S.listApt = a; S.lastApt = a;
      return {};
    }
    if (verb === "QZ") {                                         // §8.5
      if (!env.enter || g != null || parts.length > 1) return R("FORMAT");
      if (!anyZoneSet()) return R("NO CHANGE");
      S.z1.clear(); S.z2.clear(); S.z2Default = false;
      return {};
    }
    // §8.4 CA Q apt [zone] S|C
    if (!env.enter || g != null) return R("FORMAT");
    const toks = [verb.slice(1), ...parts.slice(1)].filter(Boolean);
    if (toks.length < 2 || toks.length > 3) return R("FORMAT");
    const sc = toks[toks.length - 1];
    if (sc !== "S" && sc !== "C") return R("FORMAT");
    const apt = known(aptKey(toks[0]));
    if (!apt) return R("ILL AIRPORT");
    const on = sc === "S";
    if (toks.length === 3) {
      const rwy = toks[1];
      if (!(S.zoneList[apt].Rwys || []).includes(rwy)) return R("ILL TYPE 2 ZONE");
      if (z2Set(apt, rwy) === on) return R("NO CHANGE");
      S.z2.set(apt + " " + rwy, on);
    } else {
      if (!!S.z1.get(apt) === on) return R("NO CHANGE");
      S.z1.set(apt, on);
    }
    return {};
  }

  // Lines for the SSA system off indicators (§2.12, Table "System off indicators").
  function ssaOff(tcp) {
    const out = [];
    if (!S.caOn) out.push("CA");
    if (!S.mciOn) out.push("MCI");
    if (S.pos) out.push("CA INHIB" + (tcp ? " " + tcp : ""));
    if (commandedZoneSet()) out.push("CA ZONE");               // §8.5, System off indicators (see top)
    return out;
  }

  const api = { state: S, filter, delta, sweep, command, ssaOff, setZones, zoneListLines, MCI_DEFAULT,
    reset() {
      S.track.clear(); S.pair.clear(); S.mci.clear(); S.pos = false; S.caOn = true; S.mciOn = true;
      S.z1.clear(); S.z2.clear(); S.z2Default = true; S.tags.clear(); S.zoneList = {}; S.listApt = null; S.lastApt = null;
    } };
  root.StarsCaInhibit = api;
})(typeof window !== "undefined" ? window : globalThis);
