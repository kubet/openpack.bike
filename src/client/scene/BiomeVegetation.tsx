// Biome-specific vegetation — cacti, reeds, wildflowers, alpine shrubs.
// Uses InstancedMesh for performance.  Only renders props appropriate to
// the current biome.

import { useMemo, useRef, useEffect } from "react";
import * as THREE from "three";
import type { TrackPath } from "../track";
import { getMap, getLakes } from "../mapClient";
import { terrainY } from "../terrainSampler";
import { isRoadClear, ROAD_PROP_CLEARANCE, ROAD_TREE_CLEARANCE } from "./roadClearance";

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

interface Props {
  track: TrackPath;
}

// Shared geometries
const CACTUS_TRUNK_GEOM = new THREE.CylinderGeometry(0.25, 0.35, 1, 7);
const CACTUS_ARM_GEOM = new THREE.CylinderGeometry(0.12, 0.18, 0.6, 6);
const REED_GEOM = new THREE.CylinderGeometry(0.035, 0.05, 1, 5);
const FLOWER_GEOM = new THREE.IcosahedronGeometry(0.12, 0);
const SHRUB_GEOM = new THREE.IcosahedronGeometry(1, 0);
const LOG_GEOM = new THREE.CylinderGeometry(0.25, 0.3, 1, 6);

export function BiomeVegetation({ track }: Props) {
  const map = getMap();
  const biome = map.meta.biome ?? "temperate";
  const worldName = map.meta.world as string | undefined;

  // Determine effective biome
  const effectiveBiome =
    worldName === "desert" || worldName === "sunset_dunes"
      ? "desert"
      : worldName === "mixed"
      ? "mixed"
      : biome;

  return (
    <group>
      {(effectiveBiome === "desert" || effectiveBiome === "mixed") && (
        <DesertCacti track={track} />
      )}
      {(effectiveBiome === "coastal" || effectiveBiome === "mixed") && (
        <CoastalReeds track={track} />
      )}
      {(effectiveBiome === "alpine" || effectiveBiome === "mixed") && (
        <AlpineWildflowers track={track} />
      )}
      {(effectiveBiome === "temperate" || effectiveBiome === "forest" || effectiveBiome === "mixed") && (
        <ForestFerns track={track} />
      )}
    </group>
  );
}

// ─── Desert Cacti ─────────────────────────────────────────────────────

function DesertCacti({ track }: { track: TrackPath }) {
  const groupRef = useRef<THREE.Group>(null);
  const map = getMap();
  const rand = useMemo(() => mulberry32((map.meta.seed | 0) + 0xca), [map.meta.seed]);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    const trunkMatrices: THREE.Matrix4[] = [];
    const armMatrices: THREE.Matrix4[] = [];
    const tmpPos = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);

    const count = 18; // per map, not per chunk
    for (let i = 0; i < count; i++) {
      const rs = rand() * track.length;
      const lateral = (rand() < 0.5 ? -1 : 1) * (12 + rand() * 25);
      track.positionAt(tmpPos, rs, lateral);

      if (!isRoadClear(tmpPos.x, tmpPos.z, track, ROAD_TREE_CLEARANCE)) continue;

      const y = terrainY(tmpPos.x, tmpPos.z, track) - 0.1;
      const height = 2.0 + rand() * 2.5;
      const scale = 0.8 + rand() * 0.6;

      // Trunk
      p.set(tmpPos.x, y + height * 0.5 * scale, tmpPos.z);
      q.setFromAxisAngle(yAxis, rand() * Math.PI * 2);
      s.set(scale, height * scale, scale);
      m.compose(p, q, s);
      trunkMatrices.push(m.clone());

      // Arms (0-2 per cactus)
      const arms = Math.floor(rand() * 2.5);
      for (let a = 0; a < arms; a++) {
        const armH = 0.4 + rand() * 0.35;
        const armY = y + (0.5 + armH) * height * scale;
        const armSide = rand() < 0.5 ? -1 : 1;
        const armOut = 0.4 * scale;
        p.set(tmpPos.x + armSide * armOut, armY, tmpPos.z);
        q.setFromEuler(new THREE.Euler(0, 0, armSide * (Math.PI / 2 - 0.3)));
        s.set(scale * 0.5, scale * 0.5, scale * 0.5);
        m.compose(p, q, s);
        armMatrices.push(m.clone());
      }
    }

    const meshes: THREE.InstancedMesh[] = [];
    if (trunkMatrices.length > 0) {
      const trunkMesh = new THREE.InstancedMesh(
        CACTUS_TRUNK_GEOM,
        new THREE.MeshStandardMaterial({ color: 0x2d5a3d, flatShading: true, roughness: 1 }),
        trunkMatrices.length
      );
      for (let i = 0; i < trunkMatrices.length; i++) trunkMesh.setMatrixAt(i, trunkMatrices[i]);
      trunkMesh.instanceMatrix.needsUpdate = true;
      trunkMesh.castShadow = true;
      trunkMesh.frustumCulled = true;
      group.add(trunkMesh);
      meshes.push(trunkMesh);
    }
    if (armMatrices.length > 0) {
      const armMesh = new THREE.InstancedMesh(
        CACTUS_ARM_GEOM,
        new THREE.MeshStandardMaterial({ color: 0x2d5a3d, flatShading: true, roughness: 1 }),
        armMatrices.length
      );
      for (let i = 0; i < armMatrices.length; i++) armMesh.setMatrixAt(i, armMatrices[i]);
      armMesh.instanceMatrix.needsUpdate = true;
      armMesh.castShadow = true;
      armMesh.frustumCulled = true;
      group.add(armMesh);
      meshes.push(armMesh);
    }

    return () => {
      for (const mesh of meshes) {
        group.remove(mesh);
        mesh.geometry.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat.dispose();
      }
    };
  }, [track, rand]);

  return <group ref={groupRef} />;
}

// ─── Coastal Reeds ────────────────────────────────────────────────────

function CoastalReeds({ track }: { track: TrackPath }) {
  const groupRef = useRef<THREE.Group>(null);
  const map = getMap();
  const rand = useMemo(() => mulberry32((map.meta.seed | 0) + 0xea), [map.meta.seed]);
  const lakes = getLakes();

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    if (lakes.length === 0) return;

    const matrices: THREE.Matrix4[] = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();

    // Place reeds in clusters near each lake
    for (const lake of lakes) {
      const clusterCount = 3 + Math.floor(rand() * 4);
      for (let c = 0; c < clusterCount; c++) {
        const angle = rand() * Math.PI * 2;
        const dist = lake.radius * (0.85 + rand() * 0.35);
        const cx = lake.x + Math.cos(angle) * dist;
        const cz = lake.z + Math.sin(angle) * dist;

        // Cluster of 8-15 reeds
        const reedCount = 8 + Math.floor(rand() * 8);
        for (let r = 0; r < reedCount; r++) {
          const rx = cx + (rand() - 0.5) * 4;
          const rz = cz + (rand() - 0.5) * 4;
          if (!isRoadClear(rx, rz, track, ROAD_PROP_CLEARANCE)) continue;

          const y = terrainY(rx, rz, track) - 0.2;
          const height = 1.5 + rand() * 1.0;
          const lean = (rand() - 0.5) * 0.25;
          p.set(rx, y + height * 0.5, rz);
          q.setFromEuler(new THREE.Euler(lean, rand() * Math.PI * 2, 0));
          s.set(1, height, 1);
          m.compose(p, q, s);
          matrices.push(m.clone());
        }
      }
    }

    if (matrices.length === 0) return;
    const mesh = new THREE.InstancedMesh(
      REED_GEOM,
      new THREE.MeshStandardMaterial({ color: 0x4a7a3a, flatShading: true, roughness: 1 }),
      matrices.length
    );
    for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = false;
    mesh.frustumCulled = true;
    group.add(mesh);

    return () => {
      group.remove(mesh);
      mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    };
  }, [track, rand, lakes]);

  return <group ref={groupRef} />;
}

// ─── Alpine Wildflowers ───────────────────────────────────────────────

function AlpineWildflowers({ track }: { track: TrackPath }) {
  const groupRef = useRef<THREE.Group>(null);
  const map = getMap();
  const rand = useMemo(() => mulberry32((map.meta.seed | 0) + 0xf1), [map.meta.seed]);

  const FLOWER_COLORS = [0xd04040, 0xe8c020, 0x9030c0, 0xf0f0f0, 0xff8040];

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    // Group matrices by color
    const colorMatrices: Map<number, THREE.Matrix4[]> = new Map();
    for (const c of FLOWER_COLORS) colorMatrices.set(c, []);

    const tmpPos = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);

    const count = 80;
    for (let i = 0; i < count; i++) {
      const rs = rand() * track.length;
      const lateral = (rand() < 0.5 ? -1 : 1) * (18 + rand() * 40);
      track.positionAt(tmpPos, rs, lateral);

      if (!isRoadClear(tmpPos.x, tmpPos.z, track, ROAD_TREE_CLEARANCE)) continue;

      const y = terrainY(tmpPos.x, tmpPos.z, track);
      // Only in meadows: not too high, not too low
      if (y > 120 || y < 20) continue;

      const color = FLOWER_COLORS[Math.floor(rand() * FLOWER_COLORS.length)];
      const scale = 0.1 + rand() * 0.12;
      p.set(tmpPos.x + (rand() - 0.5) * 3, y + scale * 0.5, tmpPos.z + (rand() - 0.5) * 3);
      q.setFromAxisAngle(yAxis, rand() * Math.PI * 2);
      s.set(scale, scale, scale);
      m.compose(p, q, s);
      colorMatrices.get(color)!.push(m.clone());
    }

    const meshes: THREE.InstancedMesh[] = [];
    for (const [color, matrices] of colorMatrices) {
      if (matrices.length === 0) continue;
      const mesh = new THREE.InstancedMesh(
        FLOWER_GEOM,
        new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 1 }),
        matrices.length
      );
      for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = false;
      mesh.frustumCulled = true;
      group.add(mesh);
      meshes.push(mesh);
    }

    return () => {
      for (const mesh of meshes) {
        group.remove(mesh);
        mesh.geometry.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat.dispose();
      }
    };
  }, [track, rand]);

  return <group ref={groupRef} />;
}

// ─── Forest Ferns & Fallen Logs ──────────────────────────────────────

function ForestFerns({ track }: { track: TrackPath }) {
  const groupRef = useRef<THREE.Group>(null);
  const map = getMap();
  const rand = useMemo(() => mulberry32((map.meta.seed | 0) + 0xfe), [map.meta.seed]);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    const fernMatrices: THREE.Matrix4[] = [];
    const logMatrices: THREE.Matrix4[] = [];
    const tmpPos = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);

    // Ferns
    const fernCount = 50;
    for (let i = 0; i < fernCount; i++) {
      const rs = rand() * track.length;
      const lateral = (rand() < 0.5 ? -1 : 1) * (10 + rand() * 25);
      track.positionAt(tmpPos, rs, lateral);

      if (!isRoadClear(tmpPos.x, tmpPos.z, track, ROAD_TREE_CLEARANCE)) continue;

      const y = terrainY(tmpPos.x, tmpPos.z, track);
      const scale = 0.4 + rand() * 0.5;
      p.set(tmpPos.x, y + scale * 0.3, tmpPos.z);
      q.setFromAxisAngle(yAxis, rand() * Math.PI * 2);
      s.set(scale, scale * 0.6, scale);
      m.compose(p, q, s);
      fernMatrices.push(m.clone());
    }

    // Fallen logs
    const logCount = 8;
    for (let i = 0; i < logCount; i++) {
      const rs = rand() * track.length;
      const lateral = (rand() < 0.5 ? -1 : 1) * (15 + rand() * 30);
      track.positionAt(tmpPos, rs, lateral);

      if (!isRoadClear(tmpPos.x, tmpPos.z, track, ROAD_TREE_CLEARANCE)) continue;

      const y = terrainY(tmpPos.x, tmpPos.z, track) - 0.15;
      const len = 2.0 + rand() * 2.5;
      const yaw = rand() * Math.PI * 2;
      p.set(tmpPos.x, y + 0.2, tmpPos.z);
      q.setFromAxisAngle(yAxis, yaw);
      s.set(1, 1, len);
      m.compose(p, q, s);
      logMatrices.push(m.clone());
    }

    const meshes: THREE.InstancedMesh[] = [];
    if (fernMatrices.length > 0) {
      const fernMesh = new THREE.InstancedMesh(
        SHRUB_GEOM,
        new THREE.MeshStandardMaterial({ color: 0x4a9c3a, flatShading: true, roughness: 1 }),
        fernMatrices.length
      );
      for (let i = 0; i < fernMatrices.length; i++) fernMesh.setMatrixAt(i, fernMatrices[i]);
      fernMesh.instanceMatrix.needsUpdate = true;
      fernMesh.castShadow = false;
      fernMesh.frustumCulled = true;
      group.add(fernMesh);
      meshes.push(fernMesh);
    }
    if (logMatrices.length > 0) {
      const logMesh = new THREE.InstancedMesh(
        LOG_GEOM,
        new THREE.MeshStandardMaterial({ color: 0x6a4a2e, flatShading: true, roughness: 1 }),
        logMatrices.length
      );
      for (let i = 0; i < logMatrices.length; i++) logMesh.setMatrixAt(i, logMatrices[i]);
      logMesh.instanceMatrix.needsUpdate = true;
      logMesh.castShadow = true;
      logMesh.frustumCulled = true;
      group.add(logMesh);
      meshes.push(logMesh);
    }

    return () => {
      for (const mesh of meshes) {
        group.remove(mesh);
        mesh.geometry.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat.dispose();
      }
    };
  }, [track, rand]);

  return <group ref={groupRef} />;
}
