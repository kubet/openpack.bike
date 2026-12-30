// The route's landmarks on the skyline beyond the streamed chunks (see world/skyline.ts).
//
// One mesh, one draw, no shadows, the scene's fog. Every vertex carries its landmark's anchor:
// where the chunk that draws the full model is in the scene with all its parts (the streamer's
// `chunksDrawn` window), the vertex shader folds the silhouette away, so the far and the full
// model never show together and never both miss. Built once per route in the terrain worker; the
// mesh is in the scene from the start (one empty triangle) so its program links behind the
// loading screen.

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { getRealTerrain, getRouteWorld } from "../mapClient";
import { generateSkylineOffThread, isTerrainWorkerReady } from "../terrainWorkerClient";
import { logEvent } from "../perfTrace";
import { CHUNK_WINDOW, chunksDrawn } from "./terrainCoverage";

export function FarLandmarks() {
  return getRealTerrain() && getRouteWorld() ? <Landmarks /> : null;
}

function Landmarks() {
  const state = useRef({ requested: false, alive: true });
  const { geometry, material, ring } = useMemo(() => {
    const geometry = new THREE.BufferGeometry();
    for (const [name, size] of [["position", 3], ["normal", 3], ["color", 3], ["anchor", 3]] as const) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(3 * size), size));
    geometry.setIndex([0, 1, 2]);
    const ring = { value: new THREE.Vector3() }, drawn = { value: chunksDrawn.flags };
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    material.onBeforeCompile = shader => {
      shader.uniforms.uWindow = ring; shader.uniforms.uDrawn = drawn;
      shader.vertexShader = `attribute vec3 anchor;\nuniform vec3 uWindow;\nuniform float uDrawn[${CHUNK_WINDOW * CHUNK_WINDOW}];\n${shader.vertexShader}`.replace("#include <begin_vertex>", `#include <begin_vertex>
        // The full model's chunk is in the scene: fold this landmark to one point (nothing drawn).
        vec2 cell = floor(anchor.xy / uWindow.z) - uWindow.xy;
        if (anchor.z < 0.5 && cell.x >= 0.0 && cell.y >= 0.0 && cell.x < ${CHUNK_WINDOW}.0 && cell.y < ${CHUNK_WINDOW}.0 && uDrawn[int(cell.y) * ${CHUNK_WINDOW} + int(cell.x)] > 0.5) transformed = vec3(0.0, -1e5, 0.0);`);
    };
    material.customProgramCacheKey = () => "far-landmarks";
    return { geometry, material, ring };
  }, []);

  useEffect(() => {
    const current = state.current;
    current.alive = true;
    return () => { current.alive = false; geometry.dispose(); material.dispose(); };
  }, [geometry, material]);

  useFrame(() => {
    ring.value.set(chunksDrawn.x, chunksDrawn.z, chunksDrawn.size);
    const s = state.current;
    if (s.requested || !isTerrainWorkerReady()) return;
    s.requested = true;
    generateSkylineOffThread().then(sky => {
      if (!s.alive || !sky.mesh) return;
      const started = performance.now(), m = sky.mesh;
      geometry.setAttribute("position", new THREE.BufferAttribute(m.positions, 3));
      geometry.setAttribute("normal", new THREE.BufferAttribute(m.normals, 3));
      geometry.setAttribute("color", new THREE.BufferAttribute(m.colors, 3));
      geometry.setAttribute("anchor", new THREE.BufferAttribute(m.extra!, 3));
      geometry.setIndex(new THREE.BufferAttribute(m.indices!, 1));
      geometry.computeBoundingSphere();
      logEvent("skyline-worker", sky.ms);
      logEvent("skyline-finalize", performance.now() - started);
    }, error => {
      // A replaced route aborts quietly; another failure leaves the skyline empty.
      if (s.alive && error?.name !== "AbortError") console.warn("[terrain] skyline:", error);
    });
  });

  return <mesh name="Far landmarks" geometry={geometry} material={material} frustumCulled={false} renderOrder={1} />;
}
