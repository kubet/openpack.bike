import { describe, expect, test } from "bun:test";
import { APPEARANCE_PARTS, APPEARANCE_PRESETS, DEFAULT_APPEARANCE, JERSEY_COLORS, appearanceForSeed, jerseyKit, normalizeAppearance } from "./appearance";

describe("rider appearance identity", () => {
  test("validates individual colours, canonicalizes hex, and preserves valid siblings", () => {
    const result = normalizeAppearance({ jersey: "#FF21AD", helmet: "invalid", shoes: "#f9f9f9", extra: "discard" }, APPEARANCE_PRESETS[1].colors);
    expect(result.jersey).toBe("#ff21ad");
    expect(result.helmet).toBe(APPEARANCE_PRESETS[1].colors.helmet);
    expect(result.shoes).toBe("#f9f9f9");
    expect(Object.keys(result)).toEqual(APPEARANCE_PARTS.map(({ key }) => key));
    expect(normalizeAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(normalizeAppearance(["#ffffff"])).toEqual(DEFAULT_APPEARANCE);
  });
  test("stable fallback identities give the pack multiple looks without shared mutable presets", () => {
    const colors = Array.from({ length: 40 }, (_, i) => appearanceForSeed(`rider-${i}`));
    expect(new Set(colors.map((look) => look.jersey)).size).toBeGreaterThanOrEqual(6);
    expect(appearanceForSeed("returning-rider")).toEqual(appearanceForSeed("returning-rider"));
    const look = appearanceForSeed("returning-rider");
    look.helmet = "#123456";
    expect(appearanceForSeed("returning-rider").helmet).not.toBe("#123456");
  });
});

test("a segment jersey's kit: its jersey and accent over the rider's own, the same object each time; none, the rider's own", () => {
  const look = appearanceForSeed("leader");
  const sprint = jerseyKit(look, "sprint");
  expect(sprint).toEqual({ ...look, ...JERSEY_COLORS.sprint });
  expect(jerseyKit(look, "sprint")).toBe(sprint);
  expect(jerseyKit(look, "kom").jersey).toBe(JERSEY_COLORS.kom.jersey);
  expect(jerseyKit(look, null)).toBe(look);
  expect(look.jersey).not.toBe(JERSEY_COLORS.sprint.jersey);
});
