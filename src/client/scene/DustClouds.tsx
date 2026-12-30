// Dust clouds — billowy particles when windy.

import { useRef, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useGame } from "../store";
import { getWind } from "./windState";

const DUST_COUNT = 50;

export function DustClouds({ track }: { track: import("../track").TrackPath }) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const myS = useGame((s) => s.myS);
  const weather = useGame((s) => s.weather);

  const { positions, scales } = useMemo(() => {
    const pos = new Float32Array(DUST_COUNT * 3);
    const scl = new Float32Array(DUST_COUNT);

    for (let i = 0; i < DUST_COUNT; i++) {
      const idx = i * 3;
      pos[idx] = (Math.random() - 0.5) * 100;
      pos[idx + 1] = Math.random() * 5;
      pos[idx + 2] = (Math.random() - 0.5) * 100;
      scl[i] = 1 + Math.random() * 3;
    }

    return { positions: pos, scales: scl };
  }, []);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  const riderPos = useMemo(() => new THREE.Vector3(), []);

  useFrame((_state, dt) => {
    if (!meshRef.current) return;
    
    const wind = getWind();
    const isWindy = weather === "wind" || weather === "windy" || weather === "desert";
    
    if (!isWindy || wind.speed < 3) {
      meshRef.current.visible = false;
      return;
    }
    meshRef.current.visible = true;

    track.positionAt(riderPos, myS);

    const windDx = Math.cos(wind.direction) * wind.speed * 0.5;
    const windDz = Math.sin(wind.direction) * wind.speed * 0.5;

    for (let i = 0; i < DUST_COUNT; i++) {
      const idx = i * 3;

      // Move with wind
      positions[idx] += windDx * dt;
      positions[idx + 2] += windDz * dt;

      // Wrap around rider
      const dx = positions[idx] - riderPos.x;
      const dz = positions[idx + 2] - riderPos.z;
      const dist = Math.sqrt(dx * dx + dz * dz);
      
      if (dist > 60) {
        // Respawn upwind
        positions[idx] = riderPos.x - windDx * 3 + (Math.random() - 0.5) * 40;
        positions[idx + 1] = Math.random() * 3;
        positions[idx + 2] = riderPos.z - windDz * 3 + (Math.random() - 0.5) * 40;
      }

      dummy.position.set(positions[idx], positions[idx + 1], positions[idx + 2]);
      
      // Billowy scale
      const time = _state.clock.getElapsedTime();
      const breathe = 1 + Math.sin(time * 0.5 + i) * 0.3;
      const s = scales[i] * breathe;
      dummy.scale.set(s, s * 0.6, s);
      
      dummy.updateMatrix();
      meshRef.current.setMatrixAt(i, dummy.matrix);
    }

    meshRef.current.instanceMatrix.needsUpdate = true;
    
    // Update material opacity based on wind
    const mat = meshRef.current.material as THREE.MeshBasicMaterial;
    mat.opacity = Math.min(0.3, wind.speed / 40);
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, DUST_COUNT]}
      frustumCulled={false}
    >
      <sphereGeometry args={[1, 6, 4]} />
      <meshBasicMaterial
        color={0xc4a060}
        transparent
        opacity={0.2}
        depthWrite={false}
        blending={THREE.NormalBlending}
      />
    </instancedMesh>
  );
}
