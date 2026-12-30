// Distant landscape on real-terrain routes (see world/horizon.ts).
//
// The radial grid is built in the terrain worker around the camera and rebuilt
// after RECENTRE metres of travel. It draws only where no terrain chunk did
// (stencil), and sinks under the chunk ring so it never covers roads or water.

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { getRealTerrain } from "../mapClient";
import { generateHorizonOffThread, isTerrainWorkerReady } from "../terrainWorkerClient";
import { HORIZON, horizonIndices } from "../world/horizon";
import { TERRAIN_STENCIL, terrainCoverage } from "./terrainCoverage";

/** Camera travel (m) before the grid is resampled around the new position. */
const RECENTRE = 200;
/** View distance with the distant landscape. Depth precision is set by the near plane. */
export const HORIZON_FAR = HORIZON.outer + 6000;

export function RealHorizon() {
  return getRealTerrain() ? <HorizonMesh /> : null;
}

function HorizonMesh() {
  const camera = useThree(s => s.camera) as THREE.PerspectiveCamera;
  const state = useRef({ x: Infinity, z: Infinity, pending: false, alive: true });
  const { geometry, material, cover } = useMemo(() => {
    const n = HORIZON.rings * HORIZON.segments, geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geometry.setIndex(new THREE.BufferAttribute(horizonIndices(), 1));
    const cover = { value: new THREE.Vector4() };
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    material.stencilWrite = true;
    material.stencilRef = TERRAIN_STENCIL;
    material.stencilFunc = THREE.NotEqualStencilFunc;
    material.onBeforeCompile = shader => {
      shader.uniforms.uCover = cover;
      shader.vertexShader = `uniform vec4 uCover;\n${shader.vertexShader}`.replace("#include <begin_vertex>", `#include <begin_vertex>
        // Inside the chunk ring the mesh sinks, so where chunks are still streaming it
        // shows as ground, and it never rises over roads, water or verges drawn there.
        float coverInside = min(min(transformed.x - uCover.x, uCover.z - transformed.x), min(transformed.z - uCover.y, uCover.w - transformed.z));
        transformed.y -= 12.0 * smoothstep(0.0, 150.0, coverInside);`);
    };
    material.customProgramCacheKey = () => "real-horizon";
    return { geometry, material, cover };
  }, []);

  useEffect(() => {
    const far = camera.far;
    camera.far = Math.max(far, HORIZON_FAR); camera.updateProjectionMatrix();
    const current = state.current;
    current.alive = true;
    return () => {
      current.alive = false;
      camera.far = far; camera.updateProjectionMatrix();
      geometry.dispose(); material.dispose();
    };
  }, [camera, geometry, material]);

  useFrame(() => {
    cover.value.set(terrainCoverage.minX, terrainCoverage.minZ, terrainCoverage.maxX, terrainCoverage.maxZ);
    const s = state.current, x = camera.position.x, z = camera.position.z;
    if (s.pending || !isTerrainWorkerReady() || Math.hypot(x - s.x, z - s.z) < RECENTRE) return;
    s.pending = true;
    generateHorizonOffThread(x, z).then(mesh => {
      s.pending = false;
      if (!s.alive) return;
      s.x = x; s.z = z;
      (geometry.getAttribute("position") as THREE.BufferAttribute).copyArray(mesh.positions).needsUpdate = true;
      (geometry.getAttribute("color") as THREE.BufferAttribute).copyArray(mesh.colors).needsUpdate = true;
      // perf: normals come from the worker (a 40k-triangle pass per recentre off the frame).
      if (mesh.normals) (geometry.getAttribute("normal") as THREE.BufferAttribute).copyArray(mesh.normals).needsUpdate = true;
      else geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
    }, error => {
      // Retry after moving on; a replaced route aborts quietly.
      s.pending = false; s.x = x; s.z = z;
      if (s.alive && error?.name !== "AbortError") console.warn("[terrain] distant landscape:", error);
    });
  });

  // Drawn after the terrain chunks so their stencil marks are in place. Visible from the
  // start (all-zero triangles draw nothing) so the shader compiles behind the loading screen.
  return <mesh name="Distant landscape" geometry={geometry} material={material} frustumCulled={false} renderOrder={2} />;
}
