// check_i18n.mjs — the Spanish must translate the English that is on the page now.
//
//   node tools/check_i18n.mjs            check (CI runs this)
//   node tools/check_i18n.mjs --update   after redoing a landing translation: store its new fingerprint
//
// 1. Fingerprints. index.html is written by make_landing.py in ecuador-cambio-algo, so its English can
//    change under a translation without anyone opening shared/i18n.js; that is how the Spanish abstract
//    fell a whole rewrite behind. ES_FROM in shared/i18n.js keeps a fingerprint of the English each
//    landing translation was made from, and this fails as soon as the English no longer matches it.
// 2. Numbers. For every key with an English source (data-i18n markup on any page, or a t("key", "...")
//    call in a script) and a Spanish string, the two must contain the same numbers, grade names aside,
//    so no translation can keep a figure the English has dropped.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const I18N = path.join(root, "shared", "i18n.js");
const src = fs.readFileSync(I18N, "utf8");

// The ES table is a plain object literal: evaluate just that block.
const esStart = src.indexOf("const ES = {");
const esEnd = src.indexOf("\n};", esStart) + 3;
const ES = Function(src.slice(esStart, esEnd).replace("const ES =", "return"))();

const fromBlock = /const ES_FROM = \{([\s\S]*?)\n\};/.exec(src);
const ES_FROM = {};
if (fromBlock) for (const m of fromBlock[1].matchAll(/"([^"]+)":\s*"([0-9a-f]+)"/g)) ES_FROM[m[1]] = m[2];

const decode = s => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const norm = s => decode(s).replace(/\s+/g, " ").trim();
const fingerprint = s => crypto.createHash("sha256").update(norm(s)).digest("hex").slice(0, 16);

// Every data-i18n element with its English markup, page by page.
function pages(dir, out = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.name.startsWith(".") || f.name === "node_modules") continue;
    const p = path.join(dir, f.name);
    if (f.isDirectory()) pages(p, out); else if (f.name.endsWith(".html")) out.push(p);
  }
  return out;
}
const sources = [];                                  // [file, key, english]
for (const p of pages(root)) {
  const html = fs.readFileSync(p, "utf8");
  for (const m of html.matchAll(/<(\w+)\b[^>]*?\bdata-i18n="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) sources.push([p, m[2], m[3]]);
}
function scripts(dir, out = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.name.startsWith(".") || f.name === "node_modules" || f.name === "tools") continue;
    const p = path.join(dir, f.name);
    if (f.isDirectory()) scripts(p, out); else if (f.name.endsWith(".js") && p !== I18N) out.push(p);
  }
  return out;
}
for (const p of scripts(root)) {
  const js = fs.readFileSync(p, "utf8");
  for (const m of js.matchAll(/\bt\(\s*"([^"]+)"\s*,\s*"((?:[^"\\]|\\.)*)"/g)) sources.push([p, m[1], JSON.parse(`"${m[2]}"`)]);
}

const rel = p => path.relative(root, p).split(path.sep).join("/");
const fails = [];

// 1. fingerprints of the generated landing page
const landing = sources.filter(([p, k]) => rel(p) === "index.html" && k in ES);
if (process.argv.includes("--update")) {
  const fp = Object.fromEntries(landing.map(([, k, en]) => [k, fingerprint(en)]).sort((a, b) => a[0].localeCompare(b[0])));
  const block = "const ES_FROM = {\n" + Object.entries(fp).map(([k, v]) => `  "${k}": "${v}",`).join("\n") + "\n};";
  if (!fromBlock) { console.error("no ES_FROM block in shared/i18n.js"); process.exit(1); }
  fs.writeFileSync(I18N, src.replace(fromBlock[0], block));
  console.log(`stored fingerprints for ${landing.length} landing translations`);
  process.exit(0);
}
for (const [, k, en] of landing) {
  const now = fingerprint(en);
  if (!ES_FROM[k]) fails.push(`index.html ${k}: no fingerprint in ES_FROM for this translation (run --update once it is checked)`);
  else if (ES_FROM[k] !== now)
    fails.push(`index.html ${k}: the English changed after the Spanish was written (now ${now}, translated from ${ES_FROM[k]}). ` +
               `Redo the Spanish in shared/i18n.js, then run node tools/check_i18n.mjs --update.`);
}
for (const k of Object.keys(ES_FROM)) if (!landing.some(([, key]) => key === k)) fails.push(`ES_FROM lists ${k}, which index.html no longer has`);

// 2. the same numbers on both sides, grade names aside
const GRADES_EN = /\b(Preschool|Primary) [12]\b/g;
const GRADES_ES = /Inicial [12]( \(\d años\))?|Primero de básica/g;
function numbers(s, es) {
  let x = decode(s.replace(/<[^>]+>/g, " ")).replace(es ? GRADES_ES : GRADES_EN, " ");
  x = es ? x.replace(/(\d)\.(\d{3})(?!\d)/g, "$1$2").replace(/(\d),(\d)/g, "$1.$2")
         : x.replace(/(\d),(\d{3})(?!\d)/g, "$1$2");
  return (x.match(/\d+(?:\.\d+)?/g) || []).sort().join(" ");
}
const seen = new Set();
for (const [p, k, en] of sources) {
  if (!(k in ES) || seen.has(k + "\u0000" + en)) continue;
  seen.add(k + "\u0000" + en);
  const a = numbers(en, false), b = numbers(ES[k], true);
  if (a !== b) fails.push(`${rel(p)} ${k}: the numbers differ\n    en: ${a || "(none)"}\n    es: ${b || "(none)"}`);
}

console.log(`${landing.length} landing translations fingerprinted, ${seen.size} English/Spanish pairs compared`);
if (fails.length) { console.log(fails.map(f => "  FAIL " + f).join("\n")); process.exit(1); }
console.log("Spanish matches the English it translates");
