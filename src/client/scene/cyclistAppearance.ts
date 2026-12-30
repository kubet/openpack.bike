import * as THREE from "three";
import type { AppearancePart, CyclistAppearance } from "@shared/appearance";
import type { CyclistInstance } from "./cyclistModel";

export const APPEARANCE_TEXTURE_URLS = {
  kit: "/cyclist/appearance/Body_Kit.png",
  gear: "/cyclist/appearance/Body_Gear.png",
  helmet: "/cyclist/appearance/Helmet.png",
  glasses: "/cyclist/appearance/Glasses.png",
};
export type AppearanceTextures = Record<keyof typeof APPEARANCE_TEXTURE_URLS, THREE.Texture>;
type Binding = { colors: Partial<Record<AppearancePart, { value: THREE.Color }>> };
const bindings = new WeakMap<THREE.Material, Binding>();

/** Uniform-only recolouring: no cloned atlases, new draw calls or animation resets. */
export function applyCyclistAppearance(instance: CyclistInstance, appearance: CyclistAppearance, textures: AppearanceTextures): void {
  for (const material of instance.allMaterials) {
    const role = material.name.includes("| Body |") ? "body" : material.name.includes("| Helmet |") ? "helmet"
      : material.name.includes("| Glasses |") ? "glasses" : null;
    if (!role) continue;
    let binding = bindings.get(material);
    if (!binding) {
      const groups: { texture: THREE.Texture; parts: AppearancePart[] }[] = role === "body"
        ? [{ texture: textures.kit, parts: ["jersey", "shorts", "accent"] }, { texture: textures.gear, parts: ["gloves", "socks", "shoes"] }]
        : role === "helmet" ? [{ texture: textures.helmet, parts: ["helmet"] }]
        : [{ texture: textures.glasses, parts: ["glasses", "lenses"] }];
      const colors: Binding["colors"] = {};
      for (const group of groups) for (const part of group.parts) colors[part] = { value: new THREE.Color(appearance[part]) };
      binding = { colors }; bindings.set(material, binding);
      material.onBeforeCompile = (shader) => {
        let declarations = "";
        let recolor = "vec3 equipmentPaint = vec3(0.0); float equipmentCoverage = 0.0;\n";
        groups.forEach((group, index) => {
          const name = `equipmentMask${index}`;
          shader.uniforms[name] = { value: group.texture };
          declarations += `uniform sampler2D ${name};\n`;
          recolor += `vec4 equipment${index} = texture2D(${name}, vMapUv);\n`;
          group.parts.forEach((part, channel) => {
            const uniform = `equipment_${part}`;
            shader.uniforms[uniform] = colors[part]!;
            declarations += `uniform vec3 ${uniform};\n`;
            const weight = `equipment${index}.${"rgb"[channel]}`;
            recolor += `equipmentCoverage += ${weight}; equipmentPaint += ${weight} * equipment${index}.a * ${uniform};\n`;
          });
        });
        recolor += "diffuseColor.rgb = diffuseColor.rgb * (1.0 - clamp(equipmentCoverage, 0.0, 1.0)) + equipmentPaint / max(1.0, equipmentCoverage);\n";
        shader.fragmentShader = declarations + shader.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>\n#ifdef USE_MAP\n${recolor}#endif`);
      };
      material.customProgramCacheKey = () => `cyclist-equipment-v1:${role}`;
      material.needsUpdate = true;
    }
    for (const [part, uniform] of Object.entries(binding.colors)) uniform!.value.set(appearance[part as AppearancePart]);
  }
}
