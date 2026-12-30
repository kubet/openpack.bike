// Rain particles — vertical streaks that fall when weather is rainy.

import { useRef, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useGame } from "../store";

const RAIN_COUNT = 2000;
const RAIN_AREA = 40; // m around player

export function RainParticles({ track }: { track: import("../track").TrackPath }) {
  const meshRef = useRef<THREE.Points>(null);
  const myS = useGame((s) => s.myS);
  const weather = useGame((s) => s.weather);

  const geometry = useMemo(() => {
    const positions = new Float32Array(RAIN_COUNT * 3);
    const velocities = new Float32Array(RAIN_COUNT * 3);

    for (let i = 0; i < RAIN_COUNT; i++) {
      const idx = i * 3;
      positions[idx] = (Math.random() - 0.5) * RAIN_AREA;
      positions[idx + 1] = Math.random() * 20;
      positions[idx + 2] = (Math.random() - 0.5) * RAIN_AREA;

      // Fall down with slight wind drift
      velocities[idx] = (Math.random() - 0.5) * 2;
      velocities[idx + 1] = -8 - Math.random() * 4;
      velocities[idx + 2] = (Math.random() - 0.5) * 2;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geom.setAttribute("velocity", new THREE.BufferAttribute(velocities, 3));
    return geom;
  }, []);

  const riderPos = useMemo(() => new THREE.Vector3(), []);

  useFrame((_state, dt) => {
    if (!meshRef.current) return;
    
    const isRaining = weather === "rain" || weather === "rainy";
    meshRef.current.visible = isRaining;
    if (!isRaining) return;

    track.positionAt(riderPos, myS);

    const positions = geometry.attributes.position.array as Float32Array;
    const velocities = geometry.attributes.velocity.array as Float32Array;

    for (let i = 0; i < RAIN_COUNT; i++) {
      const idx = i * 3;

      // Update position
      positions[idx] += velocities[idx] * dt;
      positions[idx + 1] += velocities[idx + 1] * dt;
      positions[idx + 2] += velocities[idx + 2] * dt;

      // Reset if below ground
      if (positions[idx + 1] < 0) {
        positions[idx] = riderPos.x + (Math.random() - 0.5) * RAIN_AREA;
        positions[idx + 1] = 15 + Math.random() * 10;
        positions[idx + 2] = riderPos.z + (Math.random() - 0.5) * RAIN_AREA;
      }

      // Wrap around player
      const dx = positions[idx] - riderPos.x;
      const dz = positions[idx + 2] - riderPos.z;
      if (Math.abs(dx) > RAIN_AREA / 2) {
        positions[idx] = riderPos.x - dx * 0.9;
      }
      if (Math.abs(dz) > RAIN_AREA / 2) {
        positions[idx + 2] = riderPos.z - dz * 0.9;
      }
    }

    geometry.attributes.position.needsUpdate = true;
  });

  return (
    <points ref={meshRef} geometry={geometry} frustumCulled={false}>
      <shaderMaterial
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        vertexShader={`
          void main() {
            vec4 mvPosition = viewMatrix * (modelMatrix * vec4(position, 1.0)); // model first: renderOrigin.ts
            gl_PointSize = 2.5 * (300.0 / -mvPosition.z);
            gl_Position = projectionMatrix * mvPosition;
          }
        `}
        fragmentShader={`
          void main() {
            vec2 uv = gl_PointCoord - 0.5;
            float d = length(uv);
            if (d > 0.5) discard;
            float a = smoothstep(0.5, 0.0, d) * 0.7;
            gl_FragColor = vec4(0.66, 0.80, 1.0, a);
          }
        `}
      />
    </points>
  );
}
