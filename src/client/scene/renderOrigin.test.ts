import { expect, test } from "bun:test";
import * as THREE from "three";
import { drawAboutCamera, renderOrigin, RENDER_CELL, worldPositionUniform } from "./renderOrigin";

/** A 4×4 matrix (column-major, as three stores it) times a point, every operation in float32 as a GPU does it. */
function gpu(m: ArrayLike<number>, p: readonly number[]): number[] {
  const f = Math.fround, e = Array.from(m, f), q = p.map(f);
  return [0, 1, 2].map(r => f(f(f(f(e[r] * q[0]) + f(e[4 + r] * q[1])) + f(e[8 + r] * q[2])) + e[12 + r]));
}

test("73 km out, a vertex drawn model then view lands exactly; through modelViewMatrix it rounds by millimetres", () => {
  // The camera 4 m behind and 2 m above a ground vertex 73 km from the world's origin.
  const vertex = [Math.fround(-67925.375), 26.4, Math.fround(-27317.625)], camera = new THREE.PerspectiveCamera();
  camera.position.set(vertex[0] - 1.31, 28.4, vertex[2] + 4.07); camera.lookAt(vertex[0], vertex[1], vertex[2]); camera.updateMatrixWorld();
  const exact = new THREE.Vector3(...vertex).applyMatrix4(camera.matrixWorldInverse);
  // Before: the ground drawn in world coordinates (model = identity), modelViewMatrix × vertex.
  const before = gpu(camera.matrixWorldInverse.elements, vertex);
  // After: about the render origin, the camera shifted with the scene, model (−origin) then view.
  const ox = Math.round(camera.position.x / RENDER_CELL) * RENDER_CELL, oz = Math.round(camera.position.z / RENDER_CELL) * RENDER_CELL;
  const shifted = camera.clone(); shifted.position.x -= ox; shifted.position.z -= oz; shifted.updateMatrixWorld();
  const after = gpu(shifted.matrixWorldInverse.elements, gpu(new THREE.Matrix4().makeTranslation(-ox, 0, -oz).elements, vertex));
  const miss = (p: number[]) => Math.hypot(p[0] - exact.x, p[1] - exact.y, p[2] - exact.z);
  expect(miss(before)).toBeGreaterThan(.001);
  expect(miss(after)).toBeLessThan(.00005);
  // The patched chunk is what three draws with.
  expect(THREE.ShaderChunk.project_vertex).toContain("mvPosition = viewMatrix * ( modelMatrix * mvPosition );");
});

test("a frame is drawn about the camera's cell and everything is given back exactly after it", () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), light = new THREE.DirectionalLight(), rider = new THREE.Group();
  scene.add(light, rider);
  light.position.set(-67800, 300, -27200); rider.position.set(-67925.123456789, 26.4, -27317.987654321);
  camera.position.set(-67926.5, 28.4, -27313.25);
  const focus = worldPositionUniform({ value: new THREE.Vector3(-67926.5, 0, -27313.25) });
  scene.updateMatrixWorld(); camera.updateMatrixWorld();
  const riderWorld = rider.matrixWorld.clone(), cameraWorld = camera.matrixWorld.clone(), view = camera.matrixWorldInverse.clone();
  const undo = drawAboutCamera(scene), renderer = {} as THREE.WebGLRenderer, none = undefined as never;
  const draw = () => scene.onBeforeRender(renderer, scene, camera, none, none, none), drawn = () => scene.onAfterRender(renderer, scene, camera, none, none, none);
  draw();
  // Origin on the 1024 m grid nearest the camera; the rider a few metres from it, the camera too.
  expect(renderOrigin.value.toArray()).toEqual([-67584, 0, -27648]);
  expect(rider.matrixWorld.elements[12]).toBeCloseTo(-67925.123456789 + 67584, 9);
  expect(camera.matrixWorld.elements[14]).toBeCloseTo(-27313.25 + 27648, 9);
  // The light's own target (outside the scene) and the world-position uniforms move with it.
  expect(light.target.matrixWorld.elements[12]).toBe(67584);
  expect(focus.value.x).toBe(-67926.5 + 67584);
  drawn();
  expect(rider.matrixWorld.equals(riderWorld)).toBe(true);
  expect(camera.matrixWorld.equals(cameraWorld)).toBe(true);
  expect(camera.matrixWorldInverse.equals(view)).toBe(true);
  expect(light.target.matrixWorld.elements[12]).toBe(0);
  expect(focus.value.toArray()).toEqual([-67926.5, 0, -27313.25]);
  expect(renderOrigin.value.toArray()).toEqual([0, 0, 0]);
  // Near the world's origin nothing moves.
  camera.position.set(100, 2, -300); camera.updateMatrixWorld();
  draw();
  expect(renderOrigin.value.toArray()).toEqual([0, 0, 0]);
  expect(rider.matrixWorld.equals(riderWorld)).toBe(true);
  undo();
});
