/** A bike's looks, the only thing that differs between riders' bikes (bikes.ts): two colours, the
 *  pattern between them, and the finish. Every rider rides the same bike. */
export type BikePattern = "none" | "stripe" | "twotone" | "fade" | "speckle" | "checker";
export interface BikeAppearance {
  /** The frame. */
  primary: string;
  /** The pattern's second colour, and the lettering's. */
  secondary: string;
  /** none: the primary only; stripe: a band across the frame; twotone: the rear triangle and fork
   *  in the secondary; fade: primary at the front to secondary at the back; speckle: splatter of the
   *  secondary, thickening toward the back; checker: a band of checks across the frame. */
  pattern: BikePattern;
  finish: "gloss" | "satin" | "matte";
}
export const BIKE_PATTERNS: readonly { id: BikePattern; name: string }[] = [
  { id: "none", name: "None" }, { id: "stripe", name: "Stripe" }, { id: "twotone", name: "Two-tone" }, { id: "fade", name: "Fade" },
  { id: "speckle", name: "Speckle" }, { id: "checker", name: "Checker" },
];
export const BIKE_APPEARANCE_PRESETS: readonly { id: string; name: string; style: BikeAppearance }[] = [
  { id: "signal", name: "Signal Red", style: { primary: "#d93238", secondary: "#f5eee0", pattern: "stripe", finish: "gloss" } },
  { id: "porcelain", name: "Porcelain", style: { primary: "#ece8df", secondary: "#22384a", pattern: "none", finish: "satin" } },
  { id: "glacier", name: "Glacier", style: { primary: "#329c99", secondary: "#e9eee0", pattern: "twotone", finish: "gloss" } },
  { id: "graphite", name: "Graphite Brass", style: { primary: "#29333f", secondary: "#d1b475", pattern: "fade", finish: "satin" } },
  { id: "ultramarine", name: "Ultramarine", style: { primary: "#2652c5", secondary: "#edf0e8", pattern: "stripe", finish: "gloss" } },
  { id: "racing", name: "British Racing", style: { primary: "#184d39", secondary: "#dbcba0", pattern: "none", finish: "gloss" } },
  { id: "sunset", name: "Sunset", style: { primary: "#f0c93a", secondary: "#d9462f", pattern: "fade", finish: "gloss" } },
  { id: "stealth", name: "Stealth", style: { primary: "#1b1f24", secondary: "#3c434c", pattern: "twotone", finish: "matte" } },
  { id: "night-speckle", name: "Night Speckle", style: { primary: "#1a1d22", secondary: "#f2efe6", pattern: "speckle", finish: "matte" } },
  { id: "cafe-checker", name: "Café Checker", style: { primary: "#f1ece0", secondary: "#1c1e22", pattern: "checker", finish: "gloss" } },
];
export const DEFAULT_BIKE_APPEARANCE = BIKE_APPEARANCE_PRESETS[0].style;

const PATTERNS: readonly string[] = BIKE_PATTERNS.map(p => p.id);
/** Earlier liveries' patterns: the clean frame, the team panels, the exposed carbon. */
const LEGACY_PATTERN: Record<string, BikePattern> = { solid: "none", race: "stripe", carbon: "twotone" };

/** A valid look from anything stored or sent (an earlier livery's {paint, accent} included). */
export function normalizeBikeAppearance(value: unknown, fallback: BikeAppearance = DEFAULT_BIKE_APPEARANCE): BikeAppearance {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const hex = (v: unknown) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : undefined;
  const pattern = typeof source.pattern === "string" ? PATTERNS.includes(source.pattern) ? source.pattern as BikePattern : LEGACY_PATTERN[source.pattern] : undefined;
  return {
    primary: hex(source.primary) ?? hex(source.paint) ?? fallback.primary,
    secondary: hex(source.secondary) ?? hex(source.accent) ?? fallback.secondary,
    pattern: pattern ?? fallback.pattern,
    finish: source.finish === "gloss" || source.finish === "satin" || source.finish === "matte" ? source.finish : fallback.finish,
  };
}
export function bikeAppearanceEquals(a: BikeAppearance, b: BikeAppearance): boolean {
  return a.primary === b.primary && a.secondary === b.secondary && a.pattern === b.pattern && a.finish === b.finish;
}
