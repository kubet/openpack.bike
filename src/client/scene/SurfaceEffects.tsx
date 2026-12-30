// Surface effects — tire dust/spray based on current road surface.

import { useRef, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useGame } from "../store";
import { computeRoadSegments, surfaceModeOf } from "./RoadSegments";
import { getMap } from "../mapClient";

const PARTICLE_COUNT = 60;

export function SurfaceEffects({ track }: { track: import("../track").TrackPath }) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const myS = useGame((s) => s.myS);
  const myV = useGame((s) => s.myV);
  
  const map = getMap();
  const segments = useMemo(() => 
    computeRoadSegments(track, map.meta.world, map.meta.biome, surfaceModeOf(map.meta)),
    [track, map.meta]
  );

  const { positions, lifetimes, velocities } = useMemo(() => {
    const pos = new Float32Array(PARTICLE_COUNT * 3);
    const life = new Float32Array(PARTICLE_COUNT);
    const vel = new Float32Array(PARTICLE_COUNT * 3);
    
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      life[i] = 0;
    }
    
    return { positions: pos, lifetimes: life, velocities: vel };
  }, []);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  const rearWheel = useMemo(() => new THREE.Vector3(), []);
  const spawnTimer = useRef(0);

  function getSurfaceAt(s: number): string {
    for (const seg of segments) {
      if (s >= seg.start && s <= seg.end) {
        return seg.surface;
      }
    }
    return "tarmac";
  }

  useFrame((_state, dt) => {
    if (!meshRef.current) return;
    
    const speedFactor = Math.min(1, myV / 15);
    const surface = getSurfaceAt(myS);
    const isRaining = map.meta.weather === "rain" || map.meta.weather === "rainy";
    
    // Only emit on non-tarmac or when raining
    const shouldEmit = (surface !== "tarmac" && speedFactor > 0.1) || 
                       (isRaining && speedFactor > 0.05);
    
    if (!shouldEmit) {
      meshRef.current.visible = false;
      return;
    }
    meshRef.current.visible = true;

    // Spawn rate based on speed and surface
    spawnTimer.current += dt;
    const spawnInterval = surface === "dirt" || surface === "gravel" ? 0.03 :
                          surface === "mud" ? 0.02 :
                          surface === "sand" ? 0.04 :
                          isRaining ? 0.01 : 0.05;
    
    // Get rear wheel position
    track.positionAt(rearWheel, myS - 1.5);
    const tan = new THREE.Vector3();
    track.tangentAt(tan, myS);
    rearWheel.y += 0.1;

    if (spawnTimer.current > spawnInterval) {
      spawnTimer.current = 0;
      
      // Find dead particle
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        if (lifetimes[i] <= 0) {
          const idx = i * 3;
          positions[idx] = rearWheel.x + (Math.random() - 0.5) * 0.5;
          positions[idx + 1] = rearWheel.y;
          positions[idx + 2] = rearWheel.z + (Math.random() - 0.5) * 0.5;
          
          lifetimes[i] = 0.3 + Math.random() * 0.5;
          
          // Kick back and up
          velocities[idx] = -tan.x * myV * 0.3 + (Math.random() - 0.5) * 2;
          velocities[idx + 1] = 2 + Math.random() * 3;
          velocities[idx + 2] = -tan.z * myV * 0.3 + (Math.random() - 0.5) * 2;
          break;
        }
      }
    }

    // Update particles
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      if (lifetimes[i] <= 0) {
        dummy.position.set(0, -1000, 0);
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        meshRef.current.setMatrixAt(i, dummy.matrix);
        continue;
      }

      const idx = i * 3;
      lifetimes[i] -= dt;
      
      // Apply gravity and wind
      positions[idx] += velocities[idx] * dt;
      positions[idx + 1] += velocities[idx + 1] * dt;
      positions[idx + 2] += velocities[idx + 2] * dt;
      velocities[idx + 1] -= 9.8 * dt; // gravity

      dummy.position.set(positions[idx], positions[idx + 1], positions[idx + 2]);
      
      const lifeRatio = lifetimes[i] / 0.8;
      const s = 0.08 + Math.sin(lifeRatio * Math.PI) * 0.12;
      dummy.scale.set(s, s, s);
      
      dummy.updateMatrix();
      meshRef.current.setMatrixAt(i, dummy.matrix);
    }

    meshRef.current.instanceMatrix.needsUpdate = true;
    
    // Color based on surface
    const mat = meshRef.current.material as THREE.MeshBasicMaterial;
    if (isRaining) {
      mat.color.setHex(0xaaaaaa);
    } else if (surface === "dirt" || surface === "mud") {
      mat.color.setHex(0x8b6914);
    } else if (surface === "gravel") {
      mat.color.setHex(0x666666);
    } else if (surface === "sand") {
      mat.color.setHex(0xc4a060);
    } else {
      mat.color.setHex(0x888888);
    }
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, PARTICLE_COUNT]}
      frustumCulled={false}
    >
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial
        transparent
        opacity={0.4}
        depthWrite={false}
      />
    </instancedMesh>
  );
}
