// Offline terrain chunks for budgets and benchmarks: the real worker, fed a prepared route from
// disk exactly as mapClient and ChunkedTerrain feed it (keep `loadOfflineRoute` in step with
// their track setup and init effect), and the cost of each chunk as the renderer will draw it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import * as THREE from "three";
import { WORLD_PRESETS, type WorldName } from "@terrain";
import type { MapData } from "@shared/mapFormat";
import { decodeElevationBytes, type RealTerrainData } from "@shared/realTerrain";
import {ROUTE_WORLD_VERSION,type RouteWorld} from "@shared/routeWorld";
import {deckSpans,rideDecks} from "../client/scene/rideDecks";
import {networkHalf,networkSurface,rideCycleLanes,ridingLines,rideSections,sampleControlStreets} from "@shared/rideSection";
import { TrackPath } from "../client/track";
import {bridgeTerrainWeights} from "../client/terrainPipeline";
import { calibratedWorld, rideTownFlags } from "../client/world/rideContext";
import {prepareGround} from "../client/world/groundGrade";
import { rideCycleFlags, rideKerbClasses, networkSurfaceJoins } from "../client/scene/rideCrossSection";
import type { TerrainWorkerInit, TerrainStreamChunk, TerrainWorkerResponse } from "../client/terrainWorker";
import type { MeshArrays } from "../client/world/worldField";
import { SCATTER_STRIDE, type WorldAssetKind } from "../terrain/scatter/worldScatter";
import { worldAssetGeometry } from "../client/scene/worldAssets";
import {riddenRoute} from "@shared/routeHooks";
import {tunnelProfile} from "../client/scene/tunnelGeometry";
import { FURNITURE_SHADOWS, isFurnitureAsset } from "../client/scene/streetFurniture";
import { VEGETATION_NEAR_ONLY, VEGETATION_SHADOWS } from "../client/scene/vegetationAssets";

export const CHUNK_SIZE = 512, CHUNK_RESOLUTION = 64;

export interface OfflineRoute { map: MapData; track: TrackPath; init: TerrainWorkerInit }

/** A prepared real-world route from `maps/imported`, as the server serves it (null when its
 *  files are not on disk). */
export async function loadOfflineRoute(routeId: string, root = process.cwd()): Promise<OfflineRoute | null> {
  const dir = join(root, "maps", "imported"), mapPath = join(dir, `${routeId}.json`);
  if (!existsSync(mapPath)) return null;
  // As the server serves it: routes prepared before the one road network are rebuilt on load and
  // kept upgraded beside the stored file (importedMaps.ts).
  const upgraded = join(dir, "upgraded", `${routeId}.json`);
  const map = riddenRoute(JSON.parse(readFileSync(existsSync(upgraded) ? upgraded : mapPath, "utf8")) as MapData);
  const manifest = map.meta.terrain, worldHash = map.meta.realWorld?.hash, reference = map.meta.geoReference;
  if (!manifest || !reference || !worldHash) return null;
  const tilePath = (hash: string) => join(dir, "terrain", `${hash}.elev`), worldPath = join(dir, "world", `${worldHash}.json.gz`);
  if (!existsSync(worldPath) || manifest.tiles.some(t => !existsSync(tilePath(t.hash)))) return null;
  const tile = (t: { x: number; y: number; hash: string }) => ({ x: t.x, y: t.y, heights: decodeElevationBytes(new Uint8Array(readFileSync(tilePath(t.hash))).buffer) });
  const realTerrain: RealTerrainData = { manifest, reference, tiles: manifest.tiles.map(tile) };
  let routeWorld: RouteWorld = JSON.parse(gunzipSync(readFileSync(worldPath)).toString());
  const closed = map.closed !== false, track = new TrackPath(map.controlPoints, map.length, closed);
  // The ride's cross-section as mapClient sets it up: per-point ride sections (width, surface,
  // kerbs, cycle lanes); on the one road network the ride's roads are in the world as any other.
  routeWorld = calibratedWorld(routeWorld);
  const streets = sampleControlStreets(map.controlPoints, track.samples, closed,track.controlStations,track.length,routeWorld.version===ROUTE_WORLD_VERSION?routeWorld.roads:undefined);
  if (streets) {
    if (routeWorld.version === ROUTE_WORLD_VERSION && streets.road.some(r => r >= 0)&&streets.road.every(r=>r<routeWorld.roads.length)) track.roads = streets.road;
    track.sections = rideSections(streets, track.length / track.samples, closed, track.roads ? null : rideTownFlags(track.points, track.length / track.samples, closed, routeWorld));
    track.halfWidths = track.sections.half;
    if (track.roads) streets.lane = rideCycleLanes(track.points, streets.road, routeWorld, closed);
    const lines = ridingLines(track.roads?streets:{...streets,road:new Int32Array(streets.road.length).fill(-1)}, closed); track.ridingLine = lines.line; track.lateralLimit = lines.limit;
    if(track.roads){
      track.decks=rideDecks(track,routeWorld,map.controlPoints).map(d=>{const r=routeWorld.roads[d.road];return {...d,half:networkHalf(r.kind,r.width/2,!!r.unpaved),surface:networkSurface(r.kind,!!r.unpaved)};});
      if(map.meta.realWorld)map.meta.realWorld.structures={...map.meta.realWorld.structures,bridges:deckSpans(track.decks)};
    }
  }
  const worldName = map.meta.world as WorldName, world = WORLD_PRESETS[worldName];
  const inGameErosion = world.inGameErosion === undefined ? "subtle" : world.inGameErosion;
  // As ChunkedTerrain: bridge decks keep the ground's own shape, ride half widths per point.
  const spans = map.meta.realWorld?.structures?.bridges ?? [];
  const ground=prepareGround(realTerrain,routeWorld);
  track.gradeVisually([...spans,...(map.meta.realWorld?.structures?.tunnels??[])],rideTownFlags(track.points,track.length/track.samples,closed,routeWorld),(x,z)=>ground.grade.level(x,z));
  const stations = closed ? track.points.map((_, i) => i / track.samples * track.length) : [-12, ...track.points.map((_, i) => i / track.samples * track.length), track.length + 6];
  const trackBridge = bridgeTerrainWeights(stations,spans);
  const half = track.halfWidths;
  const init: TerrainWorkerInit = {
    type: "init",
    terrainOptions: { ...world.terrain, resolution: CHUNK_RESOLUTION, chunkSize: CHUNK_SIZE, withMoisture: true, withBiomes: true, erosion: (inGameErosion ?? undefined) as never },
    trackPoints: track.terrainSupportPoints().map(p => ({ x: p.x, y: p.y, z: p.z })), lakes: [], ravines: [],
    heightOffset: world.terrain.heightOffset ?? 0, worldName, scatterSeed: map.meta.seed, realTerrain, routeWorld, trackBridge,
    trackHalf: half ? (closed ? half.slice() : Float32Array.from([half[0], ...half, half[half.length - 1]])) : null,
    riderLine: track.ridingLine ? track.riderLine() : null,
    trackCycle: rideCycleFlags(track), trackKerb: rideKerbClasses(track, true),
    tunnels:(map.meta.realWorld?.structures.tunnels??[]).map(s=>tunnelProfile(track,s)),
    surfaceJoins:networkSurfaceJoins(track,routeWorld,map.meta.realWorld?.structures.tunnels),
    groundColor: [112, 152, 70], fitTerrainToRoad: false,
  };
  return { map, track, init };
}

/** The terrain worker on its own thread, answering chunk requests in order. */
export function startOfflineWorker(init: TerrainWorkerInit) {
  const worker = new Worker(new URL("../client/terrainWorker.ts", import.meta.url).href, { type: "module" });
  const waiting = new Map<number, (r: TerrainWorkerResponse & { error?: string }) => void>();
  worker.onmessage = (e: MessageEvent<TerrainWorkerResponse & { error?: string }>) => { waiting.get(e.data.id)?.(e.data); waiting.delete(e.data.id); };
  worker.postMessage(init);
  let id = 1;
  return {
    chunk(kx: number, kz: number): Promise<{ data: TerrainStreamChunk; ms: number }> {
      const request = id++;
      return new Promise((resolve, reject) => { waiting.set(request, r => r.error ? reject(new Error(r.error)) : resolve({ data: r.data, ms: r.ms ?? 0 })); worker.postMessage({ type: "gen", id: request, kx, kz }); });
    },
    stop() { worker.terminate(); },
  };
}

/** The chunk (x, z) of a station on the ride. */
export function chunkAt(track: TrackPath, s: number): [number, number] {
  const p = track.positionAt(new THREE.Vector3(), s, 0);
  return [Math.floor(p.x / CHUNK_SIZE), Math.floor(p.z / CHUNK_SIZE)];
}

export interface ChunkCost {
  /** Triangles drawn with the near scatter level (the heaviest the chunk gets). */
  triangles: number;
  /** Draw calls in the colour pass (one per mesh; instanced props are one per kind). */
  draws: number;
  /** Extra draw calls in the shadow pass (casting meshes). */
  shadowDraws: number;
  /** Prop instances (near level). */
  instances: number;
  /** Geometry and texture bytes uploaded when the chunk first draws. */
  uploadBytes: number;
  /** Triangles per layer and prop kind, for reports. */
  layers: Record<string, number>;
}

/** As worldAssets.createWorldScatter: kinds with no far level, and kinds whose near level casts. */
const NEAR_ONLY = (kind: WorldAssetKind) => ["reeds", "dryBush", "lamp", "boulder", "slab", "tuft"].includes(kind) || VEGETATION_NEAR_ONLY.has(kind) || isFurnitureAsset(kind);
const CASTS = (kind: WorldAssetKind) => ["pine", "broadleaf", "cactus", "streetTree"].includes(kind) || VEGETATION_SHADOWS.has(kind) || FURNITURE_SHADOWS.has(kind);
const trianglesOf = (m: MeshArrays) => (m.indices ? m.indices.length : m.positions.length / 3) / 3;
const bytesOf = (m: MeshArrays) => m.positions.byteLength + m.normals.byteLength + m.colors.byteLength + (m.extra?.byteLength ?? 0) + (m.indices?.byteLength ?? 0);

/** What a streamed chunk costs to draw, mirroring ChunkedTerrain's finalisation. */
export function chunkCost(chunk: TerrainStreamChunk): ChunkCost {
  const layers: Record<string, number> = { terrain: chunk.indices.length / 3 };
  let draws = 1, shadowDraws = 0, instances = 0;
  let uploadBytes = chunk.positions.byteLength + chunk.normals.byteLength + chunk.indices.byteLength + chunk.positions.byteLength; // + vertex colours
  const w = chunk.world;
  if (w) {
    // Casters as ChunkedTerrain.createMappedLayers: structures, buildings and their details.
    for (const [name, mesh, casts] of [["water", w.water, false], ["roads", w.roads, false], ["markings", w.markings, false], ["sidewalks", w.sidewalks, false], ["structures", w.structures, true], ["buildings", w.buildings, true], ["buildingDetails", w.buildingDetails, true]] as const) {
      if (!mesh) continue;
      layers[name] = trianglesOf(mesh); draws++; if (casts) shadowDraws++; uploadBytes += bytesOf(mesh);
    }
    uploadBytes += w.texture.byteLength * 4 / 3 + w.roadMask.byteLength * 4 / 3 + w.streamMask.byteLength * 4 / 3; // with mipmaps
  }
  for (const [kind, records] of Object.entries(chunk.worldScatter.batches) as [WorldAssetKind, Float32Array][]) {
    const count = records.length / SCATTER_STRIDE;
    if (!count) continue;
    const g = worldAssetGeometry(kind), tris = (g.index ? g.index.count : g.attributes.position.count) / 3;
    layers[kind] = tris * count; instances += count; draws++; if (CASTS(kind)) shadowDraws++;
    uploadBytes += count * 16 * 4 * (NEAR_ONLY(kind) ? 1 : 2) + count * 12;
  }
  return { triangles: Object.values(layers).reduce((a, b) => a + b, 0), draws, shadowDraws, instances, uploadBytes, layers };
}
