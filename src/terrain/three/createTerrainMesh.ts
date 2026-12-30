// Three.js adapter — wraps a ChunkData in a BufferGeometry + Mesh.
//
// This is the ONLY file in src/terrain/ that imports three. The rest of
// the library is engine-agnostic; consumers using a different renderer
// can ignore this sub-module and consume the raw typed arrays directly.

import * as THREE from "three";
import type { ChunkData } from "../types";
import { Biome, DEFAULT_BIOME_COLORS, type BiomeId } from "../biome/biomeMap";

export interface CreateTerrainMeshOptions {
  /**
   * Base material to use. If omitted, a sensible MeshStandardMaterial is
   * created. The mesh takes ownership of the material lifetime.
   */
  material?: THREE.Material;
  /**
   * If true (and chunk.biomes is populated), generate per-vertex colours
   * from the biome palette and switch to a vertexColors-aware material.
   */
  useBiomeColors?: boolean;
  /** Override the biome palette (otherwise DEFAULT_BIOME_COLORS). */
  biomeColors?: Record<BiomeId, number>;
  /** Receive shadows by default. */
  receiveShadow?: boolean;
  /** Cast shadows by default. */
  castShadow?: boolean;
  /** Use flat shading (low-poly look). */
  flatShading?: boolean;
}

export function createTerrainGeometry(chunk: ChunkData): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(chunk.positions, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(chunk.normals, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(chunk.uvs, 2));
  g.setIndex(new THREE.BufferAttribute(chunk.indices, 1));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/**
 * Build a ready-to-add THREE.Mesh from a ChunkData. The geometry shares
 * memory with the chunk's typed arrays — don't mutate them after.
 */
export function createTerrainMesh(
  chunk: ChunkData,
  options: CreateTerrainMeshOptions = {},
): THREE.Mesh {
  const geometry = createTerrainGeometry(chunk);

  if (options.useBiomeColors && chunk.biomes.length > 0) {
    const palette = options.biomeColors ?? DEFAULT_BIOME_COLORS;
    const colors = new Float32Array(chunk.biomes.length * 3);
    const tmp = new THREE.Color();
    for (let i = 0; i < chunk.biomes.length; i++) {
      tmp.setHex(palette[chunk.biomes[i] as BiomeId] ?? palette[Biome.Grass]);
      colors[i * 3    ] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  }

  const material =
    options.material ??
    new THREE.MeshStandardMaterial({
      color: options.useBiomeColors ? 0xffffff : 0x6dbf4a,
      vertexColors: !!options.useBiomeColors,
      flatShading: options.flatShading ?? true,
      roughness: 1,
      metalness: 0,
    });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = options.receiveShadow ?? true;
  mesh.castShadow = options.castShadow ?? false;
  return mesh;
}
