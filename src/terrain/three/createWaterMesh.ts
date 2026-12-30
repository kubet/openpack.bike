// Build a water-plane mesh with the `shore` attribute baked per vertex.
//
// The water shader (waterShader.ts) reads `shore ∈ [0, 1]`:
//   0 = at the shoreline    → max foam, shallow tint
//   1 = deepest point       → min foam, deep tint
//
// Two construction paths are offered:
//
//   • createCircularWaterMesh(radius, segs) — round pond / lake.
//     Concentric ring topology so the depth gradient is exact.
//
//   • createWaterMeshFromShore(opts) — generic. Caller passes a flat
//     plane geometry + a function that returns the shoreline distance
//     for each vertex (in world units), and we normalise it to [0, 1].
//     Use this when your lake outline is irregular.
//
// Both return a THREE.Mesh ready to .add() into the scene; uTime is on
// the material's `uniforms.uTime` and should be advanced from the host
// app's animation loop.

import * as THREE from "three";
import { createWaterShaderMaterial, type CreateWaterShaderOptions } from "./waterShader";

export interface CreateCircularWaterOptions extends CreateWaterShaderOptions {
  /** Lake radius in world units. */
  radius?: number;
  /** Concentric rings (depth resolution). */
  radialSegments?: number;
  /** Angular subdivisions (smoothness around the circle). */
  angularSegments?: number;
  /**
   * How sharply the depth tint ramps up away from shore. 1 = linear,
   * <1 = the lake reads "shallow" longer (good for big lakes), >1 =
   * the lake plunges to deep colour fast (good for ponds).
   */
  shoreCurve?: number;
}

/** Build a flat circular water mesh centred at the origin (XZ plane). */
export function createCircularWaterMesh(
  opts: CreateCircularWaterOptions = {},
): THREE.Mesh {
  const radius = opts.radius ?? 50;
  const radialSegs = Math.max(2, opts.radialSegments ?? 14);
  const angularSegs = Math.max(8, opts.angularSegments ?? 64);
  const shoreCurve = opts.shoreCurve ?? 1.0;

  // 1 centre vertex + radialSegs concentric rings × angularSegs verts.
  const ringVerts = angularSegs;
  const totalVerts = 1 + radialSegs * ringVerts;
  const positions = new Float32Array(totalVerts * 3);
  const shore = new Float32Array(totalVerts);
  const uvs = new Float32Array(totalVerts * 2);

  // Centre.
  positions[0] = 0; positions[1] = 0; positions[2] = 0;
  shore[0] = 1.0;
  uvs[0] = 0.5; uvs[1] = 0.5;

  // Rings outward — innermost at i=1 (deep) to outermost at i=radialSegs (shore).
  for (let r = 1; r <= radialSegs; r++) {
    const tRad = r / radialSegs;       // 0..1, 0 at centre
    const dist = tRad * radius;
    // shore signal: 1 at centre, 0 at outer edge. Curve shapes the ramp.
    const shoreVal = Math.pow(1 - tRad, shoreCurve);
    for (let a = 0; a < angularSegs; a++) {
      const theta = (a / angularSegs) * Math.PI * 2;
      const idx = 1 + (r - 1) * angularSegs + a;
      const x = Math.cos(theta) * dist;
      const z = Math.sin(theta) * dist;
      positions[idx * 3 + 0] = x;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = z;
      shore[idx] = shoreVal;
      uvs[idx * 2 + 0] = 0.5 + Math.cos(theta) * 0.5 * tRad;
      uvs[idx * 2 + 1] = 0.5 + Math.sin(theta) * 0.5 * tRad;
    }
  }

  // Index list — fan in the centre ring, quads thereafter.
  const indices: number[] = [];
  // Centre fan: 0 → first ring's verts.
  for (let a = 0; a < angularSegs; a++) {
    const a0 = 1 + a;
    const a1 = 1 + ((a + 1) % angularSegs);
    indices.push(0, a0, a1);
  }
  // Outer rings: quads between ring r and ring r+1.
  for (let r = 0; r < radialSegs - 1; r++) {
    const ringA = 1 + r * angularSegs;
    const ringB = 1 + (r + 1) * angularSegs;
    for (let a = 0; a < angularSegs; a++) {
      const a0 = ringA + a;
      const a1 = ringA + ((a + 1) % angularSegs);
      const b0 = ringB + a;
      const b1 = ringB + ((a + 1) % angularSegs);
      // Two triangles per quad — winding chosen for +Y normal.
      indices.push(a0, b0, a1);
      indices.push(a1, b0, b1);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geom.setAttribute("shore",    new THREE.BufferAttribute(shore, 1));
  geom.setAttribute("uv",       new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeBoundingSphere();
  geom.computeBoundingBox();

  const mat = createWaterShaderMaterial(opts);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = "WaterMesh";
  return mesh;
}

export interface CreateWaterMeshFromShoreOptions extends CreateWaterShaderOptions {
  /** Pre-built flat geometry (the XZ-plane water surface). */
  geometry: THREE.BufferGeometry;
  /**
   * Callback returning the world-space distance from the shoreline
   * at (x, z). Negative values are outside the water (will be clamped
   * to 0). Caller provides this — typically a Voronoi/SDF or a
   * polygon-edge distance.
   */
  shoreDistance: (x: number, z: number) => number;
  /**
   * Maximum shore distance used to normalise the shore attribute. Any
   * vertex farther than this is treated as "deepest". Tune to your
   * lake's typical half-width.
   */
  maxDistance: number;
  /**
   * 1 = linear ramp; <1 = stays shallow longer; >1 = drops to deep fast.
   */
  shoreCurve?: number;
}

/**
 * Build a water mesh from any flat XZ-plane geometry by computing
 * per-vertex shore distance. Useful for irregular lake outlines or
 * river meshes where the simple circular builder doesn't fit.
 */
export function createWaterMeshFromShore(
  opts: CreateWaterMeshFromShoreOptions,
): THREE.Mesh {
  const { geometry, shoreDistance, maxDistance } = opts;
  const shoreCurve = opts.shoreCurve ?? 1.0;

  const pos = geometry.getAttribute("position") as THREE.BufferAttribute;
  const n = pos.count;
  const shore = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const d = Math.max(0, shoreDistance(x, z));
    const t = Math.min(1, d / Math.max(maxDistance, 1e-4));
    shore[i] = Math.pow(t, shoreCurve);
  }
  geometry.setAttribute("shore", new THREE.BufferAttribute(shore, 1));

  const mat = createWaterShaderMaterial(opts);
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.name = "WaterMesh";
  return mesh;
}
