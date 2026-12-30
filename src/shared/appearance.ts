/** Cosmetic identity, sent on join/change rather than in 20 Hz physics snaps. */
export const APPEARANCE_PARTS = [
  { key: "jersey", label: "Jersey" },
  { key: "shorts", label: "Bib shorts" },
  { key: "accent", label: "Kit accent" },
  { key: "helmet", label: "Helmet shell" },
  { key: "glasses", label: "Glasses frame" },
  { key: "lenses", label: "Lens tint" },
  { key: "gloves", label: "Gloves" },
  { key: "socks", label: "Socks" },
  { key: "shoes", label: "Shoes" },
] as const;

export type AppearancePart = typeof APPEARANCE_PARTS[number]["key"];
export type CyclistAppearance = Record<AppearancePart, string>;
export interface AppearancePreset { id: string; name: string; colors: CyclistAppearance }

export const APPEARANCE_PRESETS: readonly AppearancePreset[] = [
  { id: "carbon", name: "Carbon Racing", colors: { jersey: "#2b3032", shorts: "#232629", accent: "#da343e", helmet: "#282e31", glasses: "#252825", lenses: "#14262b", gloves: "#272e31", socks: "#292c2e", shoes: "#42484b" } },
  { id: "cobalt", name: "Cobalt Club", colors: { jersey: "#2776d7", shorts: "#16243b", accent: "#f2be3a", helmet: "#f3f2ee", glasses: "#f6f2e8", lenses: "#d58b35", gloves: "#18263b", socks: "#edf0ed", shoes: "#edf0ed" } },
  { id: "alpine", name: "Alpine Teal", colors: { jersey: "#147e78", shorts: "#183f3c", accent: "#e8be4a", helmet: "#246f68", glasses: "#ecebdc", lenses: "#5e9faa", gloves: "#233b3b", socks: "#253f3b", shoes: "#e9ede6" } },
  { id: "solar", name: "Solar Leader", colors: { jersey: "#edc72e", shorts: "#282f31", accent: "#1d393f", helmet: "#edc72e", glasses: "#253a40", lenses: "#39869c", gloves: "#293436", socks: "#eee9dc", shoes: "#eee9dc" } },
  { id: "coral", name: "Coral Sprint", colors: { jersey: "#d9564e", shorts: "#412c37", accent: "#f7daba", helmet: "#dc6a60", glasses: "#f0e9e3", lenses: "#936aab", gloves: "#372a32", socks: "#ede6df", shoes: "#583943" } },
  { id: "violet", name: "Violet Circuit", colors: { jersey: "#7658ac", shorts: "#252037", accent: "#dbf17c", helmet: "#b1a3d3", glasses: "#292339", lenses: "#72a7aa", gloves: "#39313e", socks: "#34283f", shoes: "#eae7ef" } },
  { id: "arctic", name: "Arctic Line", colors: { jersey: "#e8eceb", shorts: "#243b48", accent: "#37a7c0", helmet: "#dde5e9", glasses: "#2f4453", lenses: "#428ead", gloves: "#d9e5e8", socks: "#e9eeef", shoes: "#e9eeef" } },
  { id: "forest", name: "Forest Classic", colors: { jersey: "#3f7250", shorts: "#263829", accent: "#d8a961", helmet: "#c3b38b", glasses: "#3f3e32", lenses: "#aa7838", gloves: "#3b3d32", socks: "#e5ded0", shoes: "#403d32" } },
];
export const DEFAULT_APPEARANCE = APPEARANCE_PRESETS[0].colors;

export function normalizeAppearance(value: unknown, fallback: CyclistAppearance = DEFAULT_APPEARANCE): CyclistAppearance {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return Object.fromEntries(APPEARANCE_PARTS.map(({ key }) => {
    const color = source[key];
    return [key, typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : fallback[key]];
  })) as CyclistAppearance;
}

export function appearanceEquals(a: CyclistAppearance, b: CyclistAppearance): boolean {
  return APPEARANCE_PARTS.every(({ key }) => a[key] === b[key]);
}

/** Stable fallback for peers that have no saved look; avoid an all-black pack. */
export function appearanceForSeed(seed: string): CyclistAppearance {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return { ...APPEARANCE_PRESETS[1 + (hash >>> 0) % (APPEARANCE_PRESETS.length - 1)].colors };
}

/** A segment jersey's kit over the rider's own (the sprint's green; the climber's white with red,
 *  as near polka dots as flat colour gets), the same object for the same look (a render's
 *  materials stay put). */
export const JERSEY_COLORS = { sprint: { jersey: "#1f9a4b", accent: "#f4f2ea" }, kom: { jersey: "#f4f1ea", accent: "#d6263a" } } as const;
const jerseyKits = new WeakMap<CyclistAppearance, Map<keyof typeof JERSEY_COLORS, CyclistAppearance>>();
export function jerseyKit(look: CyclistAppearance, jersey: keyof typeof JERSEY_COLORS | null | undefined): CyclistAppearance {
  if (!jersey) return look;
  let kits = jerseyKits.get(look);
  if (!kits) jerseyKits.set(look, kits = new Map());
  let kit = kits.get(jersey);
  if (!kit) kits.set(jersey, kit = { ...look, ...JERSEY_COLORS[jersey] });
  return kit;
}

export function appearancePreset(value: CyclistAppearance): AppearancePreset | undefined {
  return APPEARANCE_PRESETS.find((preset) => appearanceEquals(preset.colors, value));
}
