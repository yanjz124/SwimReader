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
  };

  const pk = (a, b) => { a = String(a); b = String(b); return a < b ? a + "|" + b : b + "|" + a; };
  const has = (k, g) => { const [a, b] = k.split("|"); return a === String(g) || b === String(g); };
  const other = (k, g) => { const [a, b] = k.split("|"); return a === String(g) ? b : a; };

  // ctx: owned(guid) -> bool, squawk(guid) -> "1234"|null
  function suppressed(p, ctx) {
    const [a, b, kind] = p;
    if (!S.caOn) return true;                                   // §8.1: MCI goes with it
    if (kind === "MCI" && !S.mciOn) return true;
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

  // Lines for the SSA system off indicators (§2.12, Table "System off indicators").
  function ssaOff(tcp) {
    const out = [];
    if (!S.caOn) out.push("CA");
    if (!S.mciOn) out.push("MCI");
    if (S.pos) out.push("CA INHIB" + (tcp ? " " + tcp : ""));
    return out;
  }

  const api = { state: S, filter, delta, sweep, command, ssaOff, MCI_DEFAULT,
    reset() { S.track.clear(); S.pair.clear(); S.mci.clear(); S.pos = false; S.caOn = true; S.mciOn = true; } };
  root.StarsCaInhibit = api;
})(typeof window !== "undefined" ? window : globalThis);
