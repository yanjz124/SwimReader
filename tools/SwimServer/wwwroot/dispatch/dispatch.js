const $ = id => document.getElementById(id);
const esc = s => (s==null?'':String(s)).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

// ── airport / route helpers ──────────────────────────────────────────────────
function sameApt(a, b){
  if(!a||!b) return false; a=a.toUpperCase(); b=b.toUpperCase();
  if(a===b) return true;
  const strip = s => (s.length===4 && (s[0]==='K'||s[0]==='P')) ? s.slice(1) : s;
  return strip(a)===strip(b);
}
// Turn a SWIM nasRouteText into a SimBrief-friendly space-separated route:
// drop the leading/trailing airport, DCT, and per-token /altitude suffixes.
function cleanRoute(route, orig, dest){
  if(!route) return '';
  // Split on the SWIM dot separators (.. ./. .) and whitespace, then strip any
  // per-token /speed/altitude or /time suffix (everything from the first slash).
  let toks = route.split(/\.\.|\.\/\.|\.|\s+/).filter(Boolean)
    .map(t => {
      // Coordinate fix "4149N/08447W" -> ICAO "4149N08447W" (keep both halves).
      const c = t.match(/^(\d{2,4}[NS])\/(\d{3,5}[EW])$/);
      if (c) return c[1] + c[2];
      // Otherwise strip a /speed/altitude or /time suffix (everything from the slash).
      const s = t.indexOf('/');
      return s >= 0 ? t.slice(0, s) : t;
    })
    .filter(Boolean);
  const out = [];
  for(let i=0;i<toks.length;i++){
    const t = toks[i];
    if(t==='DCT') continue;
    if(i===0 && sameApt(t,orig)) continue;
    if(i===toks.length-1 && sameApt(t,dest)) continue;
    out.push(t);
  }
  return out.join(' ');
}
function cruiseFt(c){ if(c==null) return ''; const n=Math.round(c); return n>=1000? String(n) : String(n*100); }
function flLabel(c){ if(c==null) return ''; const n=Math.round(c); return 'FL'+String(Math.round((n>=1000?n:n*100)/100)).padStart(3,'0'); }
// TDLS reports an unknown gate/runway as a literal "N/A"; treat it as absent rather than a real value.
const real = v => (v && !/^(N\/?A|UNK|NONE)$/i.test(String(v).trim())) ? v : '';

// af = the airframe picked in the AIRFRAME selector:
//   undefined -> not chosen yet (use the flight's own registration, as before)
//   null      -> "generic": send no tail data and let SimBrief use its default airframe
//   object    -> an aircraft-DB record {registration, type, selcal, icao24}
// The tail's own ICAO type drives SimBrief's variant (A21N vs A321, B38M vs B738), so picking the
// right tail lands on the right variant. Swapping variants inside SimBrief afterwards is what used
// to wipe the registration / SELCAL / Mode-S typed in there.
// A dispatch row -> the shared SimBrief flight shape. The /api/dispatch/search row has carried
// the ICAO field-10 bits (wake/equip/nav/surv/pbn/datalink) and remarks all along; the old local
// builder ignored every one of them, so SimBrief got a bare plan from this page while the flight
// table sent a full one. Same data, same module, same result now.
function sbFlight(f){
  return {
    callsign: f.callsign, fltnum: f.fltnum, airline: f.airline, type: f.type, reg: f.reg,
    orig: f.orig, dest: f.dest, altn: f.altn,
    route: cleanRoute(f.route, f.orig, f.dest),
    altFt: cruiseFt(f.cruise),            // already normalized to feet
    vfr: (f.rules || '').toUpperCase() === 'V',
    wake: f.wake,
    navCode: f.nav, datalinkCode: f.datalink, equipQualifier: f.equip,
    transponder: f.surv, pbn: f.pbn, remarks: f.remarks,
  };
}
function simbriefUrl(f, af, variant, sbType){
  return SimBrief.url(sbFlight(f), af, variant, sbType);
}
// A real ICAO 2012 flight plan, so VATSIM's prefile page can import it directly. The old version
// produced a human-readable block you had to retype field by field, which is no use to anyone.
// Same field layout as the flight table's builder, from the fields the dispatch record carries.
function icaoFpl(f, af){
  const reg  = af === undefined ? f.reg : (af && af.registration);
  const type = (af && af.type) || f.type || 'ZZZZ';

  // 8: flight rules + type of flight. An airline callsign is scheduled, anything else isn't.
  const rules = (f.rules ? String(f.rules).charAt(0).toUpperCase() : 'I');
  const f8 = rules + (f.airline && f.fltnum ? 'S' : 'N');

  // 10: equipment / surveillance. S (standard) is always present for an IFR flight.
  let eq = '';
  if(f.nav) eq += String(f.nav).replace(/\s+/g,'');
  if(f.datalink) for(const j of (String(f.datalink).match(/J\d/g)||[])) if(!eq.includes(j)) eq += j;
  if(!eq) eq = f.equip || 'S';
  if(!eq.includes('S')) eq = 'S' + eq;
  const surv = (f.surv ? String(f.surv).replace(/\s+/g,'') : 'N');

  // 15: speed is not in the dispatch record (it is a filed-route index, not a full plan) — N0000 is
  // the ICAO placeholder and VATSIM lets you fill it in. Level comes from the FILED cruise.
  let level = 'F000';
  if(f.cruise != null){
    const ft = Math.round(f.cruise) >= 1000 ? Math.round(f.cruise) : Math.round(f.cruise) * 100;
    level = (ft >= 18000 ? 'F' : 'A') + String(Math.round(ft/100)).padStart(3,'0');
  }
  const rte = cleanRoute(f.route, f.orig, f.dest) || 'DCT';

  // 18: the bits that make the plan worth pre-filling — PBN, and the tail's identity.
  const f18 = [];
  if(f.pbn) f18.push('PBN/' + String(f.pbn).replace(/\s+/g,''));
  if(reg) f18.push('REG/' + reg);
  if(af && af.selcal) f18.push('SEL/' + af.selcal);
  if(af && af.icao24) f18.push('CODE/' + af.icao24);
  const rmk = stripRmk(f.remarks);
  if(rmk) f18.push('RMK/' + rmk);

  return `(FPL-${f.callsign||'ZZZZ'}-${f8}\n`
       + `-${type}/${f.wake||'M'}-${eq}/${surv}\n`
       + `-${f.orig||'ZZZZ'}0000\n`
       + `-N0000${level} ${rte}\n`
       + `-${f.dest||'ZZZZ'}0000${f.altn ? ' ' + f.altn : ''}\n`
       + `-${f18.join(' ') || '0'})`;
}

// VATSIM's raw importer mishandles the ICAO "A###" (below-transition) level, leaving the altitude
// blank and dumping field 15 into the route — same quirk the flight table works around. Rewrite it
// to F### for the link only.
function vatsimUrl(f, af){
  const raw = icaoFpl(f, af).replace(/(\n-N\d{4})A(\d{3})\b/, '$1F$2');
  return 'https://my.vatsim.net/pilots/flightplan?raw=' + encodeURIComponent(raw);
}

// Remarks arrive with SWIM's pipe separators; flatten them for field 18.
function stripRmk(s){ return s ? String(s).replace(/\|/g,' ').replace(/\s+/g,' ').trim() : ''; }
async function copyText(btn, text, label){
  try { await navigator.clipboard.writeText(text); flash(btn, 'Copied ✓', label); return true; }
  catch { flash(btn, 'Copy failed', label); return false; }
}
function flash(btn, msg, label){
  btn.textContent = msg; btn.classList.add('done');
  setTimeout(()=>{ btn.textContent = label; btn.classList.remove('done'); }, 1500);
}

// ── timetable helpers ────────────────────────────────────────────────────────
function tally(values){
  const c = new Map();
  for(const v of values) if(v) c.set(v, (c.get(v)||0)+1);
  return [...c.entries()].sort((a,b)=>b[1]-a[1] || String(a[0]).localeCompare(String(b[0])));
}
// Ordering key: actual departure (SFDPS) when recorded, else ETA, else last seen. Only a real
// departure time is ever DISPLAYED in the DEP column — the fallbacks just place the flight in order
// (last seen is near arrival, so showing it as a departure would mislead).
function depMs(f){ return Date.parse(f.dep) || Date.parse(f.eta) || Date.parse(f.lastSeen) || 0; }
const hhmm = ms => { const d = new Date(ms); return String(d.getUTCHours()).padStart(2,'0') + String(d.getUTCMinutes()).padStart(2,'0'); };
const DOW = ['SUN','MON','TUE','WED','THU','FRI','SAT'], MON = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const dayLabel = ms => { const d = new Date(ms); return `${DOW[d.getUTCDay()]} ${String(d.getUTCDate()).padStart(2,'0')} ${MON[d.getUTCMonth()]}`; };
const dayKey = ms => new Date(ms).toISOString().slice(0,10);

// Airline names (ICAO -> "Delta Air Lines") from the airline-research catalog; one fetch per
// session. Carriers it doesn't cover just show their ICAO code.
let AIRLINE_NAMES = new Map();
(async function loadAirlineNames(){
  try {
    const cached = sessionStorage.getItem('dispatch.airlineNames');
    if(cached){ AIRLINE_NAMES = new Map(JSON.parse(cached)); return; }
    const d = await fetch('/api/airlines?days=3').then(r => r.ok ? r.json() : null);
    const pairs = ((d && d.carriers) || []).filter(c => c.icao && c.name).map(c => [c.icao, c.name]);
    AIRLINE_NAMES = new Map(pairs);
    try { sessionStorage.setItem('dispatch.airlineNames', JSON.stringify(pairs)); } catch {}
    if(RESULTS.length) render();
  } catch {}
})();
const airlineName = code => AIRLINE_NAMES.get(code) || '';

// ── render: timetable ────────────────────────────────────────────────────────
function rowHtml(f, id){
  const dep = Date.parse(f.dep);
  const gate = real(f.gate) ? `<span class="gate">${esc(f.gate)}</span>` : '<span class="muted">—</span>';
  // Arrival gate is inferred from the tail's next departure (see detail), so it's marked with *.
  const agate = real(f.arrGate)
    ? `<span class="gate inf" title="Likely — ${esc(f.reg)} next departed this gate as ${esc(f.arrGateFrom)}">${esc(f.arrGate)}</span>`
    : '<span class="muted">—</span>';
  const eta = Date.parse(f.eta) ? hhmm(Date.parse(f.eta)) : '';
  const name = airlineName(f.airline);
  return `<tr class="row" data-id="${id}">
      <td class="tm"${dep ? '' : ' title="No departure time recorded for this flight"'}>${dep ? hhmm(dep) : '<span class="muted">—</span>'}</td>
      <td class="cs">${esc(f.callsign)}</td>
      <td class="al" title="${esc(name || f.airline)}">${esc(name || f.airline || '—')}</td>
      <td class="od">${esc(f.orig)}<span class="arw">▸</span>${esc(f.dest)}</td>
      <td class="type">${esc(f.type||'—')}</td>
      <td class="muted hide-sm">${esc(f.reg||'—')}</td>
      <td class="hide-sm">${gate}</td>
      <td class="hide-sm">${agate}</td>
      <td class="muted hide-sm">${eta || '—'}</td>
    </tr>
    <tr class="detail" data-for="${id}" hidden><td colspan="9"></td></tr>`;
}

function detailHtml(f, fid){
  const rte = cleanRoute(f.route, f.orig, f.dest);
  // How common is this routing among the flights found for the same city pair?
  const samePair = RESULTS.filter(x => x.orig === f.orig && x.dest === f.dest);
  const sameRte = samePair.filter(x => cleanRoute(x.route, x.orig, x.dest) === rte).length;
  const kv = [];
  const add=(k,v)=>{ if(v!=null && v!=='') kv.push(`<div class="k">${k}</div><div class="v">${esc(v)}</div>`); };
  add('Departed', Date.parse(f.dep) ? new Date(f.dep).toISOString().replace('T',' ').slice(0,16) + 'Z' : '');
  add('ETA', Date.parse(f.eta) ? new Date(f.eta).toISOString().slice(11,16) + 'Z' : '');
  add('Cruise', f.cruise!=null?flLabel(f.cruise):'');
  add('Alternate', f.altn);
  add('Aircraft', [f.type, f.reg].filter(Boolean).join('  ·  '));
  add('Equipment', f.equip?('/'+f.equip):'');
  add('PBN', f.pbn); add('Nav', f.nav); add('Datalink', f.datalink);
  add('Dep gate / Rwy', [real(f.gate), real(f.runway)].filter(Boolean).join('  ·  '));
  add('Arr gate', real(f.arrGate) ? `${f.arrGate}  (likely — ${f.reg} next departed from it as ${f.arrGateFrom})` : '');
  // TFMS airline CDM times: the airline's gate out/in, with the scheduled time alongside.
  const gt = (act, sch) => {
    const a = Date.parse(act), s = Date.parse(sch);
    if(!a && !s) return '';
    return a ? hhmm(a) + 'Z' + (s ? `  (sched ${hhmm(s)}Z)` : '') : `sched ${hhmm(s)}Z`;
  };
  add('Gate out', gt(f.gateOut, f.gateOutSched));
  add('Gate in', gt(f.gateIn, f.gateInSched));
  add('Rules', f.rules);
  add('Remarks', f.remarks);
  add('As filed', f.route);
  const pop = samePair.length > 1
    ? `<span class="pop">${sameRte} of the ${samePair.length} ${esc(f.orig)}▸${esc(f.dest)} flights found used this routing</span>` : '';
  return `<div class="det sbwrap" data-fid="${esc(fid)}">
      <div class="rte"><span class="lbl">${esc(f.orig)} ▸ ${esc(f.dest)} · ROUTE ${pop}</span>${esc(rte||'DCT')}</div>
      <div class="kv">${kv.join('')}</div>
      ${pickerHtml(f)}
      <div class="actions">
        <a class="btn sb" href="${esc(simbriefUrl(f))}" target="_blank" rel="noopener">Open in SimBrief ▸</a>
        <button class="btn copy" type="button" data-act="route">Copy route</button>
        <a class="btn vat" href="${esc(vatsimUrl(f))}" target="_blank" rel="noopener"
           title="Open VATSIM's prefile page with this plan loaded">Prefile on VATSIM ▸</a>
        <a class="btn" href="/track/${encodeURIComponent(f.callsign)}" target="_blank" rel="noopener">Track live ▸</a>
        <a class="btn fa" href="${esc(flightAwareUrl(f.callsign))}" target="_blank" rel="noopener">FlightAware ▸</a>
      </div>
    </div>`;
}

// ── airframe picker ──────────────────────────────────────────────────────────
// Real tails come from the aircraft DB (registration, ICAO 24-bit / Mode-S, SELCAL, type). Lookups
// are cached for the page, so a list of route cards shares one fleet request per airline + type.
// Tail / fleet lookups and the airframe label live in /shared/simbrief.js — the flight table
// needs exactly the same ones, and keeping two copies is what let the two pages drift.
const getTail = SimBrief.tail, getFleet = SimBrief.fleet, afLabel = SimBrief.label;

function pickerHtml(f){
  const own = f.reg ? `<option value="${esc(f.reg)}" selected>${esc(f.reg)} — this flight</option>` : '';
  return `<div class="af">
      <label>AIRFRAME</label>
      <select class="afsel" title="Which real aircraft to pre-fill SimBrief with">
        ${own}<option value=""${f.reg ? '' : ' selected'}>Generic — no tail data</option>
      </select>
      <input class="afreg" placeholder="any reg, e.g. N107DN" maxlength="8" spellcheck="false" autocomplete="off"
             title="Type any registration and press Enter">
      <label>TYPE</label>
      <input class="aftype" list="sbtypes" maxlength="4" spellcheck="false" autocomplete="off"
             title="ICAO type SimBrief should use — change it when the filed type has no airframe, or you fly a different variant of the same aircraft">
      <label>VARIANT</label>
      <select class="afvar" title="SimBrief's Variant or Airframe — chosen here so SimBrief opens on it and keeps the tail data">
        <option value="">SimBrief default</option>
      </select>
      <div class="afinfo">${f.reg ? 'Looking up ' + esc(f.reg) + '…' : 'No registration on this flight — pick a tail from the fleet or type one.'}</div>
    </div>`;
}

async function hydratePicker(wrap){
  if(!wrap || wrap._hydrated) return;
  wrap._hydrated = true;
  const f = FLIGHT_BY_ID.get(wrap.dataset.fid); if(!f) return;
  loadSbTypes();
  const tin = wrap.querySelector('.aftype');
  if(tin && !tin.value) tin.value = f.type || '';
  wrap._recs = wrap._recs || new Map();
  const [own, fleet] = await Promise.all([getTail(f.reg), getFleet(f.type, f.airline)]);
  if(!wrap.isConnected) return;
  if(own) wrap._recs.set(own.registration, own);
  for(const a of fleet) if(a.registration) wrap._recs.set(a.registration, a);
  fillAfSelect(wrap, f, own, fleet, f.type, sel => sel.value);
}

// Rebuild the AIRFRAME options for one picker. `fleetType` is the type the fleet was fetched for,
// which is the filed type on first hydrate and the chosen TYPE after an override. `choose` picks
// the selection from the rebuilt list.
function fillAfSelect(wrap, f, own, fleet, fleetType, choose){
  const sel = wrap.querySelector('.afsel'); if(!sel) return;
  const typed = sel.querySelector('optgroup[data-typed]');      // keep anything typed while loading
  const others = fleet.filter(a => a.registration && a.registration !== f.reg);
  let html = '';
  if(f.reg) html += `<optgroup label="This flight"><option value="${esc(f.reg)}">${esc(own ? afLabel(own) : f.reg + '  ·  not in aircraft DB')}</option></optgroup>`;
  if(others.length) html += `<optgroup label="${esc(f.airline)} ${esc(fleetType)} fleet — ${others.length} tail${others.length===1?'':'s'}">${
    others.map(a => `<option value="${esc(a.registration)}">${esc(afLabel(a))}</option>`).join('')}</optgroup>`;
  // Only worth saying "no tails on record" when there was an operator to look up; a flight with
  // no 3-letter callsign prefix (a private tail) never had a fleet to show.
  else if(f.airline && fleetType && fleetType !== f.type)
    html += `<optgroup label="${esc(f.airline)} ${esc(fleetType)} fleet"><option value="" disabled>no ${esc(f.airline)} ${esc(fleetType)} tails on record</option></optgroup>`;
  html += `<option value="">Generic — no tail data</option>`;
  sel.innerHTML = html;
  if(typed) sel.insertBefore(typed, sel.firstChild);
  sel.value = choose(sel) ?? '';
  setAirframe(wrap, sel.value);
}

// TYPE was overridden by hand. Besides reloading the VARIANT list, re-fetch the operator's fleet
// for the NEW type and rebuild AIRFRAME from it — otherwise the tail list still shows the filed
// type's airframes and you can hand SimBrief a tail whose real type contradicts the type you just
// chose (pick B38M on a B738 flight and you were still offered B738 tails).
let _sbTypeSeq = 0;
async function setSbType(wrap, raw){
  const f = FLIGHT_BY_ID.get(wrap.dataset.fid); if(!f) return;
  const t = (raw || '').trim().toUpperCase();
  wrap._sbType = t;
  const eff = t || (wrap._af && wrap._af.type) || f.type;
  loadVariants(wrap, eff);

  const seq = ++_sbTypeSeq;
  wrap._fleetType = eff;
  const prev = wrap.querySelector('.afsel')?.value || '';
  const [own, fleet] = await Promise.all([getTail(f.reg), getFleet(eff, f.airline)]);
  if(!wrap.isConnected || seq !== _sbTypeSeq) return;   // a later type change supersedes this one
  wrap._recs = wrap._recs || new Map();
  if(own) wrap._recs.set(own.registration, own);
  for(const a of fleet) if(a.registration) wrap._recs.set(a.registration, a);

  fillAfSelect(wrap, f, own, fleet, eff, sel =>
    SimBrief.chooseTailForType(prev, wrap._recs, fleet, eff,
      !!prev && [...sel.options].some(o => o.value === prev && !o.disabled)));
}

function setAirframe(wrap, reg){
  const f = FLIGHT_BY_ID.get(wrap.dataset.fid); if(!f) return;
  const rec = reg ? (wrap._recs && wrap._recs.get(reg)) : null;
  // A tail not in the DB still gets its registration sent; SELCAL / Mode-S are simply unknown.
  const af = reg ? (rec || { registration: reg, type: f.type }) : null;
  wrap._af = af;
  wrap._afInDb = !!rec;
  relink(wrap);
  loadVariants(wrap, wrap._sbType || (af && af.type) || f.type);
}

// Recompute the SimBrief link and the "what gets sent" line from the current tail + variant.
function relink(wrap){
  const f = FLIGHT_BY_ID.get(wrap.dataset.fid); if(!f) return;
  const af = wrap._af, variant = wrap._variant || '';
  const link = wrap.querySelector('a.btn.sb');
  if(link) link.href = simbriefUrl(f, af, variant, wrap._sbType);
  const vat = wrap.querySelector('a.btn.vat');
  if(vat) vat.href = vatsimUrl(f, af);
  const info = wrap.querySelector('.afinfo');
  if(!info) return;
  const vsel = wrap.querySelector('.afvar');
  const vlabel = variant && vsel && vsel.selectedOptions[0] ? vsel.selectedOptions[0].textContent : '';
  const vpart = vlabel ? `  ·  variant <b>${esc(vlabel)}</b>` : '';
  if(!af){ info.innerHTML = 'Sends no tail data' + vpart + (vlabel ? '' : ' — SimBrief uses its default <b>' + esc(f.type||'') + '</b> airframe.'); return; }
  const parts = [`REG <b>${esc(af.registration)}</b>`, `type <b>${esc(af.type||f.type||'?')}</b>`];
  parts.push(af.selcal ? `SELCAL <b>${esc(af.selcal)}</b>` : '<span class="warn">no SELCAL on file</span>');
  parts.push(af.icao24 ? `Mode-S <b>${esc(af.icao24)}</b>` : '<span class="warn">no Mode-S on file</span>');
  info.innerHTML = 'SimBrief gets ' + parts.join('  ·  ') + vpart
    + (wrap._afInDb ? '' : '  <span class="warn">(tail not in the aircraft DB)</span>');
}

// FlightAware for one flight. The ident is the callsign (a GA flight's callsign IS its tail), which
// is what /live/flight/ takes; it lands on the current leg, or the most recent one if it has landed.
function flightAwareUrl(ident){
  return 'https://www.flightaware.com/live/flight/' + encodeURIComponent(String(ident||'').trim().toUpperCase());
}

// Every ICAO type SimBrief has an airframe for, fetched once and shared by every picker on the page.
let _sbTypes = null;
function loadSbTypes(){
  if(_sbTypes) return _sbTypes;
  _sbTypes = SimBrief.types().then(list => {
    const dl = document.getElementById('sbtypes');
    if(dl && !dl.options.length)
      dl.innerHTML = list.map(t => `<option value="${esc(t.type)}">${esc(t.name)}</option>`).join('');
    return list;
  });
  return _sbTypes;
}

// ── SimBrief variants ("Variant or Airframe") ────────────────────────────────
// Served per type by /api/simbrief/airframes/{type} (SimBrief's shared list, cached server-side).
// The last variant picked for a type is remembered, so choosing "Fenix A321 CFM" once sticks.
const VAR_KEY = SimBrief.variantKey;
function getVariants(type){
  type = (type||'').toUpperCase();
  if(!type) return Promise.resolve([]);
  return SimBrief.variants(type);
}
async function loadVariants(wrap, type){
  type = (type||'').toUpperCase();
  if(wrap._varType === type) return;
  wrap._varType = type;
  const list = await getVariants(type);
  if(wrap._varType !== type || !wrap.isConnected) return;    // tail changed again meanwhile
  const sel = wrap.querySelector('.afvar'); if(!sel) return;
  if(!list.length){
    sel.innerHTML = `<option value="">No SimBrief variants for ${esc(type||'this type')} — default</option>`;
    wrap._variant = ''; relink(wrap); return;
  }
  sel.innerHTML = list.map(v =>
    `<option value="${esc(v.id)}">${esc(v.label)}${v.engines && !v.isDefault ? '  ·  ' + esc(v.engines) : ''}</option>`).join('');
  // Variants can be shared across a family (E170/E75L/E75S/E75X), and the server reports the
  // family head — remember the choice against that so one pick covers all of them.
  const key = (list[0] && list[0].fam) || type;
  wrap._varKey = key;
  let pick = '';
  try { pick = localStorage.getItem(VAR_KEY(key)) || ''; } catch {}
  if(!list.some(v => v.id === pick)) pick = (list.find(v => v.isDefault) || list[0]).id;
  sel.value = pick;
  wrap._variant = pick;
  relink(wrap);
}

$('out').addEventListener('change', e => {
  const ti = e.target.closest('.aftype');
  if(ti){
    const wrap = ti.closest('.sbwrap'); if(!wrap) return;
    setSbType(wrap, ti.value);
    return;
  }
  const sel = e.target.closest('.afsel');
  if(sel){ setAirframe(sel.closest('.sbwrap'), sel.value); return; }
  const v = e.target.closest('.afvar');
  if(v){
    const wrap = v.closest('.sbwrap');
    wrap._variant = v.value;
    try { if(wrap._varKey) localStorage.setItem(VAR_KEY(wrap._varKey), v.value); } catch {}
    // Apply the same choice to every other picker showing this type, so one pick covers the page.
    $('out').querySelectorAll('.sbwrap').forEach(w => {
      if(w === wrap || w._varType !== wrap._varType) return;
      const s2 = w.querySelector('.afvar');
      if(s2 && [...s2.options].some(o => o.value === v.value)){ s2.value = v.value; w._variant = v.value; relink(w); }
    });
    relink(wrap);
  }
});
async function pickTypedReg(input){
  const wrap = input.closest('.sbwrap');
  const reg = input.value.trim().toUpperCase(); if(!reg || !wrap) return;
  wrap.querySelector('.afinfo').textContent = 'Looking up ' + reg + '…';
  const rec = await getTail(reg);
  const sel = wrap.querySelector('.afsel');
  wrap._recs = wrap._recs || new Map();
  if(rec) wrap._recs.set(rec.registration, rec);
  const val = rec ? rec.registration : reg;
  if(![...sel.options].some(o => o.value === val)){
    let grp = sel.querySelector('optgroup[data-typed]');
    if(!grp){ grp = document.createElement('optgroup'); grp.label = 'Typed'; grp.dataset.typed = '1'; sel.insertBefore(grp, sel.firstChild); }
    const o = document.createElement('option'); o.value = val;
    o.textContent = rec ? afLabel(rec) + (rec.type ? '  ·  ' + rec.type : '') : reg + '  ·  not in aircraft DB';
    grp.appendChild(o);
  }
  sel.value = val;
  setAirframe(wrap, val);
  input.value = '';
}
$('out').addEventListener('keydown', e => {
  const inp = e.target.closest('.afreg');
  if(inp && e.key === 'Enter'){ e.preventDefault(); pickTypedReg(inp); }
});
$('out').addEventListener('input', e => {
  const inp = e.target.closest('.afreg'); if(!inp) return;
  inp.value = inp.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
});

// ── state + wiring ───────────────────────────────────────────────────────────
let RESULTS = [];
const FLIGHT_BY_ID = new Map();
// Result filters (on top of the search): chosen airlines and types. Empty set = all. Within a
// row a flight must match ANY chosen chip; across the two rows it must match BOTH.
const FILTER = { airline: new Set(), type: new Set() };
const passes = (f, skip) =>
  (skip === 'airline' || !FILTER.airline.size || FILTER.airline.has(f.airline || '')) &&
  (skip === 'type'    || !FILTER.type.size    || FILTER.type.has(f.type || ''));

function chipsHtml(field, counts){
  const sel = FILTER[field];
  const all = `<button type="button" class="chip${sel.size ? '' : ' on'}" data-f="${field}" data-v="">ALL</button>`;
  return all + counts.map(([v, n]) => {
    const title = field === 'airline' ? (airlineName(v) || v) : v;
    return `<button type="button" class="chip${sel.has(v) ? ' on' : ''}" data-f="${field}" data-v="${esc(v)}" title="${esc(title)}">${esc(v)} <span class="n">${n}</span></button>`;
  }).join('');
}

function render(){
  FLIGHT_BY_ID.clear();
  if(!RESULTS.length){
    $('filters').hidden = true;
    $('out').innerHTML = `<div class="msg">No matching flights in the last ${$('days').value} day${$('days').value==='1'?'':'s'}.<br>
      <b>Try</b> fewer filters, a longer look-back, or a busier route.</div>`;
    return;
  }
  // Faceted counts: each row counts flights that pass the OTHER row's filter, so the numbers
  // always say what you'd get by clicking.
  $('fAir').innerHTML  = chipsHtml('airline', tally(RESULTS.filter(f => passes(f, 'airline')).map(f => f.airline || '')));
  $('fType').innerHTML = chipsHtml('type',    tally(RESULTS.filter(f => passes(f, 'type')).map(f => f.type || '')));
  $('filters').hidden = false;

  const list = RESULTS.filter(f => passes(f));
  const shown = list.length === RESULTS.length ? '' : ` · showing <b>${list.length}</b>`;
  $('status').innerHTML = `<b>${RESULTS.length}</b> flight${RESULTS.length===1?'':'s'}${shown}`
    + (RESULTS.length >= 200 ? ' · the 200 most recent — narrow the search for more' : '');
  if(!list.length){
    $('out').innerHTML = '<div class="msg">No flights match both filters. <b>Clear one</b> to see more.</div>';
    return;
  }
  // Timetable: newest day first, and within a day in departure order, like a departures board.
  const byDay = new Map();
  for(const f of list){
    const k = dayKey(depMs(f) || Date.now());
    if(!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(f);
  }
  const days = [...byDay.keys()].sort().reverse();
  let i = 0, body = '';
  for(const k of days){
    const flights = byDay.get(k).sort((a,b) => depMs(a) - depMs(b));
    body += `<tr class="day"><td colspan="9">${dayLabel(Date.parse(k + 'T12:00:00Z'))}<span class="muted"> · ${flights.length} flight${flights.length===1?'':'s'}</span></td></tr>`;
    for(const f of flights){ const id = 'f' + (i++); FLIGHT_BY_ID.set(id, f); body += rowHtml(f, id); }
  }
  $('out').innerHTML = `<div class="tblwrap"><table><thead><tr>
      <th>DEP Z</th><th>FLIGHT</th><th>AIRLINE</th><th>ROUTE</th><th>TYPE</th>
      <th class="hide-sm">REG</th><th class="hide-sm">DEP GATE</th><th class="hide-sm" title="Inferred from the airframe's next departure">ARR GATE</th><th class="hide-sm">ETA Z</th>
    </tr></thead><tbody>${body}</tbody></table></div>`;
}

$('filters').addEventListener('click', e => {
  const c = e.target.closest('.chip[data-f]'); if(!c) return;
  const set = FILTER[c.dataset.f], v = c.dataset.v;
  if(!v) set.clear();
  else if(set.has(v)) set.delete(v);
  else set.add(v);
  render();
});

// One delegated listener handles every click in the timetable.
$('out').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]');
  if(act){
    const a = act.dataset.act;
    const det = act.closest('tr.detail');
    const f = det && FLIGHT_BY_ID.get(det.dataset.for);
    if(f && a==='route'){ copyText(act, cleanRoute(f.route, f.orig, f.dest) || 'DCT', 'Copy route'); return; }
    return;
  }
  const tr = e.target.closest('tr.row');
  if(tr && !e.target.closest('a')){
    const det = tr.parentElement.querySelector(`tr.detail[data-for="${tr.dataset.id}"]`);
    const f = FLIGHT_BY_ID.get(tr.dataset.id);
    if(!det || !f) return;
    const opening = det.hidden;
    tr.parentElement.querySelectorAll('tr.detail').forEach(d => d.hidden = true);
    tr.parentElement.querySelectorAll('tr.row.open').forEach(r => r.classList.remove('open'));
    if(opening){
      det.firstElementChild.innerHTML = detailHtml(f, tr.dataset.id);
      det.hidden = false; tr.classList.add('open');
      hydratePicker(det.querySelector('.sbwrap'));
    }
  }
});

function formParams(){
  const p = new URLSearchParams();
  for(const k of ['orig','dest','airline','type']){ const v=$(k).value.trim().toUpperCase(); if(v) p.set(k, v); }
  p.set('days', $('days').value);
  return p;
}
const hasCriteria = p => ['orig','dest','airline','type'].some(k=>p.has(k));

let searchSeq = 0;
let searchAbort = null;          // in-flight request, so a new search can cancel it
const SEARCH_TIMEOUT_MS = 60000;

// The SEARCH button is deliberately NEVER disabled. It used to be disabled for the duration of
// the request, which read as "the button doesn't work": a city-pair search took 2.5-4.5 s (see
// MaxCachedDates), and if the fetch stalled — easy enough through the tunnel — the finally block
// never ran and the button stayed dead until a reload, with no way for the user to tell why.
// Superseding is already safe: every run takes a sequence number and a late reply whose number is
// stale is dropped, so the worst a double-click costs is one abandoned request, which we abort.
async function search(ev){
  if(ev) ev.preventDefault();
  const p = formParams();
  if(!hasCriteria(p)){
    showBar('Enter at least one of <b>FROM</b>, <b>TO</b>, <b>AIRLINE</b> or <b>AIRCRAFT</b>.');
    $('filters').hidden = true;
    $('out').innerHTML = examplesHtml(); return;
  }
  const seq = ++searchSeq;
  try { searchAbort?.abort(); } catch {}
  const ac = new AbortController();
  searchAbort = ac;
  const timer = setTimeout(() => { try { ac.abort(); } catch {} }, SEARCH_TIMEOUT_MS);
  $('go').classList.add('busy');
  showBar('<span class="spin">◌</span> Searching…');
  $('filters').hidden = true;
  $('out').innerHTML = '';
  history.replaceState(null, '', '/dispatch?' + p.toString());
  try {
    const q = new URLSearchParams(p); q.set('limit', '200');
    const r = await fetch('/api/dispatch/search?' + q.toString(), { signal: ac.signal });
    const data = await r.json();
    if(seq !== searchSeq) return;                       // a newer search superseded this one
    if(data && data.error){ showBar(esc(data.error)); return; }
    RESULTS = Array.isArray(data) ? data : [];
    FILTER.airline.clear(); FILTER.type.clear();
    showBar('');
    render();
  } catch(err){
    if(seq !== searchSeq) return;                       // superseded: its abort is not an error
    showBar(err.name === 'AbortError'
      ? 'Search timed out after ' + (SEARCH_TIMEOUT_MS/1000) + 's — press SEARCH to try again.'
      : 'Search failed: ' + esc(err.message));
  } finally {
    clearTimeout(timer);
    if(seq === searchSeq){ $('go').classList.remove('busy'); searchAbort = null; }
  }
}
function showBar(html){
  $('bar').hidden = false;
  $('status').innerHTML = html;
}

// ── empty state: example searches ────────────────────────────────────────────
const EXAMPLES = [
  { label:'KATL ▸ KLGA', q:{orig:'KATL', dest:'KLGA'} },
  { label:'KORD ▸ KDCA', q:{orig:'KORD', dest:'KDCA'} },
  { label:'KJFK ▸ KLAX', q:{orig:'KJFK', dest:'KLAX'} },
  { label:'KSFO ▸ KSEA', q:{orig:'KSFO', dest:'KSEA'} },
  { label:'Southwest 737 MAX', q:{airline:'SWA', type:'B38M'} },
  { label:'Everything out of KDEN', q:{orig:'KDEN'} },
];
function examplesHtml(){
  return `<div class="msg">Find a real route to fly.<br>Pick an example or fill in the form above:
    <div class="chips" style="justify-content:center;margin-top:14px">${
      EXAMPLES.map((x,i)=>`<button type="button" class="chip" data-ex="${i}">${esc(x.label)}</button>`).join('')
    }</div></div>`;
}
document.addEventListener('click', e => {
  const c = e.target.closest('[data-ex]'); if(!c) return;
  const x = EXAMPLES[+c.dataset.ex];
  for(const k of ['orig','dest','airline','type']) $(k).value = x.q[k] || '';
  search();
});

// ── form conveniences ────────────────────────────────────────────────────────
$('f').addEventListener('submit', search);
$('swap').addEventListener('click', () => {
  const o = $('orig').value; $('orig').value = $('dest').value; $('dest').value = o;
  if(hasCriteria(formParams())) search();
});
$('clr').addEventListener('click', () => {
  for(const k of ['orig','dest','airline','type']) $(k).value = '';
  $('bar').hidden = true; $('filters').hidden = true; RESULTS = [];
  $('out').innerHTML = examplesHtml();
  history.replaceState(null, '', '/dispatch');
  $('orig').focus();
});
// Type in upper case as you go (the API is case-insensitive, this is just for readability).
for(const k of ['orig','dest','airline','type']){
  $(k).addEventListener('input', e => {
    const el = e.target, pos = el.selectionStart;
    el.value = el.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    try { el.setSelectionRange(pos, pos); } catch {}
  });
}

// ── start ────────────────────────────────────────────────────────────────────
// Opening the page never repeats an old search. Only a link someone followed (/dispatch?orig=...) in
// a tab of its own runs by itself. A home desktop window is different: the desktop reopens its saved
// windows at the address they last had, so there the parameters are a leftover search, not a request.
(function(){
  try { localStorage.removeItem('dispatch.last'); } catch {}     // written by earlier versions
  const url = new URLSearchParams(location.search);
  if(window.parent !== window){
    if(location.search) history.replaceState(null, '', '/dispatch');
  } else if(hasCriteria(url)){
    for(const k of ['orig','dest','airline','type']) if(url.get(k)) $(k).value = url.get(k);
    if(url.get('days')) $('days').value = url.get('days');
    search();
    return;
  }
  $('out').innerHTML = examplesHtml();
})();
