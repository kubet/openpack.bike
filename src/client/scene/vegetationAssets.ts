/** Tree species, shrubs and grass after the reference sheet's TREES, HEDGES / PLANTERS and
 *  GRASS / PLANTS rows (`ref2.png`): faceted lumps and spindles, every facet its own tone, merged by
 *  `worldAssetGeometry` into one instanced draw per kind. The round broadleaf and the street tree
 *  stay in `worldAssets.ts`. Species that differ only in proportion and tone (the smaller rounded
 *  tree, the garden thuja) are instances of these with their own scale and tint (`species.ts`), so
 *  they cost no draw of their own. y up from the ground (`worldAssetGeometry` grounds the lowest point). */
import * as THREE from "three";
import type { WorldAssetKind } from "../../terrain/scatter/worldScatter";

export type VegetationAssetKind = Extract<WorldAssetKind, "poplar" | "autumnTree" | "blossomTree" | "grass" | "bush">;
export const VEGETATION_ASSETS: readonly VegetationAssetKind[] = ["poplar", "autumnTree", "blossomTree", "grass", "bush"];
export const isVegetationAsset = (kind: WorldAssetKind): kind is VegetationAssetKind => (VEGETATION_ASSETS as readonly string[]).includes(kind);
/** Kinds drawn near the camera only (bushes, grass), and those that cast shadows (trees; bushes
 *  number in the thousands in woods and would fill the shadow pass). */
export const VEGETATION_NEAR_ONLY: ReadonlySet<WorldAssetKind> = new Set<WorldAssetKind>(["grass", "bush"]);
export const VEGETATION_SHADOWS: ReadonlySet<WorldAssetKind> = new Set<WorldAssetKind>(["poplar", "autumnTree", "blossomTree"]);

// Palette (sRGB) from the reference crops: bark, the cypress's dark green, autumn orange,
// blossom pink, the planter shrub's green.
const BARK = 0x6b5641, BARK_DARK = 0x57463a;
const AUTUMN = [0xd98a32, 0xe3953a, 0xcd782b, 0xeca545, 0xf2b44f], AUTUMN_LIGHT = 0xf7cb62;
const BLOSSOM = [0xd98fc0, 0xe6a2cc, 0xd287b9, 0xefb3d3, 0xf5c2da], BLOSSOM_LIGHT = 0xfbd6e3;
const CYPRESS = 0x447f40, CYPRESS_LIGHT = 0x7fae55;
const SHRUB = 0x5a9336, SHRUB_LIGHT = 0xa9c84c;

/** Deterministic noise in [0, 1) for facet tones and vertex nudges. */
const noise = (n: number) => Math.abs(Math.sin(n * 12.9898 + 4.1414) * 43758.5453) % 1;

/** Flat facets, each its own tone of `hex` (±12 %), about a third lifted toward `light`, so a
 *  crown reads as leaves catching the sun rather than one plastic blob (as `worldAssets` foliage). */
function facets(geometry: THREE.BufferGeometry, hex: number, light: number, seed: number): THREE.BufferGeometry {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  if (flat !== geometry) geometry.dispose();
  flat.deleteAttribute("uv"); flat.deleteAttribute("normal"); flat.computeVertexNormals();
  const base = new THREE.Color(hex), lit = new THREE.Color(light), c = new THREE.Color(), values = new Float32Array(flat.attributes.position.count * 3);
  for (let f = 0; f < values.length / 9; f++) {
    const r = noise(f + 1 + seed * 7.31);
    c.copy(base).lerp(lit, r > .68 ? (r - .68) * 1.1 : 0).multiplyScalar(.88 + r * .24);
    for (let v = 0; v < 3; v++) values.set([c.r, c.g, c.b], f * 9 + v * 3);
  }
  flat.setAttribute("color", new THREE.BufferAttribute(values, 3)); return flat;
}
function painted(geometry: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  if (flat !== geometry) geometry.dispose();
  flat.deleteAttribute("uv");
  const c = new THREE.Color(hex), values = new Float32Array(flat.attributes.position.count * 3);
  for (let i = 0; i < values.length; i += 3) values.set([c.r, c.g, c.b], i);
  flat.setAttribute("color", new THREE.BufferAttribute(values, 3)); return flat;
}
/** A branch or trunk from (x0, y0, z0) to (x1, y1, z1), tapering from r0 to r1, open-ended. */
function limb(parts: THREE.BufferGeometry[], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r0: number, r1: number, sides: number, hex: number) {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, len = Math.hypot(dx, dy, dz), g = new THREE.CylinderGeometry(r1, r0, len, sides, 1, true);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len)));
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); parts.push(painted(g, hex));
}
/** A leafy lump: an icosahedron with each corner nudged in or out (shared corners move together,
 *  so no cracks), stretched to (sx, sy, sz). */
function lump(parts: THREE.BufferGeometry[], r: number, detail: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, light: number, seed: number) {
  const g = new THREE.IcosahedronGeometry(r, detail), p = g.attributes.position;
  g.rotateY(seed * 1.7); g.rotateX(seed * .37);
  for (let i = 0; i < p.count; i++) {
    const X = p.getX(i), Y = p.getY(i), Z = p.getZ(i), k = 1 + .13 * Math.sin(X * 4.1 / r + seed) * Math.cos(Z * 3.7 / r - Y * 2.3 / r + seed * 1.3);
    p.setXYZ(i, X * k * sx, Y * k * sy, Z * k * sz);
  }
  g.translate(x, y, z); parts.push(facets(g, hex, light, seed));
}
/** A rounded crown of lumps: a core ellipsoid (half width w, half height h, centred at y) with
 *  `n` smaller lumps round its shell (golden-angle spiral), as the reference's bumpy crowns. */
function crown(parts: THREE.BufferGeometry[], low: boolean, y: number, w: number, h: number, n: number, lumpR: number, palette: number[], light: number, seed: number) {
  if (low) { lump(parts, 1, 0, 0, y, 0, w * .95, h * .95, w * .95, palette[0], light, seed); return; }
  lump(parts, 1, 1, 0, y, 0, w * .88, h * .88, w * .88, palette[0], light, seed);
  for (let i = 0; i < n; i++) {
    const t = (i + .5) / n, v = 1 - 2 * Math.min(.93, Math.max(.07, t * .92 + .04)), a = i * 2.39996 + seed, ring = Math.sqrt(1 - v * v);
    const lx = Math.cos(a) * ring * w * .64, ly = y + v * h * .64, lz = Math.sin(a) * ring * w * .64, s = lumpR * (.85 + noise(i + seed) * .3);
    lump(parts, s, 0, lx, ly, lz, 1, .92, 1, palette[1 + (i % (palette.length - 1))], light, seed + i * 3.3);
  }
}
/** A spindle (conifer, cypress): rings of `sides` corners, each ring turned half a step so the
 *  flanks break into triangles; radius rising from `bottom` of `radius` at the base to full at
 *  `peak` (0–1 up the height), then tapering to a point. Corners nudged ±8 %. */
function spindle(parts: THREE.BufferGeometry[], y0: number, height: number, radius: number, bottom: number, peak: number, sides: number, rings: number, hex: number, light: number, seed: number) {
  const pos: number[] = [], ringAt: number[][][] = [];
  for (let k = 0; k < rings; k++) {
    const t = k / rings, shape = t < peak ? bottom + (1 - bottom) * Math.sin(Math.PI / 2 * t / peak) : Math.pow((1 - t) / (1 - peak), .8), ring: number[][] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i + (k % 2) * .5) / sides * Math.PI * 2 + seed, r = radius * shape * (.92 + noise(k * 13 + i + seed) * .16);
      ring.push([Math.cos(a) * r, y0 + t * height, Math.sin(a) * r]);
    }
    ringAt.push(ring);
  }
  const tri = (a: number[], b: number[], c: number[]) => pos.push(...a, ...b, ...c);
  const top = [0, y0 + height, 0], foot = [0, y0 - radius * bottom * .25, 0];
  for (let i = 0; i < sides; i++) tri(foot, ringAt[0][i], ringAt[0][(i + 1) % sides]);
  for (let k = 0; k + 1 < rings; k++) {
    const A = ringAt[k], B = ringAt[k + 1], odd = k % 2;
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      // Staggered rings: a zig-zag of triangles between them.
      if (!odd) { tri(A[i], B[i], A[j]); tri(A[j], B[i], B[j]); } else { tri(A[i], B[i], B[j]); tri(A[i], B[j], A[j]); }
    }
  }
  const last = ringAt[rings - 1];
  for (let i = 0; i < sides; i++) tri(last[i], top, last[(i + 1) % sides]);
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  parts.push(facets(g, hex, light, seed));
}
/** Blades as thin double-sided triangles fading from `base` at the foot to `tip`. */
function fan(parts: THREE.BufferGeometry[], list: { a: number; r: number; h: number; w: number; lean: number }[], base: number, tip: number) {
  const pos: number[] = [], col: number[] = [], c0 = new THREE.Color(base), c1 = new THREE.Color(tip);
  const tri = (p: number[][], c: THREE.Color[]) => { for (const order of [[0, 1, 2], [2, 1, 0]]) for (const k of order) { pos.push(...p[k]); col.push(c[k].r, c[k].g, c[k].b); } };
  for (const b of list) {
    const ux = Math.cos(b.a), uz = Math.sin(b.a), x = ux * b.r, z = uz * b.r, px = -uz * b.w, pz = ux * b.w;
    tri([[x - px, 0, z - pz], [x + px, 0, z + pz], [x + ux * b.lean, b.h, z + uz * b.lean]], [c0, c0, c1]);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals();
  parts.push(g);
}
/** Trunk with forked branches into a crown at `fork` (m); `spread` sets how far the forks reach. */
function trunk(parts: THREE.BufferGeometry[], low: boolean, height: number, r: number, fork: number, spread: number, forks: number, hex = BARK) {
  limb(parts, 0, 0, 0, 0, height, 0, r, r * .6, low ? 4 : 5, hex);
  if (!low) for (let i = 0; i < forks; i++) {
    const a = i * 2.2 + .6;
    limb(parts, 0, fork, 0, Math.cos(a) * spread, fork + spread * 1.1, Math.sin(a) * spread, r * .55, r * .3, 4, hex);
  }
}

/** Primitives of one vegetation asset, near (`low` false) or the distant silhouette. */
export function vegetationParts(kind: VegetationAssetKind, low: boolean): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [];
  if (kind === "autumnTree") {
    // Autumn accent: a fuller round crown in orange, some facets turning yellow.
    trunk(parts, low, 2.7, .14, 1.7, .6, 3);
    crown(parts, low, 4.5, 2.0, 2.4, 12, .95, AUTUMN, AUTUMN_LIGHT, 9);
  } else if (kind === "blossomTree") {
    // Blossom accent: a short trunk forking low into a wide, flat-bottomed crown of many small pink lumps.
    trunk(parts, low, 2.3, .14, 1.5, .85, 3, BARK_DARK);
    crown(parts, low, 4.0, 2.5, 1.9, 14, .85, BLOSSOM, BLOSSOM_LIGHT, 13);
  } else if (kind === "poplar") {
    // Lombardy poplar or cypress (the reference's tall narrow tree): a dark-green spindle, widest a
    // third of the way up, on a short trunk; the windbreak and avenue tree of flat farmland. Short,
    // squat and lighter it is the reference's small conifer, the garden thuja (`species.ts` THUJA).
    limb(parts, 0, 0, 0, 0, 1.3, 0, .15, .1, low ? 4 : 5, BARK);
    spindle(parts, .9, 9.6, 1.05, .55, .32, low ? 5 : 7, low ? 4 : 7, CYPRESS, CYPRESS_LIGHT, 7);
  } else if (kind === "bush") {
    // Shrub (reference HEDGES / PLANTERS): a round faceted lump, the planter shrub's shape; garden
    // shrubs, park beds, hedgerows and the understorey alike.
    lump(parts, .62, low ? 0 : 1, 0, .5, 0, 1.08, .82, 1, SHRUB, SHRUB_LIGHT, 2);
  } else {
    // Grass clump (reference GRASS / PLANTS): slim blades arching out, dark at the foot, light at the tip.
    fan(parts, Array.from({ length: 9 }, (_, i) => ({ a: i * 2.39996 + .2, r: .04 + (i % 3) * .03, h: .42 + ((i * 7) % 5) * .07, w: .045, lean: .12 + (i % 4) * .05 })), 0x4c762c, 0xb2c957);
  }
  return parts;
}
