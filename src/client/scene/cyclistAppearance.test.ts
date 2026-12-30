import { expect, test } from "bun:test";
import * as THREE from "three";
import { APPEARANCE_PRESETS } from "@shared/appearance";
import { applyCyclistAppearance, type AppearanceTextures } from "./cyclistAppearance";
import type { CyclistInstance } from "./cyclistModel";

test("shared shader programs keep per-rider uniforms independent during live recolouring", () => {
  const textures: AppearanceTextures = { kit: new THREE.Texture(), gear: new THREE.Texture(), helmet: new THREE.Texture(), glasses: new THREE.Texture() };
  function rider(): CyclistInstance {
    return { wrapper: new THREE.Group(), allMaterials: [new THREE.MeshStandardMaterial({ name: "Cyclist | Body | Baked PBR", map: new THREE.Texture() })],
      frameMaterials: [], halfLength: 1.5, frontAxleOffset: .9, wheelRadius: .6 };
  }
  const a = rider(), b = rider();
  applyCyclistAppearance(a, APPEARANCE_PRESETS[1].colors, textures);
  applyCyclistAppearance(b, APPEARANCE_PRESETS[4].colors, textures);
  const compile = (instance: CyclistInstance) => {
    const shader = { uniforms: {} as Record<string, THREE.IUniform>, fragmentShader: "#include <map_fragment>" };
    instance.allMaterials[0].onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    return shader;
  };
  const first = compile(a), second = compile(b);
  expect(a.allMaterials[0].customProgramCacheKey()).toBe(b.allMaterials[0].customProgramCacheKey());
  expect(first.uniforms.equipmentMask0.value).toBe(second.uniforms.equipmentMask0.value);
  expect(first.uniforms.equipment_jersey.value).not.toBe(second.uniforms.equipment_jersey.value);
  const otherColor = second.uniforms.equipment_jersey.value.clone();
  const version = a.allMaterials[0].version;
  applyCyclistAppearance(a, { ...APPEARANCE_PRESETS[1].colors, jersey: "#ffffff" }, textures);
  expect(first.uniforms.equipment_jersey.value.getHexString()).toBe("ffffff");
  expect(second.uniforms.equipment_jersey.value.equals(otherColor)).toBe(true);
  expect(a.allMaterials[0].version).toBe(version); // palette edits need no recompile
});
