// Map loader: turns files in /maps/ into a MapData the rest of the engine consumes.
//
// Resolution order for `loadMap(name)`:
//   1. /maps/<name>.png + /maps/<name>.json   — image-encoded map
//   2. /maps/<name>.json (controlPoints only) — JSON-only map
//   3. fallback procedural generator (deterministic by seed)
//
// The engine never special-cases any of these — by the time it gets a MapData,
// the source is opaque. New maps drop into /maps/ without engine changes.

import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  MapData,
  MapMeta,
  TrackControlPoint,
} from "@shared/mapFormat";
import { TerrainGen, WORLD_PRESETS, type WorldName } from "@terrain";
import { resolveAssets } from "./biomes";
import { importedLoad, importedRouteExists, latestImportedLoad, loadImportedRoute } from "./importedMaps";
import { createRouteCurve } from "@shared/routeCurve";

const MAPS_DIR = join(process.cwd(), "maps");

// ---------- entry point ---------------------------------------------------

export async function loadMap(name: string): Promise<MapData> {
  if(!/^[a-z0-9_-]{1,100}$/i.test(name))throw new Error("Invalid route name.");
  if(name.startsWith("route_"))return loadImportedRoute(name);
  const png = join(MAPS_DIR, `${name}.png`);
  const json = join(MAPS_DIR, `${name}.json`);

  if (existsSync(png) && existsSync(json)) {
    return kept(name, [png, json], () => loadFromPng(name, png, json));
  }
  if (existsSync(json)) {
    return kept(name, [json], () => loadFromJson(name, json));
  }
  if(name!=="loop1")throw new Error(`Route '${name}' was not found. Choose a route or import a GPX/FIT file.`);
  console.log(`[map] '${name}' not found in /maps — generating procedurally`);
  return generateProcedural(name);
}

/** Whether a route of this name is here, without loading it: a name that isn't costs no work. */
export function mapExists(name: string): boolean {
  if (!/^[a-z0-9_-]{1,100}$/i.test(name)) return false;
  if (name.startsWith("route_")) return importedRouteExists(name);
  return name === "loop1" || existsSync(join(MAPS_DIR, `${name}.json`));
}

/** Which copy of a route a map is (its files' stamp, an imported route's load), or, without a map,
 *  which copy the route is now: work kept from an older copy is made again (a route prepared again
 *  for new street data kept its old length and climb in the finder). Undefined: not known. */
export function mapVersion(name: string, map?: MapData): string | undefined {
  if (name.startsWith("route_")) { const n = map ? importedLoad(name, map) : latestImportedLoad(name); return n === undefined ? undefined : `load ${n}`; }
  const png = join(MAPS_DIR, `${name}.png`), json = join(MAPS_DIR, `${name}.json`);
  try { return stampOf(existsSync(png) ? [png, json] : [json]); } catch { return undefined; }
}

// ---------- the maps kept ---------------------------------------------------

/** A map read from /maps, kept until its files change (a route made again, a deploy): the listing,
 *  the shapes and every room's start read the same routes again and again. Imported routes have
 *  their own (importedMaps.ts). The load in flight is shared too. */
const fileMaps = new Map<string, { stamp: string; map: Promise<MapData> }>();
const stampOf = (files: string[]) => files.map(f => { const s = statSync(f); return `${s.mtimeMs}:${s.size}`; }).join("|");
function kept(name: string, files: string[], load: () => Promise<MapData>): Promise<MapData> {
  const stamp = stampOf(files);
  const known = fileMaps.get(name);
  if (known?.stamp === stamp) return known.map;
  const map = load();
  map.catch(() => { if (fileMaps.get(name)?.map === map) fileMaps.delete(name); });
  if (fileMaps.size > 200) fileMaps.clear();
  fileMaps.set(name, { stamp, map });
  return map;
}

// ---------- JSON-only loader ----------------------------------------------

interface JsonMapFile {
  meta: MapMeta;
  controlPoints: TrackControlPoint[];
  closed?: boolean;
}

async function loadFromJson(name: string, jsonPath: string): Promise<MapData> {
  const raw = JSON.parse(await readFile(jsonPath, "utf8")) as JsonMapFile;
  // A route blueprint's map (bin/blueprints.ts): its heights are its own, a loop or start to finish.
  if (raw.meta.profile === "authored") return finalizeAuthored(raw.meta, raw.controlPoints, raw.closed !== false, `json:${name}`);
  return finalize(raw.meta, raw.controlPoints, `json:${name}`);
}

/** An authored map as written: its own heights, its length the ridden curve's. */
function finalizeAuthored(meta: MapMeta, cp: TrackControlPoint[], closed: boolean, source: string): MapData {
  const length = createRouteCurve(cp, closed).getLength();
  const finalMeta: MapMeta = { ...meta, assets: resolveAssets(meta.biome, meta.assets), ...(meta.segments ? { segments: fitSegments(meta.segments, length) } : {}) };
  console.log(`[map] loaded '${meta.name}' (${source}, authored) — ${cp.length} CPs, ${length.toFixed(0)}m, biome=${meta.biome}`);
  return { meta: finalMeta, length, controlPoints: cp, ...(closed ? {} : { closed: false }) };
}

// ---------- PNG-encoded loader --------------------------------------------

async function loadFromPng(
  _name: string,
  pngPath: string,
  jsonPath: string
): Promise<MapData> {
  const meta = JSON.parse(await readFile(jsonPath, "utf8")) as MapMeta & {
    scale_m_per_px: number;
    elevation_max_m: number;
    elevation_offset_m?: number;
  };
  const buf = new Uint8Array(await readFile(pngPath));
  const img = await decodePng(buf);
  const trace = traceLoop(img);
  // Resample to ~32 control points evenly along the trace.
  const N_CP = 32;
  const step = Math.max(1, Math.floor(trace.length / N_CP));
  const cp: TrackControlPoint[] = [];
  for (let i = 0; i < trace.length; i += step) {
    const p = trace[i];
    const wx = (p.x - img.width / 2) * meta.scale_m_per_px;
    const wz = (p.y - img.height / 2) * meta.scale_m_per_px;
    const elev = readChannel(img, p.x, p.y, 1); // G channel
    const wy =
      (elev / 255) * meta.elevation_max_m + (meta.elevation_offset_m ?? 0);
    cp.push({ x: wx, y: wy, z: wz });
  }
  return finalize(meta, cp, `png:${pngPath}`);
}

// ---------- procedural fallback -------------------------------------------

function generateProcedural(name: string): MapData {
  // 3 km countryside loop with a real ride profile:
  //
  //   0.0–0.5 km   warm-up false flat (gentle right-handers)
  //   0.5–1.5 km   the climb — long left-curving ascent peaking at +56 m
  //   1.5–2.2 km   fast descent with a sweeping right-hander
  //   2.2–2.7 km   rolling middle section, mild grades
  //   2.7–3.0 km   flat sprint home back to start/finish
  //
  // CP density is uneven — packed through the hairpin at the climb top so
  // the spline doesn't cut the corner, sparse on the long sweepers.
  // Aggressive profile: peak ~95 m, climb up to 12% grade, plunging
  // descent up to 15%, tight hairpin at the top, and a sweeping rolling
  // middle section. CP density packed where the spline turns hard so it
  // doesn't cut corners.
  const cp: TrackControlPoint[] = [
    { x:    0, y:  0,  z:    0 },     // start/finish
    { x:  130, y:  1,  z:  -45 },     // warm-up curve
    { x:  260, y:  4,  z: -110 },
    { x:  370, y: 11,  z: -210 },     // climb starts (≈8% grade)
    { x:  450, y: 25,  z: -330 },     // (≈12%)
    { x:  490, y: 42,  z: -460 },     // mid-climb (≈14%)
    { x:  500, y: 60,  z: -590 },
    { x:  470, y: 78,  z: -710 },     // approaching peak (≈14%)
    { x:  400, y: 90,  z: -800 },
    { x:  300, y: 95,  z: -855 },     // hairpin entry (sharp)
    { x:  170, y: 95,  z: -880 },     // PEAK plateau (~95 m)
    { x:   30, y: 92,  z: -890 },     // hairpin exit
    { x: -120, y: 80,  z: -870 },     // descent begins (≈11%)
    { x: -270, y: 60,  z: -810 },     // fast sweeping right (≈14%)
    { x: -410, y: 38,  z: -700 },     // (≈15%)
    { x: -520, y: 18,  z: -550 },     // bottom of descent
    { x: -580, y:  6,  z: -380 },     // rolling middle
    { x: -610, y:  3,  z: -210 },
    { x: -590, y:  6,  z:  -50 },     // small rise
    { x: -510, y:  8,  z:   60 },
    { x: -390, y:  4,  z:  100 },     // approaching finish
    { x: -240, y:  1,  z:   90 },
    { x: -100, y:  0,  z:   55 },     // sprint begins
    { x:  -30, y:  0,  z:   25 },     // sprint flat — back to start
  ];
  const meta: MapMeta = {
    name: titleCase(name),
    description: "A 3 km loop with a serious climb, fast descent, and sprint finish.",
    seed: 42,
    biome: "temperate",
    weather: "sunny",
    segments: [
      { id: "climb",   name: "The Wall",       startS: 350,  endS: 1500, kind: "kom" },
      { id: "descent", name: "Plunge Descent", startS: 1500, endS: 2200, kind: "descent" },
      { id: "rollers", name: "Rollers",        startS: 2200, endS: 2700, kind: "rollers" },
      { id: "sprint",  name: "Finishing Sprint", startS: 2700, endS: 3000, kind: "sprint" },
    ],
  };
  return finalize(meta, cp, "proc");
}

function titleCase(s: string) {
  return s
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// ---------- shared finalize -----------------------------------------------

function finalize(meta: MapMeta, cp: TrackControlPoint[], source: string): MapData {
  const alignedCp = alignWorldTrackToTerrain(meta, cp);
  // Sum 3D segment distances around the closed loop for an authoritative length.
  let length = 0;
  for (let i = 0; i < alignedCp.length; i++) {
    const a = alignedCp[i];
    const b = alignedCp[(i + 1) % alignedCp.length];
    length += Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  }
  // Fill in biome asset defaults so the client always has concrete ids.
  const fullAssets = resolveAssets(meta.biome, meta.assets);
  const finalMeta: MapMeta = { ...meta, assets: fullAssets, ...(meta.segments ? { segments: fitSegments(meta.segments, length) } : {}) };
  console.log(
    `[map] loaded '${meta.name}' (${source}) — ${alignedCp.length} CPs, ${length.toFixed(0)}m, biome=${meta.biome}`
  );
  return { meta: finalMeta, length, controlPoints: alignedCp };
}

/** Segments authored for a longer version of a route are scaled onto the actual road,
 *  so every segment can be ridden (otherwise they never start). */
function fitSegments(segments: NonNullable<MapMeta["segments"]>, length: number): NonNullable<MapMeta["segments"]> {
  const furthest = Math.max(0, ...segments.map(s => s.endS));
  const scale = furthest > length * 1.02 ? length / furthest : 1;
  return segments.map(s => ({ ...s, startS: Math.round(s.startS * scale), endS: Math.min(Math.round(length), Math.round(s.endS * scale)) })).filter(s => s.endS - s.startS >= 50);
}

/** Steepest grade between control points on built-in worlds. */
const MAX_WORLD_GRADE = 0.14;

function alignWorldTrackToTerrain(meta: MapMeta, cp: TrackControlPoint[]): TrackControlPoint[] {
  const worldName = meta.world as WorldName | undefined;
  const world = worldName ? WORLD_PRESETS[worldName] : undefined;
  if (!world || cp.length === 0) return cp;

  const inGameErosion = world.inGameErosion === undefined ? "subtle" : world.inGameErosion;
  const gen = new TerrainGen({
    ...world.terrain,
    erosion: inGameErosion ?? undefined,
  });

  const terrainY = cp.map((p) => gen.heightAt(p.x, p.z));
  const smoothed = smoothClosed(terrainY, 5);
  // Following the terrain can put 20–27 % between control points on steep worlds; real roads
  // cut and fill instead. Bound the grade (both directions, around the loop).
  const n = cp.length;
  for (let pass = 0; pass < 6; pass++) for (const direction of [1, -1]) for (let j = 0; j < n; j++) {
    const i = direction === 1 ? j : n - 1 - j, k = (i - direction + n) % n;
    const max = MAX_WORLD_GRADE * Math.hypot(cp[i].x - cp[k].x, cp[i].z - cp[k].z);
    smoothed[i] = Math.max(smoothed[k] - max, Math.min(smoothed[k] + max, smoothed[i]));
  }
  const roadLift = 0.08;
  return cp.map((p, i) => ({ ...p, y: smoothed[i] + roadLift }));
}

function smoothClosed(values: number[], passes: number): number[] {
  if (values.length < 3) return values.slice();
  let src = values.slice();
  for (let pass = 0; pass < passes; pass++) {
    const dst = src.slice();
    for (let i = 0; i < src.length; i++) {
      const a = src[(i - 1 + src.length) % src.length];
      const b = src[i];
      const c = src[(i + 1) % src.length];
      dst[i] = a * 0.25 + b * 0.5 + c * 0.25;
    }
    src = dst;
  }
  return src;
}

// ---------- PNG decoder + line tracer (kept self-contained) ---------------

interface ImageData {
  width: number;
  height: number;
  channels: number;
  pixels: Uint8Array;
}

async function decodePng(buf: Uint8Array): Promise<ImageData> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47
  )
    throw new Error("not a PNG");
  let off = 8;
  let width = 0,
    height = 0,
    bitDepth = 0,
    colorType = 0;
  const idatChunks: Uint8Array[] = [];
  while (off < buf.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]);
    const dataOff = off + 8;
    if (type === "IHDR") {
      width = dv.getUint32(dataOff);
      height = dv.getUint32(dataOff + 4);
      bitDepth = buf[dataOff + 8];
      colorType = buf[dataOff + 9];
    } else if (type === "IDAT") {
      idatChunks.push(buf.subarray(dataOff, dataOff + len));
    } else if (type === "IEND") {
      break;
    }
    off = dataOff + len + 4;
  }
  if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth: ${bitDepth}`);

  const total = idatChunks.reduce((n, c) => n + c.length, 0);
  const compressed = new Uint8Array(total);
  {
    let p = 0;
    for (const c of idatChunks) {
      compressed.set(c, p);
      p += c.length;
    }
  }
  const ds = new DecompressionStream("deflate");
  const inflated = new Uint8Array(
    await new Response(new Blob([compressed]).stream().pipeThrough(ds)).arrayBuffer()
  );

  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!channels) throw new Error(`unsupported PNG colour type: ${colorType}`);

  const stride = width * channels;
  const raw = new Uint8Array(stride * height);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[p++];
    const rowStart = y * stride;
    for (let x = 0; x < stride; x++) {
      let v = inflated[p++];
      const left = x >= channels ? raw[rowStart + x - channels] : 0;
      const up = y > 0 ? raw[rowStart - stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? raw[rowStart - stride + x - channels] : 0;
      switch (filter) {
        case 0: break;
        case 1: v = (v + left) & 0xff; break;
        case 2: v = (v + up) & 0xff; break;
        case 3: v = (v + ((left + up) >> 1)) & 0xff; break;
        case 4: v = (v + paeth(left, up, upLeft)) & 0xff; break;
        default: throw new Error(`bad PNG filter ${filter}`);
      }
      raw[rowStart + x] = v;
    }
  }
  return { width, height, channels, pixels: raw };
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a),
    pb = Math.abs(p - b),
    pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function readChannel(img: ImageData, x: number, y: number, ch: number): number {
  const idx = (y * img.width + x) * img.channels + Math.min(ch, img.channels - 1);
  return img.pixels[idx];
}

// Trace the closed road centerline (R-channel > threshold) into ordered pixels.
function traceLoop(img: ImageData, threshold = 128): { x: number; y: number }[] {
  const isRoad = (x: number, y: number) =>
    x >= 0 && x < img.width && y >= 0 && y < img.height && readChannel(img, x, y, 0) > threshold;

  let sx = -1,
    sy = -1;
  for (let y = 0; y < img.height && sy < 0; y++) {
    for (let x = 0; x < img.width; x++) {
      if (isRoad(x, y)) {
        sx = x;
        sy = y;
        break;
      }
    }
  }
  if (sx < 0) throw new Error("map PNG has no road pixels (R > 128 in R channel)");

  const path: { x: number; y: number }[] = [];
  const seen = new Set<number>();
  const idx = (x: number, y: number) => y * img.width + x;
  const NEI = [
    [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1],
  ];
  let cx = sx,
    cy = sy,
    last = -1;
  for (let safety = 0; safety < img.width * img.height; safety++) {
    path.push({ x: cx, y: cy });
    seen.add(idx(cx, cy));
    let next = -1;
    const order: number[] = [];
    if (last >= 0) for (let off = 0; off < 8; off++) order.push((last + off) & 7);
    else for (let off = 0; off < 8; off++) order.push(off);
    for (const i of order) {
      const nx = cx + NEI[i][0];
      const ny = cy + NEI[i][1];
      if (!isRoad(nx, ny)) continue;
      if (seen.has(idx(nx, ny))) {
        if (path.length > 16 && nx === sx && ny === sy) return path;
        continue;
      }
      next = i;
      cx = nx;
      cy = ny;
      last = i;
      break;
    }
    if (next === -1) break;
  }
  return path;
}
