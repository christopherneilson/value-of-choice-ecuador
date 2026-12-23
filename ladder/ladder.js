// ladder.js — Figure 6 live: two stacked welfare decompositions on a common (100%) scale.
import { t, nf, init as i18nInit, mountToggle, getLang } from "../shared/i18n.js";
import { SLATE } from "../shared/palette.js";
const $ = s => document.querySelector(s);
// The bands are not rules, so they are slate rather than the rule hues they used to borrow.
const COL = { reform: SLATE.dark, algo: SLATE.mid, other: SLATE.light };

// Values as in the paper's redrawn Figure 6 (December 2026 revision; in ecuador-cambio-algo,
// fig_welfare_ladder_pooled.py and the VfLadder macros of build_v5_numbers.py). The two columns are the
// same three bands: proximity assignment -> deferred acceptance, DA -> an ordinally efficient
// assignment, that assignment -> the unconstrained optimum.
// New York, in miles of willingness to travel, from Figure 5 and Table 8 of Abdulkadiroglu, Agarwal and
// Pathak (2017): their neighborhood assignment (itself coordinated: DA with applicants and schools ranking
// by distance) lies 18.96 below the utilitarian assignment, the coordinated mechanism 3.73 below it and
// the ordinal Pareto-efficient matching 3.11 below it. Their Figure 5 prints the first band as
// 6.69 + 8.54, split at the uncoordinated mechanism, which has no counterpart in Manta; it is one band here.
// Manta, Preschool 1, in utility units at the posterior-mean utilities (R1's welfare file, ceilings W3
// main): distance rule, DA, TTC and the unconstrained maximum, below. Shares come from unrounded levels.
const NY = { total: 18.96, dec: 2, unit: "ny", bands: [
  { key: "ny1", v: 18.96 - 3.73, kind: "reform" }, { key: "ny2", v: 3.73 - 3.11, kind: "algo" }, { key: "ny3", v: 3.11, kind: "other" } ] };
const MA_LEVEL = { dc: -0.5085494041218028, da: -0.3203405368485297, ttc: -0.3198230958112331, max: -0.2949037775217771 };
const MA = { total: MA_LEVEL.max - MA_LEVEL.dc, dec: 3, unit: "ma", bands: [
  { key: "ma1", v: MA_LEVEL.da - MA_LEVEL.dc, kind: "reform" }, { key: "ma2", v: MA_LEVEL.ttc - MA_LEVEL.da, kind: "algo" }, { key: "ma3", v: MA_LEVEL.max - MA_LEVEL.ttc, kind: "other" } ] };

const TXT = () => ({
  ny1: [t("lad.ny1.h", "Acting on elicited preferences"), t("lad.ny1.b", "From Abdulkadiroğlu, Agarwal and Pathak's \u201cneighborhood assignment\u201d, itself a coordinated assignment (deferred acceptance with applicants and schools ranking one another by distance), to the coordinated mechanism acting on submitted rankings: 80.3% of the range (15.23 miles), the \u201cabout 80 percent\u201d they report. Their Figure 5 prints this band as two spans, 6.69 and 8.54 miles, divided at their approximation to the best case for the uncoordinated mechanism New York used before 2003, in which applicants rank schools optimally; that mechanism has no counterpart in Manta, so the two are drawn here as one band.")],
  ny2: [t("lad.ny2.h", "Algorithm refinements"), t("lad.ny2.b", "From deferred acceptance to the ordinally Pareto-efficient assignment: 3.3% of the range (0.62 miles), of which 0.11 miles is the step to the student-optimal stable matching.")],
  ny3: [t("lad.ny3.h", "Beyond ordinal efficiency"), t("lad.ny3.b", "From the ordinally Pareto-efficient assignment \u2014 which is not itself stable \u2014 to the unconstrained utilitarian optimum: 16.4% of the range (3.11 miles). Only cardinal information, how much more a family values one school than another, could close it.")],
  ma1: [t("lad.ma1.h", "Acting on elicited preferences"), t("lad.ma1.b", "Manta's move from the distance rule to deferred acceptance, Preschool 1: 88.1% of the range (0.188 of 0.214 utility units), at the model's central estimates. Both endpoints are coordinated assignments made by one centralized algorithm; only what it acts on changes. Where New York's proximity benchmark is hypothetical, Manta's simulates the rule that governed the market before the pilot; and where New York's gives each school's seats to the closest applicants, Manta's rationed contested seats by a common lottery.")],
  ma2: [t("lad.ma2.h", "Algorithm refinements"), t("lad.ma2.b", "From deferred acceptance to the constrained-efficient benchmark (top trading cycles; stable improvement cycles reach the same assignment): 0.2% of the range (0.0005 utility units). In Preschool 1, 93% of applicants already hold their stated first choice, so there is almost nothing left to trade.")],
  ma3: [t("lad.ma3.h", "Beyond ordinal efficiency"), t("lad.ma3.b", "From the benchmark to the unconstrained cardinal maximum, the assignment of the same estimated utilities that maximizes average welfare given only school capacities: 11.7% of the range (0.025 utility units). No priority-respecting mechanism can reach it.")],
});
const UNIT = () => ({ ny: t("lad.unit.ny", "miles"), ma: t("lad.unit.ma", "utility units") });

let selected = null;
const attr = s => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// Each band is a button: it takes focus, says what it is and whether it is the one described, and
// answers Enter and Space as well as a click. Under each column, as in the paper's figure: its name,
// what it covers, and what 100% stands for.
function bar(x, w, spec, head, H, top, T, narrow) {
  let y = top + H, out = "";
  const scale = H / spec.total;
  for (const b of spec.bands) {
    const h = b.v * scale; y -= h;
    const pct = 100 * b.v / spec.total;
    out += `<rect class="band${selected === b.key ? " on" : ""}" data-key="${b.key}" tabindex="0" role="button" aria-pressed="${selected === b.key}" aria-label="${attr(T[b.key][0])}, ${nf(pct, 1)}%" x="${x}" y="${y.toFixed(2)}" width="${w}" height="${Math.max(h, 1.2).toFixed(2)}" fill="${COL[b.kind]}" stroke="#fff" stroke-width="1"></rect>`;
    if (h > 16) out += `<text x="${x + w / 2}" y="${(y + h / 2 + 4).toFixed(2)}" font-size="12" text-anchor="middle" fill="${b.kind === "other" ? "#111" : "#fff"}" pointer-events="none">${nf(pct, 1)}%</text>`;
    else out += `<text x="${x + w + 6}" y="${(y + h / 2 + 4).toFixed(2)}" font-size="12" fill="#333" pointer-events="none">${nf(pct, 1)}%</text>`;
  }
  const cx = x + w / 2, y0 = top + H;
  out += `<text x="${cx}" y="${y0 + 19}" font-size="13" text-anchor="middle" fill="#111" font-weight="600">${head[0]}</text>`;
  out += `<text x="${cx}" y="${y0 + 35}" font-size="12" text-anchor="middle" fill="#555">${head[1]}</text>`;
  // On a phone the two "100% = ..." lines would run into each other, so each takes two lines there.
  const total = `${nf(spec.total, spec.dec)} ${UNIT()[spec.unit]}`;
  if (narrow) out += `<text x="${cx}" y="${y0 + 51}" font-size="12" text-anchor="middle" fill="#555">100% =</text><text x="${cx}" y="${y0 + 66}" font-size="12" text-anchor="middle" fill="#555">${total}</text>`;
  else out += `<text x="${cx}" y="${y0 + 51}" font-size="12" text-anchor="middle" fill="#555">100% = ${total}</text>`;
  return out;
}

// The figure is drawn at the width it is shown at, so its 12 px labels stay 12 px on a phone instead
// of shrinking with a fixed 620-wide drawing.
function render() {
  const box = $("#fig"), T = TXT();
  const W = Math.round(Math.min(620, Math.max(280, box.clientWidth || 620)));
  const narrow = W < 460, top = 14, bh = narrow ? 250 : 300, H = top + bh + (narrow ? 74 : 60);
  const x0 = 44, x1 = W - 8, plot = x1 - x0;
  const bw = Math.min(150, Math.round(plot * 0.3));
  const xs = [x0 + plot * 0.27 - bw / 2, x0 + plot * 0.73 - bw / 2].map(Math.round);
  const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t("lad.aria", "Two stacked bars: New York and Manta welfare decompositions on a common scale")}">
    ${[0, 25, 50, 75, 100].map(p => `<line x1="${x0}" x2="${x1}" y1="${(top + bh - bh * p / 100).toFixed(1)}" y2="${(top + bh - bh * p / 100).toFixed(1)}" stroke="#eee"></line><text x="${x0 - 6}" y="${(top + bh - bh * p / 100 + 4).toFixed(1)}" font-size="12" text-anchor="end" fill="#666">${p}%</text>`).join("")}
    ${bar(xs[0], bw, NY, [t("lad.ny.name", "New York City"), t("lad.ny.detail", "high schools, 2003–04")], bh, top, T, narrow)}
    ${bar(xs[1], bw, MA, [t("lad.ma.name", "Manta"), t("lad.ma.detail", "Preschool 1, 2021")], bh, top, T, narrow)}
  </svg>`;
  box.innerHTML = svg;
  box.querySelectorAll(".band").forEach(r => {
    r.addEventListener("click", () => select(r.dataset.key));
    r.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(r.dataset.key); } });
  });
  describe();
}

// Choosing a band restyles the bands in place rather than redrawing the figure, so keyboard focus stays
// on the band the reader is on.
function select(key) {
  selected = key;
  for (const r of $("#fig").querySelectorAll(".band")) {
    const on = r.dataset.key === key;
    r.classList.toggle("on", on); r.setAttribute("aria-pressed", on);
  }
  describe();
}

function describe() {
  const T = TXT();
  if (selected && T[selected]) {
    $("#sel_title").textContent = T[selected][0];
    $("#sel_body").innerHTML = T[selected][1] + `<span class=src>${selected.startsWith("ma") ? t("src.paper", "paper, real data") : t("lad.src.ny", "Abdulkadiroğlu, Agarwal and Pathak (2017)")}</span>`;
  } else { $("#sel_title").textContent = t("lad.sel.hint", "Choose a band: click it, or Tab to it and press Enter"); $("#sel_body").textContent = ""; }
}

i18nInit(); mountToggle("#langtoggle");
if (getLang() === "es") document.title = "Dos escaleras de bienestar — El valor de elegir";
window.addEventListener("langchange", e => { document.title = e.detail.lang === "es" ? "Dos escaleras de bienestar — El valor de elegir" : "Two welfare ladders — The Value of Choice"; render(); });
render();
// Redraw when the figure's width changes (a rotated phone, a resized window), not on every pixel.
let drawnW = $("#fig").clientWidth;
new ResizeObserver(() => { const w = $("#fig").clientWidth; if (Math.abs(w - drawnW) > 8) { drawnW = w; render(); } }).observe($("#fig"));
