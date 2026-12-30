// Roadside edge props — grass on verges + visible rock formations.
// Grass anchored to terrain. Rocks are partially buried talus piles.

import { useMemo, useRef, useEffect } from "react";
import * as THREE from "three";
import { ROAD_HALF } from "@shared/track";
import type { TrackPath } from "../track";
import { getMap } from "../mapClient";
import { terrainY } from "../terrainSampler";
import { isRoadClear, ROAD_TREE_CLEARANCE } from "./roadClearance";
import { clearOfPieces, pieceSpotsOn } from "./setPieceSpots";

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

// Sharp low-poly rock shapes
const GEO_DODEC = new THREE.DodecahedronGeometry(1, 0);
const GEO_ICO = new THREE.IcosahedronGeometry(1, 0);
const GEO_TETRA = new THREE.TetrahedronGeometry(1, 0);
const GRASS_GEOM = makeGrassTuftGeometry();

function makeGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const bladeCount = 5;
  for (let i = 0; i < bladeCount; i++) {
    const a = (i / bladeCount) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const width = i % 3 === 0 ? 0.12 : 0.08;
    const height = 0.25 + (i % 4) * 0.08;
    const lean = 0.08 + (i % 2) * 0.05;
    const base = positions.length / 3;
    positions.push(
      -sa * width, 0, ca * width,
       sa * width, 0, -ca * width,
       ca * lean, height, sa * lean,
    );
    indices.push(base, base + 1, base + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

interface Props {
  track: TrackPath;
}

export function RoadEdgeProps({ track }: Props) {
  const map = getMap();
  const rand = useMemo(() => mulberry32((map.meta.seed | 0) + 0xabc), [map.meta.seed]);

  return (
    <group>
      <RockFormations track={track} rand={rand} />
      <RoadGrassTufts track={track} rand={rand} />
    </group>
  );
}

// ─── Rock formations (30-50% buried, visible talus piles) ─────────────

function RockFormations({
  track,
  rand,
}: {
  track: TrackPath;
  rand: () => number;
}) {
  const groupRef = useRef<THREE.Group>(null);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;

    interface Rock {
      matrix: THREE.Matrix4;
      color: number;
      geomIdx: number;
    }
    const rocks: Rock[] = [];

    const tmpPos = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();

    // Formation every 20-30m
    const formationCount = Math.floor(track.length / 25);
    for (let i = 0; i < formationCount; i++) {
      const rs = rand() * track.length;
      const side = rand() < 0.5 ? -1 : 1;
      // 4-8m from road — clearly visible
      const lateral = side * (4 + rand() * 4);
      track.positionAt(tmpPos, rs, lateral);

      if (!isRoadClear(tmpPos.x, tmpPos.z, track, ROAD_TREE_CLEARANCE)) continue;
      // Not in a set piece's ground (a gate's tower, an arch's pillar: setPieceSpots.ts).
      if (!clearOfPieces(pieceSpotsOn(track, getMap().meta.pieces), tmpPos.x, tmpPos.z, 3)) continue;

      // 8–15 rocks per formation
      const rockCount = 8 + Math.floor(rand() * 8);
      for (let j = 0; j < rockCount; j++) {
        const angle = rand() * Math.PI * 2;
        const dist = rand() * 3.0;
        const cx = tmpPos.x + Math.cos(angle) * dist;
        const cz = tmpPos.z + Math.sin(angle) * dist;

        const groundY = terrainY(cx, cz, track);
        const r = 0.6 + rand() * 1.0; // 0.6–1.6m radius

        // 50–70% visible (30-50% buried) — show more rock
        const visibleRatio = 0.5 + rand() * 0.2;
        p.set(cx, groundY + r * visibleRatio, cz);

        q.setFromEuler(new THREE.Euler(
          (rand() - 0.5) * Math.PI * 0.7,
          rand() * Math.PI * 2,
          (rand() - 0.5) * Math.PI * 0.7
        ));

        s.set(
          r * (0.7 + rand() * 0.9),
          r * (0.5 + rand() * 0.7),
          r * (0.6 + rand() * 0.8)
        );

        m.compose(p, q, s);

        // ONLY grey/brown stone colors — NO green
        const colorRoll = rand();
        let color: number;
        if (colorRoll < 0.35) color = 0x8a8580;      // grey
        else if (colorRoll < 0.65) color = 0x7a7568;  // brown-grey
        else if (colorRoll < 0.85) color = 0x9a9894;  // light grey
        else color = 0x6a6560;                          // dark grey

        const geomIdx = Math.floor(rand() * 3);
        rocks.push({ matrix: m.clone(), color, geomIdx });
      }
    }

    if (rocks.length === 0) return;

    const geoms = [GEO_DODEC, GEO_ICO, GEO_TETRA];
    const meshes: THREE.InstancedMesh[] = [];

    for (let gi = 0; gi < 3; gi++) {
      const colorGroups = new Map<number, THREE.Matrix4[]>();
      for (const rock of rocks) {
        if (rock.geomIdx !== gi) continue;
        if (!colorGroups.has(rock.color)) colorGroups.set(rock.color, []);
        colorGroups.get(rock.color)!.push(rock.matrix);
      }
      for (const [color, matrices] of colorGroups) {
        if (matrices.length === 0) continue;
        const mesh = new THREE.InstancedMesh(
          geoms[gi],
          new THREE.MeshLambertMaterial({ color, flatShading: true }),
          matrices.length
        );
        for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
        mesh.instanceMatrix.needsUpdate = true;
        mesh.castShadow = true;
        mesh.frustumCulled = true;
        group.add(mesh);
        meshes.push(mesh);
      }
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

// ─── Grass tufts on road VERGES only ──────────────────────────────────

function RoadGrassTufts({
  track,
  rand,
}: {
  track: TrackPath;
  rand: () => number;
}) {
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
    const yAxis = new THREE.Vector3(0, 1, 0);

    const count = Math.floor(track.length / 6);
    for (let i = 0; i < count; i++) {
      if (rand() > 0.5) continue;
      const rs = (i / Math.max(1, count)) * track.length + rand() * 2;
      const side = rand() < 0.5 ? -1 : 1;
      // ONLY beyond road edge
      const lateral = side * (ROAD_HALF + 0.5 + rand() * 2.0);
      track.positionAt(tmpPos, rs, lateral);
      if (!clearOfPieces(pieceSpotsOn(track, getMap().meta.pieces), tmpPos.x, tmpPos.z)) continue;

      // ANCHOR to terrain — no floating
      const y = terrainY(tmpPos.x, tmpPos.z, track) + 0.01;
      p.set(tmpPos.x, y, tmpPos.z);
      q.setFromAxisAngle(yAxis, rand() * Math.PI * 2);
      const scale = 0.3 + rand() * 0.3;
      s.set(scale, scale * (0.8 + rand() * 0.4), scale);
      m.compose(p, q, s);
      matrices.push(m.clone());
    }

    if (matrices.length === 0) return;
    const mesh = new THREE.InstancedMesh(
      GRASS_GEOM,
      new THREE.MeshStandardMaterial({ color: 0x66b848, flatShading: true, side: THREE.DoubleSide }),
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
  }, [track, rand]);

  return <group ref={groupRef} />;
}
