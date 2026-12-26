// engine.js — the paper's matching mechanisms, in the browser.
//
// A faithful port of ecuador-cambio-algo/code/2_assignment/matching.py, operating on the
// synthetic Manta published in ../data/ (see the research repo's code/7_site/README.md).
//
//   deferredAcceptance(prefs, score, caps)      applicant-proposing DA; lower score = better
//   stableImprovementCycles(mu, prefs, prio)    Erdil–Ergin refinement over coarse priorities
//   distanceRule(market, lot)                   the status-quo rule: DA over distance order, one lottery per applicant
//   buildMarket(schools, applicants)            data → typed arrays (distances, lists, utilities, ε)
//   rescale(market, params)                     new σξ, σε, σw, λ → new utilities and re-formed lists
//   simulate(market, options)                   K lottery draws → the paper's headline metrics
//
// Units: utilities are in the paper's utility units (December 2026 model, Section 5.1): the median
// family's disutility of one unit of travel cost, log(1 + k·km), is 1.
// The market is one entry grade's PROGRAMMES: a school's morning programme and, where it runs one, its
// afternoon programme (an afternoon "twin" of a morning programme, or an afternoon-only school), each with
// its own seats. A sibling's priority, and the taste for a sibling's school, hold at every programme of
// that school.
// Deployed DA: the reported list, then every other programme appended in distance order (a school's
// programmes in data order, so morning before afternoon); priorities sibling 0 < reported 2 < appended 3;
// one lottery in [0, 0.5) per (applicant, programme).
// Distance rule: all programmes in distance order; sibling 0, else 2; one lottery per applicant.
// No dependencies. ES module. Validated by test_engine.mjs against Python-generated fixtures.

export const R_EARTH = 6371.0088;

export function haversineKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const p1 = lat1 * r, p2 = lat2 * r;
  const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(a));
}

// ------------------------------------------------------------------------------ market
// The model (paper, eq. 1), as make_synthetic_manta_v5.py draws it:
//   u_ij = ξ_j + pen_j + x_s'(Π z_i + b_i e1) − exp(g_i) c_ij + λ S_ij + θ_i a_j + ε_ij
//   g_i = ψ'z_i + σ_w w_i,  c_ij = log(1 + k d_ij),  pen_j = μ_twin·twin + μ_ao·afternoon-only (+ τ in Preschool 2),
//   a_j = 0 morning / 1 afternoon twin / κ afternoon-only,  z_i = the home cell's two standardized neighbourhood measures.
export function buildMarket(schoolsJson, appJson) {
  const grade = String(appJson.grade);
  const ids = appJson.schools;                  // programme ids in column order ("S12", "S12-PM")
  const J = ids.length;
  const byId = new Map(schoolsJson.schools.map(s => [s.id, s]));
  const idx = new Map(ids.map((id, j) => [id, j]));
  const E = ids.map(id => byId.get(id));
  const sLat = Float64Array.from(E, e => e.lat);
  const sLon = Float64Array.from(E, e => e.lon);
  const caps = Int32Array.from(E, e => e.grades[grade].seats);
  const xi = Float64Array.from(E, e => e.grades[grade].xi);
  const kind = Int8Array.from(E, e => e.grades[grade].kind);
  const schools = [];                          // anonymised school ids, first-seen order
  const schoolOf = Int32Array.from(E, e => { let s = schools.indexOf(e.school); if (s < 0) { s = schools.length; schools.push(e.school); } return s; });
  const P = appJson.params;
  const k = P.k;
  const pen = Float64Array.from(kind, q => (q === 1 ? P.mu_twin : q === 2 ? P.mu_ao : 0) + (grade === "3" ? P.tau : 0));
  const aload = Float64Array.from(kind, q => (q === 1 ? 1 : q === 2 ? P.kappa : 0));
  const apps = appJson.applicants;
  const n = apps.length;
  const aLat = Float64Array.from(apps, a => a.lat);
  const aLon = Float64Array.from(apps, a => a.lon);
  const z1 = Float64Array.from(apps, a => (a.ses == null ? 0 : (a.ses - P.z_mean[0]) / P.z_sd[0]));
  const z2 = Float64Array.from(apps, a => (a.nbi == null ? 0 : (a.nbi - P.z_mean[1]) / P.z_sd[1]));
  const w = Float64Array.from(apps, a => a.w);
  const th = Float64Array.from(apps, a => a.th);
  const psiz = Float64Array.from(z1, (v, i) => P.psi[0] * v + P.psi[1] * z2[i]);
  const K = Int32Array.from(apps, a => a.K);
  const sib = Int32Array.from(apps, a => (a.sib ? schools.indexOf(a.sib) : -1));
  const d = new Float64Array(n * J), c = new Float64Array(n * J), attr = new Float64Array(n * J);
  const u = new Float64Array(n * J), eps = new Float64Array(n * J);
  const distOrder = new Int32Array(n * J);
  const rol = new Array(n);
  const tmp = new Array(J);
  for (let i = 0; i < n; i++) {
    // taste for the school's traits: x_s'(Π z_i) + b_i x_s1
    const t0 = P.Pi[0][0] * z1[i] + P.Pi[0][1] * z2[i] + apps[i].b;
    const t1 = P.Pi[1][0] * z1[i] + P.Pi[1][1] * z2[i];
    const t2 = P.Pi[2][0] * z1[i] + P.Pi[2][1] * z2[i];
    const wc = Math.exp(psiz[i] + P.sgam * w[i]);
    for (let j = 0; j < J; j++) {
      const q = i * J + j, x = E[j].x;
      d[q] = haversineKm(aLat[i], aLon[i], sLat[j], sLon[j]);
      c[q] = Math.log1p(k * d[q]);
      attr[q] = x[0] * t0 + x[1] * t1 + x[2] * t2;
      u[q] = apps[i].u[j];
      eps[q] = u[q] - xi[j] - pen[j] - attr[q] + wc * c[q] - (sib[i] === schoolOf[j] ? P.lam : 0) - th[i] * aload[j];
      tmp[j] = j;
    }
    tmp.sort((x, y) => d[i * J + x] - d[i * J + y]);     // stable: a school's programmes in column order
    for (let j = 0; j < J; j++) distOrder[i * J + j] = tmp[j];
    rol[i] = Int32Array.from(apps[i].rol, id => idx.get(id));
  }
  // rank of each programme in the PUBLISHED list (J = unlisted): the tie-breaker when re-forming lists,
  // because utilities ship at 4 decimals and the generator ordered them at full precision.
  const rank0 = new Int32Array(n * J).fill(J);
  for (let i = 0; i < n; i++) rol[i].forEach((j, q) => { rank0[i * J + j] = q; });
  const nS = schools.length;
  const aware = appJson.aware ?? null;
  return { grade: appJson.grade, name: appJson.name, n, J, nS, ids, schools, schoolOf, kind, sLat, sLon, caps, xi, pen, aload,
           aLat, aLon, z1, z2, w, th, psiz, K, M: Int32Array.from(apps, a => a.M), know: new Int32Array(n).fill(nS), sib,
           d, c, attr, u, eps, distOrder, rol, rank0, params: { ...P }, base: { ...P }, aware, baseAware: aware };
}

// Poisson CDF table F[p] = P(X <= p), p = 0..maxP
function poissonCdf(lambda, maxP) {
  const F = new Float64Array(maxP + 1);
  let term = Math.exp(-lambda), acc = term;
  F[0] = acc;
  for (let p = 1; p <= maxP; p++) { term *= lambda / p; acc += term; F[p] = Math.min(1, acc); }
  return F;
}

// The school each family's p-th nearest programme belongs to, in order, without repeats.
function schoolOrder(market, i) {
  const { J, nS, distOrder, schoolOf } = market;
  const seen = new Uint8Array(nS), out = [];
  for (let q = 0; q < J && out.length < nS; q++) { const s = schoolOf[distOrder[i * J + q]]; if (!seen[s]) { seen[s] = 1; out.push(s); } }
  return out;
}

// Awareness: how many schools a family knows. The paper's model, and the published market, give every
// family every programme of its grade (aware = null). For the "what if families knew fewer schools"
// experiment, family i knows its 1 + F_aware^{-1}(u_i) nearest schools (plus a sibling's), with u_i a
// fixed uniform per family, so the known set grows monotonically with `aware`; a family always knows
// enough programmes to fill its list. Call rescale() afterwards to re-form the lists.
export function withAwareness(market, aware, seed = 11) {
  const { n, nS } = market;
  const know = new Int32Array(n);
  if (aware === null) { know.fill(nS); return { ...market, know, aware }; }
  const rng = mulberry32(seed);
  const F = poissonCdf(aware, nS + 1);
  for (let i = 0; i < n; i++) {
    const v = rng();
    let p = 0;
    while (p < F.length - 1 && F[p] < v) p++;
    know[i] = Math.min(nS, 1 + p);
  }
  return { ...market, know, aware };
}

// New parameters → new utilities, and lists re-formed within each family's consideration set, exactly
// as the generator formed them: the top K_i programmes by utility. Slider keys: sxi (σ_ξ: scales the
// school effects), seps (σ_ε), sgam (σ_w: the spread of distaste for travel across families), lam (λ).
// { reform: true } re-forms the lists even at the estimates (a check that ε was recovered exactly).
export function rescale(market, p, { reform = false } = {}) {
  const { n, J, nS, c, eps, xi, pen, attr, aload, psiz, w, th, sib, schoolOf, base, K, know, rank0, d, rol: rol0 } = market;
  const sxi = p.sxi ?? base.sxi, seps = p.seps ?? base.seps, sgam = p.sgam ?? base.sgam, lam = p.lam ?? base.lam;
  const fx = sxi / base.sxi, fe = seps / base.seps;
  const atBase = fx === 1 && fe === 1 && sgam === base.sgam && lam === base.lam;
  const u = new Float64Array(n * J);
  const rol = new Array(n);
  const M = new Int32Array(n);
  const cons = [];
  const inSet = new Uint8Array(nS);
  for (let i = 0; i < n; i++) {
    const wc = Math.exp(psiz[i] + sgam * w[i]);
    for (let j = 0; j < J; j++) {
      const q = i * J + j;
      u[q] = xi[j] * fx + pen[j] + attr[q] - wc * c[q] + (sib[i] === schoolOf[j] ? lam : 0) + th[i] * aload[j] + eps[q] * fe;
    }
    cons.length = 0;
    if (know[i] >= nS) { for (let j = 0; j < J; j++) cons.push(j); }
    else {
      inSet.fill(0);
      const so = schoolOrder(market, i);
      let m = know[i];
      for (let q = 0; q < m; q++) inSet[so[q]] = 1;
      if (sib[i] >= 0) inSet[sib[i]] = 1;
      for (;;) {
        cons.length = 0;
        for (let j = 0; j < J; j++) if (inSet[schoolOf[j]]) cons.push(j);
        if (cons.length >= K[i] || m >= nS) break;
        inSet[so[m++]] = 1;                        // floor: enough programmes for the list
      }
    }
    M[i] = cons.length;
    if (atBase && !reform && know[i] >= nS) { rol[i] = rol0[i]; continue; }
    // utility descending; exact ties (4-decimal publication) resolved by the published list, then distance
    cons.sort((x, y) => (u[i * J + y] - u[i * J + x]) || (rank0[i * J + x] - rank0[i * J + y]) || (d[i * J + x] - d[i * J + y]));
    rol[i] = Int32Array.from(cons.slice(0, Math.min(K[i], cons.length)));
  }
  return { ...market, u, rol, M, params: { ...market.params, sxi, seps, sgam, lam } };
}

// One extra applicant appended to a market: a visitor who states a ranking of their own. They compete
// for the same seats as everyone else, so their outcome is a real outcome of this market.
//   list  programme ids (or column indices) best first; sib  the school a sibling attends ("S12"), or null.
// A visitor states an ORDER, not a scale, so their utility vector is a placeholder consistent with that
// order (descending over the list, below every listed programme elsewhere). It is enough for the
// mechanisms and for "which of my choices did I get", and never a welfare number: do not read
// metricsOf().utility off a market that contains a visitor. Add the visitor LAST — rescale() and
// withAwareness() would recompute their utilities from the model and discard the stated order.
export function withApplicant(market, { lat, lon, list, sib: sibId = null }) {
  const { n, J, ids, sLat, sLon, schools } = market;
  const i = n;
  const growJ = (A, C) => { const B = new C((n + 1) * J); B.set(A); return B; };
  const grow1 = (A, C) => { const B = new C(n + 1); B.set(A); return B; };
  const d = growJ(market.d, Float64Array), u = growJ(market.u, Float64Array), eps = growJ(market.eps, Float64Array);
  const c = growJ(market.c, Float64Array), attr = growJ(market.attr, Float64Array);
  const distOrder = growJ(market.distOrder, Int32Array), rank0 = growJ(market.rank0, Int32Array);
  const aLat = grow1(market.aLat, Float64Array), aLon = grow1(market.aLon, Float64Array);
  const z1 = grow1(market.z1, Float64Array), z2 = grow1(market.z2, Float64Array), w = grow1(market.w, Float64Array);
  const th = grow1(market.th, Float64Array), psiz = grow1(market.psiz, Float64Array);
  const K = grow1(market.K, Int32Array), M = grow1(market.M, Int32Array), know = grow1(market.know, Int32Array), sib = grow1(market.sib, Int32Array);
  const idx = new Map(ids.map((id, j) => [id, j]));
  const col = x => (typeof x === "number" ? x : (idx.has(x) ? idx.get(x) : -1));
  const listed = [];
  for (const x of list) { const j = col(x); if (j >= 0 && j < J && !listed.includes(j)) listed.push(j); }

  aLat[i] = lat; aLon[i] = lon;
  const order = [];
  for (let j = 0; j < J; j++) { d[i * J + j] = haversineKm(lat, lon, sLat[j], sLon[j]); order.push(j); }
  order.sort((a, b) => d[i * J + a] - d[i * J + b]);
  for (let j = 0; j < J; j++) distOrder[i * J + j] = order[j];
  rank0.fill(J, i * J, (i + 1) * J);
  const floor = -0.5 * listed.length;
  for (let j = 0; j < J; j++) u[i * J + j] = floor - d[i * J + j];
  listed.forEach((j, q) => { rank0[i * J + j] = q; u[i * J + j] = -0.5 * q; });
  sib[i] = sibId == null ? -1 : (typeof sibId === "number" ? sibId : schools.indexOf(sibId));
  K[i] = listed.length; M[i] = J; know[i] = market.nS;
  const rol = market.rol.slice();
  rol.push(Int32Array.from(listed));
  return { ...market, n: n + 1, aLat, aLon, z1, z2, w, th, psiz, K, M, know, sib, d, c, attr, u, eps, distOrder, rank0, rol, visitor: i };
}

// Everything the "walk a mile" panel needs about one family, given the last draw's assignments.
// `loss`: how far the placement falls short of the family's first choice, in utility units.
export function familyCard(market, i, last) {
  const { J, d, u, rol, sib, K, M, distOrder, ids, schools, kind } = market;
  const jn = distOrder[i * J];
  const first = rol[i][0];
  const out = {
    id: i, nearest: { school: ids[jn], km: d[i * J + jn] }, K: K[i], M: M[i], sib: sib[i] >= 0 ? schools[sib[i]] : null,
    list: Array.from(rol[i], j => ({ school: ids[j], km: d[i * J + j], u: u[i * J + j], pm: kind[j] !== 0 })),
    outcomes: {},
  };
  for (const r of Object.keys(last)) {
    const p = last[r][i];
    if (p < 0) { out.outcomes[r] = { school: null }; continue; }
    const rank = rol[i].indexOf(p);
    out.outcomes[r] = { school: ids[p], km: d[i * J + p], rank: rank < 0 ? null : rank + 1, pm: kind[p] !== 0,
                        loss: u[i * J + first] - u[i * J + p] };
  }
  return out;
}

// DA structure: prefs[i] = reported list then the rest in distance order; coarse priority per pair.
export function daStructure(market) {
  const { n, J, rol, distOrder, sib, schoolOf } = market;
  const prefs = new Array(n);
  const prio = new Float64Array(n * J);
  const listed = new Uint8Array(J);
  for (let i = 0; i < n; i++) {
    listed.fill(0);
    const p = new Int32Array(J);
    let k = 0;
    for (const j of rol[i]) { p[k++] = j; listed[j] = 1; prio[i * J + j] = 2; }
    for (let q = 0; q < J; q++) { const j = distOrder[i * J + q]; if (!listed[j]) { p[k++] = j; prio[i * J + j] = 3; } }
    if (sib[i] >= 0) for (let j = 0; j < J; j++) if (schoolOf[j] === sib[i]) prio[i * J + j] = 0;
    prefs[i] = p;
  }
  return { prefs, prio };
}

// ---------------------------------------------------------------------------- DA
// Applicant-proposing deferred acceptance. `score` is Float64Array(n*J), lower = better; a
// program holds the lowest-score applicants up to capacity, evicting the highest score
// (ties → the smaller applicant id, as in the Python heap). Returns a Map applicant → program
// in the same insertion order the Python dict would have.
export function deferredAcceptance(prefs, score, caps, J) {
  const n = prefs.length;
  const held = Array.from({ length: J }, () => []);
  const assigned = new Map();
  const ptr = new Int32Array(n);
  const queue = new Int32Array(n * (J + 1));   // every applicant proposes at most J times
  let qh = 0, qt = 0;
  for (let i = 0; i < n; i++) queue[qt++] = i;
  while (qh < qt) {
    const a = queue[qh++];
    const pa = prefs[a];
    while (ptr[a] < pa.length) {
      const p = pa[ptr[a]++];
      const c = caps[p];
      if (c <= 0) continue;
      const h = held[p];
      h.push(a);
      assigned.set(a, p);
      if (h.length > c) {
        let w = 0;
        for (let k = 1; k < h.length; k++) {
          const sk = score[h[k] * J + p], sw = score[h[w] * J + p];
          if (sk > sw || (sk === sw && h[k] < h[w])) w = k;
        }
        const worst = h[w];
        h.splice(w, 1);
        if (worst === a) { assigned.delete(a); continue; }
        assigned.delete(worst);
        queue[qt++] = worst;
      }
      break;
    }
  }
  return assigned;
}

// ------------------------------------------------------------------------ Boston
// Immediate acceptance ("Boston" mechanism), for the strategy-proofness toy — NOT part of the
// pipeline. Round k: every unassigned applicant applies to the k-th school on her list; each school
// permanently admits applicants in score order up to its remaining seats; the rest go to round k+1.
// Same `score`/`caps` conventions as deferredAcceptance. Returns Map applicant → program, plus a
// round-by-round log when `log` is given.
export function bostonMechanism(prefs, score, caps, J, log) {
  const n = prefs.length;
  const left = Int32Array.from(caps);
  const assigned = new Map();
  let maxLen = 0; for (const p of prefs) maxLen = Math.max(maxLen, p.length);
  for (let k = 0; k < maxLen; k++) {
    const applicants = new Map();   // school -> applicants applying this round
    for (let a = 0; a < n; a++) {
      if (assigned.has(a) || k >= prefs[a].length) continue;
      const p = prefs[a][k];
      let arr = applicants.get(p); if (!arr) { arr = []; applicants.set(p, arr); }
      arr.push(a);
    }
    if (!applicants.size) break;
    for (const [p, arr] of applicants) {
      arr.sort((x, y) => (score[x * J + p] - score[y * J + p]) || (x - y));
      const take = arr.slice(0, Math.max(0, left[p]));
      for (const a of take) assigned.set(a, p);
      left[p] -= take.length;
      if (log) log.push({ round: k + 1, school: p, applied: arr.slice(), accepted: take, rejected: arr.slice(take.length) });
    }
  }
  return assigned;
}

// --------------------------------------------------------------------------- SIC
function findCycle(adj) {
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map(), parent = new Map();
  for (const start of adj.keys()) {
    if ((color.get(start) ?? WHITE) !== WHITE) continue;
    color.set(start, GRAY);
    const stack = [[start, adj.get(start) ?? [], 0]];
    while (stack.length) {
      const top = stack[stack.length - 1];
      const node = top[0], nbs = top[1];
      let advanced = false;
      while (top[2] < nbs.length) {
        const nb = nbs[top[2]++];
        const c = color.get(nb) ?? WHITE;
        if (c === WHITE) {
          color.set(nb, GRAY); parent.set(nb, node);
          stack.push([nb, adj.get(nb) ?? [], 0]);
          advanced = true;
          break;
        }
        if (c === GRAY) {                       // back edge node → nb: a cycle
          const cyc = [node];
          let x = node;
          while (x !== nb) { x = parent.get(x); cyc.push(x); }
          cyc.reverse();
          return cyc;
        }
      }
      if (!advanced) { color.set(node, BLACK); stack.pop(); }
    }
  }
  return null;
}

// Erdil–Ergin (2008): move students along cycles in which each can take the next one's seat
// while being in the top COARSE priority class among that seat's desirers. `prio` must be the
// coarse priority (ties allowed), not the lottery-broken score. Outcomes are not unique when
// several cycles exist; the Python reference and this port may pick different (equally valid)
// ones, which test_engine.mjs checks with Python.
export function stableImprovementCycles(mu0, prefs, prio, J) {
  const mu = new Map(mu0);
  const n = prefs.length;
  const rank = new Int32Array(n * J);
  for (let a = 0; a < n; a++) for (let k = 0; k < prefs[a].length; k++) rank[a * J + prefs[a][k]] = k;
  for (;;) {
    const desirers = new Map();
    for (const [a, p] of mu) {
      const cur = rank[a * J + p];
      const pa = prefs[a];
      for (let k = 0; k < cur; k++) {
        const s = pa[k];
        let arr = desirers.get(s);
        if (!arr) { arr = []; desirers.set(s, arr); }
        arr.push(a);
      }
    }
    const top = new Map();
    for (const [s, ds] of desirers) {
      let best = Infinity;
      for (const a of ds) best = Math.min(best, prio[a * J + s]);
      top.set(s, ds.filter(a => prio[a * J + s] === best));
    }
    const adj = new Map();
    for (const [y, sy] of mu) {
      const t = top.get(sy);
      if (!t) continue;
      for (const i of t) {
        if (i === y) continue;
        let arr = adj.get(i);
        if (!arr) { arr = []; adj.set(i, arr); }
        arr.push(y);
      }
    }
    const cycle = findCycle(adj);
    if (!cycle) return mu;
    const old = cycle.map(x => mu.get(x));
    for (let k = 0; k < cycle.length; k++) mu.set(cycle[k], old[(k + 1) % cycle.length]);
  }
}

// ------------------------------------------------------------------- distance rule
export function distanceRule(market, lot) {
  const { n, J, distOrder, sib, caps, schoolOf } = market;
  const prefs = new Array(n);
  const score = new Float64Array(n * J);
  for (let i = 0; i < n; i++) {
    prefs[i] = distOrder.subarray(i * J, (i + 1) * J);
    for (let j = 0; j < J; j++) score[i * J + j] = (schoolOf[j] === sib[i] ? 0 : 2) + lot[i];
  }
  return deferredAcceptance(prefs, score, caps, J);
}

// -------------------------------------------------------------------------- metrics
export function metricsOf(market, mu) {
  const { n, J, d, u, rol } = market;
  let listed = 0, first = 0, km = 0, util = 0, assigned = 0;
  for (let i = 0; i < n; i++) {
    const p = mu.get(i);
    if (p === undefined) continue;
    assigned++;
    km += d[i * J + p]; util += u[i * J + p];
    if (rol[i].includes(p)) listed++;
    if (rol[i][0] === p) first++;
  }
  return { listed: 100 * listed / n, first: 100 * first / n, km: km / assigned, utility: util / assigned, assigned: 100 * assigned / n };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// K lottery draws of the three mechanisms; means over draws, plus the last draw's assignments.
// With perFamily, also returns res.perFamily[rule] = each family's MEAN utility over the draws in
// which it was seated (NaN if never seated). da minus dc is the family's gain from acting on
// preferences, in utility units — the "who gains" object.
export function simulate(market, { draws = 10, seed = 7, rules = ["dc", "da", "sic"], perFamily = false } = {}) {
  const { n, J, caps, d, rol, u, distOrder, schoolOf, kind } = market;
  const rng = mulberry32(seed);
  const { prefs, prio } = daStructure(market);
  const score = new Float64Array(n * J);
  const lotDc = new Float64Array(n);
  const acc = {}; const last = {};
  const sumU = perFamily ? {} : null, cntU = perFamily ? {} : null;
  for (const r of rules) {
    acc[r] = { listed: 0, first: 0, km: 0, utility: 0, assigned: 0 };
    if (perFamily) { sumU[r] = new Float64Array(n); cntU[r] = new Int32Array(n); }
  }
  for (let s = 0; s < draws; s++) {
    for (let k = 0; k < n * J; k++) score[k] = prio[k] + rng() * 0.5;
    const out = {};
    if (rules.includes("da") || rules.includes("sic")) out.da = deferredAcceptance(prefs, score, caps, J);
    if (rules.includes("sic")) out.sic = stableImprovementCycles(out.da, prefs, prio, J);
    if (rules.includes("dc")) { for (let i = 0; i < n; i++) lotDc[i] = rng() * 0.5; out.dc = distanceRule(market, lotDc); }
    for (const r of rules) {
      const m = metricsOf(market, out[r]);
      for (const k in m) acc[r][k] += m[k] / draws;
      last[r] = Int32Array.from({ length: n }, (_, i) => out[r].get(i) ?? -1);
      if (perFamily) for (const [i, p] of out[r]) { sumU[r][i] += u[i * J + p]; cntU[r][i]++; }
    }
  }
  const res = { draws, seed, rules: acc, last };
  if (perFamily) {
    res.perFamily = {};
    for (const r of rules) res.perFamily[r] = Float64Array.from(sumU[r], (s, i) => (cntU[r][i] ? s / cntU[r][i] : NaN));
  }
  if (acc.dc && acc.da && acc.sic) {
    res.recoveredShare = 100 * (acc.da.utility - acc.dc.utility) / (acc.sic.utility - acc.dc.utility);
    res.gainDaOverDc = acc.da.utility - acc.dc.utility;
  }
  // descriptive: who ranks the nearest SCHOOL first (either of its programmes), how much farther the
  // others' first choices are, and who ranks an afternoon programme first
  let nearFirst = 0, pmFirst = 0; const extra = [];
  for (let i = 0; i < n; i++) {
    const jn = distOrder[i * J], f = rol[i][0];
    if (kind[f] !== 0) pmFirst++;
    if (schoolOf[f] === schoolOf[jn]) nearFirst++; else extra.push(d[i * J + f] - d[i * J + jn]);
  }
  res.nearestFirst = nearFirst / n;
  res.afternoonFirst = pmFirst / n;
  extra.sort((a, b) => a - b);
  res.medianExtraKm = extra.length ? extra[Math.floor(extra.length / 2)] : 0;
  return res;
}
