// SSA ATPA in-trail lines, TI 6191.409 Rev 30 Table 2-19 fields M2 and M3, and §8 "Enable /
// inhibit ATPA" (p. 8-53) and "Enable / inhibit ATPA Approach Volume" (p. 8-55).
//
//   M2  "INTRAIL ON" alone when none of the volumes of interest has been disabled since the last
//       configuration change; otherwise "INTRAIL OFF: " and the DISABLED volume IDs.
//   M3  "INTRAIL 2.5 ON: " and the volumes with 2.5 nm reduced separation enabled; empty (not
//       shown here) when none has it.
//   Both: a plus sign at the end when the volumes do not all fit; neither line is shown when ATPA
//   is disabled system-wide, and "INTRAIL" goes on the System OFF indicators line instead.
//
// The manual gives no width for "space limitations". MAX_CHARS = 32 is ours: it is the line
// length STARS uses for the SSA's other free text (GI text, system messages). See the STARS
// fidelity ledger. "Of interest to this TCP" is adaptation we do not have, so every volume in the
// facility's profile counts.
// Pure; loads in node as globalThis.StarsIntrail.
(function (root) {
  "use strict";

  const MAX_CHARS = 32;

  // "PREFIX: A B C" cut to max characters, ending " +" when some IDs were left out.
  function fit(prefix, ids, max = MAX_CHARS) {
    let s = prefix;
    for (let i = 0; i < ids.length; i++) {
      const next = s + " " + ids[i];
      const last = i === ids.length - 1;
      if (next.length > (last ? max : max - 2)) return s + " +";
      s = next;
    }
    return s;
  }

  // atpa = { Active, Volumes: [{ VolumeId, Active, TwoPointFiveEnabled, TwoPointFiveActive }] }.
  // Returns { lines: [...status-area lines], off: bool (add "INTRAIL" to the System OFF line) }.
  function lines(atpa, max = MAX_CHARS) {
    const vols = atpa && Array.isArray(atpa.Volumes) ? atpa.Volumes : [];
    if (!vols.length) return { lines: [], off: false };          // ATPA not adapted
    if (!atpa.Active) return { lines: [], off: true };
    const out = [];
    const disabled = vols.filter(v => !v.Active).map(v => v.VolumeId);
    out.push(disabled.length ? fit("INTRAIL OFF:", disabled, max) : "INTRAIL ON");
    const t25 = vols.filter(v => v.Active && v.TwoPointFiveEnabled && v.TwoPointFiveActive)
      .map(v => v.VolumeId);
    if (t25.length) out.push(fit("INTRAIL 2.5 ON:", t25, max));
    return { lines: out, off: false };
  }

  root.StarsIntrail = { MAX_CHARS, fit, lines };
})(typeof window !== "undefined" ? window : globalThis);
