// Shared cyclist cloning and normalization. Bike geometry determines scale and
// ground contact, so a victory pose or corrective morph cannot resize the rider.
import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export const CYCLIST_GLTF_URL = "/cyclist/cyclist-animation-suite.glb?rev=ride8";
/** The bike from the front of its front wheel to the back of its rear wheel (m): a real road bike
 *  (1.0 m wheelbase, 0.68 m wheels). It was 3 m, which made the rider 1.75× life size and every
 *  road beside him look far too narrow. */
export const BIKE_LENGTH_M = 1.7;
/** The chase camera's framing was tuned around the 3 m bike: its distances scale by this, so the
 *  rider fills the frame as before while the world reads at its true size. */
export const RIDER_FRAME_SCALE = BIKE_LENGTH_M / 3;

export interface CyclistInstance {
  wrapper: THREE.Group;
  frameMaterials: THREE.MeshStandardMaterial[];
  allMaterials: THREE.MeshStandardMaterial[];
  halfLength: number;
  frontAxleOffset: number;
  wheelRadius: number;
}

function wheelMesh(object: THREE.Object3D): boolean {
  if (!(object as THREE.Mesh).isMesh) return false;
  const name = object.name.toLowerCase();
  return name.startsWith("wheel") && !name.includes("empty");
}

/** Parts whose shadow reads in the sun's 1024² map over ±80 m (about 16 cm a texel): the rider,
 *  and the frame and wheels that outline the bike. Cranks, cogs, cables and the like are thinner
 *  than a texel, so each only cost a shadow draw per rider. */
function castsShadow(mesh: THREE.Mesh): boolean {
  return /^(body|helmet|frame)$/i.test(mesh.name) || wheelMesh(mesh);
}

const mergedParts = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();

/** Parts that share both a parent and a material draw as one mesh: the nine cassette cogs, the
 *  crank arms and spider, the two brake calipers, the jockey wheels. They move together, so this
 *  changes nothing on screen and saves a draw for each part merged (12 per rider). Every rider
 *  built from the same asset shares the merged geometry. */
function mergeSharedMaterialParts(root: THREE.Object3D) {
  const groups = new Map<string, THREE.Mesh[]>();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || mesh.morphTargetInfluences
      || Array.isArray(mesh.material) || mesh.children.length || !mesh.parent || mesh.matrix.determinant() <= 0) return;
    const key = `${mesh.parent.uuid}|${mesh.material.uuid}`;
    const group = groups.get(key);
    if (group) group.push(mesh); else groups.set(key, [mesh]);
  });
  for (const parts of groups.values()) {
    if (parts.length < 2) continue;
    const [first] = parts;
    let geometry = mergedParts.get(first.geometry);
    if (!geometry) {
      geometry = mergeGeometries(parts.map((part) => part.geometry.clone().applyMatrix4(part.matrix))) ?? undefined;
      if (!geometry) continue;
      mergedParts.set(first.geometry, geometry);
    }
    const merged = new THREE.Mesh(geometry, first.material);
    merged.name = first.name;
    first.parent!.add(merged);
    for (const part of parts) part.removeFromParent();
  }
}

function meshBounds(objects: THREE.Object3D[]): THREE.Box3 {
  const result = new THREE.Box3();
  for (const object of objects) {
    const mesh = object as THREE.Mesh;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    if (mesh.geometry.boundingBox) result.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
  }
  return result;
}

export function buildCyclistInstance(gltfScene: THREE.Group, length = BIKE_LENGTH_M): CyclistInstance {
  const inner = cloneSkinned(gltfScene) as THREE.Group;
  inner.updateMatrixWorld(true);
  const wheels: THREE.Object3D[] = [];
  let front: THREE.Object3D | undefined;
  let back: THREE.Object3D | undefined;
  inner.traverse((object) => {
    const name = object.name.toLowerCase();
    if (!front && name.includes("frontwheel")) front = object;
    if (!back && name.includes("backwheel")) back = object;
    if (wheelMesh(object)) wheels.push(object);
  });

  const initialBox = wheels.length ? meshBounds(wheels) : new THREE.Box3().setFromObject(inner);
  const initialSize = initialBox.getSize(new THREE.Vector3());
  const nativeLength = Math.max(initialSize.x, initialSize.z, .001);
  const fitScale = length / nativeLength;
  inner.scale.multiplyScalar(fitScale);
  inner.updateMatrixWorld(true);

  const bikeBox = wheels.length ? meshBounds(wheels) : new THREE.Box3().setFromObject(inner);
  const frontPosition = new THREE.Vector3();
  const backPosition = new THREE.Vector3();
  if (front && back) {
    front.getWorldPosition(frontPosition);
    back.getWorldPosition(backPosition);
  } else {
    const center = bikeBox.getCenter(new THREE.Vector3());
    frontPosition.copy(center).add(new THREE.Vector3(0, 0, length * .3));
    backPosition.copy(center).add(new THREE.Vector3(0, 0, -length * .3));
  }
  const middle = frontPosition.clone().add(backPosition).multiplyScalar(.5);
  inner.position.x -= middle.x;
  inner.position.y -= bikeBox.min.y;
  inner.position.z -= middle.z;
  inner.updateMatrixWorld(true);
  const forward = frontPosition.clone().sub(backPosition);
  const wrapper = new THREE.Group();
  wrapper.add(inner);
  wrapper.rotation.y = -Math.atan2(forward.x, forward.z);
  mergeSharedMaterialParts(inner);

  const frameMaterials: THREE.MeshStandardMaterial[] = [];
  const allMaterials: THREE.MeshStandardMaterial[] = [];
  const materialCopies = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  inner.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = castsShadow(mesh);
    const original = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const copies = original.map((material) => {
      let copy = materialCopies.get(material);
      if (!copy) {
        const name = material.name.toLowerCase();
        const paintedFrame = name.includes("frame") || name.includes("teamcolor") || name.includes("team_color");
        if (paintedFrame) {
          const paint = new THREE.MeshPhysicalMaterial();
          // Copy the standard glTF properties without overwriting physical-only defaults.
          THREE.MeshStandardMaterial.prototype.copy.call(paint, material);
          paint.defines = { STANDARD: "", PHYSICAL: "" };
          paint.map = null; // the old baked colour gradient is not neutral paint detail
          paint.clearcoat = .8;
          copy = paint;
        } else {
          copy = material.clone() as THREE.MeshStandardMaterial;
        }
        // This character's body is authored entirely with flat faces. PCA
        // corrective positions reconstruct correctly, but independently blended
        // morph normals do not. Derive each animated face normal in the shader.
        if (material.name.includes("| Body |")) copy.flatShading = true;
        // perf: the cogs and disc rotors are flat alpha-blended plates. Drawn two-sided in one
        // pass, not three.js's back-then-front pair, which also re-resolved their program twice
        // per mesh per frame (about 180 lookups a frame with the pack in view).
        if (copy.transparent && copy.side === THREE.DoubleSide) copy.forceSinglePass = true;
        materialCopies.set(material, copy);
        allMaterials.push(copy);
        if (paintedFrame) frameMaterials.push(copy);
      }
      return copy;
    });
    mesh.material = Array.isArray(mesh.material) ? copies : copies[0];
  });
  const wheelRadius = wheels.length
    ? Math.max(.05, (meshBounds([wheels[0]]).max.y - meshBounds([wheels[0]]).min.y) / 2)
    : length * .2;
  return {
    wrapper,
    frameMaterials,
    allMaterials,
    halfLength: length / 2,
    frontAxleOffset: Math.hypot(forward.x, forward.z) / 2,
    wheelRadius,
  };
}
