// Snow particles — gentle fluttering flakes visible in snow weather.

import { useRef, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useGame } from "../store";

const SNOW_COUNT = 1500;
const SNOW_AREA = 30; // m around player

export function SnowParticles({ track }: { track: import("../track").TrackPath }) {
  const meshRef = useRef<THREE.Points>(null);
  const myS = useGame((s) => s.myS);
  const weather = useGame((s) => s.weather);

  const geometry = useMemo(() => {
    const positions = new Float32Array(SNOW_COUNT * 3);
    const velocities = new Float32Array(SNOW_COUNT * 3);
    const phases = new Float32Array(SNOW_COUNT); // for flutter oscillation

    for (let i = 0; i < SNOW_COUNT; i++) {
      const idx = i * 3;
      positions[idx] = (Math.random() - 0.5) * SNOW_AREA;
      positions[idx + 1] = Math.random() * 20;
      positions[idx + 2] = (Math.random() - 0.5) * SNOW_AREA;

      // Slow drift down with gentle horizontal flutter
      velocities[idx] = (Math.random() - 0.5) * 1.5;
      velocities[idx + 1] = -1.5 - Math.random() * 1.5;
      velocities[idx + 2] = (Math.random() - 0.5) * 1.5;

      phases[i] = Math.random() * Math.PI * 2;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geom.setAttribute("velocity", new THREE.BufferAttribute(velocities, 3));
    geom.setAttribute("phase", new THREE.BufferAttribute(phases, 1));
    return geom;
  }, []);

  const riderPos = useMemo(() => new THREE.Vector3(), []);

  useFrame((_state, dt) => {
    if (!meshRef.current) return;

    const isSnowing = weather === "snow" || weather === "snowy";
    meshRef.current.visible = isSnowing;
    if (!isSnowing) return;

    track.positionAt(riderPos, myS);

    const positions = geometry.attributes.position.array as Float32Array;
    const velocities = geometry.attributes.velocity.array as Float32Array;
    const phases = geometry.attributes.phase.array as Float32Array;
    const time = _state.clock.getElapsedTime();

    for (let i = 0; i < SNOW_COUNT; i++) {
      const idx = i * 3;
      const phase = phases[i];

      // Flutter motion
      const flutterX = Math.sin(time * 2 + phase) * 0.8;
      const flutterZ = Math.cos(time * 1.5 + phase) * 0.8;

      // Update position
      positions[idx] += (velocities[idx] + flutterX) * dt;
      positions[idx + 1] += velocities[idx + 1] * dt;
      positions[idx + 2] += (velocities[idx + 2] + flutterZ) * dt;

      // Reset if below ground
      if (positions[idx + 1] < 0) {
        positions[idx] = riderPos.x + (Math.random() - 0.5) * SNOW_AREA;
        positions[idx + 1] = 12 + Math.random() * 8;
        positions[idx + 2] = riderPos.z + (Math.random() - 0.5) * SNOW_AREA;
      }

      // Wrap around player
      const dx = positions[idx] - riderPos.x;
      const dz = positions[idx + 2] - riderPos.z;
      if (Math.abs(dx) > SNOW_AREA / 2) {
        positions[idx] = riderPos.x - dx * 0.9;
      }
      if (Math.abs(dz) > SNOW_AREA / 2) {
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
        blending={THREE.NormalBlending}
        vertexShader={`
          void main() {
            vec4 mvPosition = viewMatrix * (modelMatrix * vec4(position, 1.0)); // model first: renderOrigin.ts
            gl_PointSize = 3.2 * (300.0 / -mvPosition.z);
            gl_Position = projectionMatrix * mvPosition;
          }
        `}
        fragmentShader={`
          void main() {
            vec2 uv = gl_PointCoord - 0.5;
            float d = length(uv);
            if (d > 0.5) discard;
            float a = smoothstep(0.5, 0.0, d) * 0.85;
            gl_FragColor = vec4(1.0, 1.0, 1.0, a);
          }
        `}
      />
    </points>
  );
}
