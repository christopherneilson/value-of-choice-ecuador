// app.js — "Choose the rule": map + rule toggle + metrics + sliders + one-family panel, on ../engine/engine.js
import { buildMarket, simulate, familyCard } from "../engine/engine.js";
import { deriveMarket } from "./market.js";
import { t, nf, init as i18nInit, mountToggle, getLang } from "../shared/i18n.js";
import { RULE, RULE_TEXT, UNPLACED, SCHOOL_STROKE, bandFill, bandWords, bandScale } from "../shared/palette.js";

const GRADE_EN = { 2: "Preschool 1", 3: "Preschool 2" };
const gradeName = g => t(`grade.${g}`, GRADE_EN[g]);
// The paper's real-data numbers by grade: access verbatim from tables/table_comparison_grade{2,3}.tex,
// the share of the range and the gain from its Table 10 (tables/v5_numbers.tex). `near` is NOT one of
// them: the manuscript reports only the pooled share (28% do not rank their nearest school first). The
// per-grade split is the authors' own calculation from the December estimation sample, and the page
// labels it as such.
const PAPER = {
  2: { dc_listed: 64.80, da_listed: 96.31, da_first: 93.31, rec: 99.7, gain: 0.188, near: 64 },
  3: { dc_listed: 43.23, da_listed: 70.57, da_first: 58.30, rec: 88.6, gain: 0.128, near: 61 },
};
const RULE_EN = {
  dc: { name: "Distance rule", color: RULE.dc, info: "The status quo: each family is offered its nearest school with a seat; ties by one lottery per family. Families' stated preferences play no role." },
  da: { name: "Deferred acceptance", color: RULE.da, info: "The deployed rule: families' reported lists, with the remaining schools appended in distance order; priorities sibling > reported > appended, one lottery per family–school pair." },
  sic: { name: "Benchmark", color: RULE.sic, info: "Constrained-efficient benchmark: stable improvement cycles applied to the deferred-acceptance outcome — the most a priority-respecting mechanism can add." },
};
const ruleName = r => t(`rule.${r}`, RULE_EN[r].name);
const ruleInfo = r => t(`rule.${r}.info`, RULE_EN[r].info);
const AWARE_ALL = 9;   // slider position meaning "every school"
// The map outlines the families a rule places in a different school from the rule it is read against:
// deferred acceptance against the distance rule (the value of choice), the benchmark against deferred
// acceptance (what a better algorithm adds), the distance rule against deferred acceptance.
const CMP = { dc: "da", da: "dc", sic: "da" };
const RULE_LOWER = { dc: "the distance rule", da: "deferred acceptance", sic: "the benchmark" };
const ruleLower = r => t(`sim.cmp.${r}`, RULE_LOWER[r]);
const MOVED = "#111";
// The "follow one family" card points at this family (1-based) in Preschool 1 under the default settings.
// Its sentence is written from the family's own card once that scenario has run, so the copy cannot
// drift from what the card shows; until then (or if the family stops illustrating the point) the card
// keeps its claim-free fallback.
const TRY_FAMILY = 16;
// A programme's label: the school's id, and "afternoon" for its afternoon programme (S12-PM).
const progLabel = id => id.endsWith("-PM") ? `${id.slice(0, -3)} ${t("prog.pm", "afternoon")}` : id;
const ORD_EN = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"];
const ordinal = k => t(`ap.ord.${k}`, ORD_EN[k] ?? `${k + 1}th`);
const $ = s => document.querySelector(s);

const state = { grade: 2, rule: "da", draws: 10, seed: 7, seats: 1, sxi: 1, seps: 1, sgam: 1, aware: AWARE_ALL, lines: true, family: null };
const markets = {}, loading = {}, schoolsJson = { ref: null };
let map, schoolLayer, homeLayer, lineLayer, familyLayer, lastRes = null, lastMarket = null, busy = false, pending = false;
let worker = null, jobId = 0, inflight = null, tryFam = null;

// Grades load on demand (the entry grade first; the others when chosen), and each is handed to the worker once.
function loadGrade(g) {
  if (markets[g]) return Promise.resolve(markets[g]);
  if (!loading[g]) loading[g] = (async () => {
    if (!schoolsJson.ref) schoolsJson.ref = await fetch("../data/schools.json").then(r => { if (!r.ok) throw new Error(`schools.json: HTTP ${r.status}`); return r.json(); });
    const apps = await fetch(`../data/applicants_g${g}.json`).then(r => { if (!r.ok) throw new Error(`applicants_g${g}.json: HTTP ${r.status}`); return r.json(); });
    markets[g] = buildMarket(schoolsJson.ref, apps);
    if (worker) worker.postMessage({ type: "load", grade: g, schools: schoolsJson.ref, apps });
    return markets[g];
  })();
  return loading[g];
}

// The lotteries run in a module worker so dragging a slider never freezes the page; if the worker cannot
// start (old browser, ?worker=0), everything runs on the main thread exactly as before.
function startWorker() {
  window.VOC = { get worker() { return !!worker; } };   // for tests and debugging: is the worker in use?
  if (typeof Worker === "undefined" || new URLSearchParams(location.search).get("worker") === "0") return;
  try {
    worker = new Worker(new URL("./sim.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = e => {
      const d = e.data;
      if (d.type === "result") finishRun(d);
      else if (d.type === "error") { console.error("simulation worker:", d.message); dropWorker(); }
    };
    worker.onerror = e => { console.warn("simulation worker unavailable, running on the main thread:", e.message); dropWorker(); };
  } catch (e) { worker = null; }
}
function dropWorker() {
  if (worker) worker.terminate();
  worker = null; inflight = null; busy = false;
  run();
}

function awareValue() { return state.aware >= AWARE_ALL ? null : state.aware; }
const params = () => ({ grade: state.grade, aware: awareValue(), sxi: state.sxi, seps: state.seps, sgam: state.sgam, seats: state.seats });
function currentMarket() { return deriveMarket(markets[state.grade], params()); }

const fmt = (x, d = 1) => nf(x, d);

function renderMetrics(m, res) {
  const r = res.rules, cur = state.rule;
  const f1 = x => fmt(x, 1), f2 = x => fmt(x, 2);
  // three decimals: in utility units two would show deferred acceptance and the benchmark as the same gain
  const signed = x => { const v = Math.abs(x) < 0.0005 ? 0 : x; return (v > 0 ? "+" : v < 0 ? "−" : "") + fmt(Math.abs(v), 3); };
  const rows = [
    [t("sim.row.listed", "Placed in a listed school, %"), r.dc.listed, r.da.listed, r.sic.listed, f1],
    [t("sim.row.first", "Placed in first choice, %"), r.dc.first, r.da.first, r.sic.first, f1],
    [t("sim.row.km", "Mean distance to school, km"), r.dc.km, r.da.km, r.sic.km, f2],
    // Welfare is a level with an arbitrary zero, and its negative values read as losses. Shown as the gain
    // over the distance rule instead, it is zero there by construction and the deferred-acceptance cell is
    // the gain the note below quotes.
    [t("sim.row.gain", "Gain over the distance rule, utility units per family"), 0, r.da.utility - r.dc.utility, r.sic.utility - r.dc.utility, signed],
  ];
  $("#metrics").innerHTML = rows.map(([lab, a, b, c, f]) =>
    `<tr><td>${lab}</td><td class="${cur === "dc" ? "cur" : ""}">${f(a)}</td><td class="${cur === "da" ? "cur" : ""}">${f(b)}</td><td class="${cur === "sic" ? "cur" : ""}">${f(c)}</td></tr>`).join("");
  const R = r[cur];
  $("#mapstat").textContent = `${ruleName(cur)} · ${t("sim.headline", "{n}% in their first choice", { n: fmt(R.first, 0) })}`;
  const seatsTot = Array.from(m.caps).reduce((s, c) => s + c, 0);
  // the number is ink; the rule's hue is the swatch beside it (as text the teal and green fail 4.5:1)
  $("#headline").innerHTML = `<i class=sw aria-hidden="true" style="background:${RULE[cur]}"></i>`;
  $("#headline").append(t("sim.headline", "{n}% in their first choice", { n: fmt(R.first, 0) }));
  $("#headsub").textContent = t("sim.headsub", "{listed}% in a school they listed · mean {km} km to school · {n} families, {seats} seats · mean of {draws} lottery draws",
    { listed: fmt(R.listed, 0), km: fmt(R.km, 2), n: nf(m.n), seats: nf(seatsTot), draws: res.draws });
  let meanM = 0; for (let i = 0; i < m.n; i++) meanM += m.M[i]; meanM /= m.n;
  $("#recovered").innerHTML = t("sim.recovered",
    "Deferred acceptance closes <b>{rec}%</b> of the welfare gap between the distance rule and the benchmark (gain {gain} utility units per family). {near}% of families rank their nearest school first; those who don't accept a median {extra} km more travel. {pm}% rank an afternoon programme first. Families consider {m} programmes on average.",
    { rec: fmt(res.recoveredShare, 1), gain: fmt(res.gainDaOverDc, 3), near: fmt(100 * res.nearestFirst, 0), extra: fmt(res.medianExtraKm, 2), pm: fmt(100 * res.afternoonFirst, 0), m: fmt(meanM, 1) });
  const P = PAPER[state.grade];
  $("#paper").innerHTML = t("sim.paper", "<b>Paper, real data ({grade}):</b> distance rule {dcl}% listed · DA {dal}% listed, {daf}% first choice · DA closes {rec}% of the range, a gain of {gain} utility units per family. <i>Authors' calculation from the application data, not a figure in the paper:</i> {near}% rank their nearest school first.",
    { grade: gradeName(state.grade), dcl: nf(P.dc_listed, 2), dal: nf(P.da_listed, 2), daf: nf(P.da_first, 2), rec: nf(P.rec, 1), gain: nf(P.gain, 3), near: P.near });
  $("#gradeinfo").textContent = t("sim.gradeinfo", "{n} families · {J} programmes at {S} schools · {seats} seats ({ratio} per family)",
    { n: nf(m.n), J: m.J, S: m.nS, seats: nf(seatsTot), ratio: nf(seatsTot / m.n, 2) });
  $("#ruleinfo").textContent = ruleInfo(cur);
}

// How a family is drawn under a rule. The key under the map is written from the same table, so the two
// cannot drift apart again.
function homeStyles(rule) {
  const col = RULE[rule];
  return {
    first: { fill: col, stroke: col, r: 3.6, op: 0.85, label: t("sim.legend.first", "family placed in its first choice") },
    listed: { fill: col, stroke: col, r: 3.2, op: 0.4, label: t("sim.legend.listed", "placed in another listed school") },
    unlisted: { fill: "#e0e0e0", stroke: "#bbb", r: 3, op: 0.85, label: t("sim.legend.unlisted", "placed in an unlisted school") },
    unplaced: { fill: UNPLACED, stroke: UNPLACED, r: 3.4, op: 0.9, label: t("sim.legend.unplaced", "not placed") },
  };
}
function homeKind(m, assign, i) {
  const p = assign[i];
  if (p < 0) return "unplaced";
  if (m.rol[i][0] === p) return "first";
  return m.rol[i].includes(p) ? "listed" : "unlisted";
}
// The key names the rule on the map and lists only what is drawn there, then the school scale.
function renderLegend(st, used, moved) {
  const sw = s => `<i style="background:${s.fill};border:1px solid ${s.stroke};opacity:${s.op}"></i>`;
  const link = `<svg width="22" height="10" aria-hidden="true" style="vertical-align:0;margin-right:5px"><line x1="1" y1="5" x2="21" y2="5" stroke="${RULE[state.rule]}" stroke-opacity="0.5" stroke-width="1.5"></line></svg>`;
  $("#legend").innerHTML = `<span class=lg-h>${ruleName(state.rule)}</span>` +
    ["first", "listed", "unlisted", "unplaced"].filter(k => used[k]).map(k => `<span>${sw(st[k])}${st[k].label}</span>`).join("") +
    (moved ? `<span><i style="background:#fff;border:1.5px solid ${MOVED}"></i>${t("sim.legend.moved", "outlined: in a different school under {rule} ({n} on this map)",
      { rule: ruleLower(CMP[state.rule]), n: nf(moved) })}</span>` : "") +
    (state.lines ? `<span>${link}${t("sim.legend.links", "home → assigned school, a sample")}</span>` : "") +
    `<span>${bandScale(t)}</span>`;
}

function renderMap(m, res) {
  const assign = res.last[state.rule], other = res.last[CMP[state.rule]];
  homeLayer.clearLayers(); lineLayer.clearLayers();
  const col = RULE[state.rule], st = homeStyles(state.rule), used = {};
  const n = m.n, J = m.J;
  let moved = 0;
  for (let i = 0; i < n; i++) {
    const k = homeKind(m, assign, i), s = st[k], mv = assign[i] !== other[i];
    used[k] = (used[k] ?? 0) + 1;
    if (mv) moved++;
    // a family whose school differs from the comparison rule's gets an ink ring, so a rule switch shows
    // who moved rather than only a change of hue
    L.circleMarker([m.aLat[i], m.aLon[i]], { radius: s.r, color: mv ? MOVED : s.stroke, weight: mv ? 1.4 : 1, fillColor: s.fill, fillOpacity: s.op, opacity: mv ? 0.95 : s.op, bubblingMouseEvents: false })
      .on("click", () => selectFamily(i)).addTo(homeLayer);
  }
  if (state.lines) {
    const step = Math.max(1, Math.floor(n / 160));
    for (let i = 0; i < n; i += step) {
      const p = assign[i]; if (p < 0) continue;
      L.polyline([[m.aLat[i], m.aLon[i]], [m.sLat[p], m.sLon[p]]], { color: col, weight: 1, opacity: 0.35, interactive: false }).addTo(lineLayer);
    }
  }
  schoolLayer.clearLayers();
  const g = String(state.grade);
  const byId = new Map(schoolsJson.ref.schools.map(s => [s.id, s]));
  const seatsWord = t("sim.tip.seats", "seats"), placedWord = t("sim.tip.placed", "placed");
  // one marker per school, sized by all its seats; the tooltip lists its programmes (morning, afternoon)
  const filled = new Int32Array(J); for (const p of assign) if (p >= 0) filled[p]++;
  for (let s = 0; s < m.nS; s++) {
    const js = []; for (let j = 0; j < J; j++) if (m.schoolOf[j] === s) js.push(j);
    const e = byId.get(m.ids[js[0]]), band = e.grades[g].xi_band;
    const seats = js.reduce((c, j) => c + m.caps[j], 0);
    const lines = js.map(j => `${js.length > 1 ? (m.kind[j] ? t("prog.pm.cap", "Afternoon") : t("prog.am.cap", "Morning")) + ": " : (m.kind[j] ? t("prog.pmonly", "Afternoon only") + ": " : "")}${m.caps[j]} ${seatsWord}, ${filled[j]} ${placedWord}`).join("<br>");
    L.circleMarker([m.sLat[js[0]], m.sLon[js[0]]], { radius: 3 + Math.sqrt(seats) * 0.6, color: SCHOOL_STROKE, weight: 1.5, fillColor: bandFill(band), fillOpacity: 0.95 })
      .bindTooltip(`<b>${e.school}</b> · ${e.canton}<br>${lines}<br>${bandWords(t, band)}`, { direction: "top" })
      .addTo(schoolLayer);
  }
  renderLegend(st, used, moved);
  renderFamily(m, res);
}

// ------------------------------------------------------------------ walk a mile
function selectFamily(i) {
  state.family = i; interacted = true; announceFam = true;
  if (lastRes && lastMarket) renderFamily(lastMarket, lastRes);
  writeUrl();
}

function renderFamily(m, res) {
  familyLayer.clearLayers();
  const i = state.family;
  const card = $("#family");
  if (i === null || i >= m.n) {
    card.innerHTML = `<div class=tiny>${t("fam.pick", "Click any family on the map, or")} <button class=btn id=randomfam>${t("fam.random", "pick one at random")}</button>.</div>`;
    $("#randomfam").addEventListener("click", () => selectFamily(Math.floor(Math.random() * m.n)));
    return;
  }
  const f = familyCard(m, i, res.last);
  if (announceFam) {
    announceFam = false;
    const o = f.outcomes[state.rule], rl = ruleLower(state.rule);
    say(o.school === null ? t("sim.status.family0", "Family {i}: {rule} leaves it unassigned.", { i: i + 1, rule: rl })
      : t("sim.status.family", "Family {i}: {rule} places it at {s} ({where}).", { i: i + 1, rule: rl, s: progLabel(o.school), where: whereText(o) }));
  }
  // a bullseye, which no school marker resembles (band 1 schools are near-white discs)
  L.circleMarker([m.aLat[i], m.aLon[i]], { radius: 7, color: "#111", weight: 2.5, fillColor: "#fff", fillOpacity: 0.95, interactive: false }).addTo(familyLayer);
  L.circleMarker([m.aLat[i], m.aLon[i]], { radius: 2.5, stroke: false, fillColor: "#111", fillOpacity: 1, interactive: false }).addTo(familyLayer);
  const first = m.rol[i][0];
  L.polyline([[m.aLat[i], m.aLon[i]], [m.sLat[first], m.sLon[first]]], { color: "#111", weight: 1.5, dashArray: "4 4", opacity: 0.9, interactive: false }).addTo(familyLayer);
  for (const r of ["dc", "da", "sic"]) {
    const p = res.last[r][i]; if (p < 0) continue;
    L.polyline([[m.aLat[i], m.aLon[i]], [m.sLat[p], m.sLon[p]]], { color: RULE_EN[r].color, weight: 3, opacity: 0.8, interactive: false }).addTo(familyLayer);
  }
  const listRows = f.list.map((s, k) => `<tr><td>${k + 1}. ${progLabel(s.school)}${s.school.replace(/-PM$/, "") === f.sib ? t("fam.sibtag", " (sibling)") : ""}</td><td>${fmt(s.km, 2)} km</td></tr>`).join("");
  const outRows = ["dc", "da", "sic"].map(r => {
    const o = f.outcomes[r], where = whereText(o);
    return `<tr><td style="color:${RULE_TEXT[r]};font-weight:600">${ruleName(r)}</td><td>${o.school === null ? "—" : progLabel(o.school)}</td><td>${where}</td><td>${o.school === null ? "—" : fmt(o.km, 2) + " km"}</td><td>${o.school === null ? "—" : (o.loss < 0.0005 ? "0" : "−" + fmt(o.loss, 3))}</td></tr>`;
  }).join("");
  card.innerHTML = `
    <div class=sub>${t("fam.head", "<b>Family {i}</b> · nearest school {s} at {km} km · considers {M} programmes · listed {K}", { i: i + 1, s: f.nearest.school.replace(/-PM$/, ""), km: fmt(f.nearest.km, 2), M: f.M, K: f.K })}${f.sib ? t("fam.sib", " · sibling at {s}", { s: f.sib }) : ""}</div>
    <table style="margin-top:6px"><thead><tr><th>${t("fam.th.list", "Their list")}</th><th>${t("fam.th.dist", "distance")}</th></tr></thead><tbody>${listRows}</tbody></table>
    <table style="margin-top:8px"><thead><tr><th>${t("fam.th.rule", "Rule")}</th><th>${t("fam.th.placed", "placed at")}</th><th></th><th>${t("fam.th.dist", "distance")}</th><th>${t("fam.th.vs", "vs 1st, utility")}</th></tr></thead><tbody>${outRows}</tbody></table>
    <div class=tiny style="margin-top:6px">${t("fam.note", "Last lottery draw. \"vs 1st\" is how far the placement falls short of the family's first choice, in utility units. Dashed line: first choice; solid lines: where each rule places them.")} <button class=btn id=randomfam>${t("fam.another", "another family")}</button> <button class=btn id=clearfam>${t("fam.clear", "clear")}</button></div>`;
  $("#randomfam").addEventListener("click", () => selectFamily(Math.floor(Math.random() * m.n)));
  $("#clearfam").addEventListener("click", () => { state.family = null; renderFamily(m, res); writeUrl(); });
}
const whereText = o => o.school === null ? t("fam.unassigned", "unassigned")
  : (o.rank === 1 ? t("fam.first", "first choice") : o.rank ? t("fam.choice", "choice #{r}", { r: o.rank }) : t("fam.unlisted", "unlisted school"));

// Screen readers hear one line when a change settles (a rule, a grade, a released slider, a family),
// never the stream of previews a drag produces, and nothing before the reader has acted.
let interacted = false, announceFam = false, sayTimer = 0;
function say(msg) {
  if (!interacted) return;
  clearTimeout(sayTimer);
  sayTimer = setTimeout(() => { $("#simstatus").textContent = msg; }, 500);
}
function sayOutcome() {
  if (!lastRes) return;
  const R = lastRes.rules[state.rule];
  say(t("sim.status", "{rule}, {grade}: {first}% in their first choice, {listed}% in a school they listed.",
    { rule: ruleName(state.rule), grade: gradeName(state.grade), first: fmt(R.first, 0), listed: fmt(R.listed, 0) }));
}

// The address carries the whole scenario (grade, rule, sliders, links, family), so a copied link reopens
// what is on screen. Settings at their defaults stay out of it; other parameters (?lang) are left alone.
function writeUrl() {
  const url = new URL(location.href), q = url.searchParams;
  const put = (k, v, dflt) => (v === null || v === dflt ? q.delete(k) : q.set(k, v));
  put("grade", state.grade, 2); put("rule", state.rule, "da");
  for (const k of ["seats", "sxi", "seps", "sgam"]) put(k, state[k], 1);
  put("aware", state.aware >= AWARE_ALL ? null : state.aware, null);           // every programme is the default
  put("lines", state.lines ? null : 0, null);
  put("family", state.family === null ? null : state.family + 1, null);
  history.replaceState(null, "", url);
}

// If the data cannot load, say so in words; the browser's own message waits behind a toggle.
function showFail(err) {
  console.error(err);
  $("#headline").textContent = t("sim.fail.h", "Could not build the market");
  $("#headsub").innerHTML = `${t("sim.fail.p", "Its data did not load. Check the connection and reload the page; if it happens again, the details below say what failed.")}` +
    `<details class=errdet><summary>${t("sim.fail.details", "Details")}</summary><code></code></details>`;
  $("#headsub code").textContent = String(err && err.message ? err.message : err);
}

function run(draws) {
  if (!markets[state.grade]) return;                 // grade still loading; the loader calls run() when done
  if (busy) { pending = true; return; }
  busy = true;
  const d = draws ?? state.draws;
  const m = currentMarket();                         // the page's copy, for the map and the family card
  if (worker) {
    inflight = { id: ++jobId, m };
    worker.postMessage({ type: "run", id: inflight.id, ...params(), draws: d, seed: state.seed });
    return;
  }
  setTimeout(() => { try { finish(m, simulate(m, { draws: d, seed: state.seed })); } finally { done(); } }, 0);
}
function finishRun(d) {
  if (!inflight || d.id !== inflight.id) return;     // a stale result (grade changed, worker restarted)
  const m = inflight.m; inflight = null;
  try { finish(m, d.res); } finally { done(); }
}
function finish(m, res) {
  lastRes = res; lastMarket = m;
  if (isDefaultRun(res)) { tryFam = familyCard(m, TRY_FAMILY - 1, res.last); renderTry(); }
  renderMetrics(m, res); renderMap(m, res);
  if (res.draws === state.draws) sayOutcome();       // a settled run, not a drag preview
}

// The scenario the try card's link opens: Preschool 1, every slider at x1, every programme known, full draws.
function isDefaultRun(res) {
  return state.grade === 2 && state.seats === 1 && state.sxi === 1 && state.seps === 1 && state.sgam === 1 &&
    state.aware >= AWARE_ALL && state.seed === 7 && res.draws === 10;
}

const distText = km => km < 1 ? `${nf(Math.round(km * 100) * 10, 0)} m` : `${nf(km, 1)} km`;
function placedText(o) {
  if (o.school === null) return t("sim.try4.none", "no school");
  return `${progLabel(o.school)}, ` + (o.rank ? t("sim.try4.rank", "its {o} choice", { o: ordinal(o.rank - 1) }) : t("sim.try4.unl", "a school it did not list"));
}
function renderTry() {
  const el = $("#tryfam"), f = tryFam;
  if (!el || !f) return;
  const first = f.list[0], dc = f.outcomes.dc, da = f.outcomes.da;
  // Only say it if the card will show it: the first choice is not the nearest school, and deferred
  // acceptance places the family higher on its own list than the distance rule does.
  const rk = o => (o.school === null ? 99 : o.rank ?? 98);
  const sch = id => id.replace(/-PM$/, "");
  if (!first || sch(first.school) === sch(f.nearest.school) || !(rk(da) < rk(dc))) return;
  el.innerHTML = t("sim.try4.fam", "Click any dot, or <a href=\"?grade=2&rule=dc&family={i}\">open family {i}</a>, which lives {nkm} from {ns} but ranks {fs}, {fkm} away, first: the distance rule sends it to {dc}; deferred acceptance sends it to {da}.",
    { i: TRY_FAMILY, nkm: distText(f.nearest.km), ns: sch(f.nearest.school), fs: progLabel(first.school), fkm: distText(first.km), dc: placedText(dc), da: placedText(da) });
}
function done() { busy = false; if (pending) { pending = false; run(); } }

function initMap() {
  map = L.map("map", { preferCanvas: true, zoomControl: true });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  lineLayer = L.layerGroup().addTo(map); homeLayer = L.layerGroup().addTo(map); schoolLayer = L.layerGroup().addTo(map); familyLayer = L.layerGroup().addTo(map);
  const m = markets[state.grade];
  const pts = []; for (let j = 0; j < m.J; j++) pts.push([m.sLat[j], m.sLon[j]]);
  map.fitBounds(L.latLngBounds(pts).pad(0.08));
}

function awareLabel() {
  if (state.aware >= AWARE_ALL) return t("sim.aware.all", "every school (as in the paper)");
  if (state.aware === 0) return t("sim.aware.zero", "only the nearest (and as many as they list)");
  return t("sim.aware.k", "≈{k} nearest schools", { k: nf(1 + state.aware, 1) });
}

function showSliders() {
  const b = markets[state.grade].base;
  const out = {
    seats: `×${nf(state.seats, 2)}`,
    sxi: `×${nf(state.sxi, 2)} = ${nf(b.sxi * state.sxi, 3)}`,
    seps: `×${nf(state.seps, 2)} = ${nf(b.seps * state.seps, 3)}`,
    sgam: `×${nf(state.sgam, 2)} = ${nf(b.sgam * state.sgam, 2)}`,
    aware: awareLabel(),
  };
  // the slider reads out what the page shows beside it, not the raw multiplier
  for (const [k, v] of Object.entries(out)) { $(`#${k}_o`).textContent = v; $("#" + k).setAttribute("aria-valuetext", v); }
}

const setOn = (group, b) => [...$(group).children].forEach(x => { const on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-pressed", on); });

function wire() {
  $("#grades").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return;
    state.grade = +b.dataset.grade; state.family = null; inflight = null; interacted = true; setOn("#grades", b);
    if (!markets[state.grade]) { $("#headline").innerHTML = `<span class=wait>${t("sim.building", "Building the market…")}</span>`; $("#headsub").textContent = ""; }
    loadGrade(state.grade).then(() => { $("#famno").max = markets[state.grade].n; showSliders(); run(); writeUrl(); }).catch(showFail); });
  $("#rules").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return;
    state.rule = b.dataset.rule; interacted = true; setOn("#rules", b); writeUrl();
    if (lastRes) { renderMetrics(lastMarket, lastRes); renderMap(lastMarket, lastRes); sayOutcome(); } });
  $("#famform").addEventListener("submit", e => { e.preventDefault(); const v = Math.round(+$("#famno").value);
    if (lastMarket && v >= 1 && v <= lastMarket.n) selectFamily(v - 1); });
  $("#famno").max = markets[state.grade].n;
  for (const k of ["seats", "sxi", "seps", "sgam", "aware"]) {
    const el = $("#" + k);
    el.addEventListener("input", () => { state[k] = +el.value; showSliders(); run(4); });
    el.addEventListener("change", () => { state[k] = +el.value; interacted = true; showSliders(); run(); writeUrl(); });
  }
  $("#lines").addEventListener("change", e => { state.lines = e.target.checked; writeUrl(); if (lastRes) renderMap(lastMarket, lastRes); });
  $("#reset").addEventListener("click", () => { for (const k of ["seats", "sxi", "seps", "sgam"]) { state[k] = 1; $("#" + k).value = 1; } state.aware = AWARE_ALL; $("#aware").value = state.aware; interacted = true; showSliders(); run(); writeUrl(); });
  window.addEventListener("langchange", () => { showSliders(); renderTry(); if (lastRes) { renderMetrics(lastMarket, lastRes); renderMap(lastMarket, lastRes); } });
  showSliders();
}

// Scenario presets via the URL, e.g. ?grade=2&rule=dc&seats=0.6&sxi=0&aware=0&family=42&lines=0&lang=es
// (aware: a number moves the awareness slider; "all", or nothing, is every programme, the default)
function applyPresets() {
  const q = new URLSearchParams(location.search);
  const num = (k, lo, hi) => { const v = parseFloat(q.get(k)); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null; };
  const g = num("grade", 2, 3); if (g !== null && [2, 3].includes(g)) state.grade = g;
  if (["dc", "da", "sic"].includes(q.get("rule"))) state.rule = q.get("rule");
  for (const [k, lo, hi] of [["seats", 0.4, 2], ["sxi", 0, 3], ["seps", 0.2, 3], ["sgam", 0, 2]]) { const v = num(k, lo, hi); if (v !== null) { state[k] = v; $("#" + k).value = v; } }
  if (state.sgam !== 1) $("#moreparams").open = true;    // a link that moves σw shows it
  if (q.get("aware") === "all") { state.aware = AWARE_ALL; } else { const a = num("aware", 0, AWARE_ALL); if (a !== null) state.aware = a; }
  $("#aware").value = state.aware;
  const fam = num("family", 1, 5000); if (fam !== null) state.family = Math.round(fam) - 1;
  if (q.get("lines") === "0") { state.lines = false; $("#lines").checked = false; }
  setOn("#grades", [...$("#grades").children].find(b => +b.dataset.grade === state.grade));
  setOn("#rules", [...$("#rules").children].find(b => b.dataset.rule === state.rule));
}

i18nInit(); mountToggle("#langtoggle");
document.title = getLang() === "es" ? "Elige la regla — El valor de elegir" : document.title;
applyPresets(); startWorker();
loadGrade(state.grade).then(() => { initMap(); wire(); run(); }).catch(showFail);
