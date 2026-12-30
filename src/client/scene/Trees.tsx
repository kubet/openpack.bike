// Tree scatter, low-poly aesthetic. Three species:
//   PINE       — 3 stacked cones (Christmas-tree silhouette), dark green
//   DECIDUOUS  — cone trunk + sphere canopy, brighter greens
//   BUSH       — single sphere, low to the ground
// Distribution biased: more trees in temperate biomes than alpine/desert.
// Placement is deterministic per map.seed.
//
// PERFORMANCE: Uses InstancedMesh to batch all trees into ~8 draw calls
// instead of 300+ individual meshes. Also limits placement to a corridor
// around the track instead of the full 1800×1800 area.

import { useMemo, useRef, useEffect } from "react";
import * as THREE from "three";
import type { TrackPath } from "../track";
import { tintForInstance } from "./lookDev";
import { getMap } from "../mapClient";
import { terrainY } from "../terrainSampler";
import { getLakes } from "../mapClient";
import { isRoadClear, ROAD_TREE_CLEARANCE } from "./roadClearance";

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

const PINE_GREENS = [0x1f4f2a, 0x265c34, 0x2a6938, 0x1c4825];
const LEAFY_GREENS = [0x4a8c3d, 0x5fa548, 0x6cb050, 0x4d943d, 0x73b955];
const BUSH_GREENS = [0x4a7c35, 0x55893d, 0x638e3f];
const TRUNK_BROWNS = [0x4a3320, 0x593b25, 0x6a4a2e, 0x523321];

// Only place trees within this corridor around the track (m).
// 1800×1800 is wasteful — most trees are never seen.
const PLACEMENT_CORRIDOR = 500;

interface BiomeTreeBudget {
  pine: number;
  deciduous: number;
  bush: number;
}
const BUDGETS: Record<string, BiomeTreeBudget> = {
  temperate: { pine: 80, deciduous: 110, bush: 60 },
  alpine:    { pine: 140, deciduous: 30, bush: 30 },
  desert:    { pine: 0, deciduous: 8, bush: 30 },
  coastal:   { pine: 30, deciduous: 70, bush: 50 },
};

// Shared geometries
const TRUNK_GEOM = new THREE.CylinderGeometry(0.18, 0.28, 0.8, 6);
const PINE_C1_GEOM = new THREE.ConeGeometry(1.6, 1.8, 8);
const PINE_C2_GEOM = new THREE.ConeGeometry(1.2, 1.4, 8);
const PINE_C3_GEOM = new THREE.ConeGeometry(0.7, 1.0, 8);
const DECID_TRUNK_GEOM = new THREE.CylinderGeometry(0.22, 0.32, 1.8, 6);
const DECID_F1_GEOM = new THREE.IcosahedronGeometry(1.5, 0);
const DECID_F2_GEOM = new THREE.IcosahedronGeometry(0.9, 0);
const BUSH_GEOM = new THREE.IcosahedronGeometry(1, 0);

interface TreeData {
  x: number; y: number; z: number;
  scale: number;
  rot: number;
  trunkColor: number;
  foliageColor: number;
  variant: "pine" | "deciduous" | "bush";
}

export function Trees({ track }: { track: TrackPath }) {
  const groupRef = useRef<THREE.Group>(null);
  const map = getMap();

  // Generate tree placements
  const trees = useMemo<TreeData[]>(() => {
    const rand = mulberry32(map.meta.seed | 0);
    const budget = BUDGETS[map.meta.biome] ?? BUDGETS.temperate;
    const lakes = getLakes();
    const inLake = (x: number, z: number) => {
      for (let i = 0; i < lakes.length; i++) {
        const dx = x - lakes[i].x;
        const dz = z - lakes[i].z;
        if (dx * dx + dz * dz < (lakes[i].radius + 4) ** 2) return true;
      }
      return false;
    };
    const out: TreeData[] = [];
    const tmpPos = new THREE.Vector3();

    const place = (variant: TreeData["variant"], n: number, isShore: boolean = false) => {
      let attempts = 0;
      let placed = 0;
      while (placed < n && attempts < n * 10) {
        attempts++;
        let x: number, z: number;
        if (isShore && lakes.length > 0) {
          const lake = lakes[Math.floor(rand() * lakes.length) % lakes.length];
          const a = rand() * Math.PI * 2;
          const r = lake.radius * (1.05 + rand() * 0.55);
          x = lake.x + Math.cos(a) * r;
          z = lake.z + Math.sin(a) * r;
        } else {
          // Place along track corridor
          const s = rand() * track.length;
          const lateral = (rand() < 0.5 ? -1 : 1) * (ROAD_TREE_CLEARANCE + rand() * (PLACEMENT_CORRIDOR - ROAD_TREE_CLEARANCE));
          track.positionAt(tmpPos, s, lateral);
          x = tmpPos.x + (rand() - 0.5) * 80;
          z = tmpPos.z + (rand() - 0.5) * 80;
        }
        if (!isRoadClear(x, z, track, ROAD_TREE_CLEARANCE)) continue;
        if (inLake(x, z)) continue;
        const y = terrainY(x, z, track) - 0.1;
        const scale = (isShore ? 0.85 : 0.7) + rand() * 0.7;
        const rot = rand() * Math.PI * 2;
        const trunkColor = TRUNK_BROWNS[Math.floor(rand() * TRUNK_BROWNS.length)];
        const foliageColor =
          variant === "pine"
            ? PINE_GREENS[Math.floor(rand() * PINE_GREENS.length)]
            : variant === "bush"
            ? BUSH_GREENS[Math.floor(rand() * BUSH_GREENS.length)]
            : LEAFY_GREENS[Math.floor(rand() * LEAFY_GREENS.length)];
        out.push({ x, y, z, scale, rot, trunkColor, foliageColor, variant });
        placed++;
      }
    };

    place("pine", budget.pine);
    place("deciduous", budget.deciduous);
    place("bush", budget.bush);
    if (lakes.length > 0) {
      place("pine", 90, true);
      place("deciduous", 35, true);
      place("bush", 40, true);
    }
    return out;
  }, [track, map.meta.seed, map.meta.biome]);

  // Build InstancedMesh objects
  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    // Clear previous
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if (child instanceof THREE.InstancedMesh) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach(m => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    }

    interface Batch {
      geom: THREE.BufferGeometry;
      matrices: THREE.Matrix4[];
      color: number;
      castShadow: boolean;
    }
    const batches = new Map<string, Batch>();
    const getBatch = (key: string, geom: THREE.BufferGeometry, color: number, castShadow: boolean) => {
      if (!batches.has(key)) {
        batches.set(key, { geom, matrices: [], color, castShadow });
      }
      return batches.get(key)!;
    };

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);

    for (const t of trees) {
      q.setFromAxisAngle(yAxis, t.rot);
      if (t.variant === "pine") {
        s.set(t.scale, t.scale, t.scale);
        p.set(t.x, t.y + 0.4 * t.scale, t.z);
        m.compose(p, q, s);
        getBatch(`trunk_${t.trunkColor}`, TRUNK_GEOM, t.trunkColor, true).matrices.push(m.clone());
        p.set(t.x, t.y + 1.6 * t.scale, t.z);
        m.compose(p, q, s);
        getBatch(`pc1_${t.foliageColor}`, PINE_C1_GEOM, t.foliageColor, false).matrices.push(m.clone());
        p.set(t.x, t.y + 2.7 * t.scale, t.z);
        m.compose(p, q, s);
        getBatch(`pc2_${t.foliageColor}`, PINE_C2_GEOM, t.foliageColor, false).matrices.push(m.clone());
        p.set(t.x, t.y + 3.6 * t.scale, t.z);
        m.compose(p, q, s);
        getBatch(`pc3_${t.foliageColor}`, PINE_C3_GEOM, t.foliageColor, false).matrices.push(m.clone());
      } else if (t.variant === "deciduous") {
        s.set(t.scale, t.scale, t.scale);
        p.set(t.x, t.y + 0.9 * t.scale, t.z);
        m.compose(p, q, s);
        getBatch(`dtrunk_${t.trunkColor}`, DECID_TRUNK_GEOM, t.trunkColor, true).matrices.push(m.clone());
        p.set(t.x, t.y + 2.6 * t.scale, t.z);
        m.compose(p, q, s);
        getBatch(`df1_${t.foliageColor}`, DECID_F1_GEOM, t.foliageColor, false).matrices.push(m.clone());
        p.set(t.x + 0.6 * t.scale, t.y + 2.2 * t.scale, t.z + 0.3 * t.scale);
        s.set(t.scale * 0.6, t.scale * 0.6, t.scale * 0.6);
        m.compose(p, q, s);
        getBatch(`df2_${t.foliageColor}`, DECID_F2_GEOM, t.foliageColor, false).matrices.push(m.clone());
      } else {
        s.set(t.scale * 0.7, t.scale * 0.7, t.scale * 0.7);
        p.set(t.x, t.y + 0.4 * t.scale, t.z);
        m.compose(p, q, s);
        getBatch(`bush_${t.foliageColor}`, BUSH_GEOM, t.foliageColor, false).matrices.push(m.clone());
      }
    }

    const tint = new THREE.Color();
    for (const batch of batches.values()) {
      if (batch.matrices.length === 0) continue;
      // Base colour lives on the material; per-instance tint multiplier
      // via instanceColor. Three multiplies material.color × vColor per
      // fragment so each tree drifts a few percent around the base hue.
      const mesh = new THREE.InstancedMesh(batch.geom, new THREE.MeshStandardMaterial({
        color: batch.color,
        flatShading: true,
        roughness: 1,
      }), batch.matrices.length);
      for (let i = 0; i < batch.matrices.length; i++) {
        mesh.setMatrixAt(i, batch.matrices[i]);
        tintForInstance(tint, i ^ (batch.color * 0x9e37));
        mesh.setColorAt(i, tint);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
      mesh.castShadow = batch.castShadow;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      group.add(mesh);
    }
  }, [trees]);

  return <group ref={groupRef} />;
}
