import { expect, test } from "bun:test";
import * as THREE from "three";
import { shareShadowDepth } from "./shadowDepth";

test("shadow casters of one kind share a depth material; other kinds, cutouts and their own keep theirs", () => {
  const box = new THREE.BoxGeometry(), plain = () => new THREE.Mesh(box, new THREE.MeshStandardMaterial());
  const a = plain(), b = plain(), trees = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial(), 4), more = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial(), 9);
  const rider = new THREE.SkinnedMesh(box, new THREE.MeshStandardMaterial());
  for (const m of [a, b, trees, more, rider]) shareShadowDepth(m);
  expect(a.customDepthMaterial).toBeDefined();
  expect(b.customDepthMaterial).toBe(a.customDepthMaterial!);
  expect(more.customDepthMaterial).toBe(trees.customDepthMaterial!);
  expect(trees.customDepthMaterial).not.toBe(a.customDepthMaterial!);
  expect(rider.customDepthMaterial).not.toBe(a.customDepthMaterial!);
  expect(rider.customDepthMaterial).not.toBe(trees.customDepthMaterial!);
  expect((a.customDepthMaterial as THREE.MeshDepthMaterial).depthPacking).toBe(THREE.RGBADepthPacking);
  // A leaf cut out of its map keeps THREE's own variant; a mesh with a depth material keeps it.
  const leaf = new THREE.Mesh(box, new THREE.MeshStandardMaterial({ map: new THREE.Texture(), alphaTest: .5 }));
  const own = new THREE.MeshDepthMaterial(), near = new THREE.Mesh(box, new THREE.MeshStandardMaterial());
  near.customDepthMaterial = own;
  shareShadowDepth(leaf); shareShadowDepth(near);
  expect(leaf.customDepthMaterial).toBeUndefined();
  expect(near.customDepthMaterial).toBe(own);
});
