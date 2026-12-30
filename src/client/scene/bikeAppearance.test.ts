import { expect,test } from "bun:test";
import * as THREE from "three";
import { BIKE_APPEARANCE_PRESETS } from "@shared/bikeAppearance";
import { applyBikeAppearance } from "./bikeAppearance";
import type { CyclistInstance } from "./cyclistModel";
test("paint preserves kit materials, shares detail texture/program and isolates rider uniforms",()=>{
  const instance=()=>{const frame=new THREE.MeshPhysicalMaterial({name:"Bike frame",map:new THREE.Texture()}),body=new THREE.MeshStandardMaterial({name:"Cyclist | Body | Baked PBR"});return {wrapper:new THREE.Group(),frameMaterials:[frame],allMaterials:[frame,body],halfLength:1.5,frontAxleOffset:.9,wheelRadius:.6} as CyclistInstance;};
  const a=instance(),b=instance(),kitColor=a.allMaterials[1].color.clone();
  const mask=new THREE.Texture();
  applyBikeAppearance(a,BIKE_APPEARANCE_PRESETS[0].style,mask);applyBikeAppearance(b,BIKE_APPEARANCE_PRESETS[3].style,mask);
  const compile=(i:CyclistInstance)=>{const s={uniforms:{} as Record<string,THREE.IUniform>,vertexShader:"#include <begin_vertex>",fragmentShader:"#include <map_fragment>"};i.frameMaterials[0].onBeforeCompile(s as THREE.WebGLProgramParametersWithUniforms,{} as THREE.WebGLRenderer);return s;};
  const first=compile(a),second=compile(b),version=a.frameMaterials[0].version;
  expect(first.uniforms.bikeLivery.value).toBe(second.uniforms.bikeLivery.value);
  expect(first.uniforms.bikePrimary.value).not.toBe(second.uniforms.bikePrimary.value);
  expect(a.frameMaterials[0].customProgramCacheKey()).toBe(b.frameMaterials[0].customProgramCacheKey());
  applyBikeAppearance(a,{...BIKE_APPEARANCE_PRESETS[0].style,primary:"#ffffff",pattern:"twotone",finish:"matte"},mask);
  expect(first.uniforms.bikePrimary.value.getHexString()).toBe("ffffff");
  expect(second.uniforms.bikePrimary.value.getHexString()).toBe(BIKE_APPEARANCE_PRESETS[3].style.primary.slice(1));
  expect(a.frameMaterials[0].version).toBe(version);
  expect(a.allMaterials[1].color.equals(kitColor)).toBe(true);
  expect(a.frameMaterials[0].map).toBeNull();
  expect((a.frameMaterials[0] as THREE.MeshPhysicalMaterial).clearcoat).toBe(.12);
  expect(a.allMaterials[1].onBeforeCompile).toBe(THREE.Material.prototype.onBeforeCompile);
  // The repeating patterns (speckle, checker) are filtered: under a pixel they show their average, not shimmer.
  expect(first.fragmentShader.match(/fwidth\(/g)?.length).toBeGreaterThanOrEqual(3);
});
