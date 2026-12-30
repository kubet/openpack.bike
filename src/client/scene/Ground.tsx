// Subdivided plane with cheap displaced-noise hills, vertex-coloured for our
// green→hill→sand gradient, AND modulated by a Poly Haven grass+rock texture
// (low-poly tuned: nearest-filter, low aniso). The vertex colour multiplies the
// texture so colour cohesion is preserved while texture adds detail.

import { Suspense, useMemo } from "react";
import * as THREE from "three";
import { useTexture } from "@react-three/drei";
import { TrackPath } from "../track";
import { usePolyAsset } from "../polyhaven";
import { getMap, getLakes } from "../mapClient";
import { sampleTerrain } from "../terrainSampler";
import { pixelTune } from "./textureTune";

function buildGroundGeometry(track: TrackPath) {
  const size = 2400;
  // 180 segs over 2400m = ~13m per vertex. Dense enough to resolve the
  // lake basin's edge cleanly (180m-radius lake gets ~14 vertices across
  // each side of the basin at this resolution).
  const segs = 180;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  // Single shared sampler — same shape that props use, so nothing floats and
  // nothing crusts the road.
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, sampleTerrain(x, z, track).y);
  }
  geo.computeVertexNormals();

  const colors = new Float32Array(pos.count * 3);
  const grass = new THREE.Color(0x6dbf4a);
  const hill = new THREE.Color(0x3b8a2a);
  const sand = new THREE.Color(0xd9c478);
  const shore = new THREE.Color(0xc4a86a); // sandy beach
  const tmp = new THREE.Color();
  // Pre-cache lakes for shore-band coloring.
  const lakes = getLakes();
  // Shore band: 30 m INSIDE the lake (basin slope) and 18 m OUTSIDE (where
  // the slope rises back to ground level). Vertices in this band lerp toward
  // a sandy beach colour so the lake edge reads as a proper shore instead
  // of "wet grass".
  const SHORE_INNER = 30;
  const SHORE_OUTER = 18;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = pos.getY(i);
    const t = THREE.MathUtils.clamp((y + 1) / 6, 0, 1);
    tmp.copy(grass).lerp(hill, Math.min(1, t * 1.4));
    if (y > 4) tmp.lerp(sand, (y - 4) / 6);

    // Apply shore-band tint based on distance from any lake edge.
    let shoreFactor = 0;
    for (let li = 0; li < lakes.length; li++) {
      const lake = lakes[li];
      const d = Math.hypot(x - lake.x, z - lake.z);
      const off = d - lake.radius; // negative = inside basin, positive = on land
      if (off >= -SHORE_INNER && off <= SHORE_OUTER) {
        // Triangular falloff that peaks at the shoreline.
        const f =
          off >= 0
            ? 1 - off / SHORE_OUTER
            : 1 + off / SHORE_INNER;
        if (f > shoreFactor) shoreFactor = f;
      }
    }
    if (shoreFactor > 0) tmp.lerp(shore, shoreFactor * 0.78);

    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  // UVs already span 0..1 across the plane. We tile manually via the texture's
  // repeat. Replace the default UVs to scale the tiling without juggling repeat
  // and repeats-per-axis: leave default, use texture.repeat.
  return geo;
}

function TexturedGround({ track }: { track: TrackPath }) {
  const map = getMap();
  const id = map.meta.assets?.ground ?? "aerial_grass_rock";
  const url = usePolyAsset(id, "texture", "1k", "diffuse");
  const tex = useTexture(url);
  useMemo(() => pixelTune(tex, { repeat: [60, 60] }), [tex]);

  const geometry = useMemo(() => buildGroundGeometry(track), [track]);
  return (
    <mesh geometry={geometry} receiveShadow position-y={-0.05}>
      <meshStandardMaterial
        vertexColors
        map={tex}
        flatShading
        roughness={1}
        metalness={0}
        side={THREE.DoubleSide}
      />
    </mesh>
  );
}

function GroundFallback({ track }: { track: TrackPath }) {
  const geometry = useMemo(() => buildGroundGeometry(track), [track]);
  return (
    <mesh geometry={geometry} receiveShadow position-y={-0.05}>
      <meshStandardMaterial
        vertexColors
        flatShading
        roughness={1}
        metalness={0}
        side={THREE.DoubleSide}
      />
    </mesh>
  );
}

// Far horizon plain that bridges the gap between the detailed near-ground
// (2400m square) and the inner edge of the mountain rings (3300m). It also
// RISES toward the mountain bases as a subtle hill, so the mountain peaks
// appear to emerge from a continuous landscape — instead of standing as
// cardboard cutouts on a flat plain with a visible mesh seam at their base.
//
// Y profile (radial):
//   r ≤ RAMP_START (1500m)   →  Y = -0.4   (flat plain at ground level)
//   RAMP_START → RAMP_END    →  smoothstep up to BUMP_HEIGHT
//   r ≥ RAMP_END (4600m)     →  Y = BUMP_HEIGHT (160m)
//
// The bump's outer edge (4600m) overlaps the NEAR mountain band (3300-4600m).
// In that overlap, the plain hill HIDES the mountain mesh's inner-edge ring
// (which sits at -40m) and the valleys between Voronoi peaks (also -40m) —
// only the actual peaks, which rise hundreds of metres above the bump,
// stick up. Visually: gentle hill rising to a horizon ridge, with peaks
// rising organically from the ridge.
function FarGroundPlain() {
  const geom = useMemo(() => {
    const A = 128, R = 28;
    const rIn = 900;
    // Extend past the FAR mountain ring (outer 7500) so the plain hides
    // every mountain mesh inner-edge and valley (which all sit at -40 to
    // -60). Only the actual peaks poke through. Result reads as one
    // continuous landscape rising from the playable terrain up to a
    // distant ridge of peaks, instead of two disjoint elements.
    const rOut = 8000;
    const RAMP_START = 1500;
    const RAMP_END = 4400;
    const BUMP_HEIGHT = 160;
    const yAt = (r: number) =>
      THREE.MathUtils.smoothstep(r, RAMP_START, RAMP_END) * BUMP_HEIGHT;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    // Single uniform sandy/dry-grass colour across the entire plain.
    // Any sand→green radial gradient runs through olive-brown at its
    // midpoint, which the eye picks up as a horizontal "brown band" on
    // the horizon. Better to keep the plain one tone and let the green
    // come from the foothill/mountain forest bases at their own radii.
    const cPlain = new THREE.Color(0xb8a86c);
    for (let ri = 0; ri <= R; ri++) {
      const rT = ri / R;
      const r = rIn + (rOut - rIn) * rT;
      const y = yAt(r);
      for (let ai = 0; ai < A; ai++) {
        const a = (ai / A) * Math.PI * 2;
        positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
        colors.push(cPlain.r, cPlain.g, cPlain.b);
      }
    }
    for (let ri = 0; ri < R; ri++) {
      for (let ai = 0; ai < A; ai++) {
        const ai2 = (ai + 1) % A;
        const a = ri * A + ai;
        const b = ri * A + ai2;
        const c = (ri + 1) * A + ai;
        const d = (ri + 1) * A + ai2;
        indices.push(a, b, c, b, d, c);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }, []);
  return (
    <mesh geometry={geom} position-y={-0.4} frustumCulled={false}>
      <meshLambertMaterial vertexColors flatShading side={THREE.FrontSide} />
    </mesh>
  );
}

export function Ground({ track }: { track: TrackPath }) {
  return (
    <>
      <FarGroundPlain />
      <Suspense fallback={<GroundFallback track={track} />}>
        <TexturedGround track={track} />
      </Suspense>
    </>
  );
}
