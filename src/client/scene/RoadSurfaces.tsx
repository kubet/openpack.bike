// Small pebble/rock geometry for scattering ON dirt roads.
// Procedural canvas textures have been removed — all road surfaces now use
// real Poly Haven assets via usePolyAsset().

import * as THREE from "three";

function seededRand(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 16807 + 0) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

// Small pebble/rock geometry for scattering ON dirt roads
export function createRoadPebbles(
  track: import("../track").TrackPath,
  count: number,
  seed = 42
): THREE.InstancedMesh | null {
  const rand = seededRand(seed);
  const matrices: THREE.Matrix4[] = [];
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const tmp = new THREE.Vector3();

  for (let i = 0; i < count; i++) {
    const segS = rand() * track.length;
    const lateral = (rand() - 0.5) * 5; // within road width
    track.positionAt(tmp, segS, lateral);
    // Jitter Y slightly so pebbles sit on road surface
    p.set(tmp.x, tmp.y + 0.02, tmp.z);
    q.setFromEuler(new THREE.Euler((rand() - 0.5) * 0.4, rand() * Math.PI, (rand() - 0.5) * 0.4));
    const r = 0.03 + rand() * 0.08;
    s.set(r, r * 0.6, r * 1.2);
    m.compose(p, q, s);
    matrices.push(m.clone());
  }

  if (matrices.length === 0) return null;
  const geom = new THREE.DodecahedronGeometry(1, 0);
  const mat = new THREE.MeshStandardMaterial({ color: 0x8a7a6a, flatShading: true, roughness: 1 });
  const mesh = new THREE.InstancedMesh(geom, mat, matrices.length);
  for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}
