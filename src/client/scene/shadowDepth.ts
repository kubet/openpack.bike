// Shadow casters of one kind share a depth material. THREE draws every caster's shadow with its
// one depth material, and that material's program follows the object (skinned, instanced, …): each
// switch between a rider, a bike and an instanced tree in the shadow pass re-derived the program
// (18 times a frame: 2–3 MB/s of garbage, and the work, on every frame of a ride). Casters whose
// material cuts out (an alpha-tested map), displaces or clips keep THREE's own per-material depth
// variant, which already follows that material.
import * as THREE from "three";

const byKind = new Map<string, THREE.MeshDepthMaterial>();

/** What of an object a depth program changes with (WebGLRenderer.setProgram's checks). */
function depthKind(mesh: THREE.Mesh): string {
  const m = mesh as THREE.InstancedMesh & { morphTexture?: unknown; isBatchedMesh?: boolean; colorTexture?: unknown }, g = mesh.geometry as THREE.BufferGeometry;
  const morph = Object.entries(g.morphAttributes).map(([k, v]) => `${k}${v.length}`).join("");
  return [m.isInstancedMesh ? 1 : 0, m.instanceColor ? 1 : 0, m.morphTexture ? 1 : 0, m.isBatchedMesh ? 1 : 0, m.colorTexture ? 1 : 0, (mesh as THREE.SkinnedMesh).isSkinnedMesh ? 1 : 0, morph].join("");
}

/** THREE gives a caster with this material a variant depth material of its own. */
function ownVariant(material: THREE.Material): boolean {
  const m = material as THREE.MeshStandardMaterial;
  return (!!(m.map || m.alphaMap) && material.alphaTest > 0) || (!!m.displacementMap && m.displacementScale !== 0) || (material.clipShadows && !!material.clippingPlanes?.length);
}

/** Give a mesh its kind's shared depth material (one it has already, or a variant's, it keeps). */
export function shareShadowDepth(mesh: THREE.Mesh) {
  if (mesh.customDepthMaterial || [mesh.material].flat().some(ownVariant)) return;
  const kind = depthKind(mesh);
  let depth = byKind.get(kind);
  if (!depth) byKind.set(kind, depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));
  mesh.customDepthMaterial = depth;
}
