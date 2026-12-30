// Finish line effect: a short fall of paper confetti over the line when a lap completes.
// Small coloured flakes that flutter down around the road, never glowing blobs in front
// of the camera.

import { useRef, useState, useEffect, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useGame } from "../store";
import { ROAD_HALF } from "@shared/track";

const COUNT = 90;
const DURATION = 3.2;
const PALETTE = [0xf0c93a, 0xf0c93a, 0xffffff, 0xe74c3c, 0x2ecc71, 0x3498db].map(hex => new THREE.Color(hex));

export function FinishLineBurst({ track }: { track: import("../track").TrackPath }) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const [bursting, setBursting] = useState(false);
  const myLap = useGame((s) => s.myLap);
  const prevLapRef = useRef(myLap);
  const state = useMemo(() => ({
    position: new Float32Array(COUNT * 3), velocity: new Float32Array(COUNT * 3),
    spin: new Float32Array(COUNT * 3), phase: new Float32Array(COUNT), start: 0,
  }), []);

  useEffect(() => {
    if (myLap > prevLapRef.current) {
      const origin = new THREE.Vector3(), tangent = new THREE.Vector3();
      track.positionAt(origin, 0);
      track.tangentAt(tangent, 0);
      const side = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
      for (let i = 0; i < COUNT; i++) {
        const k = i * 3, across = (Math.random() * 2 - 1) * (ROAD_HALF + 2), along = (Math.random() * 2 - 1) * 3;
        state.position[k] = origin.x + side.x * across + tangent.x * along;
        state.position[k + 1] = origin.y + 3.5 + Math.random() * 2.5;
        state.position[k + 2] = origin.z + side.z * across + tangent.z * along;
        state.velocity[k] = (Math.random() - .5) * 1.6; state.velocity[k + 1] = Math.random() * 1.5; state.velocity[k + 2] = (Math.random() - .5) * 1.6;
        state.spin[k] = Math.random() * 6; state.spin[k + 1] = Math.random() * 6; state.spin[k + 2] = Math.random() * 6;
        state.phase[i] = Math.random() * Math.PI * 2;
      }
      state.start = performance.now();
      setBursting(true);
      const timer = setTimeout(() => setBursting(false), DURATION * 1000);
      prevLapRef.current = myLap;
      return () => clearTimeout(timer);
    }
    prevLapRef.current = myLap;
  }, [myLap]);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    for (let i = 0; i < COUNT; i++) mesh.setColorAt(i, PALETTE[i % PALETTE.length]);
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, []);

  useFrame((_frame, dt) => {
    const mesh = meshRef.current;
    if (!mesh || !bursting) return;
    const t = (performance.now() - state.start) / 1000, step = Math.min(dt, 1 / 20);
    const shrink = 1 - Math.max(0, (t - DURATION + .6) / .6);
    for (let i = 0; i < COUNT; i++) {
      const k = i * 3;
      // Paper: gravity against strong drag, with a side-to-side flutter.
      state.velocity[k + 1] += (-9.8 - state.velocity[k + 1] * 4.5) * step;
      state.position[k] += (state.velocity[k] + Math.sin(t * 5 + state.phase[i]) * .6) * step;
      state.position[k + 1] += state.velocity[k + 1] * step;
      state.position[k + 2] += (state.velocity[k + 2] + Math.cos(t * 4 + state.phase[i]) * .6) * step;
      dummy.position.set(state.position[k], state.position[k + 1], state.position[k + 2]);
      dummy.rotation.set(state.spin[k] * t, state.spin[k + 1] * t, state.spin[k + 2] * t);
      dummy.scale.setScalar(Math.max(0, shrink));
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });

  // perf: mounted (hidden) from the start, so its shader is linked with the rest of the scene
  // behind the loading screen; created at the line, it stalled the lap's frame ~200 ms.
  return (
    <instancedMesh ref={meshRef} name="Finish confetti" args={[undefined, undefined, COUNT]} frustumCulled={false} visible={bursting}>
      <planeGeometry args={[0.07, 0.11]} />
      <meshBasicMaterial side={THREE.DoubleSide} />
    </instancedMesh>
  );
}
