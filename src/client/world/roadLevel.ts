// Generated scenery around a road whose heights come from elsewhere (a GPS recording or
// the custom-loop generator). The noise terrain has its own levels, often hundreds of
// metres off the road, which turns the road corridor into a canyon or a causeway. Here the
// terrain's level follows the road: near the road the ground sits at the road's height
// with softened relief, and the terrain's own hills grow back in with distance.
// Worker-safe: no three.js.

export interface RoadPoint { x: number; y: number; z: number }

const CELL = 100;
/** Smoothing of the road level and of the terrain level along it (m). */
const SIGMA = 350;
/** Share of natural relief kept right beside the road, and where full relief returns (m). */
const NEAR_RELIEF = .3, FULL_RELIEF_AT = 600;
/** Ground this close to the road follows its level however lonely that stretch of road is (m), fading
 *  out by NEAR_UNTIL. (By road density alone, a valley road leading to a stack of hairpins counted
 *  as half near, and its ground rose toward the unfitted terrain: a canyon 250 m deep.) */
const NEAR_FULL = 250, NEAR_UNTIL = 650;

export class RoadLevelField {
  private readonly x0: number; private readonly z0: number; private readonly w: number; private readonly h: number;
  private readonly road: Float32Array; private readonly terrain: Float32Array; private readonly weight: Float32Array;
  private readonly offset: number; private readonly typical: number;

  /** `terrain` is the natural ground height; `distance` gives the distance to the road; `nearestRoad`
   *  (for ground colour) the nearest road point's distance and height. */
  constructor(points: readonly RoadPoint[], terrain: (x: number, z: number) => number, private readonly distance: (x: number, z: number) => number,
    private readonly nearestRoad?: (x: number, z: number) => { distance: number; y: number }) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of points) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
    const margin = 4000;
    this.x0 = minX - margin; this.z0 = minZ - margin;
    this.w = Math.ceil((maxX - minX + 2 * margin) / CELL) + 1; this.h = Math.ceil((maxZ - minZ + 2 * margin) / CELL) + 1;
    const cells = this.w * this.h, road = new Float32Array(cells), ground = new Float32Array(cells), weight = new Float32Array(cells);
    // Splat road samples every ~50 m.
    let offsetSum = 0, samples = 0, carry = 0;
    for (let i = 0; i < points.length; i++) {
      if (i) carry += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
      if (i && carry < 50) continue;
      carry = 0;
      const p = points[i], t = terrain(p.x, p.z);
      const cx = Math.round((p.x - this.x0) / CELL), cz = Math.round((p.z - this.z0) / CELL), k = cz * this.w + cx;
      road[k] += p.y; ground[k] += t; weight[k] += 1;
      offsetSum += p.y - t; samples++;
    }
    this.offset = samples ? offsetSum / samples : 0;
    // Normalised convolution: blur the sums and the weights with the same Gaussian.
    const radius = Math.ceil(SIGMA * 3 / CELL), kernel = Array.from({ length: radius * 2 + 1 }, (_, k) => Math.exp(-(((k - radius) * CELL) ** 2) / (2 * SIGMA * SIGMA)));
    const blur = (a: Float32Array) => {
      const tmp = new Float32Array(cells), out = new Float32Array(cells);
      for (let z = 0; z < this.h; z++) for (let x = 0; x < this.w; x++) { let s = 0; for (let k = -radius; k <= radius; k++) { const xx = x + k; if (xx >= 0 && xx < this.w) s += a[z * this.w + xx] * kernel[k + radius]; } tmp[z * this.w + x] = s; }
      for (let z = 0; z < this.h; z++) for (let x = 0; x < this.w; x++) { let s = 0; for (let k = -radius; k <= radius; k++) { const zz = z + k; if (zz >= 0 && zz < this.h) s += tmp[zz * this.w + x] * kernel[k + radius]; } out[z * this.w + x] = s; }
      return out;
    };
    this.road = blur(road); this.terrain = blur(ground); this.weight = blur(weight);
    // Weight found right on a road: the reference for "near the road".
    let sum = 0, count = 0;
    for (const p of points.filter((_, i) => i % 25 === 0)) { sum += this.sample(this.weight, p.x, p.z); count++; }
    this.typical = count ? sum / count : 1;
  }

  private sample(a: Float32Array, x: number, z: number): number {
    const fx = Math.max(0, Math.min(this.w - 1.001, (x - this.x0) / CELL)), fz = Math.max(0, Math.min(this.h - 1.001, (z - this.z0) / CELL));
    const ix = Math.floor(fx), iz = Math.floor(fz), u = fx - ix, v = fz - iz, k = iz * this.w + ix;
    return (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + this.w] * (1 - u) + a[k + this.w + 1] * u) * v;
  }

  /** How much the road's level holds at (x, z): 1 near any road, by the road's density or its
   *  distance, whichever says nearer; 0 far away. */
  private nearness(x: number, z: number, w: number, distance?: number): number {
    const byWeight = Math.min(1, w / (this.typical * .5));
    if (byWeight >= 1) return 1;
    const t = Math.max(0, Math.min(1, ((distance ?? this.distance(x, z)) - NEAR_FULL) / (NEAR_UNTIL - NEAR_FULL)));
    return Math.max(byWeight, 1 - t * t * (3 - 2 * t));
  }

  /** Height to choose ground colour by (the terrain palette's own frame): the road counts
   *  as a valley floor `floor` metres up, so the ridden corridor stays green and the hills
   *  around take rock and snow by how far they rise above the road. Far away, the natural
   *  terrain height. */
  colorHeight(x: number, z: number, y: number, floor: number): number {
    // Measured from the nearest road's own height, not the smoothed road level: that averages every
    // road within a kilometre, and beside a climb above its valley road (or a stack of hairpins) it
    // sat a hundred metres under the road, so the ground along the climb took the colours of the
    // high mountain: pale dirt and no trees from the road's edge (Tour of the Peaks, 2026-10-04).
    const w = this.sample(this.weight, x, z), road = this.nearestRoad?.(x, z);
    const near = this.nearness(x, z, w, road?.distance), natural = y - this.offset;
    if (near <= 1e-4) return natural;
    const roadY = road && Number.isFinite(road.distance) ? road.y : this.sample(this.road, x, z) / w;
    const aboveRoad = y - roadY + floor, blend = near * near * (3 - 2 * near);
    return natural + (aboveRoad - natural) * blend;
  }

  /** Ground height at (x, z) given the natural terrain height `natural` there. */
  height(x: number, z: number, natural: number): number {
    const w = this.sample(this.weight, x, z), near = this.nearness(x, z, w);
    const far = natural + this.offset;
    if (near <= 1e-4) return far;
    const roadLevel = this.sample(this.road, x, z) / w, terrainLevel = this.sample(this.terrain, x, z) / w;
    const d = this.distance(x, z), t = Math.min(1, d / FULL_RELIEF_AT), relief = NEAR_RELIEF + (1 - NEAR_RELIEF) * t * t * (3 - 2 * t);
    const fitted = roadLevel + (natural - terrainLevel) * relief;
    const blend = near * near * (3 - 2 * near);
    return far + (fitted - far) * blend;
  }
}
