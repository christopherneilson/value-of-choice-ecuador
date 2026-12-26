// story.js — scrollytelling: a sticky map + readout driven by the engine, steps that scroll past.
import { buildMarket } from "../engine/engine.js";
import { runJobs } from "../shared/simjobs.js";
import { t, nf, init as i18nInit, mountToggle, getLang } from "../shared/i18n.js";
import { RULE, RULE_TEXT, UNPLACED, SCHOOL_STROKE, bandFill, bandScale } from "../shared/palette.js";

const $ = s => document.querySelector(s);
const C = { dc: RULE.dc, da: RULE.da, sic: RULE.sic, near: "#4a4a4a", away: "#e6791f", grey: "#d9d9d9" };
const RULE_EN = { dc: "Distance rule", da: "Deferred acceptance", sic: "Benchmark" };
const ruleName = r => t(`rule.${r}`, RULE_EN[r]);
const fmt = (x, d = 0) => nf(x, d);

let map, schoolLayer, homeLayer, lineLayer, activeStep = "hero";
const CONG = 0.7;   // the congestion scene's seats multiplier
const S = { m: null, res: null, sweep: null, alike: null, diverse: null, congested: null, ready: false };

async function load() {
  const [schools, a2] = await Promise.all(["schools.json", "applicants_g2.json"].map(f => fetch(`../data/${f}`).then(r => r.json())));
  S.schools = schools;
  S.m = buildMarket(schools, a2);
  // All the scenes' lotteries run in the simulator's worker (main thread if it cannot start): the base
  // scene, the congestion sweep (only where every family is seated: below x0.7 some are not), the x0.7
  // scene, and the sigma_eps cases.
  const KS = [1.6, 1.4, 1.2, 1.0, 0.9, 0.8, 0.7];
  const jobs = { base: { draws: 10 }, congested: { seats: CONG, draws: 10 }, alike: { seps: 0.2, draws: 10 }, diverse: { seps: 3, draws: 10 } };
  for (const k of KS) jobs["sweep" + k] = { seats: k, draws: 6 };
  const out = await runJobs(schools, a2, S.m, jobs);
  S.res = out.base; S.congested = out.congested; S.alike = out.alike; S.diverse = out.diverse;
  S.sweep = KS.map(k => ({ k, r: out["sweep" + k] }));
  S.ready = true;
}

function initMap() {
  map = L.map("map", { preferCanvas: true, zoomControl: false, scrollWheelZoom: false, dragging: false, doubleClickZoom: false, touchZoom: false, attributionControl: true });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  lineLayer = L.layerGroup().addTo(map); homeLayer = L.layerGroup().addTo(map); schoolLayer = L.layerGroup().addTo(map);
  const m = S.m, pts = [];
  for (let j = 0; j < m.J; j++) pts.push([m.sLat[j], m.sLon[j]]);
  map.fitBounds(L.latLngBounds(pts).pad(0.06));
  drawSchools(m.caps);
}

// One marker per school, sized by the seats of all its programmes (a morning and an afternoon one share a site).
function drawSchools(caps) {
  schoolLayer.clearLayers();
  const m = S.m, byId = new Map(S.schools.schools.map(s => [s.id, s]));
  const seats = new Float64Array(m.nS), at = new Int32Array(m.nS).fill(-1);
  for (let j = 0; j < m.J; j++) { seats[m.schoolOf[j]] += caps[j]; if (at[m.schoolOf[j]] < 0) at[m.schoolOf[j]] = j; }
  for (let s = 0; s < m.nS; s++) {
    const j = at[s], band = byId.get(m.ids[j]).grades["2"].xi_band;
    L.circleMarker([m.sLat[j], m.sLon[j]], { radius: 3.5 + Math.sqrt(seats[s]) * 0.9, color: SCHOOL_STROKE, weight: 1.2, fillColor: bandFill(band), fillOpacity: 0.95, interactive: false }).addTo(schoolLayer);
  }
}

function drawHomes(colorOf, assign) {
  homeLayer.clearLayers(); lineLayer.clearLayers();
  const m = S.m, used = new Map();
  for (let i = 0; i < m.n; i++) {
    const c = colorOf(i);
    if (!c) continue;
    used.set(c, (used.get(c) ?? 0) + 1);
    L.circleMarker([m.aLat[i], m.aLon[i]], { radius: c.r ?? 2.6, color: c.fill, weight: 1, fillColor: c.fill, fillOpacity: c.op ?? 0.85, opacity: c.op ?? 0.85, interactive: false }).addTo(homeLayer);
  }
  if (assign) {
    const step = Math.max(1, Math.floor(m.n / 140));
    for (let i = 0; i < m.n; i += step) {
      const p = assign[i]; if (p < 0) continue;
      const c = colorOf(i);
      L.polyline([[m.aLat[i], m.aLon[i]], [m.sLat[p], m.sLon[p]]], { color: c ? c.fill : "#999", weight: 1, opacity: 0.3, interactive: false }).addTo(lineLayer);
    }
  }
  renderLegend(colorOf, used);
}

// Each colouring carries its own key (`title`, `key`), so the legend under the map always describes the
// step on screen: its rule by name, only the kinds of family it draws, and the school scale.
function renderLegend(colorOf, used) {
  const sw = s => `<i style="background:${s.fill};opacity:${s.op ?? 0.85}"></i>`;
  $("#legend").innerHTML = (colorOf.title ? `<span class=lg-h>${colorOf.title}</span>` : "") +
    (colorOf.key || []).filter(s => used.get(s)).map(s => `<span>${sw(s)}${s.label}</span>`).join("") +
    `<span>${bandScale(t)}</span>`;
}

function outcomeColor(rule, res, title = ruleName(rule)) {
  const m = S.m, a = res.last[rule], col = C[rule];
  const st = { first: { fill: col, r: 3, label: t("story.legend.first", "placed in first choice") },
               listed: { fill: col, op: 0.4, label: t("story.legend.listed", "another listed school") },
               unlisted: { fill: C.grey, op: 0.9, label: t("story.legend.unlisted", "unlisted school") },
               unplaced: { fill: UNPLACED, label: t("story.legend.unplaced", "not placed") } };
  const f = i => {
    const p = a[i];
    if (p < 0) return st.unplaced;
    if (m.rol[i][0] === p) return st.first;
    return m.rol[i].includes(p) ? st.listed : st.unlisted;
  };
  f.title = title; f.key = [st.first, st.listed, st.unlisted, st.unplaced];
  return f;
}

function nearestFirstColor() {
  const m = S.m, J = m.J;
  const st = { near: { fill: C.near, op: 0.55, r: 2.4, label: t("story.legend.near", "wants nearest school") },
               away: { fill: C.away, r: 3.2, label: t("story.legend.away", "wants another school") } };
  const f = i => (m.schoolOf[m.rol[i][0]] === m.schoolOf[m.distOrder[i * J]] ? st.near : st.away);   // either programme of the nearest school
  f.title = t("story.legend.families", "Families"); f.key = [st.near, st.away];
  return f;
}

// On a phone (the stylesheet decides) each step card shows its own readout under its text, and the sticky
// panel holds only the map and a one-line key. Every card is filled once the scenarios are computed, and
// again on a language switch, so no card changes height while the reader scrolls: iOS Safari has no scroll
// anchoring, and a card that grew as it arrived would shove the page.
let target = null;
function readout(html) {
  if (target === null) $("#readout").innerHTML = html;
  const rd = document.querySelector(`.step[data-step="${target ?? activeStep}"] .rd`);
  if (rd) rd.innerHTML = html;
}
function fillCards() {
  for (const k of Object.keys(STEPS)) { target = k; STEPS[k](); }
  target = null;
  STEPS[activeStep]();
}
// Step 1's heading carries the same number as its readout, from the same run, so the two cannot disagree.
const notNearestPct = () => fmt(100 * (1 - S.res.nearestFirst));
function setHeadings() {
  const h = $("#s1h");
  if (h && S.res) h.textContent = t("story.s1.hn", "Most families want the nearest school. On this map, {p}% don't.", { p: notNearestPct() });
}
// The engine always draws Preschool 1 here, while several paper figures pool all grades; each chip names its
// scope so a reader never compares the two without knowing it.
const src1 = () => `<span class=src>${t("src.engine.ps1", "engine, synthetic, Preschool 1")}</span>`;
const src2 = (all) => `<span class=src>${all ? t("src.paper.all", "paper, real data, all grades") : t("src.paper", "paper, real data")}</span>`;
// A headline is ink: the colour it is about sits beside it as a swatch, since the teal, orange and green
// read at 2–4:1 as text on white.
const big = (txt, col) => `<div class=big>${col ? `<i class=sw aria-hidden="true" style="background:${col}"></i>` : ""}${txt}</div>`;
const sub = (txt) => `<div class=sub>${txt}</div>`;

function chartSweep() {
  const W = 340, H = 150, L0 = 36, R0 = 10, T0 = 12, B0 = 26;
  const xs = S.sweep.map(s => s.k), x = k => L0 + (W - L0 - R0) * (1.6 - k) / (1.6 - 0.7);
  const y = v => T0 + (H - T0 - B0) * (1 - Math.max(0, Math.min(100, v)) / 100);
  // NB: inside innerHTML, unquoted SVG attribute values swallow a trailing "/" (stroke=#eee/> parses
  // as stroke="#eee/" with no self-close), so every attribute is quoted and every tag closed explicitly.
  const line = (vals, col) => `<polyline fill="none" stroke="${col}" stroke-width="2.2" points="${vals.map((v, i) => `${x(xs[i])},${y(v)}`).join(" ")}"></polyline>`;
  const first = S.sweep.map(s => s.r.rules.da.first), rec = S.sweep.map(s => Math.max(0, s.r.recoveredShare));
  const ticks = [1.5, 1.0, 0.8, 0.7].map(k => `<text x="${x(k)}" y="${H - 8}" font-size="10" text-anchor="middle" fill="#666">×${nf(k, k === 1 ? 0 : 1)}</text>`).join("");
  const grid = [0, 50, 100].map(v => `<line x1="${L0}" x2="${W - R0}" y1="${y(v)}" y2="${y(v)}" stroke="#eee"></line><text x="${L0 - 4}" y="${y(v) + 3}" font-size="10" text-anchor="end" fill="#666">${v}</text>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${t("story.chart.aria", "First-choice share and share of the gap closed as seats shrink")}">${grid}${line(first, C.da)}${line(rec, "#333")}${ticks}
  <text x="${L0}" y="10" font-size="10" fill="${RULE_TEXT.da}">${t("story.chart.first", "DA: % in first choice")}</text><text x="${L0 + 140}" y="10" font-size="10" fill="#333">${t("story.chart.rec", "% of the gap DA closes")}</text></svg>`;
}

const STEPS = {
  hero() {
    drawHomes(() => null);
    readout(big(t("story.r.hero.h", "{S} schools · {n} families", { S: S.m.nS, n: nf(S.m.n) })) + sub(t("story.r.hero.s", "Preschool 1, the entry grade: {J} programmes, morning and afternoon. Schools sized by seats and coloured by desirability band; the families are synthetic, drawn from the paper's estimated model.", { J: S.m.J })));
  },
  nearest() {
    drawHomes(nearestFirstColor());
    const r = S.res;
    readout(big(t("story.r.nearest.h", "{p}% want a school that is not their nearest", { p: notNearestPct() }), C.away) +
      sub(t("story.r.nearest.s", "{near}% rank their nearest school first; the rest accept a median {extra} km more travel for their first choice {src1}<br>Paper: across grades 28% of families rank first a school other than their nearest, a median 0.59 km farther {src2}. The 64% nearest-first figure for this grade is the authors' calculation from the application data, not a number the paper reports.",
        { near: fmt(100 * r.nearestFirst), extra: fmt(r.medianExtraKm, 2), src1: src1(), src2: src2() })));
  },
  distance() {
    drawHomes(outcomeColor("dc", S.res), S.res.last.dc);
    const d = S.res.rules.dc;
    readout(big(t("story.r.distance.h", "{p}% get their first choice", { p: fmt(d.first) }), C.dc) +
      sub(t("story.r.distance.s", "{listed}% land in a school they listed at all; mean {km} km to school {src1}<br>Paper: under the distance rule 42% of applicants got their first choice and 50% any listed school {src2}",
        { listed: fmt(d.listed), km: fmt(d.km, 2), src1: src1(), src2: src2(true) })));
  },
  da() {
    drawHomes(outcomeColor("da", S.res), S.res.last.da);
    const d = S.res.rules.da, c = S.res.rules.dc;
    readout(big(t("story.r.da.h", "{p}% get their first choice", { p: fmt(d.first) }), C.da) +
      sub(t("story.r.da.s", "up from {p0}% — same families, same schools, same seats; only the objective changed. {listed}% in a listed school; travel rises from {km0} to {km} km {src1}<br>Paper: 42% → 70% first choice, 50% → 78% listed, +0.32 km {src2}",
        { p0: fmt(c.first), listed: fmt(d.listed), km0: fmt(c.km, 2), km: fmt(d.km, 2), src1: src1(), src2: src2(true) })));
  },
  benchmark() {
    drawHomes(outcomeColor("sic", S.res), S.res.last.sic);
    const d = S.res.rules.da, s = S.res.rules.sic;
    readout(big(t("story.r.benchmark.h", "{p}% — versus {p0}% under DA", { p: fmt(s.first), p0: fmt(d.first) }), C.sic) +
      sub(t("story.r.benchmark.s", "The benchmark is the most any priority-respecting mechanism can do. DA already closes {rec}% of the gap between the distance rule and it {src1}<br>Paper: 99.7% in Preschool 1; algorithm refinements are worth 0.2% of the range, acting on preferences 88.1% {src2}",
        { rec: fmt(S.res.recoveredShare, 1), src1: src1(), src2: src2() })));
  },
  congestion() {
    drawHomes(outcomeColor("da", S.congested, t("story.legend.congested", "Deferred acceptance, seats ×0.7")), S.congested.last.da);
    drawSchools(Int32Array.from(S.m.caps, c => Math.round(c * CONG)));
    const d = S.congested.rules.da;
    readout(big(t("story.r.congestion.h", "seats ×0.7: {p}% first choice, {rec}% of the gap closed", { p: fmt(d.first), rec: fmt(S.congested.recoveredShare) }), C.da) + chartSweep() +
      sub(t("story.r.congestion.s", "As seats shrink, deferred acceptance places fewer families in their first choice and closes less of the gap to the benchmark {src1}<br>Paper: DA places 93% in their first choice in Preschool 1 and 58% in the tighter Preschool 2, where it closes 88.6% of the range against 99.7% {src2}",
        { src1: src1(), src2: src2() })));
  },
  whogains() {
    drawSchools(S.m.caps);
    // The gradient is the paper's, from its posterior. The map shows this model's Preschool 1 placements,
    // so the key and the readout say which grade is drawn; the who-gains page computes it family by family.
    drawHomes(outcomeColor("da", S.res, t("story.legend.whogains", "Deferred acceptance, Preschool 1")), null);
    readout(big(t("story.r.whogains.h", "Larger for less-advantaged neighbourhoods")) +
      sub(`<i>${t("story.r.whogains.map", "The map is not this finding: it shows this model’s Preschool 1 families under deferred acceptance; the who-gains page computes the gradient on them {src1}", { src1: src1() })}</i>`) +
      sub(t("story.r.whogains.s", "Mean gain by neighbourhood-schooling quartile, lowest to highest, in utility units — Preschool 1: <b>+0.195, +0.191, +0.188, +0.173</b>; Preschool 2: <b>+0.158, +0.158, +0.110, +0.065</b> {src2}",
        { src2: src2() })));
  },
  planner() {
    drawHomes(outcomeColor("da", S.alike, t("story.legend.alike", "Deferred acceptance, families alike")), S.alike.last.da);
    const a = S.alike, dv = S.diverse, r = S.res;
    readout(big(t("story.r.planner.h", "What choice is worth depends on how much families differ")) +
      sub(t("story.r.planner.s", "Gain from acting on preferences, utility units per family — families alike (σ<sub>ε</sub>×0.2): <b>{a}</b> · as estimated: <b>{b}</b> · very diverse (×3): <b>{c}</b>. Making every <em>school</em> identical instead barely moves it {src1}<br>Paper: imagery-derived attributes move a school's average desirability along one of their components, by little beside the dispersion they leave unexplained {src2}",
        { a: fmt(a.gainDaOverDc, 3), b: fmt(r.gainDaOverDc, 3), c: fmt(dv.gainDaOverDc, 3), src1: src1(), src2: src2() })));
  },
  end() {
    drawSchools(S.m.caps); drawHomes(outcomeColor("da", S.res), S.res.last.da);
    readout(big(t("story.r.end.h", "Try it yourself"), C.da) + sub(t("story.r.end.s", "The simulator lets you switch rules, tighten seats and change tastes on the same families.")));
  },
};

function wireScroll() {
  const steps = [...document.querySelectorAll(".step")];
  const io = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) {
      steps.forEach(s => s.classList.toggle("active", s === e.target));
      activeStep = e.target.dataset.step;
      const fn = STEPS[activeStep]; if (fn && S.ready) fn();
    }
  }, { rootMargin: "-45% 0px -45% 0px", threshold: 0 });
  steps.forEach(s => io.observe(s));
}

i18nInit(); mountToggle("#langtoggle");
if (getLang() === "es") document.title = "Por qué importa elegir — El valor de elegir";
window.addEventListener("langchange", e => { document.title = e.detail.lang === "es" ? "Por qué importa elegir — El valor de elegir" : "Why choice matters — The Value of Choice"; if (S.ready) { setHeadings(); fillCards(); } });
for (const s of document.querySelectorAll(".step .txt")) s.insertAdjacentHTML("beforeend", "<div class=rd></div>");
$("#readout").innerHTML = `<div class=sub>${t("story.loading", "Computing the scenarios…")}</div>`;
load().then(() => { initMap(); setHeadings(); wireScroll(); fillCards(); $("#loading").hidden = true; window.VOC = { story: true }; }).catch(err => { $("#readout").textContent = t("load.fail", "Could not load data") + ": " + err; console.error(err); });
