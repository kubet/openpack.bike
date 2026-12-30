// Chunked terrain streaming around the camera, conformed to the road.
//
// For long routes (50-200 km) the existing fixed Ground mesh covers
// only the first ~1.2 km — past that, no terrain. This component
// streams @terrain chunks in a 5×5 grid centred on the camera, using
// the WORLD_PRESETS terrain config from the loaded map's meta.world.
//
// Critical detail: the noise terrain is RESHAPED to honour the road's
// elevation profile. Without this, the road floats above / cuts
// through random noise mountains. After generation each chunk's Y
// values are blended only inside a local support corridor. Following the
// terrainmarching/smoothsteps articles: keep one coherent height function,
// use road distance as a local-support mask, and avoid drawing extra terrain
// planes around the route. Only the asphalt footprint is flat.
//
// Old maps (no meta.world) get rendered as nothing — Ground.tsx still
// handles their near-terrain. Worlds-bound maps get this component
// running on top.

import { zoneMarks } from "@shared/sceneryZones";
import { useEffect, useMemo, useRef } from "react";
import { useLoading } from "../loadingStore";
import * as THREE from "three";
import {tunnelProfile} from "./tunnelGeometry";
import { useFrame, useThree } from "@react-three/fiber";
import {
  WORLD_PRESETS,
  createTerrainGeometry,
  SHADER_LOOKS,
  Biome,
  type ChunkData,
  type WorldName,
  type ShaderLookName,
  type BiomeId,
} from "@terrain";
import { rideCycleFlags, rideKerbClasses, networkSurfaceJoins } from "./rideCrossSection";
import { getLakes, getMap, getTrack, getRavines, getRealTerrain, getRouteWorld, type Lake } from "../mapClient";
import { clearPieceScatter, pieceSpotsOn } from "./setPieceSpots";
import { bridgeTerrainWeights, TERRAIN_CELL } from "../terrainPipeline";
import { MASK, WATER_FACET, type ChunkWorldLayers, type MeshArrays } from "../world/worldField";
import { VEC_WIDTH } from "../world/vectorRoads";
import { FORT_DISTANCE } from "../world/fortress";
import { applyGroundDetail, buildingMaterial, markingsMaterial, networkRoadMaterial, planarUv, riverMaterial, sidewalkMaterial, structureMaterial, tickWorldMaterials } from "./worldMaterials";
import { CHUNK_WINDOW, chunksDrawn, markTerrainStencil, terrainCoverage } from "./terrainCoverage";
import { isLiteRendering, useLiteRendering, useRenderQuality } from "../renderQuality";
import type { TrackPath } from "../track";
import { traced } from "../perfTrace";
import {
  initTerrainWorker,
  generateChunkOffThread, isTerrainWorkerReady, terrainWorkerCount, terrainWorkers,
} from "../terrainWorkerClient";
import type { TerrainStreamChunk } from "../terrainWorker";
import { createWorldScatter } from "./worldAssets";
import { warmScene } from "./shaderWarmup";
import {drawnTerrain} from "./terrainSurface";
import { limitSmallPropShadows, setShadowFocus } from "./shadowReach";

/** Chunks per side around the camera. 7 = 7×7 = 49 active chunks — saves ~40% verts vs 9×9. */
const RING = 7;
/** Lighter rendering (phones, "Fast"): a 5 × 5 ring instead of 7 × 7. */
const LITE_RING = 5;
// LRU cache cap for built-but-detached chunks. With 512 m chunks and RING=7
// we keep ~49 chunks in view; a 48-slot cache holds ~one full lap on a small
// loop, so revisited chunks restore in ~0 ms instead of the ~100 ms rebuild.
const CHUNK_CACHE_CAP = 48;
/** Chunk size in metres. Bigger = fewer chunks streamed but slower
 *  individual gens. 384 hits a sweet spot. */
const IN_GAME_CHUNK_SIZE = 512;
/** Resolution (verts per side). 64 = 4096 verts/chunk, ~6 m/quad at
 *  the default chunk size. Fine enough that the road corridor gets
 *  several samples across its blend — chunk seams next to the road read
 *  as smooth rather than stepped. Subtle erosion still gens in one
 *  frame at this resolution. */
const IN_GAME_RESOLUTION = IN_GAME_CHUNK_SIZE / TERRAIN_CELL;

/** Street detail (sidewalks, kerbs) is drawn for chunks whose centre is within this distance
 *  of the camera plus half a chunk diagonal (m). */
const DETAIL_DISTANCE = 700;
interface ChunkEntry {
  cx: number;
  cz: number;
  object: THREE.Group;
  data: TerrainStreamChunk;
  /** perf: programs linked off-frame (shaderWarmup); the group joins the scene only then. */
  compiled: boolean;
  /** perf: parts waiting to join their parent, a GPU upload budget per frame (see UPLOAD_BUDGET). */
  staged: { parent: THREE.Object3D; part: THREE.Object3D; bytes: number }[];
}

// ── perf: GPU upload budget ──────────────────────────────────────────
// A town chunk sends 5–9 MB of geometry and textures to the GPU the frame it first draws; in
// one frame that fills the command buffer and the main thread waits on the GPU process. A
// compiled chunk joins the scene part by part (terrain first), at most UPLOAD_BUDGET bytes a
// frame (one part at least), nearest chunk first. Behind the loading screen all parts go at once.
const UPLOAD_BUDGET = 2 * 1048576;
function uploadBytes(part: THREE.Object3D): number {
  let bytes = 0;
  const textures = new Set<THREE.Texture>();
  part.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const attribute of Object.values(mesh.geometry.attributes)) bytes += (attribute as THREE.BufferAttribute).array.byteLength;
    bytes += mesh.geometry.index?.array.byteLength ?? 0;
    const instanced = mesh as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) bytes += instanced.instanceMatrix.array.byteLength + (instanced.instanceColor?.array.byteLength ?? 0);
    const material = mesh.material as THREE.MeshLambertMaterial;
    for (const texture of [material.map, material.userData?.roadMask, material.userData?.streamMask, material.userData?.lineMask, material.userData?.vectors] as (THREE.DataTexture | undefined)[]) if (texture?.image?.data && !textures.has(texture)) { textures.add(texture); bytes += (texture.image.data as Uint8Array).byteLength * 4 / 3; }
  });
  return bytes;
}

// perf: the streamer runs every frame; chunk keys are interned so it allocates nothing when
// the ring is complete (it was building ~50 key strings, a Set and sorted arrays per frame).
const CHUNK_KEYS = new Map<number, string>();
function chunkKey(kx: number, kz: number): string {
  const id = (kx + 32768) * 65536 + (kz + 32768);
  let key = CHUNK_KEYS.get(id);
  if (key === undefined) { key = `${kx},${kz}`; CHUNK_KEYS.set(id, key); }
  return key;
}

function disposeChunk(entry: ChunkEntry) {
  drawnTerrain.remove(entry.data);
  // perf: parts still staged (not yet in the group) hold materials with linked programs too.
  for (const { part } of entry.staged) entry.object.add(part);
  entry.staged.length = 0;
  entry.object.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.userData.disposeGeometry) mesh.geometry.dispose();
    if (mesh.userData.disposeMaterial) (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach(material => { (material as THREE.MeshLambertMaterial).map?.dispose(); (material.userData.roadMask as THREE.Texture | undefined)?.dispose(); (material.userData.streamMask as THREE.Texture | undefined)?.dispose(); (material.userData.lineMask as THREE.Texture | undefined)?.dispose(); (material.userData.vectors as THREE.Texture | null | undefined)?.dispose(); material.dispose(); });
    if ((mesh as THREE.InstancedMesh).isInstancedMesh) (mesh as THREE.InstancedMesh).dispose();
  });
}


// ─── Biome-aware terrain colouring ────────────────────────────────────
// Each biome gets its own palette.  Colours are blended at biome
// boundaries so transitions look natural instead of hard-cut.
// These palettes replace the single-chunk "look" that forced one
// biome per map.

interface BiomePalette {
  grass: number;
  lightGrass: number;
  darkGrass: number;
  dirt: number;
  rock: number;
  snow: number;
}

const BIOME_PALETTES: Record<BiomeId, BiomePalette> = {
  [Biome.Water]:  { grass: 0x2c5e80, lightGrass: 0x3a7a9e, darkGrass: 0x1e4a60, dirt: 0x8a7a5a, rock: 0x6a6a6a, snow: 0xeef2f5 },
  [Biome.Beach]:  { grass: 0xd9c478, lightGrass: 0xe8d49a, darkGrass: 0xc4b060, dirt: 0xc4a86a, rock: 0xa09070, snow: 0xf0f0f0 },
  [Biome.Grass]:  { grass: 0x5ab53a, lightGrass: 0x7dd85a, darkGrass: 0x3a8a2a, dirt: 0xa08560, rock: 0x8b8587, snow: 0xdde7f5 },
  [Biome.Forest]: { grass: 0x3d8a2f, lightGrass: 0x5aad45, darkGrass: 0x2a6b1f, dirt: 0x8a7550, rock: 0x7a7568, snow: 0xdde7f5 },
  [Biome.Rock]:   { grass: 0x8a8278, lightGrass: 0x9a9288, darkGrass: 0x7a7268, dirt: 0x9a8a7a, rock: 0x8a8580, snow: 0xe0e5f0 },
  [Biome.Snow]:   { grass: 0xf0f2f5, lightGrass: 0xfafbfd, darkGrass: 0xe0e2e5, dirt: 0xd0d2d5, rock: 0xc0c2c5, snow: 0xffffff },
};

export function ChunkedTerrain() {
  const map = getMap();
  const worldName = map.meta.world as WorldName | undefined;
  const hasChunkedWorld = !!worldName && !!WORLD_PRESETS[worldName];

  // Tell the boot loader whether to wait on streamed chunks. Legacy maps
  // without a world preset are covered by Ground.tsx, so they satisfy the
  // terrain gate immediately.
  const setTerrainExpected = useLoading((s) => s.setTerrainExpected);
  useEffect(() => {
    setTerrainExpected(hasChunkedWorld);
  }, [hasChunkedWorld, setTerrainExpected]);

  if (!hasChunkedWorld) return null;
  return <ChunkedTerrainInner worldName={worldName as WorldName} />;
}

function ChunkedTerrainInner({ worldName }: { worldName: WorldName }) {
  const world = WORLD_PRESETS[worldName];
  const heightOffset = world.terrain.heightOffset ?? 0;
  const groupRef = useRef<THREE.Group>(null);
  const chunksRef = useRef<Map<string, ChunkEntry>>(new Map());
  // LRU of detached, fully-built chunks. When a chunk leaves view we move
  // it here instead of disposing — riding a loop track revisits the same
  // (kx,kz) every lap and `gen.generateChunk` costs ~80 ms on this map.
  // Cache cap is 48 chunks (~50-100 MB GPU mem); riders on a tight loop
  // see no chunk-build spikes after the first lap.
  const chunkCacheRef = useRef<Map<string, ChunkEntry>>(new Map());
  // Requested chunks stay pending through main-thread finalization, preventing
  // duplicate requests for responses already waiting in the ready queue.
  const pendingChunksRef = useRef<Set<string>>(new Set());
  // Worker responses that arrived but haven't been finalised on the main
  // thread yet. We drain one per frame to keep finalisation cost (~10ms
  // each) under the per-frame budget.
  const readyChunksRef = useRef<Array<{ key: string; data: TerrainStreamChunk; kx: number; kz: number }>>([]);
  const activeRef = useRef(true);
  const failuresRef=useRef(0);
  const generationRef = useRef(0);
  // Boot-time gate: the 3×3 ring of chunk keys around the spawn camera
  // pose. The loading overlay holds until every key in this set has been
  // finalised. After the first frame these refs are immutable for the
  // lifetime of the mount, so the user moving the camera later doesn't
  // re-arm the gate.
  const initialRingRef = useRef<Set<string> | null>(null);
  const wantedRef = useRef(new Set<string>());
  const initialBumpedRef = useRef<Set<string>>(new Set());
  const setTerrainTarget = useLoading((s) => s.setTerrainTarget);
  const bumpTerrainReady = useLoading((s) => s.bumpTerrainReady);
  const { camera, gl, scene } = useThree();
  const track = getTrack();
  const pieceSpots = pieceSpotsOn(track, getMap().meta.pieces);
  const lakes = getLakes();
  const ravines = getRavines();

  // Generator + shared shader material — built once per world.
  // We override a few fields for in-game perf: lower resolution, bigger
  // chunks, and swap the world's full (expensive) erosion preset for
  // the lighter `inGameErosion`. Without this swap, every world
  // collapses to "warp + fbm" because erosion is what gives each its
  // signature gully/ridge structure — but the full preset is too slow
  // to evaluate per streamed chunk. `inGameErosion: null` opts a world
  // out when its preset already has enough large-scale shaping.
  const inGameErosion = world.inGameErosion === undefined ? "subtle" : world.inGameErosion;
  const terrainOptions = useMemo(() => ({
    ...world.terrain,
    resolution: IN_GAME_RESOLUTION,
    chunkSize: IN_GAME_CHUNK_SIZE,
    withMoisture: true,
    withBiomes: true,
    erosion: (inGameErosion ?? undefined) as
      | undefined
      | "subtle"
      | import("@terrain").TerrainGenOptions["erosion"],
  }), [worldName]);   // eslint-disable-line react-hooks/exhaustive-deps
  const material = useMemo(() => markTerrainStencil(new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
  })), [worldName]);

  // Spin up the terrain workers (perf: two on full rendering, see terrainWorkerCount); the
  // init message carries the static inputs (track points, lakes, ravines) so each per-chunk
  // request is just (kx, kz).
  const lite = useLiteRendering();
  useEffect(() => {
    activeRef.current = true;
    generationRef.current++;
    const release = initTerrainWorker({
      terrainOptions: terrainOptions as import("@terrain").TerrainGenOptions,
      trackPoints: track.terrainSupportPoints().map((p) => ({ x: p.x, y: p.y, z: p.z })),
      lakes: lakes.map((l) => ({
        x: l.x,
        z: l.z,
        radius: l.radius,
        waterY: l.waterY,
        bedDepth: l.bedDepth,
      })),
      ravines: ravines.map((r) => ({
        x: r.x,
        z: r.z,
        nx: r.nx,
        nz: r.nz,
        halfWidth: r.halfWidth,
        y: r.y,
        depth: r.depth,
      })),
      heightOffset,
      worldName,
      scatterSeed: getMap().meta.seed,
      realTerrain:getRealTerrain(),
      routeWorld:getRouteWorld(),
      trackBridge:trackBridgeWeights(track),
      tunnels:(getMap().meta.realWorld?.structures.tunnels??[]).map(s=>tunnelProfile(track,s)),
      surfaceJoins:networkSurfaceJoins(track,getRouteWorld(),getMap().meta.realWorld?.structures.tunnels),
      // Half width of the ridden asphalt at each support point (open routes: extended ends too).
      trackHalf: track.halfWidths ? (track.closed ? track.halfWidths.slice() : Float32Array.from([track.halfWidths[0], ...track.halfWidths, track.halfWidths[track.halfWidths.length - 1]])) : null,
      // The rider's own line: no kerb stands under it (streetNetwork.ts).
      riderLine: track.ridingLine ? track.riderLine() : null,
      trackCycle: rideCycleFlags(track),
      trackKerb: rideKerbClasses(track, !!getMap().meta.realWorld),
      groundColor:[112,152,70],
      fitTerrainToRoad:!getRealTerrain()&&!!(getMap().meta.imported||getMap().meta.custom||getMap().meta.profile==="authored"),
      zones:zoneMarks(getMap().meta.zones,getMap().closed!==false),
    }, terrainWorkerCount(lite));
    return () => { activeRef.current = false; generationRef.current++; release(); pendingChunksRef.current.clear(); readyChunksRef.current.length = 0; };
  }, [terrainOptions, track, lakes, ravines, heightOffset, lite]);

  // ─── Frustum culling helpers ─────────────────────────────────────────
  const _frustum = new THREE.Frustum();
  const _projScreenMatrix = new THREE.Matrix4();
  const _chunkSphere = new THREE.Sphere();
  const _spawnPos = new THREE.Vector3();

  function chunkIsVisible(kx: number, kz: number, cam: THREE.Camera): boolean {
    const cs = IN_GAME_CHUNK_SIZE;
    const minX = kx * cs;
    const minZ = kz * cs;
    const maxX = minX + cs;
    const maxZ = minZ + cs;
    // Use a sphere that tightly encloses the chunk at any possible height.
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const radius = Math.hypot(cs, cs) * 0.5 + 80; // +80m for terrain height variance
    _chunkSphere.center.set(cx, cam.position.y, cz); _chunkSphere.radius = radius;
    return _frustum.intersectsSphere(_chunkSphere);
  }

  // Per-frame: stream chunks around camera + advance shader uniforms.
  useFrame((state) => {
    if (!groupRef.current || useLoading.getState().terrainError) return;

    // Update water shader uniforms for all chunks
    const elapsed = state.clock.elapsedTime;
    tickWorldMaterials(elapsed);
    const camPos = state.camera.position;
    setShadowFocus(camPos);
    for (const entry of chunksRef.current.values()) {
      const chunkDistance = Math.hypot((entry.cx + .5) * IN_GAME_CHUNK_SIZE - camPos.x, (entry.cz + .5) * IN_GAME_CHUNK_SIZE - camPos.z) - IN_GAME_CHUNK_SIZE * .7;
      const details: THREE.Object3D[] = entry.object.userData.details ??= (() => { const found: THREE.Object3D[] = []; entry.object.traverse(child => { if (child.userData.detailDistance || child.userData.farDistance) found.push(child); }); return found; })();
      // Near detail within its distance; a far stand-in (`farDistance`) only beyond it.
      for (const detail of details) detail.visible = detail.userData.farDistance ? chunkDistance >= detail.userData.farDistance : chunkDistance < detail.userData.detailDistance;
      for (const child of entry.object.children) {
        const mesh = child as THREE.Mesh;
        if (mesh.isMesh && mesh.material instanceof THREE.ShaderMaterial) {
          const mat = mesh.material;
          if (mat.uniforms.uTime) mat.uniforms.uTime.value = elapsed;
          if (mat.uniforms.uCameraPos) mat.uniforms.uCameraPos.value.copy(camPos);
        }
      }
    }

    // Build camera frustum for culling
    _projScreenMatrix.multiplyMatrices(
      state.camera.projectionMatrix,
      state.camera.matrixWorldInverse
    );
    _frustum.setFromProjectionMatrix(_projScreenMatrix);

    const chunkSize = IN_GAME_CHUNK_SIZE;
    const camX = camPos.x;
    const camZ = camPos.z;
    const cx = Math.floor(camX / chunkSize);
    const cz = Math.floor(camZ / chunkSize);
    const ring = isLiteRendering(useRenderQuality.getState().mode) ? LITE_RING : RING;
    const ringHalf = Math.floor(ring / 2);
    terrainCoverage.minX = (cx - ringHalf) * chunkSize; terrainCoverage.maxX = (cx + ringHalf + 1) * chunkSize;
    terrainCoverage.minZ = (cz - ringHalf) * chunkSize; terrainCoverage.maxZ = (cz + ringHalf + 1) * chunkSize;

    // First frame: lock in the boot-time 3×3 ring around the SPAWN point,
    // not the camera. R3F renders World before ChaseCamera, so on frame 1
    // the camera is still at its default origin — using it would snapshot
    // chunks the camera never visits, which then get filtered out by the
    // wanted-set check before they finalize, freezing the loader at 0%.
    // On procedural maps the spawn can be thousands of metres from origin.
    if (initialRingRef.current === null) {
      track.positionAt(_spawnPos, 0);
      const sx = Math.floor(_spawnPos.x / chunkSize);
      const sz = Math.floor(_spawnPos.z / chunkSize);
      const ring = new Set<string>();
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          ring.add(`${sx + dx},${sz + dz}`);
        }
      }
      initialRingRef.current = ring;
      setTerrainTarget(ring.size);
    }

    const half = ringHalf;
    const wanted = wantedRef.current;
    wanted.clear();
    for (let dz = -half; dz <= half; dz++) {
      for (let dx = -half; dx <= half; dx++) {
        const kx = cx + dx;
        const kz = cz + dz;
        // ─── Cull chunks behind the camera ──────────────────────────────
        // Only skip if the chunk is outside frustum AND farther than one
        // chunk from the camera.  The immediate neighbour ring is always
        // kept — it may come into view during a fast turn.
        const isClose = Math.abs(dx) <= 1 && Math.abs(dz) <= 1;
        if (!isClose && !chunkIsVisible(kx, kz, state.camera)) continue;
        wanted.add(chunkKey(kx, kz));
      }
    }
    // Finish the spawn ring even if the camera was moved during loading.
    for (const key of initialRingRef.current ?? []) if (!initialBumpedRef.current.has(key)) wanted.add(key);

    // Move chunks no longer wanted into the LRU cache (still alive, just
    // detached). When the cache is full, the oldest entry pays the actual
    // dispose cost. This makes lap 2+ on a loop track effectively free —
    // returning to a chunk is just a `groupRef.add(object)` call.
    for (const [key, entry] of chunksRef.current) {
      if (!wanted.has(key)) {
        drawnTerrain.remove(entry.data);
        groupRef.current.remove(entry.object);
        // Evict the oldest cache entry if at capacity.
        if (chunkCacheRef.current.size >= CHUNK_CACHE_CAP) {
          const oldestKey = chunkCacheRef.current.keys().next().value;
          if (oldestKey !== undefined) {
            const old = chunkCacheRef.current.get(oldestKey)!;
            disposeChunk(old);
            chunkCacheRef.current.delete(oldestKey);
          }
        }
        // Map insertion order = LRU recency, so re-set bumps to newest.
        chunkCacheRef.current.set(key, entry);
        chunksRef.current.delete(key);
      }
    }

    // ── perf: attach staged chunk parts within the frame's upload budget ──
    let staging = false;
    for (const entry of chunksRef.current.values()) if (entry.staged.length && entry.compiled) { staging = true; break; }
    if (staging) {
      const loading = !useLoading.getState().shadersWarm, dist = (e: ChunkEntry) => Math.hypot(e.cx + .5 - camX / chunkSize, e.cz + .5 - camZ / chunkSize);
      const pending = [...chunksRef.current.values()].filter(entry => entry.compiled && entry.staged.length).sort((a, b) => dist(a) - dist(b));
      let budget = loading ? Infinity : UPLOAD_BUDGET, first = true;
      for (const entry of pending) {
        while (entry.staged.length && (first || entry.staged[0].bytes <= budget)) {
          const { parent, part, bytes } = entry.staged.shift()!;
          parent.add(part); entry.object.userData.details = undefined;
          // The drawn ground, for what stands on it: a mapped route's streets and crowds, a route's set pieces.
          if(part.name.startsWith('Terrain '))drawnTerrain.add(entry.data);
          budget -= bytes; first = false;
        }
        if (entry.staged.length) break;
      }
    }

    // Chunks drawn in full, round the camera's: the far landmarks give way to them (FarLandmarks.tsx).
    chunksDrawn.x = cx - (CHUNK_WINDOW >> 1); chunksDrawn.z = cz - (CHUNK_WINDOW >> 1); chunksDrawn.size = chunkSize; chunksDrawn.flags.fill(0);
    for (const entry of chunksRef.current.values()) {
      const i = entry.cx - chunksDrawn.x, j = entry.cz - chunksDrawn.z;
      if (entry.compiled && !entry.staged.length && entry.object.parent && i >= 0 && i < CHUNK_WINDOW && j >= 0 && j < CHUNK_WINDOW) chunksDrawn.flags[j * CHUNK_WINDOW + i] = 1;
    }

    // ── Finalise one worker response per frame ────────────────────────
    // Worker hands us a ChunkData (gen + blend + normals already done).
    // We build the THREE geometry + biome scatter + mesh wrappers here,
    // one chunk per frame to keep finalisation cost (~10 ms) inside the
    // frame budget. Stale chunks (no longer wanted) are dropped.
    if (readyChunksRef.current.length > 0) {
      const ready = readyChunksRef.current.shift()!;
      pendingChunksRef.current.delete(ready.key);
      if (wanted.has(ready.key) && !chunksRef.current.has(ready.key)) {
        traced("chunk-finalize", () => {
          const data = ready.data;
          const mapped = data.world;
          // Nothing grows through a route's set pieces (setPieceSpots.ts).
          clearPieceScatter(data.worldScatter, pieceSpots);
          const geom = mapped ? createTerrainGeometry(data) : createLowPolyTerrainGeometry(
            data,
            heightOffset,
            world.shader as ShaderLookName,
            worldName,
            getMap().meta.terrain?.datum
          );
          const mesh = new THREE.Mesh(geom, mapped ? landCoverMaterial(mapped, [data.cx * data.size, data.cz * data.size]) : material);
          if (mapped) mesh.userData.disposeMaterial = true;
          mesh.name=`Terrain ${data.cx},${data.cz}`;
          mesh.userData.terrainChunk={cx:data.cx,cz:data.cz,size:data.size,resolution:data.resolution};
          mesh.userData.terrainSource=getMap().meta.terrain?.provider??"procedural";
          mesh.userData.disposeGeometry = true;
          mesh.frustumCulled = true;
          mesh.receiveShadow = true;
          const object = new THREE.Group();
          object.add(mesh);
          const water = createChunkWater(data, lakes);
          if (water) object.add(water);
          if (mapped) object.add(createMappedLayers(mapped, data));
          const scatter = createWorldScatter(data.worldScatter,data);
          limitSmallPropShadows(scatter); // perf: small props shade only near the camera
          object.add(scatter);
          // ── perf: link the chunk's programs off-frame, then attach ──
          // A program first drawn blocks the frame until linked (80–700 ms). The group joins
          // the scene once its programs (and caster depth programs) are ready, usually at once.
          const entry: ChunkEntry = { cx: ready.kx, cz: ready.kz, object, data, compiled: false, staged: [] };
          chunksRef.current.set(ready.key, entry);
          const key = ready.key, generation = generationRef.current;
          traced("chunk-compile", () => warmScene(gl, object, state.camera, scene)).then(() => {
            entry.compiled = true;
            // Parts join within the upload budget (terrain, water, each mapped layer, props), the
            // group itself now.
            for (const part of [...object.children]) {
              const layers = part.name.startsWith("Mapped surroundings") ? [...part.children] : [];
              object.remove(part); entry.staged.push({ parent: object, part, bytes: layers.length ? 0 : uploadBytes(part) });
              for (const layer of layers) { part.remove(layer); entry.staged.push({ parent: part, part: layer, bytes: uploadBytes(layer) }); }
            }
            object.userData.details = undefined;
            if (!activeRef.current || generation !== generationRef.current || chunksRef.current.get(key) !== entry || !groupRef.current) return;
            groupRef.current.add(object);
            // Boot gate: each initial-ring chunk that joins the scene bumps the loader. We guard
            // with initialBumpedRef so a chunk that drops out of view and rebuilds doesn't double-count.
            if (initialRingRef.current?.has(key) && !initialBumpedRef.current.has(key)) { initialBumpedRef.current.add(key); bumpTerrainReady(); }
          });
        });
      }
    }

    // ── Request any missing chunk off-thread ──────────────────────────
    // The heavy gen + blend + normals work runs in the terrain worker.
    // Main thread submits at most one request here per missing chunk and
    // never blocks waiting for it — `then` handler queues the response
    // for finalisation above.
    // perf: nothing is allocated here while the ring is complete.
    let ordered: { key: string; kx: number; kz: number; priority: number }[] | null = null;
    for (const key of wanted) {
      if (chunksRef.current.has(key) || pendingChunksRef.current.has(key)) continue;
      const comma = key.indexOf(","), kx = +key.slice(0, comma), kz = +key.slice(comma + 1);
      const priority = initialRingRef.current?.has(key) && !initialBumpedRef.current.has(key) ? -100 : 0;
      (ordered ??= []).push({ key, kx, kz, priority: priority+(kx-cx)**2+(kz-cz)**2 });
    }
    ordered?.sort((a,b) => a.priority-b.priority);
    for (const { key, kx, kz } of ordered ?? []) {
      if (chunksRef.current.has(key)) continue;
      if (pendingChunksRef.current.has(key)) continue;
      // Cache hit: just re-attach the previously-built group.
      const cached = chunkCacheRef.current.get(key);
      if (cached) {
        traced("chunk-cache-hit", () => {
          chunkCacheRef.current.delete(key);
          // perf: a chunk evicted while compiling joins when its programs are ready.
          if (cached.compiled) {groupRef.current!.add(cached.object);if(cached.object.getObjectByName(`Terrain ${cached.cx},${cached.cz}`))drawnTerrain.add(cached.data);}
          chunksRef.current.set(key, cached);
        });
        if (
          cached.compiled &&
          initialRingRef.current?.has(key) &&
          !initialBumpedRef.current.has(key)
        ) {
          initialBumpedRef.current.add(key);
          bumpTerrainReady();
        }
        continue;
      }
      // Keep the workers busy without building a long stale FIFO backlog (perf: two per worker).
      const inFlight = 2 * terrainWorkers();
      if (pendingChunksRef.current.size >= inFlight || readyChunksRef.current.length >= inFlight) continue;
      // The first frames can run before the worker is configured for this route.
      if (!isTerrainWorkerReady()) break;
      const requestGeneration = generationRef.current;
      pendingChunksRef.current.add(key);
      generateChunkOffThread(kx, kz).then(
        (data) => {
          if (!activeRef.current || requestGeneration !== generationRef.current) return;
          failuresRef.current=0;
          readyChunksRef.current.push({ key, data, kx, kz });
        },
        (err) => {
          if (requestGeneration !== generationRef.current) return;
          pendingChunksRef.current.delete(key);
          if (!activeRef.current || err?.name === "AbortError") return;
          console.warn(`[terrain] worker chunk ${key} failed:`, err);
          if(++failuresRef.current>=3)useLoading.getState().setTerrainError("Terrain generation could not continue. Reload this route to restart its worker.");
        }
      );
    }
  });

  // Cleanup on unmount.
  useEffect(() => {
    const chunks = chunksRef.current;
    const cache = chunkCacheRef.current;
    return () => {
      for (const e of chunks.values()) disposeChunk(e);
      for (const e of cache.values()) disposeChunk(e);
      chunks.clear();
      cache.clear();
      material.dispose();
      // textures intentionally NOT disposed — module-scope cached.
    };
  }, [material]);

  // Camera position used by useThree above; camera variable is referenced for hook semantics.
  void camera;
  return <group ref={groupRef} />;
}

function createLowPolyTerrainGeometry(
  data: ChunkData,
  heightOffset: number,
  lookName: ShaderLookName,
  worldName?: WorldName,
  elevationDatum?:number,
): THREE.BufferGeometry {
  // Flat shading is derived from the rendered faces. Keeping the indexed grid
  // avoids expanding/recolouring every shared vertex six times on the main thread.
  const geom = createTerrainGeometry(data);
  const pos = geom.getAttribute("position") as THREE.BufferAttribute;
  const nor = geom.getAttribute("normal") as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const color = new THREE.Color();
  const tmpColor = new THREE.Color();

  const useBiomeColors = worldName === "mixed";
  const vertsPerSide = data.resolution + 1;
  const look = SHADER_LOOKS[lookName] ?? SHADER_LOOKS.alpine_clear;
  const dryWorld = worldName === "desert" || worldName === "sunset_dunes" || worldName === "volcanic";
  const lightGround = new THREE.Color(look.tintGrass ?? 0x5ab53a).lerp(new THREE.Color(0xf0dfbb),.2);
  const darkGround = new THREE.Color(look.tintGrass ?? 0x5ab53a).lerp(new THREE.Color(look.tintDirt ?? 0x353b28),.35);

  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const ny = nor.getY(i);
    const colorHeight = (data as { colorHeight?: Float32Array }).colorHeight;
    const h = colorHeight ? colorHeight[i] - heightOffset : elevationDatum===undefined?y-heightOffset:Math.max(0,(y+elevationDatum-1200)*.1);

    if (useBiomeColors) {
      // ─── Multi-biome path ───────────────────────────────────────────
      const srcIdx = i;
      const biomeId = (data.biomes[srcIdx] || 0) as BiomeId;
      const palette = BIOME_PALETTES[biomeId] ?? BIOME_PALETTES[Biome.Grass];

      if (ny < 0.52) {
        color.setHex(palette.rock);
      } else if (h > 150) {
        color.setHex(palette.snow).lerp(tmpColor.setHex(palette.rock), Math.max(0, Math.min(1, (190 - h) / 80)));
      } else if (h > 70 || ny < 0.70) {
        color.setHex(palette.dirt).lerp(tmpColor.setHex(palette.rock), Math.max(0, Math.min(1, (h - 70) / 90)));
      } else {
        const patch = Math.sin(pos.getX(i) * 0.018 + pos.getZ(i) * 0.013) * 0.5 + 0.5;
        const patch2 = Math.cos(pos.getX(i) * 0.031 - pos.getZ(i) * 0.019) * 0.5 + 0.5;
        color.setHex(palette.grass);
        color.lerp(tmpColor.setHex(palette.lightGrass), patch * 0.45);
        color.lerp(tmpColor.setHex(palette.darkGrass), patch2 * 0.25);
        if (h < 20) {
          color.lerp(tmpColor.setHex(0x2d6b1f), Math.max(0, (20 - h) / 30) * 0.3);
        }
      }

      // Biome boundary smoothing
      const gx = srcIdx % vertsPerSide;
      const gz = Math.floor(srcIdx / vertsPerSide);
      let mixWeight = 0;
      let rMix = 0, gMix = 0, bMix = 0;
      const checkNeighbour = (nx: number, nz: number) => {
        if (nx < 0 || nx >= vertsPerSide || nz < 0 || nz >= vertsPerSide) return;
        const nIdx = nz * vertsPerSide + nx;
        const nBiome = data.biomes[nIdx] as BiomeId;
        if (nBiome !== biomeId) {
          const nPal = BIOME_PALETTES[nBiome] ?? BIOME_PALETTES[Biome.Grass];
          const nY = data.positions[nIdx * 3 + 1];
          const nH = nY - heightOffset;
          let nCol: number;
          if (nH > 150) nCol = nPal.snow;
          else if (nH > 70) nCol = nPal.dirt;
          else nCol = nPal.grass;
          tmpColor.setHex(nCol);
          rMix += tmpColor.r;
          gMix += tmpColor.g;
          bMix += tmpColor.b;
          mixWeight++;
        }
      };
      checkNeighbour(gx - 1, gz);
      checkNeighbour(gx + 1, gz);
      checkNeighbour(gx, gz - 1);
      checkNeighbour(gx, gz + 1);
      if (mixWeight > 0) {
        const t = Math.min(0.35, mixWeight * 0.12);
        color.r = color.r * (1 - t) + (rMix / mixWeight) * t;
        color.g = color.g * (1 - t) + (gMix / mixWeight) * t;
        color.b = color.b * (1 - t) + (bMix / mixWeight) * t;
      }
    } else {
      // ─── Original single-look path (preserves sunset, desert, etc.) ──
      const grass = look.tintGrass ?? 0x5ab53a;
      const dirt = look.tintDirt ?? 0xa08560;
      const rock = look.tintRock ?? 0x8b8587;
      const snow = look.tintSnow ?? 0xdde7f5;

      if (ny < 0.52) {
        color.setHex(rock);
      } else if (h > 150 && !dryWorld) {
        color.setHex(snow).lerp(tmpColor.setHex(rock), Math.max(0, Math.min(1, (190 - h) / 80)));
      } else if (h > 70 || ny < 0.70) {
        color.setHex(dirt).lerp(tmpColor.setHex(rock), Math.max(0, Math.min(1, (h - 70) / 90)));
      } else {
        const patch = Math.sin(pos.getX(i) * 0.018 + pos.getZ(i) * 0.013) * 0.5 + 0.5;
        const patch2 = Math.cos(pos.getX(i) * 0.031 - pos.getZ(i) * 0.019) * 0.5 + 0.5;
        color.setHex(grass);
        color.lerp(lightGround, patch * 0.45);
        color.lerp(darkGround, patch2 * 0.25);
        if (h < 20 && !dryWorld) {
          color.lerp(tmpColor.setHex(0x2d6b1f), Math.max(0, (20 - h) / 30) * 0.3);
        }
      }
    }

    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }

  geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

function createChunkWater(data: ChunkData, lakes: Lake[]): THREE.Mesh | null {
  // Low-poly water, as on real-world routes: the shared world-anchored triangle lattice
  // (WATER_FACET), kept where a corner is in a lake, drawn with the shared water material.
  const x0 = data.cx * data.size, z0 = data.cz * data.size, x1 = x0 + data.size, z1 = z0 + data.size;
  const near = lakes.filter(l => l.x + l.radius > x0 - WATER_FACET && l.x - l.radius < x1 + WATER_FACET && l.z + l.radius > z0 - WATER_FACET && l.z - l.radius < z1 + WATER_FACET);
  if (!near.length) return null;
  const S = WATER_FACET, H = S * Math.sqrt(3) / 2, positions: number[] = [], colors: number[] = [], indices: number[] = [], ids = new Map<number, number>();
  const pos = (i: number, j: number) => [(i + j * .5) * S, j * H] as const;
  const lakeOf = (x: number, z: number) => near.find(l => Math.hypot(x - l.x, z - l.z) < l.radius) ?? null;
  const vertex = (i: number, j: number, level: number) => {
    const k = i * 1048576 + j; let id = ids.get(k);
    if (id === undefined) { const [x, z] = pos(i, j), wet = !!lakeOf(x, z); id = positions.length / 3; positions.push(x, level - (wet ? 0 : .6), z); colors.push(wet ? 1 : 0, 1, 1); ids.set(k, id); }
    return id;
  };
  for (let j = Math.floor(z0 / H) - 1; j <= Math.ceil(z1 / H); j++) {
    for (let i = Math.floor(x0 / S - j * .5) - 1; i <= Math.ceil(x1 / S - j * .5) + 1; i++) for (const tri of [[[i, j], [i + 1, j], [i, j + 1]], [[i + 1, j], [i + 1, j + 1], [i, j + 1]]] as [number, number][][]) {
      const cx = tri.reduce((a, [ti, tj]) => a + pos(ti, tj)[0], 0) / 3, cz = tri.reduce((a, [ti, tj]) => a + pos(ti, tj)[1], 0) / 3;
      if (cx < x0 || cx >= x1 || cz < z0 || cz >= z1) continue;
      const lake = tri.map(([ti, tj]) => lakeOf(...pos(ti, tj))).find(Boolean);
      if (!lake) continue;
      const [a, b, c] = tri.map(([ti, tj]) => vertex(ti, tj, lake.waterY));
      indices.push(a, c, b);
    }
  }
  if (!indices.length) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeBoundingSphere();
  const mesh = new THREE.Mesh(geom, riverMaterial());
  mesh.name = "Lake water";
  mesh.userData.disposeGeometry = true;
  mesh.frustumCulled = true;
  return mesh;
}

// ─── Mapped real-world layers ────────────────────────────────────────

/** Land cover arrives as a chunk texture; flat shading keeps the low-poly facets. */
const NO_VECTORS = typeof location !== "undefined" && new URLSearchParams(location.search).has("novec");
function landCoverMaterial(layers: ChunkWorldLayers, origin: [number, number]): THREE.MeshLambertMaterial {
  const texture = new THREE.DataTexture(layers.texture as Uint8Array<ArrayBuffer>, layers.textureSize, layers.textureSize, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  // Streets and paths painted into the ground (distances in RGB, street coverage in A).
  const roads = new THREE.DataTexture(layers.roadMask as Uint8Array<ArrayBuffer>, MASK, MASK, THREE.RGBAFormat, THREE.UnsignedByteType);
  roads.wrapS = roads.wrapT = THREE.ClampToEdgeWrapping;
  roads.magFilter = THREE.LinearFilter;
  roads.minFilter = THREE.LinearMipmapLinearFilter;
  roads.generateMipmaps = true;
  roads.anisotropy = 4;
  roads.needsUpdate = true;
  // Streams, painted the same way (distance to the water's edge).
  const streams = new THREE.DataTexture(layers.streamMask as Uint8Array<ArrayBuffer>, MASK, MASK, THREE.RGBAFormat, THREE.UnsignedByteType);
  streams.wrapS = streams.wrapT = THREE.ClampToEdgeWrapping;
  streams.magFilter = THREE.LinearFilter;
  streams.minFilter = THREE.LinearMipmapLinearFilter;
  streams.generateMipmaps = true;
  streams.anisotropy = 4;
  streams.needsUpdate = true;
  // Unpaved tracks' and paths' second field, and the cycle lane, footpath and unpaved coverage (see `WorldField.roadMask`).
  const lines = new THREE.DataTexture(layers.lineMask as Uint8Array<ArrayBuffer>, MASK, MASK, THREE.RGBAFormat, THREE.UnsignedByteType);
  lines.wrapS = lines.wrapT = THREE.ClampToEdgeWrapping;
  lines.magFilter = THREE.LinearFilter;
  lines.minFilter = THREE.LinearMipmapLinearFilter;
  lines.generateMipmaps = true;
  lines.anisotropy = 4;
  lines.needsUpdate = true;
  // The exact ground roads near the camera (see `vectorRoads.ts`), when the chunk has them (`?novec`
  // in the page's address leaves them out: the masks alone, for A/B timing).
  const v = NO_VECTORS ? null : layers.vectors, vectors = v ? new THREE.DataTexture(v.data as Uint32Array<ArrayBuffer>, VEC_WIDTH, v.height, THREE.RGBAIntegerFormat, THREE.UnsignedIntType) : null;
  if (vectors) { vectors.internalFormat = "RGBA32UI"; vectors.magFilter = vectors.minFilter = THREE.NearestFilter; vectors.generateMipmaps = false; vectors.needsUpdate = true; }
  const material = applyGroundDetail(markTerrainStencil(new THREE.MeshLambertMaterial({ map: texture, flatShading: true })), { roads, streams, lines, vectors, origin });
  material.userData.roadMask = roads; material.userData.streamMask = streams; material.userData.lineMask = lines; material.userData.vectors = vectors;
  return material;
}

function meshFrom(arrays: MeshArrays, material: THREE.Material, name: string, extraName?: string): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(arrays.positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(arrays.normals, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(arrays.colors, 3));
  if (arrays.extra && extraName) geometry.setAttribute(extraName, new THREE.BufferAttribute(arrays.extra, 3));
  if (arrays.indices) geometry.setIndex(new THREE.BufferAttribute(arrays.indices, 1));
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name; mesh.userData.disposeGeometry = true; mesh.matrixAutoUpdate = false;
  return mesh;
}

function createMappedLayers(layers: ChunkWorldLayers, data: TerrainStreamChunk): THREE.Group {
  const group = new THREE.Group();
  group.name = `Mapped surroundings ${data.cx},${data.cz}`;
  if (layers.water) { const mesh = meshFrom(layers.water, riverMaterial(), "Mapped water"); mesh.renderOrder = 1; group.add(mesh); }
  if (layers.roads) { const mesh = meshFrom(layers.roads, networkRoadMaterial(), "Mapped roads"); planarUv(mesh.geometry); mesh.receiveShadow = true; group.add(mesh); }
  if (layers.markings) { const mesh = meshFrom(layers.markings, markingsMaterial(), "Mapped markings"); mesh.receiveShadow = true; group.add(mesh); }
  if (layers.sidewalks) { const mesh = meshFrom(layers.sidewalks, sidewalkMaterial(), "Mapped sidewalks", "paving"); mesh.receiveShadow = true; mesh.userData.detailDistance = DETAIL_DISTANCE; group.add(mesh); }
  if (layers.structures) { const mesh = meshFrom(layers.structures, structureMaterial(), "Mapped bridges"); mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh); }
  if (layers.buildings) { const mesh = meshFrom(layers.buildings, buildingMaterial(), "Mapped buildings", "facade"); mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh); }
  if (layers.buildingDetails) { const mesh = meshFrom(layers.buildingDetails, buildingMaterial(), "Mapped building details", "facade"); mesh.castShadow = true; mesh.receiveShadow = true; mesh.userData.detailDistance = DETAIL_DISTANCE; group.add(mesh); }
  // Fortification walls: the full profile near, the far prism beyond FORT_DISTANCE (one of the two drawn).
  if (layers.forts) { const mesh = meshFrom(layers.forts, structureMaterial(), "Mapped fortifications"); mesh.castShadow = true; mesh.receiveShadow = true; mesh.userData.detailDistance = FORT_DISTANCE; group.add(mesh); }
  if (layers.fortsFar) { const mesh = meshFrom(layers.fortsFar, structureMaterial(), "Mapped fortifications far"); mesh.castShadow = true; mesh.receiveShadow = true; mesh.userData.farDistance = FORT_DISTANCE; group.add(mesh); }
  return group;
}

function trackBridgeWeights(track: TrackPath): Float32Array | null {
  const mapped = getMap().meta.realWorld?.structures?.bridges;
  if (!mapped?.length) return null;
  const stations = track.closed ? track.points.map((_, i) => i / track.samples * track.length) : [-12, ...track.points.map((_, i) => i / track.samples * track.length), track.length + 6];
  return bridgeTerrainWeights(stations,mapped);
}
