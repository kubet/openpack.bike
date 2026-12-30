import { expect, test } from "bun:test";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { CyclistAnimator } from "./cyclistAnimation";
import { buildCyclistInstance } from "./cyclistModel";

// The public source has only this rider: it must carry every name the game looks for.
test("the stand-in rider builds, pedals and rocks like the game's own", async () => {
  const bytes = await Bun.file(new URL("../../../cyclist/stand-in/cyclist-animation-suite.glb", import.meta.url)).arrayBuffer();
  // No image decoder here: the same file without its texture.
  const view = new DataView(bytes), size = view.getUint32(12, true), json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, size)));
  delete json.textures; delete json.images; delete json.samplers;
  for (const m of json.materials) delete m.pbrMetallicRoughness.baseColorTexture;
  const text = new TextEncoder().encode(JSON.stringify(json)), room = Math.ceil(text.length / 4) * 4, bin = new Uint8Array(bytes, 20 + size);
  const glb = new Uint8Array(20 + room + bin.length).fill(32), head = new DataView(glb.buffer);
  glb.set(new Uint8Array(bytes, 0, 20)); glb.set(text, 20); glb.set(bin, 20 + room);
  head.setUint32(8, glb.length, true); head.setUint32(12, room, true);
  const gltf = await new GLTFLoader().parseAsync(glb.buffer, "");

  const rider = buildCyclistInstance(gltf.scene as THREE.Group);
  expect(rider.wheelRadius).toBeCloseTo(.34, 1);
  expect(rider.frameMaterials).toHaveLength(1);
  for (const role of ["Body", "Helmet", "Glasses"]) expect(rider.allMaterials.some(m => m.name.includes(`| ${role} |`))).toBe(true);

  const animator = new CyclistAnimator(rider.wrapper, gltf.animations, { wheelRadius: rider.wheelRadius });
  const at = (name: string) => { rider.wrapper.updateMatrixWorld(true); return rider.wrapper.getObjectByName(name)!.getWorldPosition(new THREE.Vector3()); };
  const before = at("FootL"), bars = at("CTRLHandL");
  for (let i = 0; i < 90; i++) {
    animator.update(1 / 60, { speedMps: 9, cadenceRpm: 90, posture: "standing" });
    expect(at("FootL").distanceTo(at("CTRLPedalL"))).toBeLessThan(.16);
  }
  expect(at("FootL").distanceTo(before)).toBeGreaterThan(.02);
  expect(at("CTRLHandL").distanceTo(bars)).toBeGreaterThan(.001);
  animator.dispose();
});
