// Animated low-poly water surface for each lake.
//
// Material: MeshLambertMaterial — no PBR, no environment reflection, no
// emissive. With our bright HDRI environment, MeshStandardMaterial was
// stacking diffuse + sky reflection + emissive and producing a near-white
// chrome surface. Lambert is lit purely by the directional sun + ambient
// hemisphere, giving the painterly flat-shaded blue look that matches the
// rest of the scene.
//
// Geometry: concentric rings around a centre vertex (~770 verts). Vertex
// colours encode depth (deep navy at centre → mid ocean blue at edge); the
// wave displacement is animated per frame via `useFrame`, varying y around
// each vertex's stored base value (so we don't accumulate drift).
//
// Edge gap: terrain dips 0.8m below water surface at the lake rim
// (terrainSampler) so the water plane never z-fights with terrain at the
// shoreline.

import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { getLakes } from "../mapClient";

const RADIAL_SEGS = 12;
const ANGULAR_SEGS = 56;

// Saturated water palette — deep navy at the lake centre, oceanic blue at
// the shore. NOT pale sky-blue; that washed out under HDRI lighting.
const COLOR_DEEP = new THREE.Color(0x0a2c4a);    // very deep navy
const COLOR_MID = new THREE.Color(0x1a4f78);     // mid ocean blue
const COLOR_SHALLOW = new THREE.Color(0x2a73a4); // shore — still solidly blue

const WAVE_AMP = 0.18;        // metres
const WAVE_FREQ_X = 0.062;
const WAVE_FREQ_Z = 0.087;
const WAVE_SPEED_X = 0.85;
const WAVE_SPEED_Z = 0.62;

export function Water() {
  const lakes = getLakes();
  if (lakes.length === 0) return null;
  return (
    <>
      {lakes.map((lake, i) => (
        <LakeSurface key={i} lake={lake} />
      ))}
    </>
  );
}

function LakeSurface({ lake }: { lake: ReturnType<typeof getLakes>[number] }) {
  const meshRef = useRef<THREE.Mesh>(null);
  const geom = useMemo(() => buildLakeGeom(lake.radius), [lake.radius]);

  useFrame((state) => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const t = state.clock.elapsedTime;
    const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
    const baseY = mesh.geometry.userData.baseY as Float32Array | undefined;
    if (!baseY) return;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const w =
        Math.sin(x * WAVE_FREQ_X + t * WAVE_SPEED_X) * WAVE_AMP +
        Math.cos(z * WAVE_FREQ_Z + t * WAVE_SPEED_Z) * (WAVE_AMP * 0.78);
      pos.setY(i, baseY[i] + w);
    }
    pos.needsUpdate = true;
  });

  return (
    <mesh
      ref={meshRef}
      geometry={geom}
      position={[lake.x, lake.waterY, lake.z]}
      receiveShadow
      frustumCulled={false}
    >
      <meshLambertMaterial
        vertexColors
        flatShading
        side={THREE.DoubleSide}
      />
    </mesh>
  );
}

function buildLakeGeom(radius: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const baseY: number[] = [];
  const tmp = new THREE.Color();

  positions.push(0, 0, 0);
  baseY.push(0);
  colors.push(COLOR_DEEP.r, COLOR_DEEP.g, COLOR_DEEP.b);

  for (let ri = 1; ri <= RADIAL_SEGS; ri++) {
    const rT = ri / RADIAL_SEGS;
    const r = rT * radius;
    for (let ai = 0; ai < ANGULAR_SEGS; ai++) {
      const a = (ai / ANGULAR_SEGS) * Math.PI * 2;
      positions.push(Math.cos(a) * r, 0, Math.sin(a) * r);
      baseY.push(0);
      // Two-stage gradient: deep → mid (inner half), then mid → shallow.
      if (rT < 0.55) {
        tmp.copy(COLOR_DEEP).lerp(COLOR_MID, rT / 0.55);
      } else {
        tmp.copy(COLOR_MID).lerp(COLOR_SHALLOW, (rT - 0.55) / 0.45);
      }
      colors.push(tmp.r, tmp.g, tmp.b);
    }
  }

  for (let ai = 0; ai < ANGULAR_SEGS; ai++) {
    const ai2 = (ai + 1) % ANGULAR_SEGS;
    indices.push(0, 1 + ai, 1 + ai2);
  }
  for (let ri = 1; ri < RADIAL_SEGS; ri++) {
    const a0 = 1 + (ri - 1) * ANGULAR_SEGS;
    const a1 = 1 + ri * ANGULAR_SEGS;
    for (let ai = 0; ai < ANGULAR_SEGS; ai++) {
      const ai2 = (ai + 1) % ANGULAR_SEGS;
      const a = a0 + ai;
      const b = a0 + ai2;
      const c = a1 + ai;
      const d = a1 + ai2;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  g.userData.baseY = new Float32Array(baseY);
  return g;
}
