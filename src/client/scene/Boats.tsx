// Procedural sailboats and rowboats on the lake. Adds atmosphere and
// motion to the water surface — boats bob gently with the same wave
// cycle as the lake's animated mesh.
//
// Each boat is built from primitives:
//   • Hull: extruded 2D side-profile (gives the proper boat silhouette)
//   • Mast + triangular sail (sailboat variant only)
//   • Cabin block (sailboat variant only)
//   • Two oars laid across the gunwales (rowboat variant)
//
// Placement: deterministic from map seed. We sample the lake interior
// (random polar offsets from the lake centre, inside 0.6 × radius so
// boats stay clearly on water) and avoid placing boats too close to the
// bridge.

import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { getLakes } from "../mapClient";
import type { TrackPath } from "../track";
import { isRoadClear, ROAD_TREE_CLEARANCE } from "./roadClearance";

const SAILBOAT_COUNT = 2;
const ROWBOAT_COUNT = 2;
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

// 2D boat-side profile, extruded along Z to give a hull. Origin sits at
// the waterline (y=0) so the boat floats with most of itself above water.
function makeHullGeometry(length: number, depth: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  // Stern (back) at -length/2, bow (front) at +length/2.
  // Profile traces around the side of the hull, going CCW from stern bottom.
  const L = length / 2;
  shape.moveTo(-L, -depth);           // stern bottom
  shape.lineTo(L * 0.85, -depth);     // bottom forward
  shape.quadraticCurveTo(L * 1.05, -depth * 0.55, L, depth * 0.25); // bow rise (curved)
  shape.lineTo(L, depth * 0.5);       // bow top
  shape.quadraticCurveTo(L * 0.4, depth * 0.55, -L * 0.85, depth * 0.5); // gunwale
  shape.lineTo(-L, depth * 0.4);      // stern top
  shape.lineTo(-L, -depth);           // close
  return new THREE.ExtrudeGeometry(shape, {
    depth: depth * 2.4,
    bevelEnabled: false,
    curveSegments: 8,
  }).translate(0, 0, -depth * 1.2);    // centre extrusion on z
}

interface BoatPlacement {
  x: number;
  z: number;
  waterY: number;
  yaw: number;
  variant: "sail" | "row";
  bobPhase: number;
  scale: number;
}

export function Boats({ track }: { track: TrackPath }) {
  const lakes = getLakes();

  const placements = useMemo<BoatPlacement[]>(() => {
    if (lakes.length === 0) return [];
    const lake = lakes[0];
    const rand = mulberry32(0xb04723);
    const out: BoatPlacement[] = [];
    const tryPick = (variant: "sail" | "row"): BoatPlacement | null => {
      for (let attempt = 0; attempt < 60; attempt++) {
        const a = rand() * Math.PI * 2;
        // 0.20–0.75 × radius keeps boats clearly on water (away from
        // the basin shore at radius=lake.radius).
        const r = lake.radius * (0.20 + rand() * 0.55);
        const x = lake.x + Math.cos(a) * r;
        const z = lake.z + Math.sin(a) * r;
        // Reject any candidate too close to the road — the bridge runs
        // along the road's path through the lake, so road-distance is
        // the right clearance metric (centre-of-lake distance was wrong:
        // the bridge crosses the lake along the road, not through the
        // exact centre).
        if (!isRoadClear(x, z, track, ROAD_TREE_CLEARANCE)) continue;
        return {
          x, z,
          waterY: lake.waterY,
          yaw: rand() * Math.PI * 2,
          variant,
          bobPhase: rand() * Math.PI * 2,
          scale: 0.85 + rand() * 0.5,
        };
      }
      return null;
    };

    for (let i = 0; i < SAILBOAT_COUNT; i++) {
      const p = tryPick("sail");
      if (p) out.push(p);
    }
    for (let i = 0; i < ROWBOAT_COUNT; i++) {
      const p = tryPick("row");
      if (p) out.push(p);
    }
    return out;
  }, [lakes, track]);

  // Shared geometries — built once per boat type.
  const hullSail = useMemo(() => makeHullGeometry(4.2, 0.55), []);
  const hullRow  = useMemo(() => makeHullGeometry(2.6, 0.40), []);
  const mastGeom = useMemo(() => new THREE.CylinderGeometry(0.06, 0.06, 4.2, 6), []);
  const cabinGeom = useMemo(() => new THREE.BoxGeometry(0.9, 0.55, 1.4), []);
  const oarGeom = useMemo(() => new THREE.CylinderGeometry(0.04, 0.04, 2.4, 6), []);
  const sailGeom = useMemo(() => {
    // Triangular sail
    const positions = new Float32Array([
      0, 0, 0,        // mast bottom
      0, 3.6, 0,      // mast top
      1.8, 0.4, 0,    // outer corner (back of sail)
    ]);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    g.setIndex([0, 1, 2, 0, 2, 1]);
    g.computeVertexNormals();
    return g;
  }, []);

  const groupRefs = useRef<(THREE.Group | null)[]>([]);

  // Bob the boats on the same period as the water — gentle 2-axis rocking.
  useFrame((s) => {
    const t = s.clock.elapsedTime;
    for (let i = 0; i < groupRefs.current.length; i++) {
      const g = groupRefs.current[i];
      if (!g) continue;
      const p = placements[i];
      const bobY = Math.sin(t * 0.85 + p.bobPhase) * 0.10;
      const rollZ = Math.sin(t * 0.62 + p.bobPhase + 0.5) * 0.04;
      const pitchX = Math.cos(t * 0.78 + p.bobPhase) * 0.025;
      g.position.y = p.waterY + bobY - 0.2;   // baseline depth in water
      g.rotation.x = pitchX;
      g.rotation.z = rollZ;
    }
  });

  if (placements.length === 0) return null;

  return (
    <group>
      {placements.map((p, i) => (
        <group
          key={i}
          ref={(el) => { groupRefs.current[i] = el; }}
          position={[p.x, p.waterY, p.z]}
          rotation-y={p.yaw}
          scale={p.scale}
        >
          {p.variant === "sail" ? (
            <SailboatBody
              hull={hullSail}
              mast={mastGeom}
              cabin={cabinGeom}
              sail={sailGeom}
            />
          ) : (
            <RowboatBody hull={hullRow} oar={oarGeom} />
          )}
        </group>
      ))}
    </group>
  );
}

function SailboatBody({
  hull, mast, cabin, sail,
}: {
  hull: THREE.BufferGeometry;
  mast: THREE.BufferGeometry;
  cabin: THREE.BufferGeometry;
  sail: THREE.BufferGeometry;
}) {
  return (
    <group>
      {/* hull (white with red stripe via two segments) */}
      <mesh geometry={hull} castShadow>
        <meshStandardMaterial color={0xeae3d3} flatShading roughness={0.85} />
      </mesh>
      {/* cabin */}
      <mesh geometry={cabin} position={[-0.6, 0.55, 0]} castShadow>
        <meshStandardMaterial color={0x6a4a30} flatShading roughness={1} />
      </mesh>
      {/* mast */}
      <mesh geometry={mast} position={[0.5, 2.1, 0]} castShadow>
        <meshStandardMaterial color={0x4a3520} flatShading roughness={1} />
      </mesh>
      {/* sail (triangle, slight tilt) */}
      <mesh
        geometry={sail}
        position={[0.5, 0.2, 0]}
        rotation={[0, Math.PI / 2, 0]}
        castShadow
      >
        <meshStandardMaterial
          color={0xfdfaf2}
          flatShading
          roughness={1}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
}

function RowboatBody({
  hull, oar,
}: {
  hull: THREE.BufferGeometry;
  oar: THREE.BufferGeometry;
}) {
  return (
    <group>
      <mesh geometry={hull} castShadow>
        <meshStandardMaterial color={0x8a5a32} flatShading roughness={1} />
      </mesh>
      {/* two oars laid across the gunwales */}
      <mesh
        geometry={oar}
        position={[0, 0.42, 0.7]}
        rotation={[0, 0, Math.PI / 2]}
        castShadow
      >
        <meshStandardMaterial color={0x5a3a22} flatShading roughness={1} />
      </mesh>
      <mesh
        geometry={oar}
        position={[0, 0.42, -0.7]}
        rotation={[0, 0, Math.PI / 2]}
        castShadow
      >
        <meshStandardMaterial color={0x5a3a22} flatShading roughness={1} />
      </mesh>
    </group>
  );
}
