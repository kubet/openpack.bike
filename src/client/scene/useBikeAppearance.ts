import { useEffect } from "react";
import { useTexture } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { BikeAppearance } from "@shared/bikeAppearance";
import type { CyclistInstance } from "./cyclistModel";
import { applyBikeAppearance, BIKE_LIVERY_URL } from "./bikeAppearance";

function configure(texture: THREE.Texture | THREE.Texture[]) {
  for (const map of Array.isArray(texture) ? texture : [texture]) {
    if (!map.flipY && map.colorSpace === THREE.NoColorSpace && !map.premultiplyAlpha && map.anisotropy === 4) continue;
    map.flipY = false;
    map.colorSpace = THREE.NoColorSpace;
    map.premultiplyAlpha = false;
    map.anisotropy = 4;
    map.needsUpdate = true;
  }
}

const studios = new WeakMap<THREE.WebGLRenderer, { target: THREE.WebGLRenderTarget; users: number }>();

/** Softbox reflections for the bicycle when the preview has no environment.
 *  Outdoor worlds continue to supply their own lighting. The rider materials
 *  are never assigned this preview environment. */
function acquireStudio(gl: THREE.WebGLRenderer) {
  let entry = studios.get(gl);
  if (!entry) {
    const room = new RoomEnvironment();
    const generator = new THREE.PMREMGenerator(gl);
    const target = generator.fromScene(room, .04);
    target.texture.name = "Bicycle studio softboxes";
    room.dispose(); generator.dispose();
    entry = { target, users: 0 }; studios.set(gl, entry);
  }
  entry.users++;
  const owned = entry;
  return { texture: entry.target.texture, release: () => {
    if (--owned.users === 0) { owned.target.dispose(); studios.delete(gl); }
  } };
}

export function useBikeLiveryTexture(): THREE.Texture {
  return useTexture(BIKE_LIVERY_URL, configure);
}

export function useBicycleEnvironment(instances: readonly CyclistInstance[]) {
  const { gl, scene } = useThree();
  useEffect(() => {
    if (scene.environment) return;
    const studio = acquireStudio(gl);
    const materials = instances.flatMap(instance => instance.allMaterials).filter(material => !material.name.startsWith("Cyclist |"));
    for (const material of materials) {
      material.envMap = studio.texture;
      material.envMapIntensity = material.name.includes("Frame") ? .75 : .45;
      material.needsUpdate = true;
    }
    return () => {
      for (const material of materials) if (material.envMap === studio.texture) material.envMap = null;
      studio.release();
    };
  }, [gl, scene, instances]);
}

export function useBikeAppearance(instance: CyclistInstance, style: BikeAppearance) {
  const mask = useBikeLiveryTexture();
  // A stable one-item list avoids rebuilding the environment when a colour changes.
  const instances = instanceList(instance);
  useBicycleEnvironment(instances);
  useEffect(() => applyBikeAppearance(instance, style, mask), [instance, style, mask]);
}

const lists = new WeakMap<CyclistInstance, readonly CyclistInstance[]>();
function instanceList(instance: CyclistInstance): readonly CyclistInstance[] {
  let list = lists.get(instance);
  if (!list) { list = [instance]; lists.set(instance, list); }
  return list;
}
