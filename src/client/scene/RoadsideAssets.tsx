// Procedural placement of the Pandazole asset pack across the loop.
//
// The pack ships:
//   • CTP_Env_*       — buildings (commercial / company / motel / residential)
//   • CTP_Prop_Tree_* — 8 distinct low-poly trees
//   • CTP_Prop_Bush_* — 2 bush variants
//   • CTP_Prop_StreetSign_* — speed limits, stops, turn warnings, etc.
//   • CTP_Prop_*      — chimneys, vents, traffic cones, oil barrels…
//   • Prop_*          — interior furniture (used sparingly for whimsy)
//
// Performance: every prop type renders as a single InstancedMesh (one
// draw call per type, regardless of count). All meshes share PandaMat,
// so we share the material across instanced meshes too. With ~250 trees,
// ~80 bushes, ~30 buildings, ~25 signs we land near 50 draw calls for
// the whole asset layer.
//
// Asset credit (CC-BY-4.0): "Pandazole_Lowpoly_Asset_Bundle" by Pandazole.
// Full license text in public/lowpoly/license.txt.

import { useMemo } from "react";
import * as THREE from "three";
import { useGLTF } from "@react-three/drei";
import type { TrackPath } from "../track";
import { getMap, isInLake } from "../mapClient";
import { terrainY } from "../terrainSampler";
import { isRoadClear, ROAD_LARGE_PROP_CLEARANCE, ROAD_PROP_CLEARANCE, ROAD_SIGN_CLEARANCE, ROAD_TREE_CLEARANCE } from "./roadClearance";

// Only the props placed below, cut from the 40 MB pack (`public/lowpoly/scene.gltf`) by
// `bin/gltf-subset.py`: 0.95 MB. Loaded when a stylized ride mounts this layer, never on real-world
// rides (a module-level preload fetched all 40 MB on every page).
const ASSET_URL = "/lowpoly/roadside.glb";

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

interface AssetProto {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  // Native height of the mesh (after baked-world-scale) — used to verify
  // we're sizing correctly against terrain.
  height: number;
}

// Build a flat registry of every named prop. We bake the gltf's parent
// transform (rotation + scale) into a CLONED geometry once at load time,
// so each instance matrix below is pure (T * R(yaw) * S(uniformScale)).
function buildAssetIndex(scene: THREE.Group): Map<string, AssetProto> {
  scene.updateMatrixWorld(true);
  const idx = new Map<string, AssetProto>();
  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3();
  const baseMat = new THREE.Matrix4();

  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    // Match either CTP_Env_<key>, CTP_Prop_<key>, or Prop_<key>.
    const nm = mesh.name;
    let key: string | null = null;
    let m = nm.match(/^CTP_Env_(.+?)_PandaMat/);
    if (m) key = "env:" + m[1];
    if (!key) { m = nm.match(/^CTP_Prop_(.+?)_PandaMat/); if (m) key = "ctp:" + m[1]; }
    if (!key) { m = nm.match(/^Prop_(.+?)_PandaMat/);     if (m) key = "p:"   + m[1]; }
    if (!key) return;

    // Decompose world matrix → strip translation, keep rot+scale.
    mesh.matrixWorld.decompose(tmpPos, tmpQuat, tmpScale);
    baseMat.compose(new THREE.Vector3(0, 0, 0), tmpQuat, tmpScale);

    const geom = mesh.geometry.clone();
    geom.applyMatrix4(baseMat);
    geom.computeBoundingBox();
    const height = geom.boundingBox ? geom.boundingBox.max.y - geom.boundingBox.min.y : 1;
    // Translate geometry so its base sits at y=0 — every prop "stands" on
    // the ground when placed at terrainY.
    if (geom.boundingBox) {
      geom.translate(0, -geom.boundingBox.min.y, 0);
      geom.computeBoundingBox();
    }

    idx.set(key, {
      geometry: geom,
      material: Array.isArray(mesh.material) ? mesh.material[0] : mesh.material,
      height,
    });
  });
  return idx;
}

// ---- helper: build an InstancedMesh from a list of placements ----------
interface Placement {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
}
function buildInstancedMesh(
  proto: AssetProto,
  placements: Placement[],
  options?: { castShadow?: boolean; receiveShadow?: boolean }
): THREE.InstancedMesh | null {
  if (placements.length === 0) return null;
  const inst = new THREE.InstancedMesh(proto.geometry, proto.material, placements.length);
  inst.castShadow = options?.castShadow ?? false;
  inst.receiveShadow = options?.receiveShadow ?? true;
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  for (let i = 0; i < placements.length; i++) {
    const p = placements[i];
    pos.set(p.x, p.y, p.z);
    q.setFromAxisAngle(yAxis, p.yaw);
    scl.set(p.scale, p.scale, p.scale);
    m.compose(pos, q, scl);
    inst.setMatrixAt(i, m);
  }
  inst.instanceMatrix.needsUpdate = true;
  inst.computeBoundingSphere?.();
  return inst;
}

// ---- prop key catalogues -----------------------------------------------
const TREE_KEYS = Array.from({ length: 8 }, (_, i) => `ctp:Tree_${String(i + 1).padStart(2, "0")}`);
const BUSH_KEYS = ["ctp:Bush_01", "ctp:Bush_02"];
const PLANT_KEYS = ["ctp:Plant_01", "ctp:Plant_02", "ctp:Plant_03"];

// The pack's CTP_Env_* buildings are commercial/office/motel rectangles
// designed for an urban scene — they read as dead "office park" volumes
// in a countryside cycling environment. We use procedural cottages, barns
// and windmills (Countryside.tsx) instead, which actually fit the vibe.
const BUILDING_KEYS: string[] = [];

const SIGN_KEYS_GENERIC = [
  "ctp:StreetSign_Stop", "ctp:StreetSign_Bump", "ctp:StreetSign_MiniBumps",
  "ctp:StreetSign_RoadNarrows", "ctp:StreetSign_Slope", "ctp:StreetSign_TurnLeft",
  "ctp:StreetSign_TurnRight", "ctp:StreetSign_Y", "ctp:StreetSign_T",
  "ctp:StreetSign_Footpath_01", "ctp:StreetSign_Major",
];
const SIGN_KEYS_SPEED = [
  "ctp:StreetSign_Speed_25", "ctp:StreetSign_Speed_30", "ctp:StreetSign_Speed_35",
  "ctp:StreetSign_Speed_40", "ctp:StreetSign_Speed_50", "ctp:StreetSign_Speed_65",
];

const ROADSIDE_DETAIL_KEYS = [
  "ctp:RoadCone_01", "ctp:RoadCone_02", "ctp:RoadCone_03",
  "ctp:OilBerrel_01", "ctp:CTPTrashCan_01", "ctp:CTPTrashCan_02",
  "ctp:ElectracityCabinet_01", "ctp:ElectracityCabinet_02", "ctp:ElectracityCabinet_03",
  "ctp:TrashBag_01", "ctp:TrashBag_02", "ctp:TrashBag_03",
];

// Per-key uniform scale multipliers. The pack's native sizes vary — trees
// happen to be sized for cars (~5–8m tall after baked scale), buildings
// vary; these multipliers nudge each category to look right outdoors.
function sizeFor(key: string): number {
  if (key.startsWith("ctp:Tree_")) return 1.0;
  if (key.startsWith("ctp:Bush_")) return 1.4;
  if (key.startsWith("env:")) return 1.0;
  if (key.startsWith("ctp:StreetSign_")) return 0.9;
  if (key.startsWith("ctp:RoadCone_")) return 1.0;
  if (key.startsWith("ctp:CTPTrashCan_") || key.startsWith("ctp:TrashBag_")) return 0.9;
  if (key.startsWith("ctp:OilBerrel")) return 1.0;
  if (key.startsWith("ctp:ElectracityCabinet_")) return 1.0;
  if (key.startsWith("ctp:Plant_")) return 1.0;
  return 1.0;
}

// ---- main component -----------------------------------------------------
export function RoadsideAssets({ track }: { track: TrackPath }) {
  const map = getMap();
  const gltf = useGLTF(ASSET_URL) as unknown as { scene: THREE.Group };

  // Build asset index once. Geometries here are cloned + baked into
  // origin-base-aligned form; reusing across remounts is fine.
  const assetIndex = useMemo(() => buildAssetIndex(gltf.scene), [gltf.scene]);

  // Pre-resolve which keys actually exist so we can skip missing ones.
  const exists = (k: string) => assetIndex.has(k);
  const availableTrees = useMemo(() => TREE_KEYS.filter(exists), [assetIndex]);
  const availableBushes = useMemo(() => BUSH_KEYS.filter(exists), [assetIndex]);
  const availablePlants = useMemo(() => PLANT_KEYS.filter(exists), [assetIndex]);
  const availableBuildings = useMemo(() => BUILDING_KEYS.filter(exists), [assetIndex]);
  const availableSignsGeneric = useMemo(() => SIGN_KEYS_GENERIC.filter(exists), [assetIndex]);
  const availableSignsSpeed = useMemo(() => SIGN_KEYS_SPEED.filter(exists), [assetIndex]);
  const availableDetails = useMemo(() => ROADSIDE_DETAIL_KEYS.filter(exists), [assetIndex]);

  // ---- Procedural placement -------------------------------------------
  const placements = useMemo(() => {
    const seed = (map.meta.seed | 0) || 1;
    const rand = mulberry32(seed ^ 0x711abc01);
    const tmp = new THREE.Vector3();
    const tmpTan = new THREE.Vector3();

    // Map of placements per prop key.
    const buckets = new Map<string, Placement[]>();
    const push = (key: string, p: Placement) => {
      let b = buckets.get(key);
      if (!b) buckets.set(key, b = []);
      b.push(p);
    };

    // 1. TREES — 220 across the loop, mixed types. Larger lateral range
    //    so they fill the meadows, with shared road-corridor clearance.
    if (availableTrees.length > 0) {
      let attempts = 0;
      let placed = 0;
      while (placed < 220 && attempts < 1500) {
        attempts++;
        const x = (rand() - 0.5) * 1700;
        const z = (rand() - 0.5) * 1700;
        if (isInLake(x, z, -4)) continue;
        if (!isRoadClear(x, z, track, ROAD_TREE_CLEARANCE)) continue;
        const key = availableTrees[Math.floor(rand() * availableTrees.length)];
        const scale = sizeFor(key) * (0.85 + rand() * 0.5);
        push(key, {
          x, z,
          y: terrainY(x, z, track) - 0.1,
          yaw: rand() * Math.PI * 2,
          scale,
        });
        placed++;
      }
    }

    // 2. BUSHES — 90 in fields, packed tighter than trees.
    if (availableBushes.length > 0) {
      let attempts = 0;
      let placed = 0;
      while (placed < 90 && attempts < 600) {
        attempts++;
        const x = (rand() - 0.5) * 1500;
        const z = (rand() - 0.5) * 1500;
        if (isInLake(x, z, -2)) continue;
        if (!isRoadClear(x, z, track, ROAD_TREE_CLEARANCE)) continue;
        const key = availableBushes[Math.floor(rand() * availableBushes.length)];
        push(key, {
          x, z,
          y: terrainY(x, z, track) - 0.1,
          yaw: rand() * Math.PI * 2,
          scale: sizeFor(key) * (0.7 + rand() * 0.7),
        });
        placed++;
      }
    }

    // 3. VILLAGES — 5 clusters along the loop. Each cluster: 4–7 buildings
    //    on ONE side of the road, lateral 28–55m, all yawed roughly
    //    perpendicular to the road (front facing the rider).
    if (availableBuildings.length > 0) {
      const villages = 5;
      for (let v = 0; v < villages; v++) {
        const baseS = (v + 0.5) * (track.length / villages) + (rand() - 0.5) * 100;
        const side = rand() < 0.5 ? -1 : 1;
        const buildings = 4 + Math.floor(rand() * 4);
        for (let b = 0; b < buildings; b++) {
          const sOff = (b - buildings / 2) * (12 + rand() * 6);
          const lateral = side * (28 + rand() * 28);
          const s = (baseS + sOff + track.length) % track.length;
          track.positionAt(tmp, s, lateral);
          track.tangentAt(tmpTan, s);
          if (isInLake(tmp.x, tmp.z)) continue;
          if (!isRoadClear(tmp.x, tmp.z, track, ROAD_LARGE_PROP_CLEARANCE)) continue;
          const key = availableBuildings[Math.floor(rand() * availableBuildings.length)];
          // Building face toward road: 90° off the tangent, with the
          // sideward offset depending on which side of the road we're on.
          const tangentYaw = Math.atan2(tmpTan.x, tmpTan.z);
          const facingYaw = tangentYaw + (side > 0 ? -Math.PI / 2 : Math.PI / 2);
          push(key, {
            x: tmp.x,
            z: tmp.z,
            y: terrainY(tmp.x, tmp.z, track) - 0.05,
            yaw: facingYaw + (rand() - 0.5) * 0.3,
            scale: sizeFor(key) * (0.95 + rand() * 0.2),
          });
        }
      }
    }

    // 4. STREET SIGNS — speed-limit signs every ~400m on the right verge,
    //    plus a few warning signs scattered.
    if (availableSignsSpeed.length > 0) {
      const SPACING = 400;
      for (let s = 200; s < track.length; s += SPACING) {
        track.positionAt(tmp, s, 7.5);
        track.tangentAt(tmpTan, s);
        if (isInLake(tmp.x, tmp.z)) continue;
        if (!isRoadClear(tmp.x, tmp.z, track, ROAD_SIGN_CLEARANCE)) continue;
        const key = availableSignsSpeed[Math.floor(rand() * availableSignsSpeed.length)];
        push(key, {
          x: tmp.x,
          z: tmp.z,
          y: terrainY(tmp.x, tmp.z, track) - 0.05,
          // Sign face = OPPOSITE of road tangent so it confronts riders
          // approaching this S. Random sign yaw 0 = facing +Z; we want
          // facing -tangent.
          yaw: Math.atan2(-tmpTan.x, -tmpTan.z),
          scale: sizeFor(key),
        });
      }
    }
    if (availableSignsGeneric.length > 0) {
      let placed = 0, attempts = 0;
      while (placed < 14 && attempts < 80) {
        attempts++;
        const s = rand() * track.length;
        const side = rand() < 0.5 ? -1 : 1;
        track.positionAt(tmp, s, side * 7.5);
        track.tangentAt(tmpTan, s);
        if (isInLake(tmp.x, tmp.z)) continue;
        if (!isRoadClear(tmp.x, tmp.z, track, ROAD_SIGN_CLEARANCE)) continue;
        const key = availableSignsGeneric[Math.floor(rand() * availableSignsGeneric.length)];
        push(key, {
          x: tmp.x,
          z: tmp.z,
          y: terrainY(tmp.x, tmp.z, track) - 0.05,
          yaw: Math.atan2(-tmpTan.x, -tmpTan.z),
          scale: sizeFor(key),
        });
        placed++;
      }
    }

    // 5. ROADSIDE DETAILS — cones, oil barrels, electricity boxes,
    //    trash. Sparse, positioned on the gravel verge.
    if (availableDetails.length > 0) {
      let placed = 0, attempts = 0;
      while (placed < 30 && attempts < 200) {
        attempts++;
        const s = rand() * track.length;
        const side = rand() < 0.5 ? -1 : 1;
        track.positionAt(tmp, s, side * (8 + rand() * 4));
        if (isInLake(tmp.x, tmp.z)) continue;
        if (!isRoadClear(tmp.x, tmp.z, track, ROAD_PROP_CLEARANCE)) continue;
        const key = availableDetails[Math.floor(rand() * availableDetails.length)];
        push(key, {
          x: tmp.x,
          z: tmp.z,
          y: terrainY(tmp.x, tmp.z, track) - 0.05,
          yaw: rand() * Math.PI * 2,
          scale: sizeFor(key) * (0.9 + rand() * 0.2),
        });
        placed++;
      }
    }

    // 6. SMALL POTTED PLANTS — sprinkled across fields, much fewer than
    //    trees. The CTP_Prop_Plant_* meshes are real outdoor planters.
    if (availablePlants.length > 0) {
      let placed = 0, attempts = 0;
      while (placed < 40 && attempts < 200) {
        attempts++;
        const x = (rand() - 0.5) * 1200;
        const z = (rand() - 0.5) * 1200;
        if (isInLake(x, z, -2)) continue;
        if (!isRoadClear(x, z, track, ROAD_PROP_CLEARANCE)) continue;
        const key = availablePlants[Math.floor(rand() * availablePlants.length)];
        push(key, {
          x, z,
          y: terrainY(x, z, track) - 0.05,
          yaw: rand() * Math.PI * 2,
          scale: sizeFor(key) * (0.8 + rand() * 0.5),
        });
        placed++;
      }
    }

    return buckets;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    track, map.meta.seed,
    availableTrees, availableBushes, availablePlants, availableBuildings,
    availableSignsGeneric, availableSignsSpeed, availableDetails,
  ]);

  // ---- Build instanced meshes ----------------------------------------
  const meshes = useMemo(() => {
    const out: THREE.InstancedMesh[] = [];
    placements.forEach((places, key) => {
      const proto = assetIndex.get(key);
      if (!proto) return;
      const isBuilding = key.startsWith("env:");
      const isSign = key.startsWith("ctp:StreetSign_");
      const inst = buildInstancedMesh(proto, places, {
        castShadow: isBuilding || isSign,
        receiveShadow: true,
      });
      if (inst) out.push(inst);
    });
    return out;
  }, [placements, assetIndex]);

  return (
    <group>
      {meshes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
    </group>
  );
}
