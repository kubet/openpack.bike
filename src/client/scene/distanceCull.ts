// Route-long layers (road sections, bridges) hold hundreds of objects that three.js would
// otherwise traverse, cull and sort every frame. Parts far from the camera are switched off
// outright a few times a second; frustum culling still handles the ones in range.
import { useRef, type RefObject } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";

const center = new THREE.Vector3(), box = new THREE.Box3();

/** One pass over `root`'s direct children: hidden beyond `maxDistance` metres of `camera`; beyond
 *  `releaseBeyond`, once each time they go there, their geometries' GPU copies are let go (a layer
 *  whose parts own their geometry). three.js uploads a part the first time it is drawn and keeps
 *  it: a 167 km route's road held ~50 MB of buffers by its end. Drawn again (a loop's next lap),
 *  a part is uploaded again. */
export function cullPass(root: THREE.Object3D, camera: THREE.Vector3, maxDistance: number, releaseBeyond: number, bounds: WeakMap<THREE.Object3D, THREE.Sphere>, released: WeakSet<THREE.Object3D>) {
  for (const child of root.children) {
    let sphere = bounds.get(child);
    if (!sphere) {
      child.updateWorldMatrix(true, true);
      box.setFromObject(child);
      if (box.isEmpty()) continue;
      sphere = box.getBoundingSphere(new THREE.Sphere());
      bounds.set(child, sphere);
    }
    const away = center.copy(sphere.center).distanceTo(camera) - sphere.radius;
    child.visible = away < maxDistance;
    if (away <= releaseBeyond) released.delete(child);
    else if (!released.has(child)) { released.add(child); child.traverse(o => (o as THREE.Mesh).geometry?.dispose()); }
  }
}

/** Hide direct children of `ref` whose bounds lie beyond `maxDistance` metres of the camera, and
 *  let go of their GPU copies beyond `releaseBeyond` (cullPass). */
export function useDistanceCull(ref: RefObject<THREE.Object3D | null>, maxDistance: number, everyFrames = 12, releaseBeyond = Infinity) {
  const frame = useRef(0), bounds = useRef(new WeakMap<THREE.Object3D, THREE.Sphere>()), released = useRef(new WeakSet<THREE.Object3D>());
  useFrame(({ camera }) => {
    if (++frame.current % everyFrames) return;
    if (ref.current) cullPass(ref.current, camera.position, maxDistance, releaseBeyond, bounds.current, released.current);
  });
}
