// Island shaping — push elevation DOWN at the map edges so terrain
// generated everywhere fades into water as you approach the boundary.
// Three classic distance functions (Red Blob's recommendations):
//
//   square_bump  — d = 1 - (1-nx²)(1-nz²)   square island filling map
//   euclidean²   — d = min(1, (nx²+nz²)/√2) round island, embeddable
//   radial       — d = min(1, hypot(nx, nz)) plain circular falloff
//
// Each returns d ∈ [0, 1]: 0 at the centre, 1 at the boundary. The
// height function applies `h -= d * edgeDrop * strength`.

export type IslandMode = "none" | "square_bump" | "euclidean" | "radial";

export interface IslandSpec {
  mode: IslandMode;
  /** 0 = no effect, 1 = full effect. */
  strength: number;
  /**
   * World-space "map radius". Coordinates beyond this are clamped to
   * d = 1. For an infinite world set this very high to disable; for a
   * finite map set it to the half-extent in world units.
   */
  mapRadius: number;
  /**
   * How much to subtract from elevation at d=1 (the map edge).
   * In the same units as TerrainGen's height output.
   */
  edgeDrop: number;
}

export function islandDistance(x: number, z: number, spec: IslandSpec): number {
  if (spec.mode === "none" || spec.strength <= 0) return 0;
  const r = spec.mapRadius || 1;
  const nx = x / r;
  const nz = z / r;
  switch (spec.mode) {
    case "square_bump": {
      const d = 1 - (1 - nx * nx) * (1 - nz * nz);
      return Math.max(0, Math.min(1, d));
    }
    case "euclidean": {
      const d = (nx * nx + nz * nz) / Math.SQRT2;
      return Math.max(0, Math.min(1, d));
    }
    case "radial": {
      const d = Math.hypot(nx, nz);
      return Math.max(0, Math.min(1, d));
    }
  }
}
