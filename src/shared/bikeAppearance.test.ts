import { expect, test } from "bun:test";
import { BIKE_APPEARANCE_PRESETS, DEFAULT_BIKE_APPEARANCE, bikeAppearanceEquals, normalizeBikeAppearance } from "./bikeAppearance";

test("a look is two colours, a pattern and a finish; anything else falls back", () => {
  for (const preset of BIKE_APPEARANCE_PRESETS) expect(bikeAppearanceEquals(preset.style, normalizeBikeAppearance(preset.style))).toBe(true);
  expect(normalizeBikeAppearance({ primary: "#AABBCC", secondary: "url(nope)", finish: "fast", pattern: "fade", mass: 0 }))
    .toEqual({ ...DEFAULT_BIKE_APPEARANCE, primary: "#aabbcc", pattern: "fade" });
  expect(normalizeBikeAppearance(null)).toEqual(DEFAULT_BIKE_APPEARANCE);
  expect(normalizeBikeAppearance([], BIKE_APPEARANCE_PRESETS[2].style)).toEqual(BIKE_APPEARANCE_PRESETS[2].style);
});

test("an earlier livery keeps its colours: paint is the primary, accent the secondary, its pattern the nearest", () => {
  expect(normalizeBikeAppearance({ paint: "#13ab89", accent: "#abc123", finish: "matte", pattern: "carbon" }))
    .toEqual({ primary: "#13ab89", secondary: "#abc123", finish: "matte", pattern: "twotone" });
  expect(normalizeBikeAppearance({ paint: "#d93238", accent: "#f5eee0", finish: "gloss", pattern: "race" }).pattern).toBe("stripe");
  expect(normalizeBikeAppearance({ paint: "#ece8df", accent: "#22384a", finish: "satin", pattern: "solid" }).pattern).toBe("none");
});
