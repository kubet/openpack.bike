// The Poly Haven textures of the road's surfaces (Road.tsx draws them; the asset proxy, biomes.ts,
// fetches only the game's own: these and the biomes').
export const SURFACE_TEXTURES = {
  tarmac: "aerial_asphalt_01",
  dirt: "terrain_red_01",
  cobble: "cobblestone_floor_08",
  mud: "aerial_mud_1",
  sand: "terrain_red_01",
  paver: "brick_pavement",
  gravel: "cobblestone_05",
} as const;
