"""verify_site.py — drive every page in a real browser and check what must be true.

    python -m http.server 8012 --directory .      (or the `website` launch config)
    python tools/verify_site.py [--base URL] [--only apply,gains]

This lives in the repo on purpose. The per-page checks used to be a pile of scripts in a temp
directory; the directory was cleaned and a week of regression cover went with it. Everything here
is cheap to run and each assertion states a fact about the site that a reader could check.

Needs `pip install playwright` and `playwright install msedge` once. The static checks that run in
CI (node tools/check_syntax.mjs, node tools/check_links.mjs, node tools/check_i18n.mjs,
node engine/test_engine.mjs) do not need a browser and are not repeated here.
"""
import argparse, math, re, sys
from urllib.parse import urljoin, urlparse, parse_qs
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")

fails, checked = 0, 0


def check(ok, msg):
    global fails, checked
    checked += 1
    print(("  [ok ] " if ok else "  [XX ] ") + msg)
    fails += (not ok)


def page_checks(pg, base, path, ready, en, es, extra=None):
    """Load one page in English, assert `en` phrases, then in Spanish, assert `es` and no English leak."""
    errs = []
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(f"{base}{path}?lang=en", wait_until="load")
    if ready:
        pg.wait_for_function(ready, timeout=120000)
    pg.wait_for_timeout(250)
    body = pg.inner_text("body")
    for phrase in en:
        check(phrase in body, f"{path or '/':26s} en: {phrase[:58]}")
    if extra:
        extra(pg)
    pg.goto(f"{base}{path}?lang=es", wait_until="load")
    if ready:
        pg.wait_for_function(ready, timeout=120000)
    pg.wait_for_timeout(250)
    low = pg.inner_text("body").lower()
    for phrase in es:
        check(phrase.lower() in low, f"{path or '/':26s} es: {phrase[:58]}")
    check(not errs, f"{path or '/':26s} no console errors" + (f" ({errs[:2]})" if errs else ""))


# ready-predicate, English phrases that must appear, Spanish phrases that must appear
PAGES = {
    "": ("() => window.VOC && window.VOC.hero",
         ["are placed in a school the family asked for", "50% to 78%", "Apply yourself", "between 88.1% and 99.7%", "two preschool entry grades"],
         ["queda en una escuela que la familia pidió", "Postula tú mismo", "POSTULA",
          "entre el 88,1% y el 99,7%", "24 puntos porcentuales", "dos grados de ingreso de inicial", "Traducción no oficial"]),
    "apply/": ("() => window.VOC && window.VOC.ready",
               ["No home yet", "Your application never leaves the browser", "remember your choice of language"],
               ["Todavía no hay casa", "nunca sale del navegador", "recuerda tu elección de idioma"]),
    "gains/": ("() => window.VOC && window.VOC.gains",
               # defaults to the entry grade; the paper reads the direction of the quartile contrast in both grades
               ["the paper reads the direction of that contrast", "0.195", "flatter than the paper's", "53.2"],
               ["lee la dirección de ese contraste", "más plana que la del artículo", "53,2"]),
    "story/": ("() => window.VOC && window.VOC.story === true",
               ["3.3% of the welfare range", "less than half a percent in Manta", "On this map,"],
               ["3,3%", "En este mapa,"]),
    "simulator/": ("() => /\\d+%/.test(document.querySelector('#headline').textContent)",
                   ["Paper, real data", "96.31", "93.31", "Authors' calculation from the application data", "but ranks"],
                   ["Artículo, datos reales", "Cálculo de los autores", "pone primero a"]),
    "toy/": (None,
             ["in the configuration the paper analyses no list does better than the truth",
              "static sibling priority, one quota per school", "dynamic sibling priority and family linking"],
             ["en la configuración que analiza el artículo", "prioridad de hermano dinámica"]),
    "planner/": (r"() => /S\d\d/.test(document.querySelector('#school').textContent)",
                 ["Could a planner have guessed", "building footprint"],
                 ["¿Podría haberlo adivinado", "Superficie construida"]),
    "survey/": (r"() => /\d/.test(document.querySelector('#nline').textContent)",
                ["no published count between one and four families", "55.0%", "70.6%", "1,873 respondents"],
                ["ningún conteo publicado está entre una y cuatro", "55,0%"]),
    "ladder/": (None, ["3.3% of the range"], ["3,3% del rango"]),
    "calibration/": ("() => document.querySelectorAll('#bygrade tr').length > 10",
                     ["Most gaps share one source", "58% against 64%", "neighbourhood gradient in Preschool 2",
                      "48.5 → 80.4", "54.0 → 83.5"],
                     ["La mayoría de las brechas", "58% frente a 64%", "48,5 → 80,4", "54,0 → 83,5", "diferencia", "brecha"]),
    "downloads/": (None, ["Open in Google Colab", "Download the notebook"],
                   ["Abrir en Google Colab", "Descargar el cuaderno"]),
    "appendix/school-imagery/": (None, ["School imagery"], []),
}


# A home in a central cell of the published density grid; S48 is its nearest school, S45 the next.
APPLY_HOME = "lat=-0.97536&lon=-80.70144&grade=2"
ORD = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"]


def num(s):
    """The first signed number in a string, reading the typographic minus."""
    m = re.search(r"[-+]?\d+(?:\.\d+)?", s.replace("\u2212", "-"))
    return float(m.group(0)) if m else None


def dist_text(km):
    return f"{round(km * 100) * 10} m" if km < 1 else f"{km:.1f} km"


# WCAG contrast of each matched, rendered element's text colour (or SVG fill) against the first opaque
# background behind it; white when there is none.
CONTRAST_JS = r"""([sel, prop]) => {
  const parse = c => { const m = /rgba?\(([^)]+)\)/.exec(c || ""); if (!m) return null;
    const p = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  return [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length).map(el => {
    const fg = parse(getComputedStyle(el)[prop]);
    let bg = null;
    for (let n = el; n && !bg; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0.5) bg = c; }
    bg = bg || { r: 255, g: 255, b: 255 };
    const a = lum(fg), b = lum(bg);
    return Math.round(100 * (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) / 100;
  });
}"""


def check_contrast(pg, where, sel, what, prop="color", floor=4.5):
    r = pg.evaluate(CONTRAST_JS, [sel, prop])
    check(bool(r) and min(r) >= floor, f"{where:26s} contrast {floor}:1 or better: {what} ({r})")


RGB = {"dc": "rgb(123, 50, 148)", "da": "rgb(33, 145, 140)", "sic": "rgb(94, 201, 98)"}
RED, BAD, RGB_GOOD = "rgb(228, 26, 28)", "rgb(180, 35, 24)", "rgb(26, 127, 55)"
SLATE_RGB = ["rgb(47, 62, 76)", "rgb(107, 120, 133)", "rgb(213, 219, 225)"]
NAV_ORDER = ["story/", "apply/", "gains/", "simulator/", "toy/", "planner/", "survey/", "ladder/", "calibration/", "downloads/"]
HAND_PAGES = ["story/", "apply/", "simulator/", "gains/", "ladder/", "planner/", "toy/", "survey/", "calibration/", "downloads/"]


def logic_checks(pg, base, want):
    """Wherever a sentence describes a number the engine computes beside it, the two must agree."""
    run = lambda page: not want or page in want

    if run("simulator"):
        # the "follow one family" card is written from family 16's card; both must name the same facts
        pg.goto(f"{base}simulator/?grade=2&rule=dc&family=16&lang=en", wait_until="load")
        pg.wait_for_function("() => /Family 16/.test(document.querySelector('#family').textContent)"
                             " && /which lives/.test(document.querySelector('#tryfam').textContent)", timeout=120000)
        card, tryp = pg.inner_text("#family"), pg.inner_text("#tryfam")
        near = re.search(r"nearest school (S\d+) at ([\d.]+) km", card)
        first = re.search(r"\n1\. (S\d+)\s+([\d.]+) km", card)
        rank = lambda txt: 1 if txt.strip() == "first choice" else (int(txt.split("#")[1]) if "#" in txt else None)
        outs = {r: re.search(rf"{lab}\t(S\d+)\t([^\t]+)\t", card) for r, lab in [("dc", "Distance rule"), ("da", "Deferred acceptance")]}
        ok = near and first and all(outs.values())
        check(bool(ok), f"{'simulator/':26s} family 16's card parses (nearest, first choice, both rules)")
        if ok:
            rk = {r: rank(m.group(2)) for r, m in outs.items()}
            worse = lambda x: 99 if x is None else x
            check(first.group(1) != near.group(1) and worse(rk["da"]) < worse(rk["dc"]),
                  f"{'simulator/':26s} family 16 still illustrates the point (first choice not nearest; DA ranks it higher)")
            want_bits = [f"from {near.group(1)}", f"ranks {first.group(1)}", dist_text(float(near.group(2))), dist_text(float(first.group(2)))]
            for r, m in outs.items():
                if rk[r]:
                    want_bits.append(f"{m.group(1)}, its {ORD[rk[r] - 1]} choice")
            miss = [b for b in want_bits if b not in tryp]
            check(not miss, f"{'simulator/':26s} try card says what family 16's card shows" + (f" (missing: {miss})" if miss else ""))

        # the key under the map is written from what the map draws: it names the rule on screen and lists
        # only the kinds of family drawn (no "not placed" while every family has a seat)
        leg = lambda: pg.inner_text("#legend")
        check(leg().startswith("Distance rule") and "not placed" not in leg() and "desirability band" in leg(),
              f"{'simulator/':26s} the map key names the distance rule and lists only what is drawn")
        pg.click("#rules [data-rule=da]")
        pg.wait_for_function("() => document.querySelector('#legend').innerText.startsWith('Deferred acceptance')", timeout=60000)
        check(True, f"{'simulator/':26s} switching the rule renames the map key")
        pg.goto(f"{base}simulator/?grade=2&rule=da&seats=0.6&lang=en", wait_until="load")
        pg.wait_for_function("() => /not placed/.test(document.querySelector('#legend').innerText)", timeout=120000)
        check(True, f"{'simulator/':26s} with seats ×0.6 the key adds the unplaced families the map now draws")

        SIM_READY = "() => /\\d+%/.test(document.querySelector('#headline').textContent)"
        S = f"{'simulator/':26s}"
        # F28: a rule switch shows who moved. Families placed in a different school from the comparison rule's
        # are outlined and counted in the key; the benchmark moves far fewer families away from deferred
        # acceptance than deferred acceptance moves away from the distance rule.
        pg.goto(f"{base}simulator/?lang=en", wait_until="load")
        pg.wait_for_function("() => /outlined/.test(document.querySelector('#legend').innerText)", timeout=120000)
        moved = lambda: re.search(r"outlined: in a different school under ([a-z ]+) \(([\d,]+) on this map\)", leg())
        m_da = moved()
        pg.click("#rules [data-rule=sic]")
        pg.wait_for_function("() => /under deferred acceptance \\(/.test(document.querySelector('#legend').innerText)", timeout=60000)
        m_sic = moved()
        n_da, n_sic = (int(m.group(2).replace(",", "")) if m else -1 for m in (m_da, m_sic))
        check(m_da and m_da.group(1) == "the distance rule" and 0 < n_sic < n_da,
              f"{S} the key counts the outlined families that changed school ({n_da} against the distance rule, {n_sic} for the benchmark)")

        # F30: welfare is shown as the gain over the distance rule, zero there, and the deferred-acceptance
        # cell is the gain the note quotes
        rows = pg.evaluate("() => [...document.querySelectorAll('#metrics tr')].map(tr => [...tr.cells].map(c => c.textContent))")
        rec = re.search(r"gain ([\d.]+) utility units per family", pg.inner_text("#recovered"))
        check(rows[-1][0].startswith("Gain over the distance rule") and rows[-1][1] == "0.000" and rec and rows[-1][2] == "+" + rec.group(1),
              f"{S} the welfare row is the gain over the distance rule, and its DA cell is the quoted gain ({rows[-1][1:]})")

        # F31: each slider reads out what is printed beside it
        vt = pg.evaluate("() => ['seats', 'sxi', 'seps', 'sgam', 'aware'].map(k => [document.getElementById(k).getAttribute('aria-valuetext'), document.getElementById(k + '_o').textContent])")
        check(all(a and a == b for a, b in vt), f"{S} every slider's aria-valuetext is the value printed beside it")

        # F32: nothing is live but one status line; it stays quiet until the reader acts, then says the outcome
        live = pg.evaluate("() => ['#headline', '#family'].map(s => document.querySelector(s).getAttribute('aria-live'))")
        pg.goto(f"{base}simulator/?lang=en", wait_until="load")
        pg.wait_for_function(SIM_READY, timeout=120000)
        quiet = pg.text_content("#simstatus") == "" and pg.get_attribute("#simstatus", "role") == "status"
        pg.click("#rules [data-rule=dc]")
        pg.wait_for_function("() => /^Distance rule, Preschool 1: \\d+% in their first choice, \\d+% in a school they listed\\.$/.test(document.querySelector('#simstatus').textContent)", timeout=10000)
        said = pg.text_content("#simstatus")
        pg.evaluate("() => { const s = document.getElementById('seats'); s.value = 0.6; s.dispatchEvent(new Event('input')); }")
        pg.wait_for_timeout(2500)
        drag_quiet = pg.text_content("#simstatus") == said
        check(live == [None, None] and quiet and drag_quiet,
              f"{S} one status line speaks when a change settles, not on load or during a drag")

        # F33: the address carries the scenario, and opening it restores what was on screen
        pg.evaluate("() => { const s = document.getElementById('seats'); s.value = 0.6; s.dispatchEvent(new Event('change')); }")
        pg.wait_for_function("() => document.querySelector('#simstatus').textContent !== " + repr(said), timeout=60000)
        pg.click("#lines")
        q = parse_qs(urlparse(pg.url).query)
        wrote = q.get("rule") == ["dc"] and q.get("seats") == ["0.6"] and q.get("lines") == ["0"] and "grade" not in q
        pg.goto(pg.url, wait_until="load")
        pg.wait_for_function(SIM_READY, timeout=120000)
        check(wrote and pg.get_attribute("#rules [data-rule=dc]", "aria-pressed") == "true" and pg.input_value("#seats") == "0.6"
              and not pg.is_checked("#lines"), f"{S} rule, sliders and links go into the address and come back from it ({urlparse(pg.url).query})")

        # F29: σw sits in a closed disclosure unless a link moves it, and its note's claim holds in the engine
        closed = pg.evaluate("() => !document.getElementById('sgam').closest('details').open")
        pg.goto(f"{base}simulator/?sgam=1.5&lang=en", wait_until="load")
        pg.wait_for_function(SIM_READY, timeout=120000)
        opened = pg.evaluate("() => document.getElementById('sgam').closest('details').open")
        span = pg.evaluate("""async () => {
            const E = await import(new URL('../engine/engine.js', location.href).href);
            const M = await import(new URL('./market.js', location.href).href);
            const schools = await fetch('../data/schools.json').then(r => r.json()), out = {};
            for (const g of [2, 3]) {
              const base = E.buildMarket(schools, await fetch(`../data/applicants_g${g}.json`).then(r => r.json()));
              const gains = [0, 1, 2].map(s => E.simulate(M.deriveMarket(base, { grade: g, aware: base.baseAware, sxi: 1, seps: 1, sgam: s, seats: 1 }), { draws: 10, seed: 7 }).gainDaOverDc);
              out[g] = +(Math.max(...gains) - Math.min(...gains)).toFixed(3);
            }
            return out; }""")
        check(closed and opened and all(v < 0.07 for v in span.values()),
              f"{S} σw waits in a closed disclosure (a link that moves it opens it); its note holds: the gain moves {span} utility units")

        # F34: a message while the market builds; a sentence, not the browser's error, if the data fail
        held = []
        pg.route("**/data/applicants_g2.json", lambda route: held.append(route))
        pg.goto(f"{base}simulator/?lang=en", wait_until="load")
        pg.wait_for_timeout(1000)
        building = "Building the market" in pg.inner_text("#headline")
        for r in held:
            r.abort()
        pg.unroute("**/data/applicants_g2.json")
        pg.route("**/data/applicants_g2.json", lambda route: route.abort())
        pg.goto(f"{base}simulator/?lang=en", wait_until="load")
        pg.wait_for_function("() => /Could not build the market/.test(document.querySelector('#headline').textContent)", timeout=60000)
        sub = pg.evaluate("() => { const h = document.querySelector('#headsub'), d = h.querySelector('details'); return { open: !!(d && d.open), said: h.firstChild.textContent, detail: d ? d.querySelector('code').textContent : '' }; }")
        pg.unroute("**/data/applicants_g2.json")
        check(building and not sub["open"] and "Check the connection" in sub["said"] and sub["detail"],
              f"{S} it says the market is building, and on failure explains in words with the error behind Details ({sub['detail']})")

        # F31: the button groups are named by their visible headings, so the names follow the language
        pg.goto(f"{base}simulator/?lang=es", wait_until="load")
        pg.wait_for_function(SIM_READY, timeout=120000)
        check(pg.get_by_role("group", name="Nivel").count() == 1 and pg.get_by_role("group", name="Regla de asignación").count() == 1,
              f"{S} in Spanish the grade and rule groups are named Nivel and Regla de asignación")
        pg.evaluate("() => localStorage.removeItem('voc.lang')")

        # F45: on a phone the map stays at the top, under half the screen, while the sliders are on screen
        ctx = pg.context.browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        tp = ctx.new_page()
        tp.goto(f"{base}simulator/?lang=en", wait_until="load")
        tp.wait_for_function(SIM_READY, timeout=120000)
        tp.evaluate("() => document.getElementById('seps').scrollIntoView({ block: 'end' })")
        tp.wait_for_timeout(300)
        geo = tp.evaluate("() => { const m = document.getElementById('map').getBoundingClientRect(), s = document.getElementById('seps').getBoundingClientRect();"
                          " return { mt: m.top, mb: m.bottom, st: s.top, sb: s.bottom, vh: innerHeight, stat: document.getElementById('mapstat').innerText,"
                          " fits: document.documentElement.scrollWidth <= innerWidth }; }")
        ctx.close()
        check(geo["fits"] and abs(geo["mt"]) <= 1 and geo["mb"] <= 0.5 * geo["vh"] and geo["mb"] <= geo["st"] and geo["sb"] <= geo["vh"] + 1 and "in their first choice" in geo["stat"],
              f"{S} at 390 px the map stays on top (bottom at {geo['mb']:.0f} of {geo['vh']} px) with the result under it while a slider is on screen")

    if run("story"):
        pg.goto(f"{base}story/?lang=en", wait_until="load")
        pg.wait_for_function("() => window.VOC && window.VOC.story === true", timeout=120000)
        pg.evaluate("document.querySelector('[data-step=nearest]').scrollIntoView({block: 'center'})")
        pg.wait_for_function("() => /not their nearest/.test(document.querySelector('#readout').textContent)", timeout=15000)
        h, big = pg.inner_text("#s1h"), pg.inner_text("#readout .big")
        check(num(h) is not None and num(h) == num(big), f"{'story/':26s} step 1 heading carries the readout's number ({h!r} / {big!r})")
        check(pg.inner_text("#legend").startswith("Families") and "wants another school" in pg.inner_text("#legend"),
              f"{'story/':26s} step 1's key describes step 1's colours")
        for step, head, extra in [("distance", "Distance rule", None), ("da", "Deferred acceptance", None),
                                  ("congestion", "Deferred acceptance, seats ×0.7", None)]:
            pg.evaluate(f"document.querySelector('[data-step={step}]').scrollIntoView({{block: 'center'}})")
            pg.wait_for_function(f"() => document.querySelector('#legend').innerText.startsWith({head!r})", timeout=15000)
            check(extra is None or extra in pg.inner_text("#legend"), f"{'story/':26s} the {step} step's key names {head!r}" + (f" and lists {extra!r}" if extra else ""))
        # the who-gains finding is the paper's, from its posterior; the map draws this model's Preschool 1, and both say so
        pg.evaluate("document.querySelector('[data-step=whogains]').scrollIntoView({block: 'center'})")
        pg.wait_for_function("() => document.querySelector('#legend').innerText.startsWith('Deferred acceptance, Preschool 1')", timeout=15000)
        check("The map is not this finding" in pg.inner_text("#readout"),
              f"{'story/':26s} the who-gains map is keyed as Preschool 1 and the readout says it is not the finding")

        # F43: step 6 says its finding in about 60 words; the quartile means wait in a closed disclosure
        words = len(pg.inner_text("[data-step=whogains] [data-i18n='story.s6.p1']").split())
        nums = pg.evaluate("() => { const d = document.querySelector('[data-step=whogains] details'); return d ? [d.open, d.textContent] : [null, '']; }")
        check(words <= 70 and nums[0] is False and "+0.158, +0.158, +0.110, +0.065" in nums[1] and "no interval" in nums[1],
              f"{'story/':26s} step 6 reads in {words} words, with the paper's quartile means behind a closed disclosure")

        # F42: the engine draws Preschool 1 and the paper's comparison figures pool all grades; the chips say so
        for step in ["distance", "da"]:
            pg.evaluate(f"document.querySelector('[data-step={step}]').scrollIntoView({{block: 'center'}})")
            pg.wait_for_function(f"() => document.querySelector('[data-step={step}]').classList.contains('active')", timeout=15000)
            chips = pg.evaluate("() => [...document.querySelectorAll('#readout .src')].map(s => s.textContent)")
            check(chips == ["engine, synthetic, Preschool 1", "paper, real data, all grades"],
                  f"{'story/':26s} the {step} step labels each number's scope ({chips})")

        # F44: on a phone the sticky panel is the map and a one-line key, and each step card carries its own
        # readout, filled from the start so no card changes height while the reader scrolls
        ctx = pg.context.browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        tp = ctx.new_page()
        tp.goto(f"{base}story/?lang=en", wait_until="load")
        tp.wait_for_function("() => window.VOC && window.VOC.story === true", timeout=120000)
        heights = lambda: tp.evaluate("() => [...document.querySelectorAll('.step')].map(s => s.offsetHeight)")
        h0 = heights()
        tp.evaluate("document.querySelector('[data-step=congestion]').scrollIntoView({block: 'center'})")
        tp.wait_for_function("() => document.querySelector('[data-step=congestion]').classList.contains('active')", timeout=15000)
        tp.wait_for_timeout(500)
        geo = tp.evaluate("""() => { const box = s => document.querySelector(s).getBoundingClientRect(), rd = document.querySelector('[data-step=congestion] .rd');
            return { g: box('.graphic').height, m: box('#map').height, l: box('#legend').height, vh: innerHeight, fits: document.documentElement.scrollWidth <= innerWidth,
                     ro: getComputedStyle(document.getElementById('readout')).display, card: rd ? rd.innerText : '', chart: !!(rd && rd.querySelector('svg')) }; }""")
        same = heights() == h0
        ctx.close()
        check(geo["fits"] and geo["g"] <= 0.45 * geo["vh"] and geo["m"] <= 0.40 * geo["vh"] and geo["l"] <= 24 and geo["ro"] == "none"
              and "seats ×0.7" in geo["card"] and geo["chart"] and same,
              f"{'story/':26s} at 390 px the congestion step keeps the panel to {geo['g'] / geo['vh']:.0%} of the screen, its readout in the card (heights steady: {same})")

    if run("calibration"):
        pg.goto(f"{base}calibration/?lang=en", wait_until="load")
        pg.wait_for_function("() => document.querySelectorAll('#bygrade td.d').length > 10", timeout=30000)
        # each difference cell with its row's label, which names the unit: km, utility units, or percentage points
        cells = pg.evaluate("() => [...document.querySelectorAll('#pooled td.d, #bygrade td.d')].map(td => [td.textContent, td.className, td.parentElement.cells[0].textContent])")
        off = []
        for text, cl, label in cells:
            v = num(text)
            if v is None:
                continue
            tol, half = (0.05, 0.005) if "km" in text else (0.05, 0.0005) if "utility units" in label else (5, 0.05)
            if abs(abs(v) - tol) <= half:
                continue                  # too close to the line to judge from the rounded figure
            if (abs(v) > tol) != ("gap" in cl):
                off.append(text.strip())
        check(len(cells) > 20 and not off, f"{'calibration/':26s} one rule colours every row: 5 points, 0.05 km, 0.05 utility units" + (f" (off: {off})" if off else ""))
        dc = pg.evaluate("""() => { const rows = [...document.querySelectorAll('#bygrade tr')];
            const i = rows.findIndex(r => r.classList.contains('g') && /Preschool 1/.test(r.textContent));
            const row = rows.slice(i).find(r => /Distance rule: placed in a listed school/.test(r.textContent));
            return row ? row.querySelector('td.n').className : ''; }""")
        check("gap" in dc, f"{'calibration/':26s} Preschool 1's distance-rule listed share, a miss the text explains, is a gap")

    if run("lang"):
        # The toggle once stamped ?lang=es into every link and never took it out, so after switching
        # back to English the next page opened in Spanish again.
        pg.goto(f"{base}apply/?lang=es", wait_until="load")
        check(pg.evaluate("() => document.querySelectorAll('a[href*=\"lang=\"]').length") == 0,
              f"{'lang':26s} links carry no lang parameter (the choice travels in storage)")
        pg.click("[data-lang=en]")
        pg.click("header .crumb a")
        pg.wait_for_function("() => window.VOC && window.VOC.hero", timeout=60000)
        check("Apply yourself" in pg.inner_text("body") and "lang=es" not in pg.url,
              f"{'lang':26s} after switching ES to EN, the next page opens in English")
        pg.click("[data-lang=es]")
        check("Un sorteo de la Manta" in pg.inner_text("#heronote"), f"{'lang':26s} the hero note follows a switch to Spanish")
        pg.goto(f"{base}?lang=es", wait_until="load")
        pg.goto(f"{base}simulator/", wait_until="load")
        check("Elige la regla" in pg.inner_text("h1"), f"{'lang':26s} a shared ?lang=es link carries to the next page")
        pg.evaluate("() => localStorage.removeItem('voc.lang')")

        # F22: the toggle's group label follows the language, its buttons say which is on, and on a touch
        # screen each is a 44 px target
        pg.goto(f"{base}apply/?lang=es", wait_until="load")
        lab = lambda: pg.get_attribute(".langtoggle", "aria-label")
        pressed = lambda: pg.evaluate("() => [...document.querySelectorAll('.langtoggle [data-lang]')].map(b => b.dataset.lang + '=' + b.getAttribute('aria-pressed'))")
        ok = lab() == "Idioma" and pressed() == ["en=false", "es=true"]
        pg.click("[data-lang=en]")
        check(ok and lab() == "Language" and pressed() == ["en=true", "es=false"],
              f"{'lang':26s} the toggle's label follows the language and its buttons carry aria-pressed")
        pg.evaluate("() => localStorage.removeItem('voc.lang')")
        ctx = pg.context.browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        tp = ctx.new_page()
        tp.goto(f"{base}story/?lang=en", wait_until="load")
        coarse = tp.evaluate("() => matchMedia('(pointer: coarse)').matches")
        boxes = [tp.locator(f".langtoggle [data-lang={l}]").bounding_box() for l in ("en", "es")]
        check(coarse and all(b and b["width"] >= 44 and b["height"] >= 44 for b in boxes),
              f"{'lang':26s} on a touch screen each language button is at least 44 px ({[(round(b['width']), round(b['height'])) for b in boxes if b]})")
        ctx.close()

    if run("apply"):
        grid = pg.request.get(base + "data/home_density_cells.json").json()
        schools = {x["id"]: x for x in pg.request.get(base + "data/schools.json").json()["schools"]}
        half = (grid["meta"]["cell_m"] / 2 + 15) / 111320
        in_grid = lambda h: any(abs(h["lat"] - c["lat"]) <= half and abs(h["lon"] - c["lon"]) <= half / math.cos(math.radians(c["lat"]))
                                for c in grid["grids"]["0"])
        idle = "() => window.VOC && window.VOC.ready && window.VOC.result && !window.VOC.busy"
        home = lambda: pg.evaluate("() => window.VOC.home")

        # a shared link with a home in the bay is held to the grid, and the page says how far it moved
        pg.goto(f"{base}apply/?lat=-0.92&lon=-80.72&grade=2&list=S45,S48&seed=11&lang=en", wait_until="load")
        pg.wait_for_function(idle, timeout=120000)
        check(in_grid(home()) and "nearest place where they do" in pg.inner_text("#homeinfo"),
              f"{'apply/':26s} a home off the density grid is moved onto it, and the page says so")

        pg.goto(f"{base}apply/?{APPLY_HOME}&list=S45,S48&seed=11&lang=en", wait_until="load")
        pg.wait_for_function(idle, timeout=120000)
        h0 = home()
        pg.evaluate("() => window.VOC.map.fire('click', { latlng: L.latLng(-1.0, -80.68) })")
        check(home() == h0 and not pg.evaluate("() => window.VOC.stale") and pg.is_visible("#c_result"),
              f"{'apply/':26s} with a home set, a click on the map moves nothing and keeps the result")
        pg.click("#movehome")
        pg.keyboard.press("Escape")
        check(not pg.evaluate("() => window.VOC.moving") and home() == h0, f"{'apply/':26s} Esc cancels moving the home")
        pg.click("#movehome")
        pg.evaluate("() => window.VOC.map.fire('click', { latlng: L.latLng(-0.9618, -80.63945) })")
        check(home() != h0 and pg.is_visible("#c_result") and pg.is_visible("#stalenote") and not pg.is_visible("#c_next"),
              f"{'apply/':26s} \"Move my home\" moves it and keeps the old result, marked out of date")
        pg.click("#submit")
        pg.wait_for_function(idle + " && !window.VOC.stale", timeout=60000)
        check(not pg.is_visible("#stalenote"), f"{'apply/':26s} handing in again clears the out-of-date mark")

        pg.goto(f"{base}apply/?{APPLY_HOME}&list=S45,S48&seed=11&lang=en", wait_until="load")
        pg.wait_for_function(idle, timeout=120000)
        pg.click("#swap")
        pg.wait_for_function(idle + " && window.VOC.result.submitted[0] === 'S48'", timeout=60000)
        check("not your real ranking" in pg.inner_text(".verdict"),
              f"{'apply/':26s} after a swap the verdict names the misreport instead of explaining it by proximity")
        pg.click("#awareness")
        pg.wait_for_function(idle + " && window.VOC.result.aware === 'few'", timeout=60000)
        r = pg.evaluate("() => window.VOC.result")
        check(r["submitted"] == r["truth"] == ["S45", "S48"] and "back to your real ranking" in pg.inner_text("#nextnote"),
              f"{'apply/':26s} the awareness experiment hands in the real ranking, not the swapped one")

        # F39: after a swap the same button tells the truth again, and then offers the swap once more
        pg.goto(f"{base}apply/?{APPLY_HOME}&list=S45,S48&seed=11&lang=en", wait_until="load")
        pg.wait_for_function(idle, timeout=120000)
        pg.click("#swap")
        pg.wait_for_function(idle + " && window.VOC.result.submitted[0] === 'S48'", timeout=60000)
        lab1 = pg.inner_text("#swap")
        pg.click("#swap")
        pg.wait_for_function(idle + " && window.VOC.result.submitted[0] === 'S45'", timeout=60000)
        check(lab1 == "Tell the truth again" and pg.inner_text("#swap") == "Swap my first two choices"
              and "Back to your real ranking" in pg.inner_text("#nextnote"),
              f"{'apply/':26s} after a swap, the button tells the truth again and hands in the real ranking")

        # F36: what each rule gave you leads the result; the school and its distance are the small print
        size = lambda sel: pg.evaluate(f"() => parseFloat(getComputedStyle(document.querySelector('#result .res {sel}')).fontSize)")
        check(size(".ch") >= 18 and size(".sc") <= 13 and re.match(r"^S\d+ · [\d.]+ km$", pg.inner_text("#result .res .sc")),
              f"{'apply/':26s} each result card leads with the outcome ({size('.ch'):.0f} px) over the school and distance ({size('.sc'):.0f} px)")

        # F38: a placed home is kept to 0.001 degree, in the page and in the address, and the page says the
        # choices live in the address
        pg.click("#movehome")
        pg.evaluate("() => window.VOC.map.fire('click', { latlng: L.latLng(-0.96183, -80.63951) })")
        pg.click("#submit")
        pg.wait_for_function(idle + " && !window.VOC.stale", timeout=60000)
        hq = parse_qs(urlparse(pg.url).query)
        three = lambda s: re.match(r"^-?\d+(\.\d{1,3})?$", s or "") is not None
        h = home()
        check(three(hq.get("lat", [""])[0]) and three(hq.get("lon", [""])[0]) and str(h["lat"]) == hq["lat"][0]
              and str(h["lon"]) == hq["lon"][0] and in_grid(h) and "live only in this page's address" in pg.inner_text("#c_home"),
              f"{'apply/':26s} the home is kept to 0.001 degree, the address holds the same point, and the page says so ({hq.get('lat')}, {hq.get('lon')})")

        # F35: the home has its own pane above the schools, a 9 px radius, and the map flies in to zoom 15
        try:
            pg.wait_for_function("() => window.VOC.map.getZoom() >= 15", timeout=10000)
        except Exception:
            pass                              # the check below reports the zoom it found
        pane = pg.evaluate("""() => { const m = window.VOC.map, p = m.getPane('home'); let r = 0;
            m.eachLayer(l => { if (l.options && l.options.pane === 'home' && l.getRadius) r = Math.max(r, l.getRadius()); });
            return { z: +getComputedStyle(p).zIndex, over: +getComputedStyle(m.getPane('overlayPane')).zIndex,
                     drawn: !!p.querySelector('canvas'), r, zoom: m.getZoom() }; }""")
        check(pane["z"] > pane["over"] and pane["drawn"] and pane["r"] >= 9 and pane["zoom"] >= 15,
              f"{'apply/':26s} the home sits in its own pane over the schools and the map zooms to it ({pane})")

        # the keyboard path to a home: live near a chosen school, then nudge it one square at a time
        pg.goto(f"{base}apply/?lang=en", wait_until="load")
        pg.wait_for_function("() => window.VOC && window.VOC.ready", timeout=120000)
        pg.select_option("#nearsel", "S23")
        pg.click("#neargo")
        h, s23 = home(), schools["S23"]
        km = 6371 * 2 * math.asin(math.sqrt(math.sin(math.radians(h["lat"] - s23["lat"]) / 2) ** 2 +
                                            math.cos(math.radians(h["lat"])) * math.cos(math.radians(s23["lat"])) *
                                            math.sin(math.radians(h["lon"] - s23["lon"]) / 2) ** 2))
        check(in_grid(h) and km < 0.5, f"{'apply/':26s} \"live near a school\" puts the home in the grid next to it ({km:.2f} km)")
        pg.focus("#nudge [data-dir=w]")
        pg.keyboard.press("ArrowLeft")
        h2 = home()
        check(in_grid(h2) and h2["lon"] < h["lon"] and pg.evaluate("() => document.activeElement.dataset.dir") == "w",
              f"{'apply/':26s} an arrow key on the nudge pad moves the home west and keeps focus there")
        check(pg.evaluate("() => [...document.querySelectorAll('#nearby tbody tr')].every(tr => / of 5$/.test(tr.children[1].textContent))"),
              f"{'apply/':26s} every nearby school states its band in words")

        # on a phone the result opens below the fold: handing in scrolls to it and focuses its heading,
        # and the jump is immediate when the reader asks for reduced motion
        pg.set_viewport_size({"width": 390, "height": 844})
        for motion in ["no-preference", "reduce"]:
            pg.emulate_media(reduced_motion=motion)
            pg.goto(f"{base}apply/?{APPLY_HOME}&list=S45,S48&seed=11&lang=en", wait_until="load")
            pg.wait_for_function(idle, timeout=120000)
            below = pg.evaluate("""() => { const b = document.querySelector('#submit');
                window.scrollTo(0, b.getBoundingClientRect().bottom + scrollY - innerHeight + 12);
                return document.querySelector('#c_result').getBoundingClientRect().top > innerHeight * 0.6; }""")
            pg.evaluate("() => document.querySelector('#submit').click()")
            top_now = pg.evaluate("() => document.querySelector('#c_result').getBoundingClientRect().top")
            if motion == "reduce":
                ok = 0 <= top_now < 844 * 0.6
            else:
                pg.wait_for_function("() => { const t = document.querySelector('#c_result').getBoundingClientRect().top; return t >= 0 && t < innerHeight * 0.6; }", timeout=5000)
                ok = True
            check(below and ok and pg.evaluate("() => document.activeElement.id") == "reshead",
                  f"{'apply/':26s} on a phone, handing in brings the result into view and focuses its heading ({motion})")
        pg.emulate_media(reduced_motion="no-preference")
        pg.set_viewport_size({"width": 1360, "height": 1000})

    if run("gains"):
        # F48: the lede leads with the finding, the paper's split, and the model's limit sits by the chart
        pg.goto(f"{base}gains/?lang=en", wait_until="load")
        pg.wait_for_function("() => window.VOC && window.VOC.gains", timeout=120000)
        lede = pg.inner_text("header p")
        cav = pg.evaluate("() => { const c = document.querySelector('.cav'); return c ? [c.closest('.card').contains(document.getElementById('scatter')), c.textContent] : [false, '']; }")
        check(lede.startswith("The gain from choice is concentrated") and all(x in lede for x in ["53.2%", "0.385", "33.6%", "13.3%", "28.3%"])
              and len(lede.split()) <= 60 and cav[0] and "why they differ" in cav[1],
              f"{'gains/':26s} the lede states the paper's split in {len(lede.split())} words; the model's limit sits in the chart's card")
        # F49: while another grade's lotteries run, the old exhibit is dimmed and marked busy
        before = pg.inner_text("#scatnote")
        pg.click('#grades [data-grade="3"]')
        during = pg.evaluate("() => { const e = document.getElementById('exhibit'); return [e.getAttribute('aria-busy'), e.classList.contains('busy')]; }")
        pg.wait_for_function("() => !document.getElementById('exhibit').hasAttribute('aria-busy')", timeout=120000)
        after = pg.evaluate("() => document.getElementById('exhibit').classList.contains('busy')")
        check(during == ["true", True] and not after and pg.inner_text("#scatnote") != before,
              f"{'gains/':26s} switching grade dims the old exhibit and marks it busy until the new run lands")
        # the note's verdict follows its own numbers: flat within two standard errors, else the contrast's sign
        # against the paper's (which falls from the least- to the most-schooled quartile in both grades)
        for g, note in [(2, before), (3, pg.inner_text("#scatnote"))]:
            m = re.search(r"contrast is ([+\u2212-][\d.]+), give or take ([\d.]+): (.+?)\.", note)
            c, se = (num(m.group(1)), float(m.group(2))) if m else (None, None)
            want_v = None if c is None else ("not distinguishable" if abs(c) <= se else "the same direction" if c > 0 else "the opposite direction")
            check(bool(m) and m.group(3).startswith(want_v),
                  f"{'gains/':26s} Preschool {g - 1}'s verdict follows its numbers ({m.group(1) if m else '?'} ± {m.group(2) if m else '?'}: {m.group(3) if m else note[:60]})")
        check(pg.locator('#grades [data-grade="4"]').count() == 0, f"{'gains/':26s} only the two entry grades the model covers are offered")

    if run("ladder"):
        # F51: the bands are buttons a keyboard can reach and press, and choosing one keeps focus on it
        pg.goto(f"{base}ladder/?lang=en", wait_until="load")
        pg.wait_for_selector(".band", timeout=30000)
        all_btn = pg.evaluate("() => [...document.querySelectorAll('.band')].every(b => b.getAttribute('tabindex') === '0' && b.getAttribute('role') === 'button' && b.getAttribute('aria-label'))")
        pg.focus(".band[data-key=ma2]")
        pg.keyboard.press("Enter")
        t1 = pg.inner_text("#sel_title")
        on1 = pg.get_attribute(".band[data-key=ma2]", "aria-pressed")
        pg.keyboard.press("Tab")
        k2 = pg.evaluate("() => document.activeElement.dataset.key")
        pg.keyboard.press(" ")
        on2 = pg.evaluate("() => [...document.querySelectorAll('.band[aria-pressed=true]')].map(b => b.dataset.key)")
        check(all_btn and t1 == "Algorithm refinements" and on1 == "true" and k2 and on2 == [k2]
              and pg.evaluate("() => document.activeElement.dataset.key") == k2,
              f"{'ladder/':26s} Tab reaches each band, Enter and Space choose it, and focus stays on it ({k2})")

    if run("hero"):
        # F17: a dot means "placed where it asked" (dark) or not (grey) under either rule; switching the rule
        # moves the lines from one assignment to the other instead of recolouring them
        pg.goto(f"{base}?lang=en", wait_until="load")
        pg.wait_for_function("() => window.VOC && window.VOC.hero", timeout=60000)
        st = lambda: pg.evaluate("() => window.VOC.heroState()")
        fills = lambda: set(pg.evaluate("() => [...document.querySelectorAll('#herosvg .hd circle')].map(c => c.getAttribute('fill'))"))
        ends = lambda: pg.evaluate("() => [...document.querySelectorAll('#herosvg .hl line')].map(l => l.getAttribute('x2') + ',' + l.getAttribute('y2'))")
        check(st()["playing"] and pg.is_visible("#heroplay"), f"{'/':26s} the hero switches rules at first, beside a visible Pause button")
        pg.click("#herobar [data-rule=dc]")
        pg.wait_for_timeout(1200)
        f_dc, e_dc = fills(), ends()
        pg.click("#herobar [data-rule=da]")
        pg.wait_for_timeout(1200)
        f_da, e_da = fills(), ends()
        moved = sum(a != b for a, b in zip(e_dc, e_da))
        check(f_dc | f_da <= {"#2f3e4c", "#cdcdcd"} and moved > 50,
              f"{'/':26s} one colour for placed-where-asked under both rules, and {moved} lines move between the assignments")
        check(not st()["playing"], f"{'/':26s} choosing a rule stops the switching")
        # F19: each of the paper's figures is named by its rule
        note = pg.inner_text("#heronote")
        check("54% under the distance rule and 83% under deferred acceptance" in note, f"{'/':26s} the note names the rule of each paper figure")
        # F18: the switching holds under the pointer, stops on Pause, and ends on deferred acceptance by itself
        pg.goto(f"{base}?lang=en", wait_until="load")
        pg.wait_for_function("() => window.VOC && window.VOC.hero", timeout=60000)
        pg.hover("#herosvg")
        r0 = st()["rule"]
        pg.wait_for_timeout(4200)
        check(st()["held"] and st()["rule"] == r0, f"{'/':26s} the switching holds while the pointer is on the picture")
        pg.mouse.move(2, 2)
        pg.wait_for_function("() => !window.VOC.heroState().playing", timeout=40000)
        s = st()
        check(s["rule"] == "da" and s["switches"] >= 3 and "Play" in pg.inner_text("#heroplay"),
              f"{'/':26s} after a few switches the hero stops on deferred acceptance and offers Play")
        pg.click("#heroplay")
        check(st()["playing"] and "Pause" in pg.inner_text("#heroplay"), f"{'/':26s} Play starts it again")
        pg.click("#heroplay")
        r0 = st()["rule"]
        pg.mouse.move(2, 2)
        pg.wait_for_timeout(4200)
        check(not st()["playing"] and st()["rule"] == r0, f"{'/':26s} Pause stops it")
        pg.emulate_media(reduced_motion="reduce")
        pg.goto(f"{base}?lang=en", wait_until="load")
        pg.wait_for_function("() => window.VOC && window.VOC.hero", timeout=60000)
        s = st()
        check(s["rule"] == "da" and not s["playing"] and pg.query_selector("#heroplay") is None,
              f"{'/':26s} under reduced motion the hero is still, on deferred acceptance, with no Play control")
        pg.emulate_media(reduced_motion="no-preference")

    if run("nav"):
        # F25: "Next" walks the reading path through every exhibit in order; the links follow the language
        order, url = [], f"{base}story/?lang=en"
        for _ in range(len(HAND_PAGES) + 2):
            pg.goto(url, wait_until="load")
            pg.wait_for_selector("#pathnav a[rel=prev]", timeout=30000)
            order.append(pg.evaluate("() => location.pathname.split('/').filter(Boolean).pop()") + "/")
            nxt = pg.query_selector("#pathnav a[rel=next]")
            if not nxt:
                break
            url = urljoin(pg.url, nxt.get_attribute("href"))
        check(order == NAV_ORDER, f"{'nav':26s} Next walks story to downloads through every exhibit ({' > '.join(o.strip('/') for o in order)})")
        pg.goto(f"{base}story/?lang=en", wait_until="load")
        pg.wait_for_selector("#pathnav a[rel=prev]", timeout=30000)
        check(urljoin(pg.url, pg.get_attribute("#pathnav a[rel=prev]", "href")) == base, f"{'nav':26s} the first page's Previous leads to the landing page")
        pg.goto(f"{base}toy/?lang=es", wait_until="load")
        pg.wait_for_selector("#pathnav a[rel=next]", timeout=30000)
        txt = pg.inner_text("#pathnav").lower()          # innerText applies the labels' uppercase
        check("siguiente" in txt and "elige la regla" in txt and "planificador" in txt and "5 de 10" in txt,
              f"{'nav':26s} in Spanish the links and their titles are Spanish")
        pg.evaluate("() => localStorage.removeItem('voc.lang')")

    if run("design"):
        small_js = """() => { const out = [];
          for (const el of document.querySelectorAll('body *')) {
            if (el.closest('svg, sub, sup') || el.getClientRects().length === 0) continue;
            if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
            const cs = getComputedStyle(el), px = parseFloat(cs.fontSize);
            if (cs.textTransform !== 'uppercase' && cs.visibility !== 'hidden' && px < 12)
              out.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String(el.className).split(' ')[0]} ${px}px “${el.textContent.trim().slice(0, 24)}”`);
          }
          return out.slice(0, 6); }"""
        for path in HAND_PAGES:
            pg.goto(f"{base}{path}?lang=en", wait_until="load")
            ready = PAGES.get(path, (None,))[0]
            if ready:
                pg.wait_for_function(ready, timeout=120000)
            small = pg.evaluate(small_js)
            check(not small, f"{path:26s} no text under 12 px but uppercase labels" + (f" ({small})" if small else ""))

        # one set of colours: every hand-written page links shared/tokens.css, and the stylesheet's values
        # are the ones shared/palette.js gives the scripts
        unlinked = [p for p in HAND_PAGES if "shared/tokens.css" not in pg.request.get(base + p).text()]
        check(not unlinked, f"{'design':26s} every hand-written page links shared/tokens.css" + (f" (not: {unlinked})" if unlinked else ""))
        # F24: the share cards' dot motif is the favicon of every hand-written page
        no_icon = []
        for p in HAND_PAGES:
            m = re.search(r'<link rel="icon" href="([^"]+)"', pg.request.get(base + p).text())
            r = pg.request.get(urljoin(base + p, m.group(1))) if m else None
            if not (r and r.ok and "svg" in r.headers.get("content-type", "")):
                no_icon.append(p)
        check(not no_icon, f"{'design':26s} every hand-written page shows the dot-motif favicon" + (f" (not: {no_icon})" if no_icon else ""))
        pg.goto(f"{base}story/?lang=en", wait_until="load")
        drift = pg.evaluate("""async (base) => {
            const P = await import(base + 'shared/palette.js'), css = getComputedStyle(document.documentElement);
            const v = n => css.getPropertyValue(n).trim().toLowerCase();
            const pairs = [['--dc', P.RULE.dc], ['--da', P.RULE.da], ['--sic', P.RULE.sic], ['--dc-text', P.RULE_TEXT.dc],
                           ['--da-text', P.RULE_TEXT.da], ['--sic-text', P.RULE_TEXT.sic], ['--ink', P.INK], ['--accent', P.INK],
                           ['--slate', P.SLATE.dark], ['--slate-mid', P.SLATE.mid], ['--slate-light', P.SLATE.light],
                           ['--gain', P.GAIN], ['--loss', P.LOSS]];
            return pairs.filter(([n, js]) => v(n) !== js.toLowerCase()).map(([n, js]) => n + ' ' + v(n) + ' / ' + js);
        }""", base)
        check(not drift, f"{'design':26s} shared/tokens.css and shared/palette.js hold the same colours" + (f" ({drift})" if drift else ""))

        # F26: no white text on the deferred-acceptance teal and no teal text, so nothing below 4.5:1
        check_contrast(pg, "story/", ".cta", "the closing links")
        # F27: a headline number is ink, with the hue it describes as a swatch beside it
        pg.wait_for_function("() => window.VOC && window.VOC.story === true", timeout=120000)
        pg.evaluate("document.querySelector('[data-step=da]').scrollIntoView({block: 'center'})")
        pg.wait_for_function("() => document.querySelector('#legend').innerText.startsWith('Deferred acceptance')", timeout=15000)
        check_contrast(pg, "story/", "#readout .big", "the deferred-acceptance step's headline")
        check(pg.evaluate("() => getComputedStyle(document.querySelector('#readout .big .sw')).backgroundColor") == RGB["da"],
              f"{'story/':26s} the headline's swatch carries the deferred-acceptance teal")
        pg.goto(f"{base}?lang=en", wait_until="load")
        pg.wait_for_function("() => window.VOC && window.VOC.hero", timeout=60000)
        pg.click("#herobar [data-rule=da]")
        check_contrast(pg, "/", "#herobar button.on", "the hero's active deferred-acceptance button")
        pg.goto(f"{base}apply/?{APPLY_HOME}&list=S45,S48&seed=11&lang=en", wait_until="load")
        pg.wait_for_function("() => window.VOC && window.VOC.ready && window.VOC.result && !window.VOC.busy", timeout=120000)
        check_contrast(pg, "apply/", "#submit", "the hand-in button")
        check_contrast(pg, "apply/", "#c_result .rl, #c_result .sub", "the result's rule names")
        pg.goto(f"{base}simulator/?grade=2&rule=dc&family=16&lang=en", wait_until="load")
        pg.wait_for_function("() => /Family 16/.test(document.querySelector('#family').textContent)", timeout=120000)
        check_contrast(pg, "simulator/", "#family td[style*=font-weight]", "the family card's rule names")
        for r in ["dc", "da", "sic"]:
            pg.click(f"#rules [data-rule={r}]")
            check_contrast(pg, "simulator/", "#rules button.on", f"the active {r} rule button")
            pg.wait_for_function(f"() => {{ const s = document.querySelector('#headline .sw'); return s && getComputedStyle(s).backgroundColor === {RGB[r]!r}; }}", timeout=60000)
            check_contrast(pg, "simulator/", "#headline", f"the {r} headline number (its swatch carries the rule's hue)")
        pg.goto(f"{base}toy/?lang=en", wait_until="load")
        check_contrast(pg, "toy/", ".res h2 span", "the toy's rule headings")

        # F50: a rule hue means its rule, red means a family no rule places. Nothing else borrows them.
        borrowed = lambda cs: sorted(set(cs) & (set(RGB.values()) | {RED, BAD}))
        pg.goto(f"{base}gains/?lang=en", wait_until="load")
        pg.wait_for_function("() => window.VOC && window.VOC.gains && document.querySelector('#maplegend i')", timeout=120000)
        sw = pg.evaluate("() => [...document.querySelectorAll('#maplegend i')].map(i => getComputedStyle(i).backgroundColor)")
        check(not borrowed(sw) and "rgb(33, 102, 172)" in sw and "rgb(140, 81, 10)" in sw,
              f"{'gains/':26s} gains are blue and losses brown, not the deferred-acceptance teal and the unplaced red ({sw})")
        pg.goto(f"{base}ladder/?lang=en", wait_until="load")
        fills = pg.evaluate("() => [...document.querySelectorAll('#fig .band')].map(r => getComputedStyle(r).fill)")
        check(fills and set(fills) <= set(SLATE_RGB), f"{'ladder/':26s} the bands are slate, not rule hues ({sorted(set(fills))})")
        pg.goto(f"{base}survey/?lang=en", wait_until="load")
        pg.wait_for_function("() => /\\d/.test(document.querySelector('#nline').textContent)", timeout=60000)
        cs = pg.evaluate("() => [...document.querySelectorAll('.row .bar i, .stack i')].map(i => getComputedStyle(i).backgroundColor)")
        check(cs and not borrowed(cs), f"{'survey/':26s} bars and stacks borrow no rule hue and no red ({sorted(set(cs))})")
        pg.goto(f"{base}planner/?lang=en", wait_until="load")
        pg.wait_for_function("() => /S\\d\\d/.test(document.querySelector('#school').textContent)", timeout=60000)
        pg.click("#bands button")
        truth = pg.evaluate("() => getComputedStyle(document.querySelector('.bands button.truth')).backgroundColor")
        cs = pg.evaluate("() => [...document.querySelectorAll('.attr .bar i')].map(e => getComputedStyle(e).backgroundColor)")
        check(truth == "rgb(26, 26, 26)" and cs and not borrowed(cs), f"{'planner/':26s} the true band is ink and the attribute bars slate ({truth}; {sorted(set(cs))})")
        pg.goto(f"{base}calibration/?lang=en", wait_until="load")
        pg.wait_for_function("() => document.querySelectorAll('#bygrade td.d').length > 10", timeout=30000)
        cs = pg.evaluate("() => [...document.querySelectorAll('td.d, td.n')].map(e => getComputedStyle(e).color)")
        bold = pg.evaluate("() => [...document.querySelectorAll('td.gap')].every(e => +getComputedStyle(e).fontWeight >= 700)")
        check(not borrowed(cs) and RGB_GOOD not in cs and bold, f"{'calibration/':26s} a gap is bold and tagged, in ink: no red, no green")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8012/")
    ap.add_argument("--only", default="", help="comma-separated page paths to run")
    a = ap.parse_args()
    want = [p.strip().strip("/") for p in a.only.split(",") if p.strip()]

    with sync_playwright() as p:
        b = p.chromium.launch(channel="msedge", headless=True)
        pg = b.new_page(viewport={"width": 1360, "height": 1000})

        # the paper's PDF and every data file the pages fetch must actually be served
        for f in ["value-of-choice-ecuador.pdf", "value-of-choice-ecuador-2026-09.pdf", "data/schools.json", "data/applicants_g2.json",
                  "data/applicants_g3.json", "data/home_density_cells.json",
                  "data/calibration.json", "data/hero_lines.json", "data/survey_aggregates.json",
                  "data/school_attributes.json", "downloads/value_of_choice_teaching.ipynb",
                  "og/landing.png", "engine/engine.js"]:
            check(pg.request.get(a.base + f).ok, f"{'served':26s} {f}")

        # the exhibits run on the December 2026 version's model, so none carries the note that sent readers to
        # the September version; the downloads page still links that version's PDF, once
        stale = []
        for vp in ["story", "apply", "gains", "simulator", "planner", "calibration", "downloads"]:
            pg.goto(f"{a.base}{vp}/?lang=en", wait_until="load")
            if pg.locator(".vernote").count():
                stale.append(vp)
        check(not stale, f"{'exhibits':26s} no page carries the September-version note" + (f" (still on: {stale})" if stale else ""))
        check(pg.locator('a[href="../value-of-choice-ecuador-2026-09.pdf"]').count() == 1,
              f"{'downloads/':26s} links the September 2026 version's PDF")

        # the published parameters must be Table 3's posterior means (R1, pooled over four chains), in both grades
        for g in (2, 3):
            params = pg.request.get(a.base + f"data/applicants_g{g}.json").json()["params"]
            check((params["lam"], params["sxi"], params["seps"], params["sgam"], params["sth"]) == (0.5945, 0.1076, 0.2088, 0.7232, 0.5377),
                  f"{'data':26s} grade {g}'s parameters are Table 3's posterior means (λ {params['lam']}, σξ {params['sxi']}, σε {params['seps']}, σw {params['sgam']}, σθ {params['sth']})")

        for path, (ready, en, es) in PAGES.items():
            if want and path.strip("/") not in want:
                continue
            page_checks(pg, a.base, path, ready, en, es)
        logic_checks(pg, a.base, want)
        b.close()

    print(f"\n{checked} checks, {fails} failed")
    print("RESULT:", "ALL CHECKS PASSED" if not fails else f"{fails} FAILURE(S)")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
