// Shader programs compile off the frame. three.js links a program the first time a material is
// drawn and then blocks on it: 80–700 ms per program on a busy machine, the worst hitches of a
// ride (a bridge's first sight, the first chunk of a town, a mounted ghost). New content is
// compiled with KHR_parallel_shader_compile before it joins the scene, and the whole scene once
// when the ride has loaded (far, hidden parts too, and the shadow-depth variant of every caster).
import * as THREE from "three";
import { shareShadowDepth } from "./shadowDepth";

let target: THREE.WebGLRenderTarget | null = null;
/** Stand-in depth materials stay alive: a program is freed with the last material using it. */
const depthKeepers = new Map<string, THREE.MeshDepthMaterial>();
const SHADOW_SIDE: Record<number, THREE.Side> = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide };
type Drawable = THREE.Mesh | THREE.Points | THREE.Line | THREE.Sprite;

/** Runs `compile` the way the frame will draw: into a render target (the composer's buffer and
 *  the shadow map are linear, and the output colour space is part of a program's key). */
function asDrawn<T>(gl: THREE.WebGLRenderer, compile: () => T): T {
  const previous = gl.getRenderTarget(), activeCubeFace = gl.getActiveCubeFace(), activeMipmapLevel = gl.getActiveMipmapLevel();
  gl.setRenderTarget(target ??= new THREE.WebGLRenderTarget(1, 1));
  try { return compile(); }
  finally { gl.setRenderTarget(previous, activeCubeFace, activeMipmapLevel); }
}

/** What a program key reads from the object and its geometry (WebGLPrograms.getParameters). */
function objectKey(object: Drawable): string {
  const g = object.geometry as THREE.BufferGeometry, mesh = object as THREE.InstancedMesh & { morphTexture?: unknown; isBatchedMesh?: boolean };
  const morph = Object.entries(g.morphAttributes).map(([k, v]) => `${k}${v.length}`).join("");
  return [mesh.isInstancedMesh ? 1 : 0, mesh.instanceColor ? 1 : 0, mesh.morphTexture ? 1 : 0, mesh.isBatchedMesh ? 1 : 0, (object as THREE.SkinnedMesh).isSkinnedMesh ? 1 : 0, morph,
    g.attributes.tangent ? 1 : 0, g.attributes.color?.itemSize ?? 0, g.attributes.uv ? 1 : 0, object.receiveShadow ? 1 : 0, (object as THREE.Points).isPoints ? 1 : 0].join("");
}

/**
 * Compile every program `root` can need against `scene`'s lights and fog without blocking, and
 * resolve once all are linked (at once when they exist already). One stand-in object per program
 * variant is compiled, not every object; meshes also get the depth program a shadow caster of
 * their kind uses, which THREE's `compile` leaves to the first shadow pass. Never rejects.
 */
export function warmScene(gl: THREE.WebGLRenderer, root: THREE.Object3D, camera: THREE.Camera, scene: THREE.Scene): Promise<void> {
  const variants = new Map<string, [Drawable, THREE.Material]>(), depths = new Map<string, [Drawable, THREE.Material]>();
  // The lights are part of every program's key (depth ones too): a variant compiled before the
  // sun joined the scene is not the one the shadow pass will ask for.
  let lights = "";
  scene.traverseVisible(object => { const light = object as THREE.Light; if (light.isLight) lights += `${light.type}${light.castShadow ? 1 : 0}`; });
  root.traverse(object => {
    const drawable = object as Drawable & { isMesh?: boolean; isLine?: boolean; isSprite?: boolean; isPoints?: boolean };
    if (!(drawable.isMesh || drawable.isLine || drawable.isPoints || drawable.isSprite) || !drawable.material) return;
    const key = objectKey(drawable);
    for (const material of Array.isArray(drawable.material) ? drawable.material : [drawable.material]) {
      const own = material.uuid + key;
      if (!variants.has(own)) variants.set(own, [drawable, material]);
      // Every mesh, not only today's casters: parts switch their shadows on as the camera nears.
      if (!(drawable as THREE.Mesh).isMesh) continue;
      // (Its kind's shared depth material, before it is compiled: shadowDepth.ts.)
      shareShadowDepth(drawable as THREE.Mesh);
      const m = material as THREE.MeshStandardMaterial, side = material.shadowSide ?? SHADOW_SIDE[material.side];
      const custom = drawable.customDepthMaterial;
      if (custom) {
        // Its own depth material, on the side the shadow pass will give it.
        const customKey = `${lights}${custom.uuid}${key}${side}`;
        if (!depthKeepers.has(customKey)) { custom.side = side; depthKeepers.set(customKey, custom as THREE.MeshDepthMaterial); depths.set(customKey, [drawable, custom]); }
        continue;
      }
      const depthKey = `${lights}${key}${side}${m.map ? 1 : 0}${m.alphaMap ? 1 : 0}${material.alphaTest > 0 ? 1 : 0}${m.displacementMap ? 1 : 0}`;
      if (depthKeepers.has(depthKey)) continue;
      const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side, map: m.map ?? null, alphaMap: m.alphaMap ?? null, alphaTest: material.alphaTest, displacementMap: m.displacementMap ?? null });
      depthKeepers.set(depthKey, depth); depths.set(depthKey, [drawable, depth]);
    }
  });
  // The shadow pass draws without the scene's fog (and a program's key records whether there is fog).
  const fog = scene.fog;
  return Promise.all([compileStandIns(gl, variants, camera, scene), (() => { scene.fog = null; try { return compileStandIns(gl, depths, camera, scene); } finally { scene.fog = fog; } })()]).then(() => undefined);
}

/** Stand-ins: each variant's object, childless and wearing that material, under one parent so a
 *  single compile gathers the lights once. Nothing is reparented and all is restored after. */
function compileStandIns(gl: THREE.WebGLRenderer, variants: Map<string, [Drawable, THREE.Material]>, camera: THREE.Camera, scene: THREE.Scene): Promise<void> {
  if (!variants.size) return Promise.resolve();
  const standIns = [...variants.values()], saved = standIns.map(([object]) => [object.material, object.children] as const);
  const holder = new THREE.Group();
  holder.children = standIns.map(([object, material]) => { object.material = material; object.children = []; return object; });
  try { return asDrawn(gl, () => compileAsync(gl, holder, camera, scene)).then(() => resolveLinks(gl, standIns.map(([, material]) => material))); }
  catch { return Promise.resolve(); }
  finally { standIns.forEach(([object], i) => { object.material = saved[i][0]; object.children = saved[i][1] as THREE.Object3D[]; }); }
}

/** THREE's compileAsync, but a material disposed before its program linked (its scene left
 *  meanwhile: a route switched on the home page) is let go: it has no program, and THREE's own
 *  poll read one from it in a timer, throwing out of reach. */
function compileAsync(gl: THREE.WebGLRenderer, holder: THREE.Object3D, camera: THREE.Camera, scene: THREE.Scene): Promise<void> {
  const pending = gl.compile(holder, camera, scene);
  return new Promise(resolve => {
    const check = () => {
      for (const material of pending) {
        const program = (gl.properties.get(material) as { currentProgram?: { isReady(): boolean } }).currentProgram;
        if (!program || program.isReady()) pending.delete(material);
      }
      if (pending.size) setTimeout(check, 10); else resolve();
    };
    check();
  });
}

/** A linked program still resolves on its first use (log check, uniform and attribute tables;
 *  in ANGLE the backend's own link, 40–50 ms on a busy machine). Do that now, off the frame,
 *  for every program these materials hold; ones already in use cost nothing. */
function resolveLinks(gl: THREE.WebGLRenderer, materials: THREE.Material[]) {
  for (const material of materials) {
    const programs = (gl.properties.get(material) as { programs?: Map<string, { getUniforms(): unknown; getAttributes(): unknown }> }).programs;
    programs?.forEach(program => { program.getUniforms(); program.getAttributes(); });
  }
}
