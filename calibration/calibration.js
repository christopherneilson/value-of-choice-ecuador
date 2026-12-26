// calibration.js — every synthetic-market moment beside its paper target, read from data/calibration.json.
import { t, nf, init as i18nInit, mountToggle, getLang } from "../shared/i18n.js";
const $ = s => document.querySelector(s);
const GRADES = [["Preschool 1", "2"], ["Preschool 2", "3"]];
const gname = (name, k) => t("grade." + k, name);
const src = key => `<span class=src>${key === "paper" ? t("src.paper", "paper, real data") : key === "data" ? t("src.data", "application data, authors' calculation") : t("src.syn", "synthetic population")}</span>`;
let D;

// One rule marks every row: a gap when |synthetic − paper| is more than TOL from the paper's value —
// 5 percentage points for shares (the share of the range recovered included), 0.05 km for distances
// and 0.05 for utility units. A gap is set in bold with a "gap" tag; red is kept for the families no
// rule places. No row has a tolerance of its own. Rows with no comparable paper number get no mark.
const TOL = { pp: 5, km: 0.05, u: 0.05 };
const DIG = { pp: 1, km: 2, u: 3 };
const comparable = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined;
const cls = (a, b, unit) => !comparable(a, b) ? "" : Math.abs(a - b) <= TOL[unit] + 1e-9 ? "ok" : "gap";
function signed(x, d) {
  const r = Number(x.toFixed(d));
  return r === 0 ? nf(0, d) : (r > 0 ? "+" : "−") + nf(Math.abs(r), d);
}
// The last column: synthetic minus paper, in the row's unit, with the verdict in words as well as colour.
function diffCell(a, b, unit) {
  if (!comparable(a, b)) return `<td class="n d">—</td>`;
  const c = cls(a, b, unit);
  return `<td class="n d ${c}">${signed(a - b, DIG[unit])}${unit === "km" ? " km" : ""}` +
    (c === "gap" ? ` <span class=tag>${t("cal.gap", "gap")}</span>` : "") + `</td>`;
}
const arrow = (a, b, d) => `${nf(a, d)} → ${nf(b, d)}`;
const tr = (label, syn, pap, a, b, unit) => `<tr><td>${label}</td><td class="n ${cls(a, b, unit)}">${syn}</td><td class=n>${pap}</td>${diffCell(a, b, unit)}</tr>`;
const head = () => `<thead><tr><th></th><th class=n>${t("cal.th.syn", "synthetic")}</th><th class=n>${t("cal.th.paper", "paper")}</th><th class=n>${t("cal.th.diff", "difference")}</th></tr></thead>`;
const row = (label, a, b, unit, d = DIG[unit]) => tr(label, nf(a, d), comparable(b, 0) ? nf(b, d) : "—", a, b, unit);

function render() {
  const P = D.pooled, T = D.targets.pooled, G = D.grid;
  $("#meta").textContent = t("cal.meta", "Generator settings: homes from a {cell} m density grid ({cells} cells, at least {min} households each, covering {cov}% of the estimation sample); travel cost log(1 + {k} × km); every family considers every programme of its grade; {draws} lottery draws, seed {seed}; welfare in utility units.",
    { cell: nf(G.cell_m, 0), cells: nf(G.grids["0"].n_cells), min: G.min_count, cov: nf(100 * G.grids["0"].coverage, 0), k: nf(D.cost.k["2"], 2), draws: D.draws, seed: D.seed });

  $("#pooled").innerHTML = `<table>${head()}<tbody>` +
    tr(t("cal.m.listed", "Placed in a school the family listed, %"), arrow(P.dc.listed, P.da.listed, 1), arrow(T.listed_dc, T.listed_da, 1), P.da.listed - P.dc.listed, T.listed_da - T.listed_dc, "pp") +
    tr(t("cal.m.first", "Placed in the first choice, %"), arrow(P.dc.first, P.da.first, 1), arrow(T.first_dc, T.first_da, 1), P.da.first - P.dc.first, T.first_da - T.first_dc, "pp") +
    tr(t("cal.m.km", "Mean distance travelled, km"), arrow(P.dc.km, P.da.km, 2), arrow(T.km_dc, T.km_da, 2), P.da.km - P.dc.km, T.km_da - T.km_dc, "km") +
    `</tbody></table><p class=tiny>${t("cal.pooled.note", "Rows compare the change from the distance rule to preference-based assignment, and the difference is between the two changes. One rule marks every row on this page: a synthetic value more than 5 points from the paper's (0.05 km for distances, 0.05 for utility units) is set in bold and marked “gap”.")} ${src("syn")} ${src("paper")}</p>`;

  let rows = "";
  for (const [name, k] of GRADES) {
    const c = D.per_grade[name], g = D.targets.by_grade[k], I = c.incidence;
    rows += `<tr class=g><td colspan=4>${gname(name, k)}</td></tr>`;
    rows += row(t("cal.m.dalisted", "Preference-based: placed in a listed school, %"), c.da.listed, g.listed_da, "pp");
    rows += row(t("cal.m.dafirst", "Preference-based: first choice, %"), c.da.first, g.first_da, "pp");
    rows += row(t("cal.m.dclisted", "Distance rule: placed in a listed school, %"), c.dc.listed, g.listed_dc, "pp");
    rows += row(t("cal.m.dcfirst", "Distance rule: first choice, %"), c.dc.first, g.first_dc, "pp");
    rows += row(t("cal.m.dakm", "Preference-based: mean distance, km"), c.da.km, g.km_da, "km");
    rows += row(t("cal.m.rec", "Share of the distance-rule → benchmark range recovered, %"), c.recovered_share, g.rec, "pp");
    rows += row(t("cal.m.gain", "Welfare gain over the distance rule, utility units"), c.gain_da_over_dc, g.gain, "u");
    rows += row(t("cal.m.incgain", "Families who gain, %"), I.gain, g.inc_gain, "pp");
    rows += row(t("cal.m.incsame", "Families essentially unaffected, %"), I.same, g.inc_same, "pp");
    rows += row(t("cal.m.inclose", "Families who lose, %"), I.lose, g.inc_lose, "pp");
    rows += row(t("cal.m.gainmean", "Mean gain among those who gain, utility units"), I.gain_mean, g.inc_gain_mean, "u");
    rows += row(t("cal.m.losemean", "Mean loss among those who lose, utility units"), I.lose_mean, g.inc_lose_mean, "u");
    rows += row(t("cal.m.near", "Rank the nearest school first, %"), 100 * c.nearest_first, 100 * g.nearest_first, "pp", 0);
    rows += row(t("cal.m.pm", "Rank an afternoon programme first, %"), 100 * c.afternoon_first, 100 * g.afternoon_first, "pp", 0);
    rows += row(t("cal.m.extra", "Extra distance to a first choice that is not the nearest school, km (median)"), c.median_extra_km_nonnearest, g.median_extra_km, "km");
    rows += tr(t("cal.m.nearkm", "Distance to the nearest school, km (p10 / median / p90)"), c.near_km_p10_p50_p90.map(x => nf(x, 2)).join(" / "), g.near_km.map(x => nf(x, 2)).join(" / "), c.near_km_p10_p50_p90[1], g.near_km[1], "km");
  }
  $("#bygrade").innerHTML = `<table>${head()}<tbody>${rows}</tbody></table><p class=tiny>${t("cal.grade.note", "Paper values: access from the paper's grade tables (all applicants of the assignment files); welfare, the share of the range and who gains from its Table 10 and Section 6.3, posterior means over its draws; the last four rows from the application data of the estimation sample, the authors' calculation. The nearest-school distance is compared at the median.")} ${src("syn")} ${src("paper")} ${src("data")}</p>`;

  const R = [["dc", t("cal.rule.dc", "Distance rule")], ["da", t("cal.rule.da", "Deferred acceptance")], ["sic", t("cal.rule.sic", "Constrained-efficient benchmark (stable improvement cycles)")], ["ttc", t("cal.rule.ttc", "Top trading cycles")]];
  let m = `<table><thead><tr><th></th><th class=n>${t("cal.th.listed", "listed %")}</th><th class=n>${t("cal.th.first", "first choice %")}</th><th class=n>${t("cal.th.km", "mean km")}</th><th class=n>${t("cal.th.u", "utility")}</th></tr></thead><tbody>`;
  for (const [name, k] of GRADES) {
    const c = D.per_grade[name];
    m += `<tr class=g><td colspan=5>${gname(name, k)}</td></tr>`;
    for (const [r, lab] of R) if (c[r]) m += `<tr><td>${lab}</td><td class=n>${nf(c[r].listed, 1)}</td><td class=n>${nf(c[r].first, 1)}</td><td class=n>${nf(c[r].km, 2)}</td><td class=n>${nf(c[r].utility, 3)}</td></tr>`;
  }
  $("#mech").innerHTML = m + `</tbody></table><p class=tiny>${t("cal.mech.note", "Means over the lottery draws; utility in utility units, whose zero is arbitrary (only differences between rules mean something). The benchmark and top trading cycles coincide up to lottery noise, as the paper's Proposition 2 says they must.")} ${src("syn")}</p>`;
}

async function main() {
  D = await fetch("../data/calibration.json").then(r => r.json());
  window.addEventListener("langchange", render);
  render();
}
i18nInit(); mountToggle("#langtoggle");
const TITLES = { en: "Does the synthetic market reproduce the paper? — The Value of Choice", es: "¿Reproduce el mercado sintético al artículo? — El valor de elegir" };
if (getLang() === "es") document.title = TITLES.es;
window.addEventListener("langchange", e => { document.title = TITLES[e.detail.lang] || TITLES.en; });
main().catch(err => { $("#meta").textContent = t("load.fail", "Could not load data"); console.error(err); });
