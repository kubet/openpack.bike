// The catalog routes' set pieces (map meta `pieces`, placed by their blueprints, setPieceSpots.ts):
// a landmark to ride toward, past or through, built by setPieceGeometry. A piece over the road
// stands on the road's own level; one beside it on the drawn ground under its centre, laid once that
// has streamed in and again when it changes, but never far below the road (in a harbour's water, down
// a bank): its plinth reaches the ground there. Turbines' rotors turn.
// They stand on the skyline: drawn to the fog, not culled close.
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import type { TrackPath } from "../track";
import { getMap } from "../mapClient";
import { setPieceGeometry } from "./setPieceGeometry";
import { pieceSpotsOn } from "./setPieceSpots";
import { structureMaterial } from "./worldMaterials";
import { drawnTerrain } from "./terrainSurface";

/** Rotor speed (rad/s): a large turbine's slow sweep. */
const ROTOR_SPEED = 1.1;
/** Pieces beside the road are laid within this distance of the camera (m), looked at every LAY_EVERY frames. */
const LAY_WITHIN = 2500, LAY_EVERY = 20;
/** How far into the ground a piece's base sinks (m); how far below the road it may stand (m): in a
 *  harbour's water or down a bank it stands on its plinth instead. */
const SINK = .4, BELOW_ROAD = 4;

interface Placed { group: THREE.Group; rotors: THREE.Mesh[]; centre: [number, number]; roadY: number; beside: boolean; laid: boolean }

export function SetPieces({ track }: { track: TrackPath }) {
  const map = getMap();
  const placed = useMemo(() => pieceSpotsOn(track, map.meta.pieces).map((spot): Placed => {
    const meshes = setPieceGeometry(spot.piece.kind, spot.width, spot.index + 1), group = new THREE.Group();
    group.name = `Set piece ${spot.piece.kind}`;
    const body = new THREE.Mesh(meshes.body, structureMaterial());
    body.castShadow = true; body.receiveShadow = true;
    group.add(body);
    const rotors = meshes.rotors.map(r => { const m = new THREE.Mesh(r.geometry, structureMaterial()); m.position.set(...r.hub); m.castShadow = true; group.add(m); return m; });
    group.position.set(spot.x, spot.roadY, spot.z);
    group.rotation.y = spot.yaw;
    group.visible = spot.over;
    return { group, rotors, centre: [spot.x, spot.z], roadY: spot.roadY, beside: !spot.over, laid: spot.over };
  }), [map, track]);
  useEffect(() => () => placed.forEach(p => p.group.traverse(o => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); })), [placed]);

  const laid = useRef<{ frame: number; version: number; for?: Placed[] }>({ frame: 0, version: -1 });
  useFrame(({ camera }, dt) => {
    for (const p of placed) for (const r of p.rotors) r.rotation.x += ROTOR_SPEED * Math.min(dt, .1);
    if (laid.current.for !== placed) { laid.current.for = placed; laid.current.version = -1; }
    if (++laid.current.frame % LAY_EVERY || laid.current.version === drawnTerrain.version) return;
    let pending = false;
    for (const p of placed) {
      if (!p.beside) continue;
      if (Math.hypot(p.group.position.x - camera.position.x, p.group.position.z - camera.position.z) > LAY_WITHIN) { pending ||= !p.laid; continue; }
      const ground = drawnTerrain.height(p.centre[0], p.centre[1]);
      if (ground === undefined) { pending = true; continue; }
      p.group.position.y = Math.max(p.roadY - BELOW_ROAD, ground) - SINK;
      p.group.visible = p.laid = true;
    }
    if (!pending) laid.current.version = drawnTerrain.version;
  });
  return <>{placed.map((p, i) => <primitive key={i} object={p.group} />)}</>;
}
