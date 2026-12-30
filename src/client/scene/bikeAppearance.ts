import * as THREE from "three";
import type { BikeAppearance } from "@shared/bikeAppearance";
import type { CyclistInstance } from "./cyclistModel";

/** The lettering (green channel): the down-tube wordmark and the head badge, baked along the
 *  frame's fitted tube axes. */
export const BIKE_LIVERY_URL = "/cyclist/appearance/Bike_Livery.png?rev=paint4";
const PATTERN_INDEX: Record<BikeAppearance["pattern"], number> = { none: 0, stripe: 1, twotone: 2, fade: 3, speckle: 4, checker: 5 };
interface Binding {
  primary: THREE.IUniform<THREE.Color>;
  secondary: THREE.IUniform<THREE.Color>;
  pattern: THREE.IUniform<number>;
  mask: THREE.IUniform<THREE.Texture>;
  toModel: THREE.IUniform<THREE.Matrix4>;
}
const bindings = new WeakMap<THREE.Material, Binding>();

/** The frame mesh's local space to the bike model's own (the GLB's: Y up, the bike along Z with its
 *  front at −Z, metres), so the patterns sit on the same tubes whatever the rider's place or scale. */
function frameToModel(instance: CyclistInstance, material: THREE.Material): THREE.Matrix4 {
  const model = instance.wrapper.children[0], out = new THREE.Matrix4();
  if (!model) return out;
  instance.wrapper.updateMatrixWorld(true);
  instance.wrapper.traverse(node => {
    const mesh = node as THREE.Mesh;
    if (mesh.isMesh && (Array.isArray(mesh.material) ? mesh.material.includes(material) : mesh.material === material))
      out.copy(model.matrixWorld).invert().multiply(mesh.matrixWorld);
  });
  return out;
}

/** Paint as the shader draws it from the frame's geometry: no masks to place, so each pattern's edges
 *  follow the tubes. Stripe: a band at one height, crossing the fork crown, the top of the down tube,
 *  the seat tube and the seat stays. Two-tone: everything behind the seat tube, and the fork. Fade:
 *  front to back. The lettering takes whichever colour contrasts with the paint under it. */
export function applyBikeAppearance(instance: CyclistInstance, style: BikeAppearance, mask: THREE.Texture): void {
  for (const material of instance.frameMaterials) {
    let binding = bindings.get(material);
    if (!binding) {
      binding = {
        primary: { value: new THREE.Color() }, secondary: { value: new THREE.Color() },
        pattern: { value: 0 }, mask: { value: mask }, toModel: { value: frameToModel(instance, material) },
      };
      bindings.set(material, binding);
      const uniforms = binding;
      material.color.set(0xffffff);
      material.map = null;
      material.onBeforeCompile = shader => {
        shader.uniforms.bikePrimary = uniforms.primary;
        shader.uniforms.bikeSecondary = uniforms.secondary;
        shader.uniforms.bikePattern = uniforms.pattern;
        shader.uniforms.bikeLivery = uniforms.mask;
        shader.uniforms.bikeToModel = uniforms.toModel;
        shader.vertexShader = "uniform mat4 bikeToModel;\nvarying vec2 vBikeUv;\nvarying vec3 vBikeModel;\n" + shader.vertexShader.replace(
          "#include <begin_vertex>", "#include <begin_vertex>\nvBikeUv = uv;\nvBikeModel = (bikeToModel * vec4(position, 1.0)).xyz;",
        );
        shader.fragmentShader = `
          uniform vec3 bikePrimary;
          uniform vec3 bikeSecondary;
          uniform float bikePattern;
          uniform sampler2D bikeLivery;
          varying vec2 vBikeUv;
          varying vec3 vBikeModel;
          float bikeHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
          // How much of the secondary colour this point takes (model space: Y up, front at -Z).
          float bikeSecondaryShare(vec3 p) {
            if (bikePattern < 0.5) return 0.0;
            if (bikePattern > 3.5) {
              if (bikePattern < 4.5) {
                // Speckle: dots of the secondary on a 12 mm lattice, more of them toward the back (the
                // fade, made of splatter). Far off, where a dot is under a pixel, their average shows.
                vec3 q = p * 85.0, cell = floor(q), f = fract(q) - 0.5;
                vec3 jitter = vec3(bikeHash(cell + 17.0), bikeHash(cell + 31.0), bikeHash(cell + 47.0)) - 0.5;
                float rear = smoothstep(0.0, 1.0, (p.z + 0.33) / 1.11), chance = 0.08 + 0.8 * rear;
                float on = step(1.0 - chance, bikeHash(cell)), radius = 0.2 + 0.1 * bikeHash(cell + 5.0);
                float d = length(f - jitter * 0.45), aa = max(fwidth(d), 0.001);
                float dot = on * (1.0 - smoothstep(radius - aa, radius + aa, d));
                return mix(dot, chance * 0.16, clamp(fwidth(q.z) * 2.0 - 0.6, 0.0, 1.0));
              }
              // Checker: a band of checks across the frame at the stripe's height, three rows of
              // 33 mm; far off, where a check is under two pixels, an even mix.
              float band = smoothstep(0.630, 0.636, p.y) * (1.0 - smoothstep(0.725, 0.731, p.y));
              vec2 c = vec2(p.z, p.y - 0.6305) / 0.0335;
              float check = mod(floor(c.x) + floor(c.y), 2.0), blur = clamp(max(fwidth(c.x), fwidth(c.y)) * 2.0 - 0.5, 0.0, 1.0);
              return band * mix(check, 0.5, blur);
            }
            if (bikePattern < 1.5) return smoothstep(0.638, 0.646, p.y) * (1.0 - smoothstep(0.712, 0.720, p.y));
            if (bikePattern < 2.5) {
              // Behind the seat tube (its axis from the top tube to the bottom bracket), 3 cm clear of it.
              vec2 a = vec2(0.492, 0.831), along = normalize(vec2(0.335, 0.286) - a);
              float behind = dot(vec2(p.z, p.y) - a, vec2(-along.y, along.x));
              float fork = (1.0 - smoothstep(-0.155, -0.145, p.z)) * (1.0 - smoothstep(0.690, 0.700, p.y));
              return max(smoothstep(0.022, 0.030, behind), fork);
            }
            // A short blend, mid-frame: two colours mixed over a long run go grey.
            return smoothstep(0.34, 0.66, (p.z + 0.33) / 1.11);
          }
        ` + shader.fragmentShader.replace("#include <map_fragment>", `
          float share = bikeSecondaryShare(vBikeModel);
          vec3 paint = mix(bikePrimary, bikeSecondary, share);
          diffuseColor.rgb = mix(paint, mix(bikeSecondary, bikePrimary, step(0.5, share)), texture2D(bikeLivery, vBikeUv).g);
        `);
      };
      material.customProgramCacheKey = () => "openpack-bike-paint-v4";
      material.needsUpdate = true;
    }
    binding.primary.value.set(style.primary);
    binding.secondary.value.set(style.secondary);
    binding.pattern.value = PATTERN_INDEX[style.pattern];
    binding.mask.value = mask;
    material.roughness = style.finish === "gloss" ? .30 : style.finish === "satin" ? .45 : .70;
    material.metalness = .035;
    if ((material as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) {
      const paint = material as THREE.MeshPhysicalMaterial;
      paint.clearcoat = style.finish === "gloss" ? .95 : style.finish === "satin" ? .5 : .12;
      paint.clearcoatRoughness = style.finish === "gloss" ? .16 : style.finish === "satin" ? .3 : .55;
      paint.ior = 1.46;
    }
  }
}
