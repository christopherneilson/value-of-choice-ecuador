// nav.js — "Previous / Next" along the site's reading path, so a reader moves from one exhibit to the next
// without going back through the landing page each time. A page includes <nav id="pathnav"></nav> where the
// links belong and loads this module; the page's place in PATH comes from its folder name.
import { t } from "./i18n.js";

const PATH = [
  ["story", "Why choice matters"],
  ["apply", "Apply to school in Manta"],
  ["gains", "Who gains?"],
  ["simulator", "Choose the rule"],
  ["toy", "Does lying pay?"],
  ["planner", "Could a planner have guessed?"],
  ["survey", "What families said"],
  ["ladder", "Two welfare ladders"],
  ["calibration", "Does the synthetic market reproduce the paper?"],
  ["downloads", "Downloads and teaching kit"],
];
const CSS = `.pathnav{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:16px;border-top:1px solid var(--line,#e3e3e3);margin-top:28px;font-size:14px}
body>.pathnav{max-width:1240px;margin:28px auto 0;padding:14px 22px 26px}.wrap .pathnav{padding:14px 0 6px}
.pathnav a{text-decoration:none;color:var(--ink,#1a1a1a);display:flex;flex-direction:column;gap:2px;padding:4px 0}
.pathnav a[rel=prev]{grid-column:1;justify-self:start}.pathnav a[rel=next]{grid-column:3;text-align:right;justify-self:end}
.pathnav .k{font-size:12px;color:var(--mut,#666);text-transform:uppercase;letter-spacing:.05em}
.pathnav .t{font-weight:600}.pathnav a:hover .t,.pathnav a:focus-visible .t{text-decoration:underline}
.pathnav .pos{grid-column:2;font-size:12px;color:var(--mut,#666);white-space:nowrap}`;

const here = location.pathname.split("/").filter(s => s && s !== "index.html").slice(-1)[0];
const title = k => { const p = PATH.find(x => x[0] === k); return t(`nav.t.${k}`, p[1]); };

function render() {
  const host = document.getElementById("pathnav"), i = PATH.findIndex(p => p[0] === here);
  if (!host || i < 0) return;
  host.className = "pathnav";
  host.setAttribute("aria-label", t("nav.aria", "Pages in reading order"));
  const link = (rel, href, key, name) => `<a rel="${rel}" href="${href}"><span class="k">${key}</span><span class="t">${name}</span></a>`;
  const prev = i > 0 ? link("prev", `../${PATH[i - 1][0]}/`, t("nav.prev", "← Previous"), title(PATH[i - 1][0]))
                     : link("prev", "../", t("nav.prev", "← Previous"), t("nav.t.home", "The paper and its materials"));
  const next = i < PATH.length - 1 ? link("next", `../${PATH[i + 1][0]}/`, t("nav.next", "Next →"), title(PATH[i + 1][0])) : "";
  host.innerHTML = prev + `<span class="pos">${t("nav.pos", "{i} of {n}", { i: i + 1, n: PATH.length })}</span>` + next;
}

if (!document.getElementById("voc-nav-css")) document.head.insertAdjacentHTML("beforeend", `<style id="voc-nav-css">${CSS}</style>`);
render();
window.addEventListener("langchange", render);
