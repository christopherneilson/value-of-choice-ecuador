// apply.js — you apply to school in Manta: put your home on the map, rank the schools around it, and be
// assigned alongside the synthetic families under both rules. Lotteries run in the simulator's worker.
import { haversineKm, buildMarket } from "../engine/engine.js";
import { runApplication } from "../shared/applyrun.js";
import { t, nf, init as i18nInit, mountToggle, getLang } from "../shared/i18n.js";
import { RULE, RULE_TEXT, SCHOOL_STROKE, bandFill, bandWords, bandShort, bandScale } from "../shared/palette.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const C = { dc: RULE.dc, da: RULE.da };
// How each rule's offer is drawn from your home; the legend is drawn from the same table.
const LINE = { dc: { color: RULE.dc, weight: 3.5, opacity: 0.85, dashArray: "5 4" },
               da: { color: RULE.da, weight: 3.5, opacity: 0.85, dashArray: null } };
const GRADE_EN = { 2: "Preschool 1", 3: "Preschool 2" };
const gradeName = g => t(`grade.${g}`, GRADE_EN[g]);
const ruleName = r => t(`rule.${r}`, r === "dc" ? "Distance rule" : "Deferred acceptance");
const ORD_EN = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"];
const ordinal = k => t(`ap.ord.${k}`, ORD_EN[k] ?? `${k + 1}th`);
const DRAWS = 25;
// "S12-PM" is school S12's afternoon programme; a school's morning programme carries the school's own id.
const progLabel = id => id.endsWith("-PM") ? `${id.slice(0, -3)} ${t("prog.pm", "afternoon")}` : id;
// The awareness experiment: every family knows every school (the paper's convention and the published
// market) or only its nearest few, 1 + Poisson(FEW) schools, about two and a half (engine.withAwareness).
const FEW = 1.5;

const state = { grade: 2, home: null, homeNote: null, moving: false, truth: [], submitted: null, sib: null, seed: 11,
                aware: "all", showAll: false, res: null, truthful: null, stale: false };
let schoolsJson = null, cells = null;
const appsJson = {}, mainMarkets = {};
let map, cellLayer, schoolLayer, homeLayer, lineLayer, worker = null, jobId = 0;
let busy = 0;          // lotteries in flight; while any run, nothing can be handed in twice
let version = 0;       // bumped by every change to the application, so a late result knows it is out of date
let homeHtml = "";     // what #homeinfo last said: a screen reader hears it again only when it changes
const pending = new Map();

// ------------------------------------------------------------------------------- worker
function startWorker() {
  window.VOC = { get worker() { return !!worker; }, get result() { return state.res; }, get home() { return state.home; },
                 get moving() { return state.moving; }, get stale() { return state.stale; }, get busy() { return busy > 0; },
                 get map() { return map; } };   // for tests and debugging
  if (typeof Worker === "undefined" || new URLSearchParams(location.search).get("worker") === "0") return;
  try {
    worker = new Worker(new URL("../simulator/sim.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = e => {
      const d = e.data;
      if (d.type === "applied") { const j = pending.get(d.id); pending.delete(d.id); if (j) j.resolve(d.out); }
      else if (d.type === "error") { console.error("apply worker:", d.message); dropWorker(); }
    };
    worker.onerror = ev => { console.warn("worker unavailable, running on the main thread:", ev.message); dropWorker(); };
  } catch (e) { worker = null; }
}
// If the worker dies, finish every outstanding application on the main thread rather than hanging.
function dropWorker() {
  if (worker) worker.terminate();
  worker = null;
  const jobs = [...pending.values()]; pending.clear();
  for (const j of jobs) j.resolve(runApplication(mainMarket(j.q.grade), j.q));
}

const mainMarket = g => (mainMarkets[g] ||= buildMarket(schoolsJson, appsJson[g]));

async function loadGrade(g) {
  if (appsJson[g]) return;
  appsJson[g] = await fetch(`../data/applicants_g${g}.json`).then(r => r.json());
  if (worker) worker.postMessage({ type: "load", grade: g, schools: schoolsJson, apps: appsJson[g] });
}

function runApply(list, seed, aware = state.aware) {
  const q = { grade: state.grade, aware: aware === "all" ? null : FEW,
              sxi: 1, seps: 1, sgam: 1, seats: 1, draws: DRAWS, seed,
              visitor: { lat: state.home.lat, lon: state.home.lon, list, sib: state.sib } };
  if (!worker) return Promise.resolve(runApplication(mainMarket(state.grade), q));
  return new Promise(resolve => { const id = ++jobId; pending.set(id, { q, resolve }); worker.postMessage({ type: "apply", id, ...q }); });
}

// --------------------------------------------------------------------------------- data
const avail = () => schoolsJson.schools.filter(s => s.grades[String(state.grade)]);
const byId = id => schoolsJson.schools.find(s => s.id === id);
const kmTo = s => haversineKm(state.home.lat, state.home.lon, s.lat, s.lon);
const sorted = () => avail().map(s => ({ s, km: kmTo(s) })).sort((a, b) => a.km - b.km);
const seatsOf = s => s.grades[String(state.grade)].seats;
const bandOf = s => s.grades[String(state.grade)].xi_band;
// The programmes of each school offering this grade, morning first; one map marker per school.
function bySchool() {
  const m = new Map();
  for (const p of avail()) { if (!m.has(p.school)) m.set(p.school, []); m.get(p.school).push(p); }
  for (const ps of m.values()) ps.sort((a, b) => a.shift.localeCompare(b.shift));
  return m;
}
const listedSchools = () => [...new Set(state.truth.map(id => byId(id).school))];
const sameList = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

// A home "somewhere typical": a cell of the published density grid, picked in proportion to the
// households it holds, then a uniform point inside that 300 m cell.
function typicalHome() {
  const list = cells.grids["0"], tot = list.reduce((a, c) => a + c.n, 0);
  let x = Math.random() * tot, c = list[0];
  for (const cell of list) { x -= cell.n; if (x <= 0) { c = cell; break; } }
  const half = (cells.meta.cell_m / 2) / 111320;
  return { lat: c.lat + (Math.random() - 0.5) * 2 * half,
           lon: c.lon + (Math.random() - 0.5) * 2 * half / Math.cos(c.lat * Math.PI / 180) };
}

// -------------------------------------------------------------------- where a home can be
// A home can only be where applicant families live: inside a cell of the published density grid, the
// 300 m squares around its centres (with 15 m of slack for the slivers between neighbouring squares).
// A point anywhere else, in the bay or on the airport, moves to the nearest point of the nearest cell,
// and the page says how far it moved.
const M_PER_DEG = 111320;
const cellM = () => cells.meta.cell_m;
function cellBox(c, slack = 15) {
  const h = (cellM() / 2 + slack) / M_PER_DEG, w = h / Math.cos(c.lat * Math.PI / 180);
  return { s: c.lat - h, n: c.lat + h, w: c.lon - w, e: c.lon + w };
}
const inBox = (b, p) => p.lat >= b.s && p.lat <= b.n && p.lon >= b.w && p.lon <= b.e;
const inGrid = p => cells.grids["0"].some(c => inBox(cellBox(c), p));
// A home is kept to 0.001 degree (about 110 m), in the page and so in the address a reader may copy or
// share: a link never carries their doorstep. Of the four such points around a spot, the nearest one
// inside the grid is taken (the one towards the cell's centre always is).
function coarse(p) {
  const la = [Math.floor(p.lat * 1000), Math.ceil(p.lat * 1000)].map(v => v / 1000);
  const lo = [Math.floor(p.lon * 1000), Math.ceil(p.lon * 1000)].map(v => v / 1000);
  const far = q => haversineKm(p.lat, p.lon, q.lat, q.lon);
  const cands = la.flatMap(a => lo.map(b => ({ lat: a, lon: b }))).sort((u, v) => far(u) - far(v));
  return cands.find(inGrid) ?? cands[0];
}
const kmBetween = (a, b) => haversineKm(a.lat, a.lon, b.lat, b.lon);
function snapHome(p) {
  if (inGrid(p)) return { home: coarse(p), km: 0 };
  let best = null, bestKm = Infinity;
  for (const c of cells.grids["0"]) {
    const b = cellBox(c, -20);                    // land 20 m inside the square, not on its edge
    const q = { lat: Math.min(b.n, Math.max(b.s, p.lat)), lon: Math.min(b.e, Math.max(b.w, p.lon)) };
    const km = haversineKm(p.lat, p.lon, q.lat, q.lon);
    if (km < bestKm) { bestKm = km; best = q; }
  }
  const home = coarse(best);
  return { home, km: kmBetween(p, home) };
}
function cellNear(lat, lon) {
  let best = null, bestKm = Infinity;
  for (const c of cells.grids["0"]) { const km = haversineKm(lat, lon, c.lat, c.lon); if (km < bestKm) { bestKm = km; best = c; } }
  return best;
}

// ---------------------------------------------------------------------------------- map
function initMap() {
  map = L.map("map", { preferCanvas: true, zoomControl: true });
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  // the home gets a pane of its own above the schools' (and below the tooltips'), so no school hides it
  map.createPane("home").style.zIndex = 640;
  cellLayer = L.layerGroup().addTo(map); lineLayer = L.layerGroup().addTo(map);
  schoolLayer = L.layerGroup().addTo(map); homeLayer = L.layerGroup().addTo(map);
  map.fitBounds(L.latLngBounds(avail().map(s => [s.lat, s.lon])).pad(0.08));
  // Only the first click places a home. After that the map is for looking and for picking schools, and
  // moving the home takes "Move my home", so a stray click can no longer throw an application away.
  map.on("click", e => {
    if (!state.home || state.moving) return placeHome({ lat: e.latlng.lat, lon: e.latlng.lng });
    state.homeNote = () => t("ap.s1.locked", "Clicking the map leaves your home where it is. To move it, use “Move my home”.");
    renderHome();
  });
  drawCells(); drawSchools();
}

// The squares a home can be in, shown faintly only while the visitor is choosing where to live.
function drawCells() {
  if (!cellLayer) return;
  cellLayer.clearLayers();
  if (state.home && !state.moving) return;
  for (const c of cells.grids["0"]) {
    const b = cellBox(c, 0);
    L.rectangle([[b.s, b.w], [b.n, b.e]], { stroke: false, fillColor: "#1a1a1a", fillOpacity: 0.09, interactive: false }).addTo(cellLayer);
  }
}

function drawSchools() {
  if (!schoolLayer) return;
  schoolLayer.clearLayers();
  const placing = !state.home || state.moving, seatsWord = t("sim.tip.seats", "seats");
  for (const [sch, ps] of bySchool()) {
    const s0 = ps[0], seats = ps.reduce((a, x) => a + seatsOf(x), 0), r = 4 + Math.sqrt(seats) * 1.1;
    const on = ps.some(x => state.truth.includes(x.id));
    const km = state.home ? ` · ${nf(kmTo(s0), 2)} km` : "";
    const shiftWord = x => ps.length > 1 ? (x.shift === "pm" ? t("prog.pm.cap", "Afternoon") : t("prog.am.cap", "Morning")) + ": "
      : x.shift === "pm" ? t("prog.pmonly", "Afternoon only") + ": " : "";
    const lines = ps.map(x => `${shiftWord(x)}${seatsOf(x)} ${seatsWord}${ps.length > 1 && state.truth.includes(x.id) ? " · " + t("ap.tip.listed", "on your list") : ""}`).join("<br>");
    const hint = placing ? t("ap.tip.live", "click to live near here")
      : ps.length > 1 ? t("ap.tip.shift", "click to choose the morning or the afternoon")
      : on ? t("ap.tip.listed", "on your list") : t("ap.tip.add", "click to add to your list");
    // a school on the list wears a second, outer ring, which reads on every shade of the band
    if (on) L.circleMarker([s0.lat, s0.lon], { radius: r + 4, color: "#111", weight: 2.5, fill: false, interactive: false }).addTo(schoolLayer);
    L.circleMarker([s0.lat, s0.lon], { radius: r, color: SCHOOL_STROKE, weight: 1.2, fillColor: bandFill(bandOf(s0)), fillOpacity: 0.95, bubblingMouseEvents: false })
      .bindTooltip(`<b>${sch}</b> · ${s0.canton}${km}<br>${lines}<br>${bandWords(t, bandOf(s0))}<br><i>${hint}</i>`, { direction: "top" })
      .on("click", () => (placing ? placeHome({ lat: s0.lat, lon: s0.lon }) : ps.length === 1 ? toggle(s0.id) : shiftPicker(sch, ps)))
      .addTo(schoolLayer);
  }
}
// A school that runs both a morning and an afternoon programme in this grade: a small popup puts either
// on the list or takes it off. Its buttons are DOM nodes with their own listeners, because a Leaflet popup
// stops clicks from reaching the map.
function shiftPicker(sch, ps) {
  const div = document.createElement("div");
  div.className = "shiftpick";
  div.innerHTML = `<b>${sch}</b>`;
  for (const x of ps) {
    const b = document.createElement("button"), on = state.truth.includes(x.id);
    b.className = "btn"; b.dataset.prog = x.id;
    b.textContent = on ? t("ap.pop.rm", "Take off my list: {p}", { p: progLabel(x.id) }) : t("ap.pop.add", "Add to my list: {p}", { p: progLabel(x.id) });
    b.addEventListener("click", () => { map.closePopup(); toggle(x.id); });
    div.appendChild(b);
  }
  L.popup({ autoPan: true }).setLatLng([ps[0].lat, ps[0].lon]).setContent(div).openOn(map);
  div.querySelector("button").focus({ preventScroll: true });
}

function drawHome() {
  homeLayer.clearLayers();
  if (!state.home) return;
  const ll = [state.home.lat, state.home.lon];        // a bullseye, which no school marker resembles
  L.circleMarker(ll, { pane: "home", radius: 9, color: "#111", weight: 3, fillColor: "#fff", fillOpacity: 1, interactive: false }).addTo(homeLayer);
  L.circleMarker(ll, { pane: "home", radius: 3, stroke: false, fillColor: "#111", fillOpacity: 1, interactive: false }).addTo(homeLayer);
}

function drawLines() {
  lineLayer.clearLayers();
  const r = state.res;
  if (!r || state.stale) return;
  for (const rule of ["dc", "da"]) {
    const j = r.out[rule][0];
    if (j < 0) continue;
    const s = byId(r.out.ids[j]);
    L.polyline([[state.home.lat, state.home.lon], [s.lat, s.lon]], { ...LINE[rule], interactive: false }).addTo(lineLayer);
  }
}

function renderLegend() {
  const line = rule => `<svg width="24" height="10" aria-hidden="true" style="vertical-align:0;margin-right:5px"><line x1="1" y1="5" x2="23" y2="5" stroke="${LINE[rule].color}" stroke-width="3"` +
    (LINE[rule].dashArray ? ` stroke-dasharray="${LINE[rule].dashArray}"` : "") + `></line></svg>`;
  $("#legend").innerHTML =
    `<span><i style="background:radial-gradient(circle,#111 0 2px,#fff 2.5px);border:2px solid #111;width:12px;height:12px"></i>${t("ap.legend.home", "your home")}</span>` +
    `<span>${bandScale(t)}</span>` +
    `<span><i style="background:${bandFill(3)};border:1px solid ${SCHOOL_STROKE};box-shadow:0 0 0 2px #fff,0 0 0 4px #111;margin:0 9px 0 4px"></i>${t("ap.legend.listed", "a school on your list")}</span>` +
    `<span>${line("dc")}${t("ap.legend.dc", "line to the distance rule's offer")}</span>` +
    `<span>${line("da")}${t("ap.legend.da", "line to deferred acceptance's offer")}</span>`;
}

// ------------------------------------------------------------------------------ the home
// `note` is a function, not a string, so it is written in whichever language is current when shown.
function setHome(h, { note = null, instant = false } = {}) {
  state.home = h; state.homeNote = note; state.moving = false;
  changed();
  $("#c_home").classList.add("done");
  for (const id of ["c_grade", "c_list"]) $("#" + id).classList.remove("off");
  drawCells(); drawHome(); drawSchools(); renderHomeControls(); renderList();
  // close enough to see the street (zoom 15 or nearer); a flight, unless motion is reduced or the page is
  // only restoring a shared link
  if (map) {
    const z = Math.max(map.getZoom(), 15);
    if (instant || matchMedia("(prefers-reduced-motion: reduce)").matches) map.setView([h.lat, h.lon], z, { animate: false });
    else map.flyTo([h.lat, h.lon], z, { duration: 0.7 });
  }
}
const snappedNote = km => t("ap.s1.snapped", "No applicant families live exactly there, so your home is at the nearest place where they do, {km} km away.", { km: nf(km, 2) });
function placeHome(p) {
  const { home, km } = snapHome(p);
  setHome(home, { note: km > 0 ? () => snappedNote(km) : null });
}
function homeNear(s) {
  const c = cellNear(s.lat, s.lon);
  const h = coarse(c);
  setHome(h, { note: () => t("ap.s1.near.note", "Your home is in the square nearest {s} where applicant families live, {km} km from it.",
    { s: s.school, km: nf(kmBetween(h, s), 2) }) });
}
const DIRS = { n: [1, 0], s: [-1, 0], e: [0, 1], w: [0, -1] }, DIR_EN = { n: "north", s: "south", e: "east", w: "west" };
const dirName = d => t(`ap.dir.${d}`, DIR_EN[d]);
// One cell in a compass direction: the keyboard's way of choosing exactly where to live. The grid leaves
// out squares with too few households, so where the next square is missing the home goes on to the
// nearest square that way (within 45 degrees and 2 km), and stays put only at the edge of the city.
function nudge(d) {
  if (!state.home) return;
  const [dy, dx] = DIRS[d], h = state.home, cosl = Math.cos(h.lat * Math.PI / 180), step = cellM() / M_PER_DEG;
  const p = { lat: h.lat + dy * step, lon: h.lon + dx * step / cosl };
  // the note gives the distance actually moved, which the 0.001-degree rounding makes 220 to 330 m
  if (inGrid(p)) {
    const nh = coarse(p), m = Math.round(kmBetween(h, nh) * 100) * 10;
    return setHome(nh, { note: () => t("ap.s1.nudged", "Your home moved {m} m {d}.", { m: nf(m, 0), d: dirName(d) }) });
  }
  let best = null, bestM = Infinity;
  for (const c of cells.grids["0"]) {
    const y = (c.lat - h.lat) * M_PER_DEG, x = (c.lon - h.lon) * M_PER_DEG * cosl;
    const along = y * dy + x * dx, across = Math.abs(y * dx - x * dy);
    if (along < cellM() / 2 || across > along) continue;
    const m = Math.hypot(x, y);
    if (m < bestM) { bestM = m; best = c; }
  }
  if (best && bestM <= 2000) {
    const nh = coarse(best);
    return setHome(nh, { note: () => t("ap.s1.nudged.gap", "No applicant families live {m} m {d}, so your home moved on to the next square where they do, {km} km away.", { m: nf(cellM(), 0), d: dirName(d), km: nf(kmBetween(h, nh), 2) }) });
  }
  state.homeNote = () => t("ap.s1.nudge.none", "No applicant families live further {d}, so your home stayed where it was.", { d: dirName(d) });
  renderHome();
}
function setMoving(on) {
  state.moving = on;
  drawCells(); drawSchools(); renderHomeControls(); renderHome();
}

function renderHome() {
  let html;
  if (state.moving) html = t("ap.s1.moving", "Click the map where your new home should be: one of the shaded squares, where applicant families live. Esc cancels.");
  else if (!state.home) html = t("ap.s1.none", "No home yet. Click a shaded square on the map, choose a school to live near, or take a typical home.");
  else {
    const n = sorted()[0];
    html = t("ap.s1.set", "Your home is set. The nearest school offering {grade} is <b>{s}</b>, {km} km away.",
      { grade: gradeName(state.grade), s: n.s.school, km: nf(n.km, 2) }) + (state.homeNote ? `<span class=homenote>${state.homeNote()}</span>` : "");
  }
  if (html !== homeHtml) { $("#homeinfo").innerHTML = html; homeHtml = html; }
}

function renderHomeControls() {
  const has = !!state.home;
  $("#clearhome").hidden = !has; $("#movehome").hidden = !has; $("#nudge").hidden = !has;
  const mv = $("#movehome");
  mv.textContent = state.moving ? t("ap.s1.move.cancel", "Cancel moving") : t("ap.s1.move", "Move my home");
  mv.setAttribute("aria-pressed", String(state.moving));
  $("#map").classList.toggle("placing", state.moving || !has);
  const m = nf(cellM(), 0);
  $("#nudgelab").textContent = t("ap.s1.nudge", "Nudge it {m} m", { m });
  for (const b of $$("#nudge [data-dir]")) {
    const lab = t("ap.s1.nudge.btn", "Move my home {m} m {d}", { m, d: dirName(b.dataset.dir) });
    b.setAttribute("aria-label", lab); b.title = lab;
  }
}

function fillNear() {
  const sel = $("#nearsel"), keep = sel.value;
  const list = [...bySchool().values()].map(ps => ps[0]).sort((a, b) => a.school.localeCompare(b.school, "en", { numeric: true }));
  sel.innerHTML = `<option value="">${t("ap.s1.near.pick", "choose a school")}</option>` +
    list.map(s => `<option value="${s.id}">${s.school} · ${s.canton}</option>`).join("");
  if (list.some(s => s.id === keep)) sel.value = keep;
}

// ---------------------------------------------------------------------------- the list
function toggle(id) {
  const k = state.truth.indexOf(id);
  if (k >= 0) state.truth.splice(k, 1); else state.truth.push(id);
  if (state.sib && !listedSchools().includes(state.sib)) state.sib = null;
  changed(); drawSchools(); renderList();
}
function move(id, dir) {
  const k = state.truth.indexOf(id), j = k + dir;
  if (k < 0 || j < 0 || j >= state.truth.length) return;
  [state.truth[k], state.truth[j]] = [state.truth[j], state.truth[k]];
  changed(); renderList();
}
// After a re-render, keyboard focus goes back to where the visitor was working, not to the page top.
function refocusMine(id, act) {
  const want = $(`#mine [data-id="${id}"][data-act="${act}"]`), alt = $(`#mine [data-id="${id}"][data-act="${act === "up" ? "down" : "up"}"]`);
  (want && !want.disabled ? want : alt && !alt.disabled ? alt : $(`#mine [data-id="${id}"][data-act="rm"]`))?.focus();
}
function removeFromList(id) {
  const k = state.truth.indexOf(id);
  toggle(id);
  const rms = $$("#mine [data-act=rm]");
  (rms[k] ?? rms[k - 1] ?? $("#nearby [data-add]") ?? $("#pickrandom")).focus();
}
function addFromTable(b) {
  const k = $$("#nearby [data-add]").indexOf(b);
  toggle(b.dataset.add);
  const adds = $$("#nearby [data-add]");
  (adds[k] ?? adds[k - 1] ?? $("#submit")).focus();
}

function renderList() {
  renderHome();
  if (!state.home) {                      // nothing is measurable from a home that does not exist yet
    $("#mine").innerHTML = `<div class=empty>${t("ap.s3.nohome", "Put your home on the map first.")}</div>`;
    $("#nearby").innerHTML = ""; $("#sibwrap").innerHTML = ""; $("#submitnote").textContent = "";
    syncButtons();
    return;
  }
  const ol = $("#mine");
  ol.innerHTML = state.truth.length ? "" : `<div class=empty>${t("ap.s3.empty", "Nothing listed yet. Add a school below, or click one on the map.")}</div>`;
  state.truth.forEach((id, k) => {
    const li = document.createElement("li");
    li.innerHTML = `<span class=n>${k + 1}.</span><span>${progLabel(id)}${state.sib === byId(id).school ? " " + t("ap.sibtag", "(sibling)") : ""}</span>` +
      `<span class=km>${nf(kmTo(byId(id)), 2)} km</span><span class=act></span>`;
    const act = li.querySelector(".act");
    for (const [key, lab, aria, fn, off] of [
      ["up", "↑", t("ap.up", "move up"), () => { move(id, -1); refocusMine(id, "up"); }, k === 0],
      ["down", "↓", t("ap.down", "move down"), () => { move(id, 1); refocusMine(id, "down"); }, k === state.truth.length - 1],
      ["rm", "×", t("ap.remove", "remove"), () => removeFromList(id), false]]) {
      const b = document.createElement("button");
      b.className = "btn"; b.textContent = lab; b.title = aria; b.setAttribute("aria-label", `${aria}: ${progLabel(id)}`); b.disabled = off;
      b.dataset.act = key; b.dataset.id = id;
      b.style.padding = "2px 6px"; b.addEventListener("click", fn); act.appendChild(b);
    }
    ol.appendChild(li);
  });

  const rows = sorted().filter(x => !state.truth.includes(x.s.id));
  const shown = state.showAll ? rows : rows.slice(0, 8);
  $("#nearby").innerHTML = `<table><thead><tr><th>${t("ap.th.school", "School")}</th><th>${t("ap.th.band", "band")}</th><th>${t("ap.th.km", "km")}</th><th>${t("ap.th.seats", "seats")}</th><th></th></tr></thead><tbody>` +
    shown.map(x => `<tr><td>${progLabel(x.s.id)}</td><td class=bandc><span class=band aria-hidden=true style="background:${bandFill(bandOf(x.s))}"></span>${bandShort(t, bandOf(x.s))}</td>` +
      `<td>${nf(x.km, 2)}</td><td>${seatsOf(x.s)}</td>` +
      `<td class=act><button class=btn data-add="${x.s.id}" aria-label="${t("ap.add", "add")}: ${progLabel(x.s.id)}">${t("ap.add", "add")}</button></td></tr>`).join("") +
    `</tbody></table>`;
  $("#showall").textContent = state.showAll ? t("ap.s3.fewer", "show fewer") : t("ap.s3.all", "show all");

  $("#sibwrap").innerHTML = state.truth.length
    ? `<label for=sibsel>${t("ap.sib", "A sibling already attends")}</label> <select id=sibsel style="font:inherit;font-size:12px">` +
      `<option value="">${t("ap.sib.none", "no sibling")}</option>` +
      listedSchools().map(sc => `<option value="${sc}"${state.sib === sc ? " selected" : ""}>${sc}</option>`).join("") +
      `</select> <span>${t("ap.sib.note", "Siblings outrank everyone else at that school, in the morning and the afternoon alike.")}</span>` : "";

  $("#submitnote").textContent = state.truth.length
    ? t("ap.s3.note", "You will be assigned with {n} other families competing for the same seats.", { n: nf(appsJson[state.grade] ? appsJson[state.grade].applicants.length : 0) })
    : "";
  $("#c_list").classList.toggle("done", state.truth.length > 0);
  syncButtons();
}

// -------------------------------------------------------------------------------- run
function syncButtons() {
  for (const b of $$("#c_next button")) b.disabled = busy > 0;
  $("#submit").disabled = busy > 0 || !state.home || !state.truth.length;
  setSwapLabel();
}
// After a swap the same button tells the truth again, so a reader can always get back to their real list.
const swapped = () => !!(state.res && !state.stale && state.submitted && !sameList(state.submitted, state.truth));
const setSwapLabel = () => { $("#swap").textContent = swapped()
  ? t("ap.next.truth", "Tell the truth again") : t("ap.next.swap", "Swap my first two choices"); };
const setAwareLabel = () => { $("#awareness").textContent = state.aware === "few"
  ? t("ap.next.aware.off", "Back to every family knowing every school") : t("ap.next.aware", "Let families know only the schools nearest them"); };

function clearResult() {
  state.res = null; state.truthful = null; state.submitted = null; state.stale = false; state.aware = "all";
  $("#c_result").hidden = true; $("#c_result").classList.remove("stale"); $("#stalenote").hidden = true;
  $("#c_next").hidden = true; $("#nextnote").innerHTML = "";
  setAwareLabel(); setSwapLabel();
  if (lineLayer) lineLayer.clearLayers();
}
// A change to the application leaves the last result on screen, greyed and marked out of date, until the
// next hand-in: a change of mind never throws away what the visitor has already seen.
function markStale() {
  if (!state.res) return clearResult();
  state.stale = true; state.truthful = null; state.aware = "all";
  $("#c_result").classList.add("stale"); $("#stalenote").hidden = false;
  $("#c_next").hidden = true; $("#nextnote").innerHTML = "";
  setAwareLabel(); setSwapLabel();
  if (lineLayer) lineLayer.clearLayers();
}
function changed() { version++; markStale(); }

async function submit(list) {
  if (!state.home || !state.truth.length) return;
  busy++; syncButtons();
  try {
    const v = version, truth = state.truth.slice(), submitted = (list ?? state.truth).slice(), seed = state.seed, aware = state.aware;
    state.stale = false; $("#c_result").classList.remove("stale"); $("#stalenote").hidden = true;
    $("#c_result").hidden = false;
    $("#result").innerHTML = `<div class=sub>${t("ap.running", "Running {n} lotteries against the whole market…", { n: DRAWS })}</div>`;
    const out = await runApply(submitted, seed, aware);
    state.submitted = submitted;
    state.res = { out, truth, submitted, seed, aware };
    if (sameList(submitted, truth)) state.truthful = state.res;
    renderResult(); drawLines();
    $("#c_next").hidden = false;
    if (v !== version) markStale();        // the application changed while the lotteries ran
    else writeUrl();
  } finally { busy--; syncButtons(); }
}

// On a phone the result card opens below the fold, so handing in takes the reader to it (at once under
// reduced motion) and moves focus to its heading, where a screen reader picks up the result.
function showResult() {
  const card = $("#c_result");
  if (card.hidden) return;
  const top = card.getBoundingClientRect().top;
  if (top < 0 || top > innerHeight * 0.6)
    card.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  $("#reshead").focus({ preventScroll: true });
}

// Which of the visitor's true choices is column j? −1 = a school they did not list, −2 = unassigned.
const rankOf = (r, j) => (j < 0 ? -2 : (k => (k < 0 ? -1 : k))(r.truth.indexOf(r.out.ids[j])));
function choiceLabel(rk) {
  if (rk === -2) return t("ap.unassigned", "no school");
  if (rk === -1) return t("ap.unlisted", "a school you did not list");
  return t("ap.choice", "your {o} choice", { o: ordinal(rk) });
}
function tally(r, rule) {
  const cnt = new Map();
  for (const j of r.out[rule]) { const k = rankOf(r, j); cnt.set(k, (cnt.get(k) ?? 0) + 1); }
  return [...cnt.entries()].sort((a, b) => (a[0] < 0 ? 99 + a[0] : a[0]) - (b[0] < 0 ? 99 + b[0] : b[0]));
}
const firstShare = (r, rule) => r.out[rule].filter(j => rankOf(r, j) === 0).length / r.out[rule].length;
const listedShare = (r, rule) => r.out[rule].filter(j => rankOf(r, j) >= 0).length / r.out[rule].length;

function renderResult() {
  const r = state.res;
  const nearestSchool = sorted()[0].s.school;
  const cards = ["dc", "da"].map(rule => {
    const j = r.out[rule][0], rk = rankOf(r, j);
    const id = j < 0 ? "—" : r.out.ids[j];
    const where = j < 0 ? "" : `${progLabel(id)} · ${nf(r.out.km[j], 2)} km`;
    // what the rule gave you leads; which school and how far is the detail under it
    return `<div style="border-color:${C[rule]}"><div class=rl style="color:${RULE_TEXT[rule]}">${ruleName(rule)}</div>` +
      `<div class=ch>${choiceLabel(rk)}</div><div class=sc>${where}</div></div>`;
  }).join("");

  const rd = rankOf(r, r.out.dc[0]), ra = rankOf(r, r.out.da[0]);
  const better = (a, b) => (a < 0 ? 99 - a : a) - (b < 0 ? 99 - b : b);   // lower is better
  let verdict;
  // A list that is not the visitor's real ranking gets its own verdict: the outcome is then explained by
  // what was handed in, never by proximity, and both offers are still scored against the real ranking.
  if (!sameList(r.submitted, r.truth))
    verdict = t("ap.v.lied", "<b>You handed in a list that is not your real ranking.</b> Both offers are scored against what you actually want: the distance rule offered you {dc}, deferred acceptance {da}. Deferred acceptance follows the list it is handed, so in this configuration no list does better than the truth; the {n} draws below show what this list cost you.",
      { dc: choiceLabel(rd), da: choiceLabel(ra), n: DRAWS });
  else if (byId(r.truth[0]).school === nearestSchool)
    verdict = t("ap.v.nearest", "Your first choice is the school next door, so the two rules have little to disagree about. <b>Put a school you would actually prefer at the top</b> and hand it in again.");
  else if (better(ra, rd) < 0)
    verdict = t("ap.v.dawins", "<b class=good>The distance rule never read your list.</b> It knows only where you live, so it offered you {dc}. Deferred acceptance read the same list and offered you {da}. That difference, across a whole market, is what the paper measures.",
      { dc: choiceLabel(rd), da: choiceLabel(ra) });
  else if (ra === rd)
    verdict = t("ap.v.same", "Both rules landed on the same place this time. That happens when the school you want most is also the one nearest you with a seat left. Move a school up your list, or try a more crowded grade.");
  else
    verdict = t("ap.v.dcwins", "This draw went against you: deferred acceptance placed you below the distance rule. One lottery is one lottery. Look at the {n} draws below, and run it again.", { n: DRAWS });

  const odds = ["dc", "da"].map(rule => {
    const rows = tally(r, rule).map(([k, c]) =>
      `<div class=row><span>${choiceLabel(k)}</span><span class=bar><i style="width:${100 * c / DRAWS}%;background:${C[rule]}"></i></span><span class=val>${nf(100 * c / DRAWS, 0)}%</span></div>`).join("");
    return `<div style="margin-top:8px"><div class=sub style="color:${RULE_TEXT[rule]}">${ruleName(rule)}</div><div class=odds>${rows}</div></div>`;
  }).join("");

  $("#result").innerHTML = `<div class=res>${cards}</div><p class=verdict>${verdict}</p>` +
    `<div class=sub style="margin-top:10px">${t("ap.odds.h", "Across {n} independent lotteries", { n: DRAWS })}</div>${odds}` +
    `<p class=tiny style="margin-top:8px">${t("ap.odds.note", "Same list, same market, different lottery numbers. Your risk comes from the seats, not from the algorithm.")} ` +
    `<span class=src>${t("src.syn", "synthetic population")}</span></p>` +
    (!sameList(r.submitted, r.truth)
      ? `<p class=note>${t("ap.lying.now", "You handed in <b>{sub}</b>. Your outcome is still scored against what you actually want, <b>{tru}</b>.", { sub: r.submitted.map(progLabel).join(" › "), tru: r.truth.map(progLabel).join(" › ") })}</p>` : "");
}

// ------------------------------------------------------------------------ what next
function noteHtml(msg) { $("#nextnote").innerHTML = `<p class=note>${msg}</p>`; }

// The truthful application at this seed and awareness, which every experiment is scored against. Each
// comparison holds the lottery numbers fixed, so the only difference is the thing being tried.
async function truthfulAt(seed, aware) {
  const r = state.truthful;
  if (r && r.seed === seed && r.aware === aware && sameList(r.truth, state.truth)) return r;
  const out = await runApply(state.truth, seed, aware);
  return { out, truth: state.truth.slice(), submitted: state.truth.slice(), seed, aware };
}
async function experiment(fn) {
  if (busy || !state.res || state.stale) return;
  busy++; syncButtons();
  try { await fn(); } finally { busy--; syncButtons(); }
}

function wireNext() {
  $("#again").addEventListener("click", () => experiment(async () => {
    state.seed = 11 + Math.floor(Math.random() * 9000);
    await submit(state.submitted);
    if (!state.stale) noteHtml(t("ap.n.again", "New lottery numbers, same list and the same market."));
  }));
  $("#swap").addEventListener("click", () => experiment(async () => {
    if (swapped()) {
      const before = state.res;
      await submit(state.truth);
      if (state.stale) return;
      return noteHtml(t("ap.n.truth", "Back to your real ranking, with the same lottery numbers: your first choice in {b}% of lotteries, against {a}% with the swapped list.",
        { a: nf(100 * firstShare(before, "da"), 0), b: nf(100 * firstShare(state.res, "da"), 0) }));
    }
    if (state.truth.length < 2) return noteHtml(t("ap.n.swap.need", "List at least two schools first."));
    const lie = state.truth.slice(); [lie[0], lie[1]] = [lie[1], lie[0]];
    const truthful = await truthfulAt(state.seed, state.aware);
    await submit(lie);
    if (state.stale) return;
    const a = firstShare(truthful, "da"), b = firstShare(state.res, "da");
    const la = listedShare(truthful, "da"), lb = listedShare(state.res, "da");
    noteHtml(t("ap.n.swap", "You got your real first choice in {b}% of lotteries, against {a}% when you told the truth. And hedging bought you nothing: you landed in some school you had listed {lb}% of the time, against {la}%. Under deferred acceptance a school you rank lower is still yours if you can get it, so in this configuration there is no reason to put a safe school first. The {toy} shows why in three families.",
      { a: nf(100 * a, 0), b: nf(100 * b, 0), la: nf(100 * la, 0), lb: nf(100 * lb, 0), toy: `<a href="../toy/">${t("ap.n.toy", "toy market")}</a>` }));
  }));
  // The awareness experiment changes what the other families know and nothing else: it always hands in
  // the real ranking, so a swap tried just before cannot pass for an effect of awareness.
  $("#awareness").addEventListener("click", () => experiment(async () => {
    const wasSwapped = !sameList(state.submitted, state.truth);
    const before = await truthfulAt(state.seed, state.aware);
    state.aware = state.aware === "all" ? "few" : "all";
    await submit(state.truth);
    setAwareLabel();
    if (state.stale) return;
    const a = firstShare(before, "da"), b = firstShare(state.res, "da");
    const tail = wasSwapped ? " " + t("ap.n.aware.truth", "Your list is back to your real ranking, so the change is awareness alone.") : "";
    noteHtml((state.aware === "few"
      ? t("ap.n.aware", "Every other family now knows only the few schools nearest its home, about two and a half, instead of every school of its grade, so applications crowd onto the schools near each family. Your chance of your first choice moved from {a}% to {b}%. How many schools families know is a different policy lever from acting on the preferences they already hold, and the {sim} lets you move it continuously.",
          { a: nf(100 * a, 0), b: nf(100 * b, 0), sim: `<a href="../simulator/">${t("ap.n.sim", "simulator")}</a>` })
      : t("ap.n.aware.off", "Back to the paper's convention: every family considers every school of its grade.")) + tail);
  }));
}

// --------------------------------------------------------------------------- URL state
function writeUrl() {
  const u = new URL(location.href);
  u.searchParams.set("lat", state.home.lat); u.searchParams.set("lon", state.home.lon);
  u.searchParams.set("grade", state.grade); u.searchParams.set("list", state.truth.join(","));
  u.searchParams.set("seed", state.seed);
  if (state.sib) u.searchParams.set("sib", state.sib); else u.searchParams.delete("sib");
  history.replaceState(null, "", u);
}
// A shared link is held to the same rules as a click: the home must be where applicant families live.
function readUrl() {
  const q = new URLSearchParams(location.search);
  const g = +q.get("grade"); if ([2, 3].includes(g)) state.grade = g;
  const lat = parseFloat(q.get("lat")), lon = parseFloat(q.get("lon"));
  const seed = parseInt(q.get("seed"), 10); if (Number.isFinite(seed)) state.seed = seed;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const { home, km } = snapHome({ lat, lon });
  state.home = home;
  const ok = new Set(avail().map(s => s.id));
  state.truth = [...new Set((q.get("list") ?? "").split(",").filter(x => ok.has(x)))];
  if (listedSchools().includes(q.get("sib"))) state.sib = q.get("sib");
  return { note: km > 0 ? () => snappedNote(km) : null };
}

// ------------------------------------------------------------------------------- wire
async function setGrade(g) {
  state.grade = g;
  [...$("#grades").children].forEach(b => { const on = +b.dataset.grade === g; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
  state.truth = state.truth.filter(id => byId(id).grades[String(g)]);
  if (state.sib && !listedSchools().includes(state.sib)) state.sib = null;
  changed();
  await loadGrade(g);
  drawSchools(); fillNear(); renderList(); renderGradeInfo();
}

function renderGradeInfo() {
  const a = appsJson[state.grade];
  if (!a) return;
  const seats = avail().reduce((s, x) => s + seatsOf(x), 0);
  $("#gradeinfo").textContent = t("ap.gradeinfo", "{n} families · {J} schools, {P} programmes · {seats} seats, {ratio} per family. The tighter the market, the more the rule matters.",
    { n: nf(a.applicants.length), J: bySchool().size, P: avail().length, seats: nf(seats), ratio: nf(seats / a.applicants.length, 2) });
}

async function main() {
  [schoolsJson, cells] = await Promise.all(["schools.json", "home_density_cells.json"].map(f => fetch(`../data/${f}`).then(r => r.json())));
  startWorker();
  const restored = readUrl();
  await loadGrade(state.grade);
  initMap();
  [...$("#grades").children].forEach(b => { const on = +b.dataset.grade === state.grade; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
  renderGradeInfo(); fillNear(); renderHomeControls();
  $("#grades").addEventListener("click", e => { const b = e.target.closest("button"); if (b) setGrade(+b.dataset.grade); });
  $("#pickrandom").addEventListener("click", () => { state.truth = []; state.sib = null; setHome(coarse(typicalHome())); });
  $("#movehome").addEventListener("click", () => setMoving(!state.moving));
  $("#neargo").addEventListener("click", () => { const s = byId($("#nearsel").value); if (s) homeNear(s); else $("#nearsel").focus(); });
  $("#nudge").addEventListener("click", e => { const b = e.target.closest("[data-dir]"); if (b) nudge(b.dataset.dir); });
  $("#nudge").addEventListener("keydown", e => {
    const d = { ArrowUp: "n", ArrowDown: "s", ArrowLeft: "w", ArrowRight: "e" }[e.key];
    if (d) { e.preventDefault(); nudge(d); }
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && state.moving) setMoving(false); });
  $("#clearhome").addEventListener("click", () => {
    state.home = null; state.homeNote = null; state.moving = false; state.truth = []; state.sib = null; version++; clearResult();
    $("#c_home").classList.remove("done"); $("#c_grade").classList.add("off"); $("#c_list").classList.add("off");
    drawCells(); drawHome(); drawSchools(); renderHomeControls(); renderList();
  });
  $("#showall").addEventListener("click", () => { state.showAll = !state.showAll; renderList(); });
  $("#nearby").addEventListener("click", e => { const b = e.target.closest("[data-add]"); if (b) addFromTable(b); });
  $("#sibwrap").addEventListener("change", e => { if (e.target.id === "sibsel") { state.sib = e.target.value || null; changed(); renderList(); } });
  $("#submit").addEventListener("click", () => { submit(null); showResult(); });
  wireNext();
  window.addEventListener("langchange", () => {
    homeHtml = ""; drawSchools(); fillNear(); renderHomeControls(); renderList(); renderGradeInfo(); renderLegend(); setAwareLabel(); setSwapLabel();
    if (state.res) renderResult();
  });
  if (restored) { setHome(state.home, { ...restored, instant: true }); if (state.truth.length) submit(null); } else { renderList(); }
  window.VOC.ready = true;
}

i18nInit(); mountToggle("#langtoggle");
renderLegend();
const TITLES = { en: "Apply to school in Manta — The Value of Choice", es: "Postula a una escuela en Manta — El valor de elegir" };
if (getLang() === "es") document.title = TITLES.es;
window.addEventListener("langchange", e => { document.title = TITLES[e.detail.lang] || TITLES.en; });
main().catch(err => { $("#homeinfo").textContent = t("load.fail", "Could not load data"); console.error(err); });
