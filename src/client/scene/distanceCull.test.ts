import { expect, test } from "bun:test";
import * as THREE from "three";
import { cullPass } from "./distanceCull";

// A road section far behind is hidden, and its GPU copy let go once (three.js kept every section it
// had drawn: ~50 MB by the end of a 167 km route); near again it is drawn (and uploaded) again.
test("far road sections are hidden, and their GPU copies let go once each time they go far", () => {
  const root = new THREE.Group(), geometry = new THREE.BoxGeometry(10, 1, 10), section = new THREE.Mesh(geometry);
  section.position.set(0, 0, 10_000); root.add(section);
  let disposed = 0;
  geometry.addEventListener("dispose", () => disposed++);
  const bounds = new WeakMap<THREE.Object3D, THREE.Sphere>(), released = new WeakSet<THREE.Object3D>(), at = (z: number) => new THREE.Vector3(0, 0, z);
  cullPass(root, at(9_000), 3500, 7000, bounds, released);
  expect([section.visible, disposed]).toEqual([true, 0]);
  cullPass(root, at(5_000), 3500, 7000, bounds, released);
  expect([section.visible, disposed]).toEqual([false, 0]);
  cullPass(root, at(0), 3500, 7000, bounds, released);
  cullPass(root, at(-1_000), 3500, 7000, bounds, released);
  expect([section.visible, disposed]).toEqual([false, 1]);
  cullPass(root, at(8_000), 3500, 7000, bounds, released);
  expect([section.visible, disposed]).toEqual([true, 1]);
  cullPass(root, at(0), 3500, 7000, bounds, released);
  expect(disposed).toBe(2);
  // A layer that doesn't ask keeps its copies.
  cullPass(root, at(-50_000), 3500, Infinity, new WeakMap(), new WeakSet());
  expect(disposed).toBe(2);
});
