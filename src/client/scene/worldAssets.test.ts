import { expect, test } from "bun:test";
import * as THREE from "three";
import { SCATTER_STRIDE, type WorldScatterPlan } from "../../terrain/scatter/worldScatter";
import { createWorldScatter } from "./worldAssets";

test("an emptied scatter batch makes no mesh (no draw, no instance-colour-less shader variant)", () => {
  const one = new Float32Array(SCATTER_STRIDE); one.set([10, 0, 10, 0, 1, 1, 1, 1]);
  const plan = { batches: { broadleaf: new Float32Array(0), bush: one }, instances: 1 } as unknown as WorldScatterPlan;
  const lod = createWorldScatter(plan, { cx: 0, cz: 0, size: 512, stats: { minHeight: 0, maxHeight: 10 } } as never);
  const meshes: THREE.InstancedMesh[] = [];
  lod.traverse(o => { if ((o as THREE.InstancedMesh).isInstancedMesh) meshes.push(o as THREE.InstancedMesh); });
  expect(meshes.map(m => m.name).sort()).toEqual(["World bush near"]);
  expect(meshes.every(m => m.count > 0 && m.instanceColor)).toBe(true);
});
