// hero.js — the landing page's opening picture: one synthetic market under both rules.
// It ships a precomputed 9 KB draw (tools/make_hero.mjs), not the engine, so the front door stays light.
//
// A family's dot says one thing under either rule: dark when it is placed in a school it asked for, grey
// when it is not. A switch of rule moves each family's line from the school one rule gives it to the school
// the other does, so the picture shows what the rule changes instead of recolouring the same picture. The
// rule's own hue stays on its button and in the note. The switch plays a few times and stops on deferred
// acceptance; it holds while the pointer or focus is on the picture, and Pause stops it. Under reduced
// motion nothing moves: the picture shows deferred acceptance and the buttons switch it.
import { t, nf } from "./shared/i18n.js";
import { RULE_TEXT, SLATE } from "./shared/palette.js";

const W = 330, H = 330, ASKED = SLATE.dark, GREY = "#cdcdcd";
const EVERY = 3600, MOVE = 900, SWITCHES = 3;   // dc → da → dc → da, then stop
const $ = s => document.querySelector(s);
const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
let D, rule = "dc", timer = null, playing = false, held = false, switches = 0, anim = 0;
let homes = [], schools = [], lineEls = [], dotEls = [];

// Trim the far outliers so the core of the market fills the frame; anything outside is clipped.
function projector(pts) {
  const la = pts.map(p => p[0]).sort((a, b) => a - b), lo = pts.map(p => p[1]).sort((a, b) => a - b);
  const q = (v, p) => v[Math.round(p * (v.length - 1))];
  const la0 = q(la, 0.02), la1 = q(la, 0.98), lo0 = q(lo, 0.02), lo1 = q(lo, 0.98);
  const k = Math.cos((la0 + la1) / 2 * Math.PI / 180);
  const sx = W / ((lo1 - lo0) * k), sy = H / (la1 - la0), s = Math.min(sx, sy);
  const ox = (W - (lo1 - lo0) * k * s) / 2, oy = (H - (la1 - la0) * s) / 2;
  return (lat, lon) => [ox + (lon - lo0) * k * s, oy + (la1 - lat) * s];
}

function render() {
  const P = projector([...D.homes, ...D.schools.map(s => [s[0], s[1]])]);
  homes = D.homes.map(h => P(h[0], h[1]));
  schools = D.schools.map(s => P(s[0], s[1]));
  const f = v => v.toFixed(1);
  let lines = "", dots = "";
  for (const [x, y] of homes) {
    lines += `<line x1="${f(x)}" y1="${f(y)}" x2="${f(x)}" y2="${f(y)}" stroke-width="0.6"></line>`;
    dots += `<circle cx="${f(x)}" cy="${f(y)}" r="1.9"></circle>`;
  }
  // Schools are hollow rings: the colour in this picture belongs to the families.
  const rings = D.schools.map((s, j) => `<circle cx="${f(schools[j][0])}" cy="${f(schools[j][1])}" r="${(2.4 + Math.sqrt(s[2]) * 0.42).toFixed(1)}" fill="#ffffff" fill-opacity="0.85" stroke="#4a4a4a" stroke-width="1"></circle>`).join("");
  $("#herosvg").innerHTML = `<g class="hl">${lines}</g><g class="hd">${dots}</g><g>${rings}</g>`;
  lineEls = [...document.querySelectorAll("#herosvg .hl line")];
  dotEls = [...document.querySelectorAll("#herosvg .hd circle")];
  look(rule); place(rule, rule, 1); paint();
}

// Where a family's line ends under a rule: its school, or its own home when the rule seats it nowhere.
const end = (r, i) => { const j = D[r].s[i]; return j >= 0 ? schools[j] : homes[i]; };
function look(r) {
  const o = D[r];
  for (let i = 0; i < dotEls.length; i++) {
    const c = o.c[i], col = c > 0 ? ASKED : GREY;
    dotEls[i].setAttribute("fill", col);
    dotEls[i].setAttribute("r", c === 2 ? "2.2" : "1.9");
    dotEls[i].setAttribute("opacity", c === 1 ? "0.55" : "0.95");
    lineEls[i].setAttribute("stroke", col);
    lineEls[i].setAttribute("opacity", o.s[i] < 0 ? "0" : c > 0 ? "0.3" : "0.42");
  }
}
function place(from, to, k) {
  const e = k < 0.5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2;   // ease in and out
  for (let i = 0; i < lineEls.length; i++) {
    const a = end(from, i), b = end(to, i);
    lineEls[i].setAttribute("x2", (a[0] + (b[0] - a[0]) * e).toFixed(1));
    lineEls[i].setAttribute("y2", (a[1] + (b[1] - a[1]) * e).toFixed(1));
  }
}
function go(to) {
  const from = rule;
  rule = to;
  look(to); paint();
  cancelAnimationFrame(anim);
  if (still() || from === to) { place(to, to, 1); return; }
  const t0 = performance.now();
  const step = now => { const k = Math.min(1, (now - t0) / MOVE); place(from, to, k); if (k < 1) anim = requestAnimationFrame(step); };
  anim = requestAnimationFrame(step);
}

function paint() {
  document.querySelectorAll("#herobar [data-rule]").forEach(b => {
    const on = b.dataset.rule === rule;
    b.classList.toggle("on", on); b.setAttribute("aria-pressed", on);
    b.style.color = on ? RULE_TEXT[b.dataset.rule] : "";   // a rule as text takes its 4.5:1 shade
  });
  $("#herobar").setAttribute("aria-label", t("hero.bar", "Assignment rule"));
  const o = D[rule], got = o.c.filter(x => x > 0).length;
  $("#herostat").innerHTML = t("hero.stat", "<b>{p}%</b> are placed in a school the family asked for",
    { p: nf(100 * got / o.c.length, 0) });
  const leg = $("#heroleg");
  if (leg) leg.innerHTML =
    `<span><i style="background:${ASKED}"></i>${t("hero.leg.got", "a family placed where it asked")}</span>` +
    `<span><i style="background:${GREY}"></i>${t("hero.leg.not", "placed somewhere it did not")}</span>` +
    `<span><i style="background:#fff;border:1px solid #4a4a4a"></i>${t("hero.leg.school", "school")}</span>`;
  $("#herosvg").setAttribute("aria-label", t("hero.alt",
    "A map of the synthetic Manta. Each dot is a family, dark when it is placed in a school it asked for and grey when it is not, with a line to the school it was given. Currently showing: {r}.",
    { r: t(`rule.${rule}`, rule === "dc" ? "Distance rule" : "Deferred acceptance") }));
  const b = $("#heroplay");
  if (b) b.innerHTML = playing ? `<span aria-hidden="true">❚❚</span> ${t("hero.pause", "Pause")}` : `<span aria-hidden="true">▶</span> ${t("hero.play", "Play")}`;
}

// The paper's two figures, each named by its rule in that rule's colour.
function note() {
  const name = (r, en) => `<span style="color:${RULE_TEXT[r]};font-weight:600">${t(`hero.note.${r}`, en)}</span>`;
  $("#heronote").innerHTML = t("hero.note",
    "One lottery draw of the synthetic Manta, Preschool 1 and Preschool 2. The paper's own figures for the same share in these two grades are {a}% under {dc} and {b}% under {da}.",
    { a: nf(D.paper.dc, 0), b: nf(D.paper.da, 0), dc: name("dc", "the distance rule"), da: name("da", "deferred acceptance") });
}

function tick() {
  if (held) return;                                   // the pointer or focus is on the picture
  go(rule === "dc" ? "da" : "dc");
  if (++switches >= SWITCHES && rule === "da") setPlaying(false);
}
function setPlaying(on) {
  playing = on && !still();
  clearInterval(timer); timer = null;
  if (playing) { switches = 0; timer = setInterval(tick, EVERY); }
  paint();
}

async function main() {
  const host = $("#hero");
  if (!host) return;
  D = await fetch("data/hero_lines.json").then(r => r.json());
  if (!still()) {
    // the only control that stops the motion used to be a click on a rule, and nothing said so
    $("#herobar").insertAdjacentHTML("beforeend", `<button type="button" id="heroplay" style="margin-left:auto"></button>`);
    $("#heroplay").addEventListener("click", () => setPlaying(!playing));
  }
  note();
  render();
  host.hidden = false;
  $("#herobar").addEventListener("click", e => { const b = e.target.closest("[data-rule]"); if (b) { setPlaying(false); go(b.dataset.rule); } });
  host.addEventListener("pointerenter", () => { held = true; });
  // a pointer already resting on the hero when the page loads never "enters" it; any movement inside counts
  host.addEventListener("pointermove", () => { held = true; });
  host.addEventListener("pointerleave", () => { held = false; });
  host.addEventListener("focusin", () => { held = true; });
  host.addEventListener("focusout", e => { if (!host.contains(e.relatedTarget)) held = false; });
  window.addEventListener("langchange", () => { note(); paint(); });   // the note follows a language switch too
  if (still()) go("da"); else setPlaying(true);
  window.VOC = { hero: true, heroState: () => ({ rule, playing, held, switches }) };
}
main().catch(err => console.warn("hero unavailable:", err));
