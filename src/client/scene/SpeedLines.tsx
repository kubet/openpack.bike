// Speed starfield — white dots flying past camera at speed.
// Classic racing game effect.

import { useRef, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useGame } from "../store";

const STAR_COUNT = 400;
const TUNNEL_RADIUS = 12;
const TUNNEL_LENGTH = 80;

export function SpeedLines({ track }: { track: import("../track").TrackPath }) {
  const pointsRef = useRef<THREE.Points>(null);
  const myV = useGame((s) => s.myV);
  const myS = useGame((s) => s.myS);

  const geometry = useMemo(() => {
    const positions = new Float32Array(STAR_COUNT * 3);
    
    for (let i = 0; i < STAR_COUNT; i++) {
      const idx = i * 3;
      const angle = Math.random() * Math.PI * 2;
      const radius = Math.random() * TUNNEL_RADIUS;
      
      positions[idx] = Math.cos(angle) * radius;
      positions[idx + 1] = (Math.random() - 0.5) * TUNNEL_RADIUS * 0.5;
      positions[idx + 2] = (Math.random() - 0.5) * TUNNEL_LENGTH;
    }
    
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    return geom;
  }, []);

  const riderPos = useMemo(() => new THREE.Vector3(), []);
  const riderTan = useMemo(() => new THREE.Vector3(), []);
  const tunnelCenter = useMemo(() => new THREE.Vector3(), []);

  useFrame((_state, dt) => {
    if (!pointsRef.current) return;
    
    const speedFactor = Math.min(1, myV / 18);
    
    if (speedFactor < 0.15) {
      pointsRef.current.visible = false;
      return;
    }
    pointsRef.current.visible = true;
    
    // Get rider position and direction
    track.positionAt(riderPos, myS);
    track.tangentAt(riderTan, myS);
    
    // Position tunnel centered between rider and camera
    const camera = _state.camera;
    tunnelCenter.lerpVectors(riderPos, camera.position, 0.5);
    pointsRef.current.position.copy(tunnelCenter);
    pointsRef.current.position.y += 1.5;
    
    // Face rider direction
    const angle = Math.atan2(riderTan.x, riderTan.z);
    pointsRef.current.rotation.y = angle;

    // Move stars backward relative to travel (toward camera)
    const positions = geometry.attributes.position.array as Float32Array;
    const moveSpeed = 40 * speedFactor;
    
    for (let i = 0; i < STAR_COUNT; i++) {
      const idx = i * 3;
      positions[idx + 2] -= moveSpeed * dt; // Negative Z = toward camera in default orientation
      
      // Reset if passed camera
      if (positions[idx + 2] < -TUNNEL_LENGTH / 2) {
        positions[idx + 2] = TUNNEL_LENGTH / 2;
        const angle = Math.random() * Math.PI * 2;
        const radius = Math.random() * TUNNEL_RADIUS;
        positions[idx] = Math.cos(angle) * radius;
        positions[idx + 1] = (Math.random() - 0.5) * TUNNEL_RADIUS * 0.5;
      }
    }
    
    geometry.attributes.position.needsUpdate = true;
    
    // Fade opacity based on speed
    const material = pointsRef.current.material as THREE.PointsMaterial;
    material.opacity = speedFactor * 0.8;
  });

  return (
    <points
      ref={pointsRef}
      geometry={geometry}
      frustumCulled={false}
    >
      <pointsMaterial
        color={0xffffff}
        size={0.4}
        transparent
        opacity={0}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  );
}
