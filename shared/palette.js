// palette.js — the colours every map on the site shares, and the words and keys that explain them.
// Rule hues belong to the rules and to the families and lines they produce, nothing else. Schools sit
// outside the hue channel: a neutral disc with a dark ring whose shade is the desirability band, light
// (band 1, least desirable) to dark (band 5, most). The paper's viridis bands used to double as rule
// colours here (band 3 was deferred acceptance's teal, band 4 the benchmark's green); they no longer do.

export const RULE = { dc: "#7b3294", da: "#21918c", sic: "#5ec962" };
// The same rules as text, or as the colour of a small control: each reads at 4.5:1 or better on white,
// which the teal (3.8:1) and the green (2.1:1) do not. The hues themselves stay on maps, fills and lines.
export const RULE_TEXT = { dc: "#7b3294", da: "#17706c", sic: "#2f7d32" };
// Anything that is not a rule (a primary button, an accent, a highlight) is ink, never a rule hue.
export const INK = "#1a1a1a";
// Bars, bands and stacks that are not about a rule are slate, dark to light: white text reads on the
// dark and the mid shade (11:1, 4.5:1), ink on the light.
export const SLATE = { dark: "#2f3e4c", mid: "#6b7885", light: "#d5dbe1" };
// A family's gain from acting on preferences is blue and a loss brown: red stays with the families no
// rule places, and the rule hues with the rules.
export const GAIN = "#2166ac", LOSS = "#8c510a";
// shared/tokens.css carries the same values for stylesheets; tools/verify_site.py checks they agree.
export const UNPLACED = "#e41a1c";
export const BAND_FILL = ["#f2f2f2", "#cfcfcf", "#a3a3a3", "#6e6e6e", "#383838"];
export const SCHOOL_STROKE = "#1f1f1f";
export const bandFill = band => BAND_FILL[Math.min(5, Math.max(1, band)) - 1];

// The band in words, for tooltips, tables and screen readers. `t` is the page's translator.
export const bandWords = (t, b) => t("leg.band.of", "desirability band {b} of 5", { b });
export const bandShort = (t, b) => t("leg.band.short", "{b} of 5", { b });

const disc = fill => `<i aria-hidden="true" style="display:inline-block;width:10px;height:10px;border-radius:50%;` +
  `background:${fill};border:1px solid ${SCHOOL_STROKE};margin:0 1px;vertical-align:-1px"></i>`;

// The school key: size for seats, and the five shades of the band labelled at both ends.
export function bandScale(t) {
  return `<span class=bandscale role="img" aria-label="${t("leg.band.aria", "Schools are sized by seats and shaded by desirability band, from band 1, the lightest and least desirable, to band 5, the darkest and most desirable.")}">` +
    `${t("leg.band.school", "school (size = seats), desirability band")} 1 ${BAND_FILL.map(disc).join("")} 5</span>`;
}
