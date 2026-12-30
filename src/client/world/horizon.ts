// Distant landscape around the rider on real-terrain routes.
//
// Streamed terrain chunks end 1.5–3 km from the camera. Beyond them a radial grid
// centred on the camera carries the real ground out to the horizon: spacing grows
// with distance, so a ridge 20 km away costs as many vertices as a field 1 km away.
// Mapped land cover colours it near the route; elsewhere slope, altitude and smooth
// noise choose meadow, fields, woods, rock and snow. Worker-safe: no three.js.

import { COVER, CROPS } from "./worldField";
import { AreaKind } from "@shared/routeWorld";

export const HORIZON = { rings: 80, segments: 256, inner: 700, outer: 34000 } as const;

export interface HorizonMesh { positions: Float32Array; colors: Float32Array; normals?: Float32Array }
type Rgb = [number, number, number];

const linear = (c: number) => { const v = c / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const smooth = (t: number) => { const v = Math.max(0, Math.min(1, t)); return v * v * (3 - 2 * v); };
const hash = (a: number, b: number) => { let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };
/** Smooth value noise in [0, 1). */
function noise(x: number, z: number): number {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

const MEADOW = COVER[AreaKind.None], FOREST = COVER[AreaKind.Forest], ROCK = COVER[AreaKind.Rock];
/** Height of a closed forest canopy seen from far away (m). */
export const CANOPY = 15;
const SNOW: Rgb = [236, 239, 242];

/** Unmapped land: woods on slopes and in wooded regions, fields in the lowlands, bare rock and snow up high. */
export function wildColor(x: number, z: number, altitude: number, slope: number): Rgb {
  const region = noise(x / 5200, z / 5200), patch = noise(x / 900 + 17.3, z / 900 - 4.1), crop = noise(x / 380 + 3.7, z / 380 + 9.2);
  let c: Rgb = MEADOW;
  if (region * .6 + patch * .4 + Math.min(.35, slope * .9) > .62) c = FOREST;
  else if (patch < .45) c = mix(CROPS[Math.floor(crop * CROPS.length) % CROPS.length], MEADOW, .3);
  if (slope > .6) c = mix(c, ROCK, smooth((slope - .6) / .4));
  if (altitude > 1800) c = mix(c, ROCK, smooth((altitude - 1800) / 500));
  if (altitude > 2600 && slope < 1) c = mix(c, SNOW, smooth((altitude - 2600) / 300));
  return c;
}

/** Ring radius (m) of ring `i`: geometric from HORIZON.inner to HORIZON.outer. */
export function horizonRadius(i: number): number {
  return HORIZON.inner * (HORIZON.outer / HORIZON.inner) ** (i / (HORIZON.rings - 1));
}

/** Triangles of the radial grid: ring-major vertices, segments wrap around. */
export function horizonIndices(): Uint32Array {
  const { rings, segments } = HORIZON, out = new Uint32Array((rings - 1) * segments * 6);
  let k = 0;
  for (let i = 0; i + 1 < rings; i++) for (let j = 0; j < segments; j++) {
    const a = i * segments + j, b = i * segments + (j + 1) % segments, c = a + segments, d = b + segments;
    // Counter-clockwise seen from above (+y): a → b → c, b → d → c.
    out[k++] = a; out[k++] = b; out[k++] = c; out[k++] = b; out[k++] = d; out[k++] = c;
  }
  return out;
}

/**
 * Sample the landscape around (cx, cz).
 * @param height ground height relative to the route datum, or undefined where no data exists
 * @param cover mapped land-cover colour (sRGB bytes), or null where nothing is mapped
 * @param datum absolute elevation of the route datum, for altitude colouring
 * @param clear where a landmark stands in the woods (its clearing: no canopy over it)
 */
export function buildHorizon(cx: number, cz: number, height: (x: number, z: number) => number | undefined, cover: (x: number, z: number) => Rgb | null, datum: number, clear?: (x: number, z: number) => boolean): HorizonMesh {
  const { rings, segments } = HORIZON, n = rings * segments;
  const positions = new Float32Array(n * 3), colors = new Float32Array(n * 3), radii = Array.from({ length: rings }, (_, i) => horizonRadius(i));
  for (let i = 0; i < rings; i++) for (let j = 0; j < segments; j++) {
    const a = j / segments * Math.PI * 2, x = cx + radii[i] * Math.cos(a), z = cz + radii[i] * Math.sin(a), k = (i * segments + j) * 3;
    // Beyond the data, continue the last known height outward.
    const y = height(x, z) ?? (i ? positions[k - segments * 3 + 1] : 0);
    positions[k] = x; positions[k + 1] = y; positions[k + 2] = z;
  }
  const h = (i: number, j: number) => positions[(i * segments + ((j + segments) % segments)) * 3 + 1];
  const canopy = new Float32Array(n);
  for (let i = 0; i < rings; i++) for (let j = 0; j < segments; j++) {
    const k = (i * segments + j) * 3, x = positions[k], z = positions[k + 2], i0 = Math.max(0, i - 1), i1 = Math.min(rings - 1, i + 1);
    const radial = (h(i1, j) - h(i0, j)) / (radii[i1] - radii[i0]), around = (h(i, j + 1) - h(i, j - 1)) / (2 * radii[i] * Math.PI * 2 / segments);
    let c = cover(x, z) ?? wildColor(x, z, positions[k + 1] + datum, Math.hypot(radial, around));
    // Woods stand on the ground: a canopy with crowns of varying height and tone.
    if (c === FOREST && !clear?.(x, z)) {
      const crowns = noise(x / 160 + 5.1, z / 160 - 2.3);
      canopy[i * segments + j] = CANOPY * (.75 + .5 * crowns);
      c = [c[0] * (.82 + .3 * crowns), c[1] * (.86 + .24 * crowns), c[2] * (.82 + .3 * crowns)];
    }
    colors[k] = linear(c[0]); colors[k + 1] = linear(c[1]); colors[k + 2] = linear(c[2]);
  }
  for (let v = 0; v < n; v++) positions[v * 3 + 1] += canopy[v];
  return { positions, colors, normals: vertexNormals(positions, horizonIndices()) };
}

/** perf: THREE's `computeVertexNormals` for an indexed mesh, the same float steps, here in the
 *  worker: on the main thread it cost a 40k-triangle pass at every horizon recentre. */
export function vertexNormals(positions: Float32Array, index: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3;
    const cbx = positions[c] - positions[b], cby = positions[c + 1] - positions[b + 1], cbz = positions[c + 2] - positions[b + 2];
    const abx = positions[a] - positions[b], aby = positions[a + 1] - positions[b + 1], abz = positions[a + 2] - positions[b + 2];
    const x = cby * abz - cbz * aby, y = cbz * abx - cbx * abz, z = cbx * aby - cby * abx;
    for (const v of [a, b, c]) { normals[v] += x; normals[v + 1] += y; normals[v + 2] += z; }
  }
  for (let v = 0; v < normals.length; v += 3) {
    const x = normals[v], y = normals[v + 1], z = normals[v + 2], k = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    normals[v] = x * k; normals[v + 1] = y * k; normals[v + 2] = z * k;
  }
  return normals;
}
