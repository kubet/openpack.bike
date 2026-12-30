// Procedural countryside structures — TENT CAMPSITES + WINDMILLS.
//
// Houses (cottages, barns) read as out-of-place when stamped along a
// cycling route — "village in the middle of nowhere" never feels right
// no matter how detailed you make the cottage. Tent campsites do the
// opposite: they belong on a remote countryside ride. So we build
// camping clusters (3-4 tents + a campfire + a log bench) instead of
// faux-villages.
//
// Performance: every tent variant uses a small reusable geometry set.
// 5 campsites × ~4 tents = ~20 tents + 5 campfires. ~30 small meshes
// total, all flat-shaded. The flame oscillates per-frame.

import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import type { TrackPath } from "../track";
import { getMap, isInLake } from "../mapClient";
import { terrainY } from "../terrainSampler";
import { isRoadClear, ROAD_LARGE_PROP_CLEARANCE } from "./roadClearance";

const CAMPSITE_COUNT = 5;
const TENTS_PER_SITE = [3, 5] as const;
const WINDMILL_COUNT = 2;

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

interface TentPlacement {
  x: number; y: number; z: number;
  yaw: number; scale: number;
  variant: number;       // 0=A-frame, 1=dome, 2=cabin tent
  canvasColor: number;
}
interface CampfirePlacement {
  x: number; y: number; z: number;
  rocks: { dx: number; dz: number; size: number; rot: number }[];
}

// Bright canvas hues — saturated outdoor-gear palette.
const TENT_COLORS = [
  0xc6362e, 0xd97a1f, 0x2c6ea1, 0x4c8a3a, 0xd9b840, 0xa84a8e, 0x3aa3a0,
];

// ---- TENT GEOMETRIES ----------------------------------------------------
// All built once at module scope so every tent shares the same buffers.
//
// 1. A-FRAME tent: triangular prism (canvas) + ridge pole + 4 stakes.
function makeAFrameCanvas(w: number, h: number, d: number): THREE.BufferGeometry {
  const hw = w / 2, hd = d / 2;
  // 6 vertices: 4 base corners + 2 ridge points along z.
  const positions = new Float32Array([
    -hw, 0, -hd,   hw, 0, -hd,   hw, 0, hd,   -hw, 0, hd,
    0, h, -hd,   0, h, hd,
  ]);
  const indices = [
    // front gable triangle (z=-hd) — open as door, but cover for now;
    // we draw a dark "door slit" mesh on top of the front face.
    0, 1, 4,
    // back gable triangle
    3, 5, 2,
    // left slope
    0, 4, 5,  0, 5, 3,
    // right slope
    1, 2, 5,  1, 5, 4,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}
const AFRAME = {
  canvas: makeAFrameCanvas(2.4, 1.8, 3.0),
  ridgePole: new THREE.CylinderGeometry(0.04, 0.04, 3.4, 6),
  stake: new THREE.CylinderGeometry(0.025, 0.05, 0.25, 5),
  doorSlit: new THREE.PlaneGeometry(0.6, 1.4),
};

// 2. DOME tent: low-poly hemisphere (icosahedron-like).
const DOME_TENT = {
  canvas: new THREE.SphereGeometry(1.3, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2),
  doorSlit: new THREE.PlaneGeometry(0.7, 1.0),
};

// 3. CABIN TENT: rectangular wall section + pyramidal roof. Bigger family
//    tent — looks like a base camp.
function makeCabinTentRoof(w: number, h: number, d: number): THREE.BufferGeometry {
  const hw = w / 2, hd = d / 2;
  const positions = new Float32Array([
    -hw, 0, -hd,   hw, 0, -hd,   hw, 0, hd,   -hw, 0, hd, // base
    0, h, 0,   // apex (pyramid)
  ]);
  const indices = [
    0, 1, 4,   1, 2, 4,   2, 3, 4,   3, 0, 4,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}
const CABIN_TENT = {
  walls: new THREE.BoxGeometry(3.0, 1.4, 2.5),
  roof: makeCabinTentRoof(3.4, 1.4, 2.9),
  doorSlit: new THREE.PlaneGeometry(0.9, 1.2),
};

// ---- TENTS COMPONENT ----------------------------------------------------
function Tents({ placements }: { placements: TentPlacement[] }) {
  return (
    <group>
      {placements.map((p, i) => (
        <group
          key={i}
          position={[p.x, p.y, p.z]}
          rotation-y={p.yaw}
          scale={p.scale}
        >
          {p.variant === 0 ? (
            <AFrameTent canvasColor={p.canvasColor} />
          ) : p.variant === 1 ? (
            <DomeTent canvasColor={p.canvasColor} />
          ) : (
            <CabinTent canvasColor={p.canvasColor} />
          )}
        </group>
      ))}
    </group>
  );
}

function AFrameTent({ canvasColor }: { canvasColor: number }) {
  return (
    <group>
      {/* canvas */}
      <mesh geometry={AFRAME.canvas} castShadow receiveShadow>
        <meshStandardMaterial
          color={canvasColor}
          flatShading
          roughness={0.95}
          side={THREE.DoubleSide}
        />
      </mesh>
      {/* ridge pole running along z */}
      <mesh
        geometry={AFRAME.ridgePole}
        position={[0, 1.8, 0]}
        rotation-x={Math.PI / 2}
      >
        <meshStandardMaterial color={0x4a3525} flatShading roughness={1} />
      </mesh>
      {/* dark door slit on front */}
      <mesh
        geometry={AFRAME.doorSlit}
        position={[0, 0.7, 1.51]}
      >
        <meshStandardMaterial color={0x18120c} flatShading side={THREE.DoubleSide} />
      </mesh>
      {/* 4 stakes at corners */}
      {[
        [-1.2, -1.5], [1.2, -1.5], [-1.2, 1.5], [1.2, 1.5],
      ].map(([sx, sz], j) => (
        <mesh key={j} geometry={AFRAME.stake} position={[sx, 0.12, sz]}>
          <meshStandardMaterial color={0x4a3525} flatShading roughness={1} />
        </mesh>
      ))}
    </group>
  );
}

function DomeTent({ canvasColor }: { canvasColor: number }) {
  return (
    <group>
      <mesh geometry={DOME_TENT.canvas} castShadow receiveShadow>
        <meshStandardMaterial
          color={canvasColor}
          flatShading
          roughness={0.95}
          side={THREE.DoubleSide}
        />
      </mesh>
      <mesh geometry={DOME_TENT.doorSlit} position={[0, 0.55, 1.305]}>
        <meshStandardMaterial color={0x18120c} flatShading side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

function CabinTent({ canvasColor }: { canvasColor: number }) {
  return (
    <group>
      {/* wall body */}
      <mesh geometry={CABIN_TENT.walls} position={[0, 0.7, 0]} castShadow receiveShadow>
        <meshStandardMaterial color={canvasColor} flatShading roughness={0.95} />
      </mesh>
      {/* pyramidal roof */}
      <mesh geometry={CABIN_TENT.roof} position={[0, 1.4, 0]} castShadow>
        <meshStandardMaterial
          color={canvasColor}
          flatShading
          roughness={0.95}
          side={THREE.DoubleSide}
        />
      </mesh>
      {/* door */}
      <mesh geometry={CABIN_TENT.doorSlit} position={[0, 0.65, 1.26]}>
        <meshStandardMaterial color={0x18120c} flatShading side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

// ---- CAMPFIRE -----------------------------------------------------------
// Stone ring + crossed logs + flickering emissive flame cone. The flame
// scales subtly per-frame so the campsite feels alive.
const CAMPFIRE_GEOMS = {
  log: new THREE.CylinderGeometry(0.10, 0.10, 1.0, 6),
  rock: new THREE.IcosahedronGeometry(1, 0),
  flame: new THREE.ConeGeometry(0.32, 0.7, 6),
  flameInner: new THREE.ConeGeometry(0.18, 0.45, 6),
};

function Campfire({ p }: { p: CampfirePlacement }) {
  const flameRef = useRef<THREE.Mesh>(null);
  const innerFlameRef = useRef<THREE.Mesh>(null);
  useFrame((s) => {
    const t = s.clock.elapsedTime;
    if (flameRef.current) {
      flameRef.current.scale.y = 1 + Math.sin(t * 6) * 0.10 + Math.sin(t * 13.7) * 0.04;
      flameRef.current.scale.x = 1 + Math.sin(t * 4 + 1) * 0.06;
    }
    if (innerFlameRef.current) {
      innerFlameRef.current.scale.y = 1 + Math.sin(t * 9 + 1.5) * 0.15;
    }
  });
  return (
    <group position={[p.x, p.y, p.z]}>
      {/* stones around the pit */}
      {p.rocks.map((r, j) => (
        <mesh
          key={j}
          geometry={CAMPFIRE_GEOMS.rock}
          position={[r.dx, 0.10, r.dz]}
          rotation-y={r.rot}
          scale={[r.size, r.size * 0.7, r.size * 0.95]}
          castShadow
        >
          <meshStandardMaterial color={0x6c655c} flatShading roughness={1} />
        </mesh>
      ))}
      {/* crossed logs in the pit */}
      <mesh
        geometry={CAMPFIRE_GEOMS.log}
        position={[0, 0.10, 0]}
        rotation={[Math.PI / 2, 0, 0.4]}
        castShadow
      >
        <meshStandardMaterial color={0x4a2e1a} flatShading roughness={1} />
      </mesh>
      <mesh
        geometry={CAMPFIRE_GEOMS.log}
        position={[0, 0.18, 0]}
        rotation={[Math.PI / 2, 0, -0.6]}
        castShadow
      >
        <meshStandardMaterial color={0x5a3520} flatShading roughness={1} />
      </mesh>
      <mesh
        geometry={CAMPFIRE_GEOMS.log}
        position={[0.15, 0.14, -0.05]}
        rotation={[Math.PI / 2, 0, 1.5]}
        castShadow
      >
        <meshStandardMaterial color={0x3d2614} flatShading roughness={1} />
      </mesh>
      {/* outer flame (orange) */}
      <mesh ref={flameRef} geometry={CAMPFIRE_GEOMS.flame} position={[0, 0.55, 0]}>
        <meshBasicMaterial color={0xf28a2c} transparent opacity={0.85} depthWrite={false} />
      </mesh>
      {/* inner flame (yellow-white core, additively blended) */}
      <mesh ref={innerFlameRef} geometry={CAMPFIRE_GEOMS.flameInner} position={[0, 0.5, 0]}>
        <meshBasicMaterial color={0xffeab8} transparent opacity={0.95} depthWrite={false} />
      </mesh>
      {/* warm point light emitting from the fire */}
      <pointLight color={0xff9c4a} intensity={4} distance={14} decay={2} position={[0, 0.6, 0]} />
    </group>
  );
}

function Campfires({ placements }: { placements: CampfirePlacement[] }) {
  return (
    <group>
      {placements.map((p, i) => (
        <Campfire key={i} p={p} />
      ))}
    </group>
  );
}

// ---- WINDMILL (kept from previous version — user said it's good) -------
function Windmills({ placements }: { placements: { x: number; y: number; z: number; yaw: number; scale: number }[] }) {
  const towerGeom = useMemo(() => new THREE.CylinderGeometry(2.4, 3.2, 8, 12), []);
  const capGeom = useMemo(() => new THREE.ConeGeometry(2.6, 2.2, 12), []);
  const hubGeom = useMemo(() => new THREE.CylinderGeometry(0.45, 0.45, 0.7, 8), []);
  const bladeGeom = useMemo(() => new THREE.BoxGeometry(0.55, 8, 0.18), []);
  const doorGeom = useMemo(() => new THREE.BoxGeometry(1.0, 1.8, 0.1), []);
  const rotorRefs = useRef<(THREE.Group | null)[]>([]);

  useFrame((_s, dt) => {
    for (let i = 0; i < rotorRefs.current.length; i++) {
      const r = rotorRefs.current[i];
      if (r) r.rotation.z += dt * (0.4 + (i % 3) * 0.15);
    }
  });

  return (
    <group>
      {placements.map((p, i) => (
        <group key={i} position={[p.x, p.y, p.z]} rotation-y={p.yaw} scale={p.scale}>
          <mesh geometry={towerGeom} position={[0, 4, 0]} castShadow receiveShadow>
            <meshStandardMaterial color={0xb8a98c} flatShading roughness={1} />
          </mesh>
          <mesh geometry={capGeom} position={[0, 8 + 1.1, 0]} castShadow>
            <meshStandardMaterial color={0x5a4736} flatShading roughness={1} />
          </mesh>
          <mesh geometry={doorGeom} position={[0, 0.9, 2.7]}>
            <meshStandardMaterial color={0x5a3a22} flatShading roughness={1} />
          </mesh>
          <group
            ref={(el) => { rotorRefs.current[i] = el; }}
            position={[0, 8, 2.6]}
          >
            <mesh geometry={hubGeom} rotation-x={Math.PI / 2} castShadow>
              <meshStandardMaterial color={0x3a2a1e} flatShading roughness={1} />
            </mesh>
            {[0, 1, 2, 3].map((k) => (
              <mesh
                key={k}
                geometry={bladeGeom}
                rotation-z={(k * Math.PI) / 2}
                position={[0, 0, 0.3]}
                castShadow
              >
                <meshStandardMaterial color={0xe6d8b8} flatShading roughness={1} />
              </mesh>
            ))}
          </group>
        </group>
      ))}
    </group>
  );
}

// ---- ORCHESTRATION ------------------------------------------------------
export function Countryside({ track }: { track: TrackPath }) {
  const map = getMap();

  const { tents, campfires, windmills } = useMemo(() => {
    const seed = (map.meta.seed | 0) || 1;
    const rand = mulberry32(seed ^ 0xca11ed1);
    const tentsOut: TentPlacement[] = [];
    const campfiresOut: CampfirePlacement[] = [];
    const windmillsOut: { x: number; y: number; z: number; yaw: number; scale: number }[] = [];
    const tmp = new THREE.Vector3();

    const tryPickTrackPos = (
      sBase: number,
      sJitter: number,
      side: -1 | 1,
      lateralMin: number,
      lateralRange: number,
    ): { x: number; y: number; z: number; yaw: number } | null => {
      const s = (sBase + (rand() - 0.5) * sJitter + track.length) % track.length;
      const lateral = side * (lateralMin + rand() * lateralRange);
      track.positionAt(tmp, s, lateral);
      if (isInLake(tmp.x, tmp.z)) return null;
      if (!isRoadClear(tmp.x, tmp.z, track, ROAD_LARGE_PROP_CLEARANCE)) return null;
      return {
        x: tmp.x,
        y: terrainY(tmp.x, tmp.z, track) - 0.05,
        z: tmp.z,
        yaw: rand() * Math.PI * 2,
      };
    };

    // Camping clusters: 3-5 tents around a campfire on one side of the road.
    for (let v = 0; v < CAMPSITE_COUNT; v++) {
      const baseS = (v + 0.5) * (track.length / CAMPSITE_COUNT) + (rand() - 0.5) * 70;
      const side: -1 | 1 = rand() < 0.5 ? -1 : 1;
      const tentCount =
        TENTS_PER_SITE[0] +
        Math.floor(rand() * (TENTS_PER_SITE[1] - TENTS_PER_SITE[0] + 1));

      // Pick a CENTRE for the campsite — that's where the campfire sits.
      const centre = tryPickTrackPos(baseS, 6, side, 22, 8);
      if (!centre) continue;

      // Stones around the firepit — 6-7 small icosahedra.
      const rocks: CampfirePlacement["rocks"] = [];
      const rockCount = 6 + Math.floor(rand() * 2);
      for (let k = 0; k < rockCount; k++) {
        const a = (k / rockCount) * Math.PI * 2 + (rand() - 0.5) * 0.3;
        const r = 0.85 + (rand() - 0.5) * 0.15;
        rocks.push({
          dx: Math.cos(a) * r,
          dz: Math.sin(a) * r,
          size: 0.18 + rand() * 0.10,
          rot: rand() * Math.PI * 2,
        });
      }
      campfiresOut.push({ x: centre.x, y: centre.y, z: centre.z, rocks });

      // Tents around the firepit at varying angles + distances.
      for (let t = 0; t < tentCount; t++) {
        const angle = (t / tentCount) * Math.PI * 2 + (rand() - 0.5) * 0.5;
        const dist = 4.0 + rand() * 2.5;
        const tx = centre.x + Math.cos(angle) * dist;
        const tz = centre.z + Math.sin(angle) * dist;
        if (isInLake(tx, tz)) continue;
        if (!isRoadClear(tx, tz, track, ROAD_LARGE_PROP_CLEARANCE)) continue;
        // Tent faces the fire so the door opens toward warmth.
        const faceFire = Math.atan2(centre.x - tx, centre.z - tz) + Math.PI;
        tentsOut.push({
          x: tx,
          y: terrainY(tx, tz, track) - 0.05,
          z: tz,
          yaw: faceFire,
          scale: 0.95 + rand() * 0.4,
          variant: Math.floor(rand() * 3),
          canvasColor: TENT_COLORS[Math.floor(rand() * TENT_COLORS.length)],
        });
      }
    }

    // Windmills on isolated hilltops, away from campsites.
    for (let w = 0; w < WINDMILL_COUNT; w++) {
      const baseS = (w + 0.25) * (track.length / WINDMILL_COUNT);
      const side: -1 | 1 = rand() < 0.5 ? -1 : 1;
      const placement = tryPickTrackPos(baseS + 200, 60, side, 80, 60);
      if (placement) {
        windmillsOut.push({
          ...placement,
          scale: 1.0 + rand() * 0.25,
        });
      }
    }

    return { tents: tentsOut, campfires: campfiresOut, windmills: windmillsOut };
  }, [track, map.meta.seed]);

  return (
    <group>
      <Tents placements={tents} />
      <Campfires placements={campfires} />
      <Windmills placements={windmills} />
    </group>
  );
}
