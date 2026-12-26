# `data/` — the public data behind the site

Everything here is synthetic, derived or aggregated. No real home location, applicant identifier,
individual survey answer, school name or continuous desirability value appears in any file in this
directory. (School names are public and do appear in the imagery appendix, which is built
separately; the ids used here are anonymised so that nothing in `data/` can be joined to them.) The
files are generated in the research repository (`ecuador-cambio-algo/code/7_site/`) and pass
`check_site_data.py` — which compares them against the private inputs — before they are copied here.
Cite the paper when you use them.

Distances are great-circle kilometres; utilities are in the paper's **utility units**: one unit is
the median family's disutility, at mean neighbourhood status, of one unit of travel cost (the model
has no kilometre unit). Everything model-based follows the December 2026 revision of the paper: its
demand model is estimated jointly on the two preschool entry grades, Preschool 1 and Preschool 2, so
the files cover those two grades. Primary 1, which that model does not include, is not here.

## `schools.json`
```
{ "note": ..., "schools": [
  { "id": "S01", "school": "S01", "shift": "am", "lat": -0.96424, "lon": -80.69697, "canton": "Manta",
    "x": [0.2089, 0.1754, -1.271], "grades": { "2": { "seats": 25, "kind": 0, "xi_band": 2, "xi": -0.0574 } } },
  { "id": "S01-PM", "school": "S01", "shift": "pm", ...,
    "grades": { "3": { "seats": 30, "kind": 2, "xi_band": 2, "xi": -0.0574 } } }, ... ] }
```
One entry per school and shift: `S01` is school S01's morning programme, `S01-PM` its afternoon one
(73 schools, 104 entries). `grades` has a key for every entry grade the programme offers (`2`
Preschool 1, `3` Preschool 2). `seats` are the regular seats offered in the pilot (real); `kind` is 0
for a morning programme, 1 for an afternoon programme whose school also runs a morning one in that
grade, 2 for an afternoon-only offer. `x` are the school's first three principal components of the
ten imagery attributes, standardised, as the model enters them. `xi_band` is the quintile of the
school's estimated effect among the 73 in-market schools (1 = least desirable fifth, 5 = most), one
band per school; `xi` is the value the simulator uses for it, the band's expected value under
N(0, σ_ξ²) with the paper's σ_ξ. Coordinates are real (school locations are public facts); ids are
anonymised and stable across files. September's ids are kept; schools new to the December market are
numbered after them.

## `applicants_g2.json`, `applicants_g3.json`
```
{ "grade": 2, "name": "Preschool 1",
  "params": { "model": ..., "lam": 0.5945, "sxi": 0.1076, "seps": 0.2088, "sgam": 0.7232, "sth": 0.5377,
              "kappa": 0.1665, "mu_twin": -0.5392, "mu_ao": 0.0066, "tau": -0.986,
              "beta_bar": [...], "sd_b": 0.0416, "psi": [...], "pi": [...], "Pi": [[...], [...], [...]],
              "z_mean": [11.3109, 40.4691], "z_sd": [2.2264, 29.8458], "N": 1431, "sib": 0.0636,
              "k": 1.061, "s_g": 0.05877 },
  "aware": null,
  "schools": ["S01", "S03", ...],                        # the programmes of this grade, in column order
  "applicants": [ { "id": "g2-0001", "lat": ..., "lon": ..., "K": 1, "M": 72, "sib": null,
                    "rol": ["S41-PM"], "w": 0.4872, "th": 0.6195, "b": -0.0271, "ses": 8.86, "nbi": 50.3,
                    "u": [ ...one value per programme in `schools` order... ] } ] }
```
The synthetic families of one grade (1,431 in Preschool 1, 1,522 in Preschool 2). `params` are the
paper's estimates, Table 3 of the December 2026 revision: posterior means pooled over its four
chains, at four decimals. `lam` is the sibling premium λ; `sxi`, `seps` the standard deviations of
school effects σ_ξ and idiosyncratic taste σ_ε; `sgam` the spread σ_w of the distaste for travel;
`sth` the spread σ_θ of the taste for afternoon programmes and `kappa` κ its loading on an
afternoon-only offer; `mu_twin`, `mu_ao` the afternoon penalties and `tau` the Preschool 2 shift;
`beta_bar`, `sd_b` the mean valuation of the three imagery components and the spread of the first;
`psi`, `pi`, `Pi` how neighbourhood schooling and poverty `z` shift the distaste for travel, the
afternoon taste and the imagery valuations; `z_mean`, `z_sd` standardise `z`; `sib` is the sibling
rate; `k` the straight-line travel-cost scale (below) and `s_g` the paper's walking-route scale it
replaces. `aware: null` means every family considers every programme of its grade, the paper's
convention.

Per family: a synthetic home (drawn uniformly inside a cell of the density grid and kept more than
2 m from every real home); `K`, the length of its list; `M`, the number of programmes it considered
(all of them); `sib`, the school where a sibling is enrolled (its priority and premium hold at both
shifts), or `null`; `rol`, the list it submitted, best first; `w`, `th`, `b`, its standardised
distaste for travel, its afternoon taste and its valuation of the first imagery component; `ses`,
`nbi`, the mean adult schooling and poverty rate of the census blocks in its 300 m cell, where those
are published (see below); and `u`, its utility for every programme, from which the browser engine
recovers the idiosyncratic ε and re-scales the parameters without a random-number generator:

    u_ij = xi_s + pen_j + x_s'(Pi z_i + b_i e1) − exp(g_i) · log(1 + k d_ij) + lam · S_is + th_i · a_j + eps_ij
    g_i = psi'z_i + sgam · w_i,   pen_j = mu_twin [kind 1] + mu_ao [kind 2] + tau [Preschool 2],
    a_j = [kind 1] + kappa [kind 2],   z_i = standardised (ses, nbi), 0 where not published

The cost `log(1 + k d)` replaces the paper's `log(1 + s_g w)` on walking-route kilometres `w` with a
curve on straight-line kilometres `d`, `k` fitted per grade on the real home–programme pairs within
3 km (residual SD 0.07).

## `home_density_cells.json`
```
{ "meta": { "cell_m": 300.0, "min_count": 5, "count_rounding": 5, "ses": "...", "nbi": "...", ... },
  "grids": { "0": [ { "lat": ..., "lon": ..., "n": 40, "ses": 10.65, "nbi": 22.3 }, ... ] } }
```
The 300 m grid of the estimation sample's homes (both entry grades) from which synthetic homes are
drawn: cell centres and counts, cells with fewer than `min_count` households removed (224 cells,
covering 78% of the sample). `n` is rounded to the nearest five (`count_rounding`), so the file cannot be
subtracted from an earlier version's to read off one household; the homes were drawn from the exact counts. `grids["0"]` is the single pooled grid. `ses` is the mean years of
schooling among adults 25+ and `nbi` the mean poverty rate (unmet basic needs, %) in the census
blocks of that cell's real households, the paper's two neighbourhood measures; they appear only on
cells where at least `min_count` households carry them, so each is an aggregate of an aggregate.
Each synthetic family's `ses` and `nbi` are the values of the cell it was drawn from.

## `calibration.json`
Synthetic-market moments beside their paper targets: `pooled` (the two grades) and `per_grade`
(`dc` distance rule, `da` deferred acceptance, `sic` benchmark, `ttc`: `listed`, `first`, `km`,
`utility`, `assigned`; plus `recovered_share`, `gain_da_over_dc`, `incidence`, `quartile_gain` by
neighbourhood schooling, `nearest_first` (by school), `afternoon_first`,
`median_extra_km_nonnearest`, nearest-school distance percentiles), `targets` (the paper's numbers
and the estimation sample's descriptives, with their `source`), and the generator settings
(`draws`, `seed`, `cost`, `grid`). Rendered on `calibration/`.

## `hero_lines.json`
One lottery draw of both rules over the two grades, sampled for the landing page's picture (written
by `tools/make_hero.mjs`).

## `school_attributes.json`
```
{ "grades": [2, 3], "seats": ..., "attributes": [ ...ten names... ], "encoding": {...}, "booleans": [...], "note": ...,
  "model": { "kind": ..., "n": 73, "r2": 0.368, "r2_loo": 0.132, "within1": 0.726, "coef": {...} },
  "schools": [ { "id": "S01", "canton": "Manta", "seats": 55, "band": 2, "raw": {...}, "z": {...},
                 "planner": { "loo": 2.67, "band": 3 } } ] }
```
The ten imagery-derived attributes the paper measures for each of the 73 in-market entry-grade
schools (raw values and within-market z-scores; categorical attributes on the documented ordinal
scales in `encoding`), the school's desirability band (as in `schools.json`), its regular seats over
both entry grades and both shifts, and the "planner model": an OLS of the band on the ten
standardised attributes, with its leave-one-out prediction per school. Derived values only; the
imagery itself is not redistributed.

## `survey_aggregates.json`
```
{ "meta": { "respondents": 1873, "completed": 1517, "applicants": 3984, "min_cell": 5, "min_base": 20, ... },
  "groups": { "all|all": {...}, "one|g2": {...}, ... }, "calibration": [...], "outcomes": [...], "representativeness": [...] }
```
Tabulations of the pre-results parent survey for twelve groups, keyed `lens|grade` with lens in
`all` / `one` (listed one school) / `multi` (two or more) and grade in `all` / `g2` / `g3` / `g4`.
Each group carries `n`, `finished`, and — when the group has at least `min_base` respondents —
`list_length`, `reasons`, `know_unlisted`, `know_listed`, `beliefs`, `satisfaction`, `extended`.
Every published cell is `{ "n": count, "pct": share }`; a cell whose count would fall between 1 and
`min_cell − 1` is published as `{ "n": null, "pct": null }`. `calibration` and `outcomes` link
stated beliefs to the realised assignment (all matched respondents); `representativeness` is the
online appendix's surveyed-vs-not table.

## `school_characteristics.csv`
One row per school in the Manta market (114 schools; `inmarket` flags the 80 with in-market
programs): `point_id` (the paper's numeric school id), `name`, `amie`, `lon`, `lat`, and for each
imagery-derived attribute four columns, `<attribute>`, `<attribute>__confidence`,
`<attribute>__source` (`footprint`, `ndvi`, `street`, `satellite`, `both`) and `<attribute>__date`
(capture date of the imagery read). The ten attributes the paper uses are `building_footprint_m2`,
`building_count`, `built_up_density`, `greenery_ndvi_mean`, `open_recreation_space`,
`building_condition`, `sidewalk_quality`, `road_pavement`, `street_safety_cues` and
`visible_commercial_activity`; `green_space_present` and `surrounding_landuse` are measured but
unused. Footprint attributes come from Overture building footprints, greenery from Sentinel-2 NDVI,
the rest from LLM coding of street-level and satellite imagery. Derived values only; the imagery is
not redistributed, and the per-school application counts in the source table are omitted. Unlike
`school_attributes.json`, schools are named, not anonymised: locations are public facts and no
desirability measure is attached here.

## `school_image_embeddings.csv`
`school_id` (as `point_id` above), `n_photos` (six per school) and `img_pc1` … `img_pc8`: the
standardised principal components of per-school mean CLIP ViT-B/32 image features over the
school's facade and interior photographs, for the 107 schools with photographs. These are the
image embeddings the paper sets beside the ten attributes.

## `school_characteristics_codebook.yaml`
The codebook the extraction pipeline ran against: each attribute's source, method, radius, type,
allowed values and, for the coded attributes, the prompt and extraction hints.

## Regenerating
In the research repository: `make_synthetic_manta_v5.py` (schools, applicants, grid, calibration;
`make_synthetic_manta.py` is the September generator, kept for the record),
`make_school_attributes.py`, `make_survey_aggregates.py`; then `check_site_data.py` must print
`RESULT: CLEAN`; then copy to this directory and run `node engine/test_engine.mjs`. Details in
`HANDOFF.md` §2.
