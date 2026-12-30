import { expect, test } from "bun:test";
import * as THREE from "three";
import { variantGeometry, worldAssetGeometry } from "./worldAssets";
import { FURNITURE_ASSETS } from "./streetFurniture";
import { ASSET_VARIANTS, type WorldAssetKind } from "../../terrain/scatter/worldScatter";

/** Height range (m) of each asset (each variant of those drawn in variants) above the ground it stands on. */
const HEIGHT: Record<string, [number, number]> = {
  "lamp:square": [6.5, 7.2], "lamp:bandera": [8.8, 9.2], lampCurved: [7, 8], lantern: [4.5, 5.2], signal: [3.3, 3.6], directionSign: [3, 3.2],
  "sign:crossing": [2.8, 3], "sign:stop": [2.6, 2.8], "sign:yield": [2.5, 2.6], "sign:priority": [2.7, 2.85], "sign:cycle": [2.6, 2.75], "sign:speed50": [2.6, 2.75], "sign:speed80": [2.6, 2.75], "sign:place": [1.95, 2.05],
  bench: [.45, .55], benchBlock: [.44, .46], bin: [.95, 1.05], bollard: [.85, 1], post: [.88, .92], bikeRack: [.8, .95], planter: [1.1, 1.6], planterTree: [5.5, 6.5], stoneCube: [.55, .65], railing: [1, 1.05],
};
/** Every asset, each variant on its own: [name, geometry]. */
const assets = (): [string, ReturnType<typeof worldAssetGeometry>][] => (["lamp", ...FURNITURE_ASSETS] as WorldAssetKind[]).flatMap(kind => {
  const variants = (ASSET_VARIANTS as Partial<Record<WorldAssetKind, readonly string[]>>)[kind];
  return variants ? variants.map((v, k) => [`${kind}:${v}`, variantGeometry(kind, k)] as [string, ReturnType<typeof worldAssetGeometry>]) : [[kind, worldAssetGeometry(kind)]];
});

test("street furniture assets: light (a few hundred triangles), grounded at y = 0, vertex-coloured, as tall as the real thing", () => {
  for (const [kind, g] of assets()) {
    const p = g.attributes.position;
    expect(g.attributes.color).toBeDefined();
    expect(Array.from(p.array as Float32Array).every(Number.isFinite)).toBe(true);
    expect(p.count / 3).toBeLessThanOrEqual(400);
    g.computeBoundingBox();
    expect(g.boundingBox!.min.y).toBeCloseTo(0, 5);
    const [lo, hi] = HEIGHT[kind];
    expect(g.boundingBox!.max.y).toBeGreaterThanOrEqual(lo); expect(g.boundingBox!.max.y).toBeLessThanOrEqual(hi);
    // Every triangle winds toward its normal side: nothing is invisible from the front.
    const n = g.attributes.normal, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), m = new THREE.Vector3();
    let facing = 0;
    for (let i = 0; i < p.count; i += 3) {
      a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
      const f = b.sub(a).cross(c.sub(a));
      m.set(n.getX(i) + n.getX(i + 1) + n.getX(i + 2), n.getY(i) + n.getY(i + 1) + n.getY(i + 2), n.getZ(i) + n.getZ(i + 1) + n.getZ(i + 2));
      if (f.lengthSq() < 1e-12 || f.dot(m) > 0) facing++;
    }
    expect(facing).toBe(p.count / 3);
  }
});

test("assets face +x: the signal's lenses, the crossing sign's face and the lamp arms point that way", () => {
  const colouredAt = (kind: Parameters<typeof worldAssetGeometry>[0], pick: (r: number, g: number, b: number) => boolean) => {
    const geo = worldAssetGeometry(kind), p = geo.attributes.position, col = geo.attributes.color, xs: number[] = [];
    for (let i = 0; i < p.count; i++) if (pick(col.getX(i), col.getY(i), col.getZ(i))) xs.push(p.getX(i));
    return xs;
  };
  const lit = colouredAt("signal", (r, g, b) => g > .8 && r < .2), blue = colouredAt("sign", (r, g, b) => b > .4 && r < .1);
  expect(lit.length).toBeGreaterThan(0); expect(Math.min(...lit)).toBeGreaterThan(.1);
  expect(blue.length).toBeGreaterThan(0); expect(Math.min(...blue)).toBeGreaterThan(.05);
  // Sign faces are lit from the front: their normals point along +x.
  // (The place-name board, yellow, is checked below.)
  for (const sign of [...ASSET_VARIANTS.sign.filter(v => v !== "place").map(v => variantGeometry("sign", ASSET_VARIANTS.sign.indexOf(v))), worldAssetGeometry("directionSign")]) {
    const col = sign.attributes.color, nrm = sign.attributes.normal;
    let faces = 0;
    for (let i = 0; i < col.count; i++) if (col.getX(i) > .85 && col.getY(i) > .85 && col.getZ(i) > .85) { faces++; expect(nrm.getX(i)).toBeGreaterThan(.99); }
    expect(faces).toBeGreaterThan(0);
  }
  // The direction sign's panels reach away from the road (the viewer's right, -z), over the sidewalk.
  const direction = worldAssetGeometry("directionSign"); direction.computeBoundingBox();
  expect(direction.boundingBox!.min.z).toBeLessThan(-.9); expect(direction.boundingBox!.max.z).toBeLessThan(.25);
  for (const g of [variantGeometry("lamp", 0), variantGeometry("lamp", 1), worldAssetGeometry("lampCurved")]) {
    g.computeBoundingBox();
    expect(g.boundingBox!.max.x).toBeGreaterThan(1); expect(g.boundingBox!.min.x).toBeGreaterThan(-.25);
  }
});

test("signs and the village pole are light: at most 60 triangles a sign, 150 the pole; one draw holds every variant", () => {
  ASSET_VARIANTS.sign.forEach((_, k) => expect(variantGeometry("sign", k).attributes.position.count / 3).toBeLessThanOrEqual(60));
  expect(variantGeometry("lamp", ASSET_VARIANTS.lamp.indexOf("bandera")).attributes.position.count / 3).toBeLessThanOrEqual(150);
  // Every triangle belongs to exactly one variant (all three corners tagged alike), and the
  // variants add up to the whole; assets in no variants carry variant 0 (shown whole).
  for (const kind of ["sign", "lamp"] as const) {
    const g = worldAssetGeometry(kind), tag = g.attributes.variant;
    for (let i = 0; i < tag.count; i += 3) { expect(tag.getX(i)).toBeGreaterThan(.5); expect(tag.getX(i + 1)).toBe(tag.getX(i)); expect(tag.getX(i + 2)).toBe(tag.getX(i)); }
    const sum = ASSET_VARIANTS[kind].reduce((n, _, k) => n + variantGeometry(kind, k).attributes.position.count, 0);
    expect(sum).toBe(g.attributes.position.count);
  }
  const bench = worldAssetGeometry("bench").attributes.variant;
  expect(Array.from(bench.array as Float32Array).every(v => v === 0)).toBe(true);
});

test("the village pole reaches its arm over the road (+x) from a tapered pole 9 m tall; the place board is two-sided", () => {
  const pole = variantGeometry("lamp", ASSET_VARIANTS.lamp.indexOf("bandera")), p = pole.attributes.position;
  let base = 0, top = Infinity;
  for (let i = 0; i < p.count; i++) { if (p.getY(i) < .01) base = Math.max(base, Math.hypot(p.getX(i), p.getZ(i))); if (p.getY(i) > 8.9) top = Math.min(top, Math.hypot(p.getX(i), p.getZ(i))); }
  expect(base).toBeGreaterThan(.14); expect(top).toBeLessThan(.1);
  expect(pole.boundingBox!.max.x).toBeGreaterThan(2);
  // The place-name board: yellow toward the entering traffic (+x) and, struck through in red, toward the leaving (-x).
  const board = variantGeometry("sign", ASSET_VARIANTS.sign.indexOf("place")), col = board.attributes.color, nrm = board.attributes.normal;
  let front = 0, backYellow = 0, backRed = 0;
  for (let i = 0; i < col.count; i++) {
    const yellow = col.getX(i) > .7 && col.getY(i) > .4 && col.getZ(i) < .1, red = col.getX(i) > .4 && col.getY(i) < .05;
    if (yellow && nrm.getX(i) > .99) front++;
    if (yellow && nrm.getX(i) < -.99) backYellow++;
    if (red && nrm.getX(i) < -.99) backRed++;
  }
  expect(front).toBeGreaterThan(0); expect(backYellow).toBeGreaterThan(0); expect(backRed).toBeGreaterThan(0);
});
