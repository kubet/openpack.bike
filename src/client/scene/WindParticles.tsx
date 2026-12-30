// Wind spline trails — 3D flowing curves that STAY around the player.
// Curves exist in a fixed volume; flow is achieved by animating the spline shape
// via traveling noise waves, NOT by translating the whole curve.
// 50 curves × 100 points = 5000 vertices. Very lightweight.

import { useRef, useMemo, useEffect } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useGame } from "../store";
import { getWind } from "./windState";

const CURVE_COUNT = 50;
const POINTS_PER_CURVE = 100;
const BOUNDS_XZ = 25;   // Half-width of wind field around player
const BOUNDS_Y = 8;     // Height of wind field
const CURVE_LEN = 20;   // Length of each trail

// Fast 3D noise for organic wobble
function hash(x: number, y: number, z: number): number {
  let h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return h - Math.floor(h);
}

function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  
  return (
    hash(ix, iy, iz) * (1-ux) * (1-uy) * (1-uz) +
    hash(ix+1, iy, iz) * ux * (1-uy) * (1-uz) +
    hash(ix, iy+1, iz) * (1-ux) * uy * (1-uz) +
    hash(ix+1, iy+1, iz) * ux * uy * (1-uz) +
    hash(ix, iy, iz+1) * (1-ux) * (1-uy) * uz +
    hash(ix+1, iy, iz+1) * ux * (1-uy) * uz +
    hash(ix, iy+1, iz+1) * (1-ux) * uy * uz +
    hash(ix+1, iy+1, iz+1) * ux * uy * uz
  );
}

interface WindCurve {
  seed: number;          // Unique seed for this curve
  originX: number;       // Fixed X offset from player
  originZ: number;       // Fixed Z offset from player  
  baseY: number;         // Base height
  length: number;        // Trail length
  width: number;         // Lateral wobble amplitude
}

export function WindParticles({ track }: { track: import("../track").TrackPath }) {
  const groupRef = useRef<THREE.Group>(null);
  const myS = useGame((s) => s.myS);

  // Generate curve definitions once
  const curves = useMemo<WindCurve[]>(() => {
    const c: WindCurve[] = [];
    for (let i = 0; i < CURVE_COUNT; i++) {
      c.push({
        seed: Math.random() * 1000,
        originX: (Math.random() - 0.5) * BOUNDS_XZ * 2,
        originZ: (Math.random() - 0.5) * BOUNDS_XZ * 2,
        baseY: 0.5 + Math.random() * BOUNDS_Y,
        length: 8 + Math.random() * 12,
        width: 1 + Math.random() * 4,
      });
    }
    return c;
  }, []);

  // Create Three.js Line objects directly
  const lines = useMemo(() => {
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const ls: THREE.Line[] = [];
    for (let i = 0; i < CURVE_COUNT; i++) {
      const pos = new Float32Array(POINTS_PER_CURVE * 3);
      const col = new Float32Array(POINTS_PER_CURVE * 4);
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.BufferAttribute(col, 4));
      ls.push(new THREE.Line(g, mat));
    }
    return ls;
  }, []);

  // Attach to group
  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    for (const line of lines) {
      group.add(line);
    }
    return () => {
      for (const line of lines) {
        group.remove(line);
      }
    };
  }, [lines]);

  const riderPos = useMemo(() => new THREE.Vector3(), []);

  useFrame(({ clock }) => {
    const time = clock.getElapsedTime();
    const wind = getWind();

    if (!groupRef.current || wind.speed <= 4) {
      if (groupRef.current) groupRef.current.visible = false;
      return;
    }

    groupRef.current.visible = true;
    const mat = lines[0].material as THREE.LineBasicMaterial;
    mat.opacity = Math.min(0.5, (wind.speed - 4) / 12);

    const wx = Math.cos(wind.direction);
    const wz = Math.sin(wind.direction);
    const perpX = -wz;  // perpendicular to wind
    const perpZ = wx;

    track.positionAt(riderPos, myS);

    for (let i = 0; i < CURVE_COUNT; i++) {
      const curve = curves[i];
      const seed = curve.seed;
      const positions = lines[i].geometry.attributes.position.array as Float32Array;
      const colors = lines[i].geometry.attributes.color.array as Float32Array;

      // Build curve points
      for (let p = 0; p < POINTS_PER_CURVE; p++) {
        const t = p / (POINTS_PER_CURVE - 1); // 0 to 1 along curve
        
        // Base position: origin + movement along wind direction
        // The curve extends from origin along wind
        const alongWind = t * curve.length - curve.length * 0.3;
        
        // FLOW ANIMATION: noise travels along the curve via (t - time * speed)
        // This makes the wobble pattern move along the curve without moving the curve itself
        const flowT = t * 3 - time * 1.5;  // traveling wave
        
        // Organic wobble using traveling noise
        const wobbleX = noise3(seed + flowT * 0.5, time * 0.2, i * 0.1) * curve.width;
        const wobbleY = noise3(seed + 100 + flowT * 0.3, time * 0.15, i * 0.1) * 1.5;
        const wobbleZ = noise3(seed + 200 + flowT * 0.4, time * 0.25, i * 0.1) * curve.width * 0.5;
        
        // Ribbon twist (perpendicular to wind)
        const ribbon = Math.sin(flowT * 2 + seed) * curve.width * 0.3;
        
        // World position = rider + local offset
        const worldX = riderPos.x + curve.originX + wx * alongWind + perpX * ribbon + wobbleX;
        const worldY = riderPos.y + curve.baseY + wobbleY;
        const worldZ = riderPos.z + curve.originZ + wz * alongWind + perpZ * ribbon + wobbleZ;

        positions[p * 3] = worldX;
        positions[p * 3 + 1] = worldY;
        positions[p * 3 + 2] = worldZ;

        // Fade at ends of curve for soft trail look
        const fadeIn = Math.min(t * 5, 1);
        const fadeOut = Math.min((1 - t) * 3, 1);
        const alpha = fadeIn * fadeOut * 0.7;

        // Color: blue base, white tips, shifts with wind speed
        const windInt = Math.min(1, wind.speed / 15);
        colors[p * 4] = 0.4 + windInt * 0.6;     // R
        colors[p * 4 + 1] = 0.6 + windInt * 0.4; // G  
        colors[p * 4 + 2] = 0.85 + windInt * 0.15; // B
        colors[p * 4 + 3] = alpha;
      }

      lines[i].geometry.attributes.position.needsUpdate = true;
      lines[i].geometry.attributes.color.needsUpdate = true;
    }
  });

  return <group ref={groupRef} />;
}
