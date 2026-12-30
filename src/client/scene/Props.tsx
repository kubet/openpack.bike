// Roadside decorations — kilometer markers, fences, hay-bale stacks, boulders.
//
// Design rule: keep ALL geometry primitive (boxes, cylinders, cones) and
// flat-shaded so the world stays low-poly. Visual richness comes from
// biome-driven colours and tiny detail counts, not from photogrammetry models.
//
// Placement is deterministic per map: we seed a tiny PRNG from `meta.seed` so
// every client sees the same props at the same positions. No multiplayer drift.
//
// PERFORMANCE: Heavy props (boulders, fence posts/rails) use InstancedMesh
// to batch into single draw calls. Light props (km markers, hay) stay as
// individual meshes since there are few of them.

import { useMemo, useRef, useEffect } from "react";
import * as THREE from "three";
import type { TrackPath } from "../track";
import { getMap, isInLake } from "../mapClient";
import { terrainY } from "../terrainSampler";
import { isRoadClear, ROAD_LARGE_PROP_CLEARANCE, ROAD_PROP_CLEARANCE } from "./roadClearance";
import { BiomeVegetation } from "./BiomeVegetation";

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
const BOULDER_GEOM = new THREE.IcosahedronGeometry(1, 0);
const FENCE_POST_GEOM = new THREE.BoxGeometry(0.11, 1.1, 0.11);
const FENCE_RAIL_GEOM = new THREE.BoxGeometry(0.06, 0.1, 1); // length scaled per instance
const HAY_GEOM = new THREE.CylinderGeometry(0.6, 0.6, 1.3, 12);
const POLE_GEOM = new THREE.CylinderGeometry(0.13, 0.18, 8, 6);
const CROSSBAR_GEOM = new THREE.BoxGeometry(2.2, 0.15, 0.15);

export function Props({ track }: Props) {
  const map = getMap();
  const rand = useMemo(() => mulberry32(map.meta.seed | 0), [map.meta.seed]);
  return (
    <group>
      <KmMarkers track={track} />
      <InstancedFences track={track} rand={rand} />
      <InstancedBoulders track={track} rand={rand} />
      <InstancedHayBales track={track} rand={rand} />
      <InstancedPowerPoles track={track} rand={rand} />
      <BiomeVegetation track={track} />
    </group>
  );
}

// ---------- kilometer markers (light, keep as-is) -----------------------
function KmMarkers({ track }: { track: TrackPath }) {
  const positions = useMemo(() => {
    const out: { x: number; y: number; z: number; yaw: number; label: number }[] = [];
    const SPACING = 250;
    const lateral = 8.0;
    const tmpPos = new THREE.Vector3();
    const tmpTan = new THREE.Vector3();
    for (let s = SPACING; s < track.length; s += SPACING) {
      track.positionAt(tmpPos, s, lateral);
      track.tangentAt(tmpTan, s);
      if (isInLake(tmpPos.x, tmpPos.z)) continue;
      out.push({
        x: tmpPos.x,
        y: terrainY(tmpPos.x, tmpPos.z, track) - 0.05,
        z: tmpPos.z,
        yaw: Math.atan2(tmpTan.x, tmpTan.z),
        label: Math.round(s / 100) * 100,
      });
    }
    return out;
  }, [track]);
  return (
    <group>
      {positions.map((p, i) => (
        <group key={i} position={[p.x, p.y, p.z]} rotation-y={p.yaw}>
          <mesh position={[0, 0.55, 0]} castShadow>
            <boxGeometry args={[0.12, 1.1, 0.08]} />
            <meshStandardMaterial color={0xfafafa} flatShading roughness={1} />
          </mesh>
          <mesh position={[0, 1.0, 0]}>
            <boxGeometry args={[0.13, 0.18, 0.09]} />
            <meshStandardMaterial color={0xc23030} flatShading roughness={1} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

// ---------- boulders (instanced) ----------------------------------------
function InstancedBoulders({ track, rand }: { track: TrackPath; rand: () => number }) {
  const groupRef = useRef<THREE.Group>(null);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    const matrices: THREE.Matrix4[] = [];
    const tmpPos = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();

    for (let i = 0; i < 60; i++) {
      const rs = rand() * track.length;
      const lateral = (rand() < 0.5 ? -1 : 1) * (15 + rand() * 35);
      track.positionAt(tmpPos, rs, lateral);
      if (isInLake(tmpPos.x, tmpPos.z)) continue;
      const r = 0.6 + rand() * 1.6;
      if (!isRoadClear(tmpPos.x, tmpPos.z, track, ROAD_PROP_CLEARANCE + r)) continue;
      const y = terrainY(tmpPos.x, tmpPos.z, track) - 0.15;
      p.set(tmpPos.x, y, tmpPos.z);
      q.setFromEuler(new THREE.Euler((rand() - 0.5) * 0.3, rand() * Math.PI * 2, 0));
      s.set(r, r * 0.7, r * 0.9);
      m.compose(p, q, s);
      matrices.push(m.clone());
    }

    if (matrices.length === 0) return;
    const mesh = new THREE.InstancedMesh(BOULDER_GEOM, new THREE.MeshStandardMaterial({
      color: 0x8a8580, flatShading: true, roughness: 1,
    }), matrices.length);
    for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    mesh.frustumCulled = true;
    group.add(mesh);

    return () => {
      group.remove(mesh);
      mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach(m => m.dispose());
      else mat.dispose();
    };
  }, [track, rand]);

  return <group ref={groupRef} />;
}

// ---------- fences (instanced posts + rails) ----------------------------
function InstancedFences({ track, rand }: { track: TrackPath; rand: () => number }) {
  const groupRef = useRef<THREE.Group>(null);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    const postMatrices: THREE.Matrix4[] = [];
    const railMatrices: THREE.Matrix4[] = [];
    const POST_SPACING = 2.4;
    const RUN_COUNT = 14;
    const tmpPos = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();

    for (let r = 0; r < RUN_COUNT; r++) {
      const startS = rand() * track.length;
      const lateral = (rand() < 0.5 ? -1 : 1) * (8 + rand() * 6);
      const postCount = 5 + Math.floor(rand() * 6);
      const postsXYZ: { x: number; y: number; z: number }[] = [];
      let abort = false;
      for (let pi = 0; pi < postCount; pi++) {
        const s = startS + pi * POST_SPACING;
        track.positionAt(tmpPos, s, lateral);
        if (isInLake(tmpPos.x, tmpPos.z)) { abort = true; break; }
        if (!isRoadClear(tmpPos.x, tmpPos.z, track, ROAD_PROP_CLEARANCE)) { abort = true; break; }
        postsXYZ.push({ x: tmpPos.x, y: terrainY(tmpPos.x, tmpPos.z, track) - 0.04, z: tmpPos.z });
      }
      if (abort || postsXYZ.length < 2) continue;

      // Posts
      for (const post of postsXYZ) {
        p.set(post.x, post.y + 0.55, post.z);
        q.identity();
        s.set(1, 1, 1);
        m.compose(p, q, s);
        postMatrices.push(m.clone());
      }
      // Rails
      for (let pi = 1; pi < postsXYZ.length; pi++) {
        const a = postsXYZ[pi - 1];
        const b = postsXYZ[pi];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const horiz = Math.hypot(dx, dz);
        const len = Math.hypot(horiz, dy);
        const yaw = Math.atan2(dx, dz);
        const pitch = -Math.atan2(dy, horiz);
        const midX = (a.x + b.x) / 2;
        const midZ = (a.z + b.z) / 2;
        const baseY = (a.y + b.y) / 2;
        const railEuler = new THREE.Euler(pitch, yaw, 0, "YXZ");
        q.setFromEuler(railEuler);
        for (const railH of [0.85, 0.45] as const) {
          p.set(midX, baseY + railH, midZ);
          s.set(1, 1, len);
          m.compose(p, q, s);
          railMatrices.push(m.clone());
        }
      }
    }

    const meshes: THREE.InstancedMesh[] = [];
    if (postMatrices.length > 0) {
      const postMesh = new THREE.InstancedMesh(FENCE_POST_GEOM, new THREE.MeshStandardMaterial({
        color: 0x8a6a45, flatShading: true, roughness: 1,
      }), postMatrices.length);
      for (let i = 0; i < postMatrices.length; i++) postMesh.setMatrixAt(i, postMatrices[i]);
      postMesh.instanceMatrix.needsUpdate = true;
      postMesh.castShadow = true;
      postMesh.frustumCulled = true;
      group.add(postMesh);
      meshes.push(postMesh);
    }
    if (railMatrices.length > 0) {
      const railMesh = new THREE.InstancedMesh(FENCE_RAIL_GEOM, new THREE.MeshStandardMaterial({
        color: 0x9a7a55, flatShading: true, roughness: 1,
      }), railMatrices.length);
      for (let i = 0; i < railMatrices.length; i++) railMesh.setMatrixAt(i, railMatrices[i]);
      railMesh.instanceMatrix.needsUpdate = true;
      railMesh.castShadow = false; // rails are thin, shadow is negligible
      railMesh.frustumCulled = true;
      group.add(railMesh);
      meshes.push(railMesh);
    }

    return () => {
      for (const mesh of meshes) {
        group.remove(mesh);
        mesh.geometry.dispose();
        const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach(m => m.dispose());
      else mat.dispose();
      }
    };
  }, [track, rand]);

  return <group ref={groupRef} />;
}

// ---------- hay-bale stacks (instanced) ---------------------------------
function InstancedHayBales({ track, rand }: { track: TrackPath; rand: () => number }) {
  const groupRef = useRef<THREE.Group>(null);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    const matrices: THREE.Matrix4[] = [];
    const tmpPos = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();

    for (let i = 0; i < 8; i++) {
      const rs = rand() * track.length;
      const lateral = (rand() < 0.5 ? -1 : 1) * (18 + rand() * 30);
      track.positionAt(tmpPos, rs, lateral);
      if (isInLake(tmpPos.x, tmpPos.z)) continue;
      if (!isRoadClear(tmpPos.x, tmpPos.z, track, ROAD_LARGE_PROP_CLEARANCE)) continue;
      const y = terrainY(tmpPos.x, tmpPos.z, track);
      const count = 2 + Math.floor(rand() * 3);
      const yaw = rand() * Math.PI * 2;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      for (let j = 0; j < count; j++) {
        p.set(tmpPos.x + j * 1.4, y + 0.6, tmpPos.z);
        q.setFromEuler(new THREE.Euler(0, yaw, Math.PI / 2));
        s.set(1, 1, 1);
        m.compose(p, q, s);
        matrices.push(m.clone());
      }
    }

    if (matrices.length === 0) return;
    const mesh = new THREE.InstancedMesh(HAY_GEOM, new THREE.MeshStandardMaterial({
      color: 0xd0a850, flatShading: true, roughness: 1,
    }), matrices.length);
    for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.frustumCulled = true;
    group.add(mesh);

    return () => {
      group.remove(mesh);
      mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach(m => m.dispose());
      else mat.dispose();
    };
  }, [track, rand]);

  return <group ref={groupRef} />;
}

// ---------- power-line poles (instanced) --------------------------------
function InstancedPowerPoles({ track, rand }: { track: TrackPath; rand: () => number }) {
  const groupRef = useRef<THREE.Group>(null);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    const poleMatrices: THREE.Matrix4[] = [];
    const crossbarMatrices: THREE.Matrix4[] = [];
    const SPACING = 90;
    const lateral0 = 22;
    const tmpPos = new THREE.Vector3();
    const tmpTan = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    let started = false;
    let lateral = lateral0;

    for (let sVal = 0; sVal < track.length; sVal += SPACING) {
      if (!started) { lateral = (rand() < 0.5 ? -1 : 1) * lateral0; started = true; }
      track.positionAt(tmpPos, sVal, lateral);
      track.tangentAt(tmpTan, sVal);
      if (isInLake(tmpPos.x, tmpPos.z)) continue;
      if (!isRoadClear(tmpPos.x, tmpPos.z, track, ROAD_LARGE_PROP_CLEARANCE)) continue;
      const y = terrainY(tmpPos.x, tmpPos.z, track) - 0.1;
      const yaw = Math.atan2(tmpTan.x, tmpTan.z);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      p.set(tmpPos.x, y + 4, tmpPos.z);
      s.set(1, 1, 1);
      m.compose(p, q, s);
      poleMatrices.push(m.clone());
      p.set(tmpPos.x, y + 7.4, tmpPos.z);
      m.compose(p, q, s);
      crossbarMatrices.push(m.clone());
    }

    const woodColor = 0x6c4d2c;
    const meshes: THREE.InstancedMesh[] = [];
    if (poleMatrices.length > 0) {
      const poleMesh = new THREE.InstancedMesh(POLE_GEOM, new THREE.MeshStandardMaterial({
        color: woodColor, flatShading: true, roughness: 1,
      }), poleMatrices.length);
      for (let i = 0; i < poleMatrices.length; i++) poleMesh.setMatrixAt(i, poleMatrices[i]);
      poleMesh.instanceMatrix.needsUpdate = true;
      poleMesh.castShadow = true;
      poleMesh.frustumCulled = true;
      group.add(poleMesh);
      meshes.push(poleMesh);
    }
    if (crossbarMatrices.length > 0) {
      const barMesh = new THREE.InstancedMesh(CROSSBAR_GEOM, new THREE.MeshStandardMaterial({
        color: woodColor, flatShading: true, roughness: 1,
      }), crossbarMatrices.length);
      for (let i = 0; i < crossbarMatrices.length; i++) barMesh.setMatrixAt(i, crossbarMatrices[i]);
      barMesh.instanceMatrix.needsUpdate = true;
      barMesh.castShadow = false;
      barMesh.frustumCulled = true;
      group.add(barMesh);
      meshes.push(barMesh);
    }

    return () => {
      for (const mesh of meshes) {
        group.remove(mesh);
        mesh.geometry.dispose();
        const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach(m => m.dispose());
      else mat.dispose();
      }
    };
  }, [track, rand]);

  return <group ref={groupRef} />;
}
