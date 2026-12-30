// Two-layered Zwift-style mountain range. Voronoi-style peak placement
// produces distinct pyramidal mountains (linear height falloff = pyramid in
// heightmap form). Pure vertex colours + flat shading + Lambert lighting —
// no textures, because textures muddy the clean low-poly facets that are
// the whole aesthetic.
//
// Two rings stacked at different distances/colours for atmospheric depth:
//   Near:   1100m peaks, rich green/grey/white at 3300–4600 m
//   Far:    1400m peaks, pale atmospheric blue-grey at 5500–7500 m
//
// V-gaps are mathematically impossible — every vertex is connected to its
// neighbours, peaks are local maxima of a continuous surface.
//
// Deterministic per map.seed.

import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { getMap } from "../mapClient";

function mulberry32(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface RangeSpec {
  innerRadius: number;
  outerRadius: number;
  angularSegs: number;
  radialSegs: number;
  peakHeightMax: number;
  valleyFloor: number;
  numPeaks: number;
  /** Falloff range — picks one per peak via rand. */
  falloffMin: number;
  falloffMax: number;
  /** 0..1 height where forest fades into rock. */
  forestEnd: number;
  /** 0..1 height where rock fades into snow. */
  snowStart: number;
  snowEnd: number;
  cForest: number;
  cRock: number;
  cSnow: number;
  /** Subtle bias on top of peak heights — forces some peaks tall, others short. */
  heightBiasMin: number;
  heightBiasMax: number;
}

const NEAR_RANGE: RangeSpec = {
  innerRadius: 3300,
  outerRadius: 4600,
  angularSegs: 96,
  radialSegs: 14,
  peakHeightMax: 1100,
  // Sink the inner-edge ring (where edgeFade=0) below the far-ground plain
  // (which sits at Y=-0.4) so mountain bases EMERGE from the horizon plane
  // instead of being a visible horizontal line where the mountain mesh
  // meets the ground. -40m is hidden under the plain at any reasonable
  // viewing angle, but mountain TOPS still rise to peakHeightMax above.
  valleyFloor: -40,
  numPeaks: 28,
  falloffMin: 0.20,
  falloffMax: 0.30,
  // Bigger forest band so the lower third of each peak reads as green (not
  // a tiny dark stripe at the very base). Rock/snow transition tightened.
  forestEnd: 0.32,
  snowStart: 0.55,
  snowEnd: 0.66,
  // Zwift-like palette: rich forest at base, warm-grey rock, brilliant snow.
  cForest: 0x3d6535,
  cRock:   0x8a8278,
  cSnow:   0xf6f7fa,
  heightBiasMin: 0.55,
  heightBiasMax: 1.0,
};

const FAR_RANGE: RangeSpec = {
  innerRadius: 5500,
  outerRadius: 7500,
  angularSegs: 80,
  radialSegs: 10,
  peakHeightMax: 1400,
  // Sink below the far-ground plain (see NEAR_RANGE comment). FAR sinks
  // a touch deeper so its bases hide cleanly behind NEAR even at low
  // camera elevations.
  valleyFloor: -60,
  numPeaks: 36,
  falloffMin: 0.18,
  falloffMax: 0.26,
  forestEnd: 0.28,
  snowStart: 0.45,
  snowEnd: 0.55,
  // Strong atmospheric perspective — pushed bluer and lighter than NEAR
  // so the FAR range visibly recedes into haze, even though we're not
  // using actual fog (which would bleach the saturated NEAR mountains too).
  cForest: 0x96a4b2,
  cRock:   0xbac6d4,
  cSnow:   0xeef3f9,
  heightBiasMin: 0.6,
  heightBiasMax: 1.0,
};

// Foothills — small peaks (180-360m) sitting BETWEEN the rideable terrain
// and the NEAR mountain range. They fill the visual gap that previously
// made the big mountains look like cardboard cutouts on a flat plain. Lots
// of small Voronoi peaks at modest cost (low angular/radial segs).
//
// Layered in front of NEAR/FAR so the silhouette reads as: foothills →
// big mountains → atmospheric far mountains.
// Foothills: rolling green hills sitting in the visible band between the
// rideable terrain edge and the BIG NEAR mountains. They overlap the inner
// edge of NEAR mountains so silhouettes blend without a visible seam, and
// extend INWARD almost to the playable area so the camera always reads a
// continuous rolling foreground instead of "plain → cardboard mountain".
//
// Color: cForest matches NEAR.cForest exactly so the foothills' tops look
// like the same forest band that NEAR's bases use — no more visible
// color discontinuity between layers.
const FOOTHILLS_RANGE: RangeSpec = {
  innerRadius: 1700,    // close to playable area edge (1200m + buffer)
  outerRadius: 3700,    // overlaps NEAR_RANGE inner edge by 400m
  angularSegs: 128,     // dense for smooth silhouette
  radialSegs: 14,
  // Rolling-hill height — tall enough to be visible above the plain crest
  // (~160m) but short enough that they read as foothills under the BIG
  // NEAR mountains, not as a competing range.
  peakHeightMax: 220,
  valleyFloor: 0,       // sits at ground level; plain bump rises through it
  // Many peaks with WIDE falloff so footprints overlap heavily — the
  // silhouette reads as one continuous rolling ridgeline, not isolated
  // pyramids with sky between.
  numPeaks: 110,
  falloffMin: 0.32,     // wider than NEAR for softer, blended hills
  falloffMax: 0.55,
  forestEnd: 0.7,       // mostly forest at this altitude
  snowStart: 1.10,
  snowEnd: 1.20,
  // Forest base matches NEAR_RANGE.cForest exactly so the layers blend
  // without a visible color seam.
  cForest: 0x3d6535,
  cRock:   0x6d7c65,
  cSnow:   0xb8b8a8,
  heightBiasMin: 0.55,
  heightBiasMax: 1.0,
};

export function Mountains() {
  const map = getMap();
  const seed = (map.meta.seed | 0) || 1;
  const groupRef = useRef<THREE.Group>(null);
  const { camera } = useThree();

  // Horizon ranges should surround the rider, not the map origin. Long
  // procedural roads can be 10km from origin; fixed-origin mountains vanish
  // and the world reads as an empty flat plate.
  useFrame(() => {
    const g = groupRef.current;
    if (!g) return;
    g.position.x = camera.position.x;
    g.position.z = camera.position.z;
  });

  return (
    <group ref={groupRef}>
      <Range spec={FAR_RANGE} seedSalt={seed * 7919 + 1} />
      <Range spec={NEAR_RANGE} seedSalt={seed * 9871 + 13} />
      <Range spec={FOOTHILLS_RANGE} seedSalt={seed * 4517 + 29} />
    </group>
  );
}

function Range({ spec, seedSalt }: { spec: RangeSpec; seedSalt: number }) {
  const geom = useMemo(() => buildRangeGeom(spec, seedSalt), [spec, seedSalt]);
  return (
    <mesh geometry={geom} frustumCulled={false}>
      <meshLambertMaterial
        vertexColors
        flatShading
        // FrontSide only — DoubleSide on near-edge-on triangles at peak
        // apexes z-fights with itself, creating the "broken lines at top"
        // GPU glitch. With reversed winding below, FrontSide renders the
        // inner-facing surface that the rider actually sees.
        side={THREE.FrontSide}
        // No fog — distant mountains otherwise bleach into the fog colour
        // and the layered atmospheric perspective comes from our palette.
        fog={false}
      />
    </mesh>
  );
}

function buildRangeGeom(spec: RangeSpec, seedSalt: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const cForest = new THREE.Color(spec.cForest);
  const cRock = new THREE.Color(spec.cRock);
  const cSnow = new THREE.Color(spec.cSnow);
  const tmp = new THREE.Color();

  // Place discrete peak centres around the ring with linear falloff.
  // Each peak's height contribution at point (a, rT) is:
  //   max(0, peakHeight * (1 - dist(a, rT, peak.angle, peak.rT) / peak.falloff))
  // Linear falloff = pyramidal silhouette in 3D.
  const rand = mulberry32(seedSalt);
  const peaks: { angle: number; rT: number; height: number; falloff: number }[] = [];
  const slotW = (Math.PI * 2) / spec.numPeaks;
  for (let p = 0; p < spec.numPeaks; p++) {
    peaks.push({
      angle: p * slotW + (rand() - 0.5) * slotW * 0.55,
      rT: 0.28 + rand() * 0.44,
      height: spec.heightBiasMin + rand() * (spec.heightBiasMax - spec.heightBiasMin),
      falloff: spec.falloffMin + rand() * (spec.falloffMax - spec.falloffMin),
    });
  }

  for (let ri = 0; ri <= spec.radialSegs; ri++) {
    const rT = ri / spec.radialSegs;
    const radius = spec.innerRadius + rT * (spec.outerRadius - spec.innerRadius);
    // Edge fade — taper to 0 at inner/outer edges so the range lands on the
    // ground instead of being a vertical wall.
    const edgeFade = Math.min(1.0, Math.sin(rT * Math.PI) * 1.4);

    for (let ai = 0; ai < spec.angularSegs; ai++) {
      const a = (ai / spec.angularSegs) * Math.PI * 2;

      // Voronoi-style: take the maximum contribution from any peak.
      // Distance metric weights angle 4× heavier than rT so the worldspace
      // footprint is roughly circular.
      let t = 0;
      for (const peak of peaks) {
        let da = a - peak.angle;
        if (da > Math.PI) da -= Math.PI * 2;
        if (da < -Math.PI) da += Math.PI * 2;
        const dr = rT - peak.rT;
        const dist = Math.sqrt(da * da * 4 + dr * dr);
        const contrib = peak.height * Math.max(0, 1 - dist / peak.falloff);
        if (contrib > t) t = contrib;
      }
      t = Math.min(1, t);

      const y = spec.valleyFloor + t * edgeFade * spec.peakHeightMax;
      const x = Math.cos(a) * radius;
      const z = Math.sin(a) * radius;
      positions.push(x, y, z);

      // Vertex colour by normalised height. Sharp transitions for crisp
      // forest/rock/snow bands like the Zwift screenshot.
      const yNorm = (y - spec.valleyFloor) / spec.peakHeightMax;
      if (yNorm < spec.forestEnd) {
        tmp.copy(cForest).lerp(cRock, yNorm / spec.forestEnd);
      } else if (yNorm > spec.snowStart) {
        tmp.copy(cRock).lerp(
          cSnow,
          Math.min(1, (yNorm - spec.snowStart) / (spec.snowEnd - spec.snowStart))
        );
      } else {
        tmp.copy(cRock);
      }
      colors.push(tmp.r, tmp.g, tmp.b);
    }
  }

  // Reversed winding (was a,c,b / b,c,d). The previous winding made the FRONT
  // face point OUTWARD (away from the rider/centroid); the rider only saw
  // mountains because we used DoubleSide. Now front points INWARD (toward the
  // rider) so we can use FrontSide-only rendering and avoid the apex
  // z-fighting that DoubleSide caused.
  for (let ri = 0; ri < spec.radialSegs; ri++) {
    for (let ai = 0; ai < spec.angularSegs; ai++) {
      const ai2 = (ai + 1) % spec.angularSegs;
      const a = ri * spec.angularSegs + ai;
      const b = ri * spec.angularSegs + ai2;
      const c = (ri + 1) * spec.angularSegs + ai;
      const d = (ri + 1) * spec.angularSegs + ai2;
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}
