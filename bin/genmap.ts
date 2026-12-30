#!/usr/bin/env bun
// Map generator CLI.
//
//   bun bin/genmap.ts json <preset> [name]
//     Write maps/<name>.json with control points for a preset shape.
//     Presets: oval, figure8, mountain_pass, big_loop
//
//   bun bin/genmap.ts png <preset> [name]
//     Write maps/<name>.png + maps/<name>.json — a full image-encoded map.
//     The PNG carries the road centreline (R channel) and per-pixel elevation
//     (G channel). The JSON sidecar carries scale, biome, segments, etc.
//     The server's PNG path then traces R, reads G for elevation, and produces
//     the same MapData as the JSON form.
//
//   bun bin/genmap.ts inspect <name>
//     Print stats on a saved map (length, CP count, elevation range, biome).
//
// All output goes to /maps relative to repo root.

import { writeFile, mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type {
  MapMeta,
  TrackControlPoint,
  TrackSegment,
} from "../src/shared/mapFormat";
import { generateRoad, ROAD_PROFILES } from "../src/shared/roadGen";

const MAPS = join(process.cwd(), "maps");

// ---------- presets -------------------------------------------------------

interface Preset {
  cp: TrackControlPoint[];
  meta: Omit<MapMeta, "name"> & { name?: string };
  /** Image scale used by the PNG encoder (m per pixel). */
  scaleMperPx: number;
  /** Image size when encoded as PNG. */
  imgSize: number;
}

function ovalPreset(): Preset {
  // ~1.6 km loop with one big hill on the back stretch.
  const cp: TrackControlPoint[] = [];
  const N = 24;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const x = Math.cos(t) * 250;
    const z = Math.sin(t) * 150;
    // Sin wave hill on the far side: peak ≈ 12 m, valley ≈ -3 m.
    const y = Math.sin(t) * 7 - 1.5;
    cp.push({ x, y, z });
  }
  const meta: Preset["meta"] = {
    description: "A wide oval test loop with one big hill.",
    seed: 7,
    biome: "temperate",
    weather: "sunny",
    segments: [
      { id: "back-climb", name: "Back-Stretch Climb", startS: 350, endS: 800, kind: "kom" },
    ],
  };
  return { cp, meta, scaleMperPx: 4, imgSize: 200 };
}

function figure8Preset(): Preset {
  const cp: TrackControlPoint[] = [];
  const N = 64;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    // Lemniscate of Gerono.
    const x = Math.cos(t) * 220;
    const z = Math.sin(t * 2) * 140;
    const y = Math.sin(t * 3) * 4; // gentle rolling
    cp.push({ x, y, z });
  }
  return {
    cp,
    meta: {
      description: "A figure-8 with rolling hills.",
      seed: 12,
      biome: "temperate",
      weather: "sunny",
    },
    scaleMperPx: 4,
    imgSize: 200,
  };
}

function mountainPassPreset(): Preset {
  // Big rectangular-ish loop with a 60-m climb on one side.
  const cp: TrackControlPoint[] = [];
  const points: [number, number, number][] = [
    [   0,  0,    0],
    [ 200,  4,  -50],
    [ 360, 12, -180],
    [ 420, 28, -340],
    [ 360, 50, -500],
    [ 200, 60, -600],
    [   0, 50, -660],
    [-200, 32, -640],
    [-360, 16, -540],
    [-420,  6, -380],
    [-360,  0, -200],
    [-200, -2,  -50],
  ];
  for (const [x, y, z] of points) cp.push({ x, y, z });
  const segments: TrackSegment[] = [
    { id: "climb", name: "Mountain Pass", startS: 200, endS: 1200, kind: "kom" },
    { id: "descent", name: "Descent", startS: 1200, endS: 2200, kind: "descent" },
  ];
  return {
    cp,
    meta: {
      description: "A serious mountain pass with a 60-metre climb.",
      seed: 99,
      biome: "alpine",
      weather: "overcast",
      segments,
    },
    scaleMperPx: 6,
    imgSize: 256,
  };
}

function bigLoopPreset(): Preset {
  // ~3 km wide rolling loop.
  const cp: TrackControlPoint[] = [];
  const N = 32;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const x = Math.cos(t) * 480 + Math.sin(t * 3) * 60;
    const z = Math.sin(t) * 320 + Math.cos(t * 2) * 40;
    const y = Math.sin(t * 2) * 8;
    cp.push({ x, y, z });
  }
  return {
    cp,
    meta: {
      description: "A long rolling loop — 3 km of varied terrain.",
      seed: 3141,
      biome: "temperate",
      weather: "sunny",
    },
    scaleMperPx: 6,
    imgSize: 256,
  };
}

// ---------- world-bound presets -----------------------------------------
//
// Each of these declares `meta.world` referencing a key in the @terrain
// WORLD_PRESETS registry. The cycling track layout is hand-tuned to fit
// the world's height range (so the road sits sensibly above water + the
// climbs match the terrain's real elevation profile).

function alpineLoopPreset(): Preset {
  // ~5 km figure-8 climbing route. Y goes 30 → 150 → 30 → 80.
  // Designed for the "alpine" world (height range 27..228m).
  // Two named segments: the main KOM and a recovery descent.
  const cp: TrackControlPoint[] = [];
  const N = 32;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    // Stretched lemniscate so the figure-8 reads as a long valley
    // floor with a short climb crossover at the centre.
    const x = Math.cos(t) * 320;
    const z = Math.sin(t * 2) * 220;
    // Elevation: smooth rise from 30 → 150 across the back loop +
    // cosine wobble for "switchback feel".
    const climb = Math.sin(t) * 0.5 + 0.5;          // 0..1
    const y = 30 + climb * 120 + Math.sin(t * 5) * 6;
    cp.push({ x, y, z });
  }
  return {
    cp,
    meta: {
      description: "Alpine figure-8 with a 120 m climb to the summit and a fast descent.",
      seed: 1337,
      biome: "alpine",
      weather: "sunny",
      world: "alpine",
      segments: [
        { id: "summit_climb", name: "Alpine Summit", startS:  600, endS: 2400, kind: "kom" },
        { id: "summit_desc",  name: "Summit Descent", startS: 2400, endS: 4000, kind: "descent" },
      ],
    },
    scaleMperPx: 8,
    imgSize: 256,
  };
}

function fjordCoastPreset(): Preset {
  // ~3 km flatter coastal ribbon hugging the shoreline of the fjord.
  // Y stays low (5..25m) since the "fjord" world has a tight range
  // [-28..32]; the road sits right above water with a couple of
  // headland climbs over short rises.
  const cp: TrackControlPoint[] = [];
  const N = 28;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    // Elongated U-shape so the route runs along a shore-line band.
    const x = Math.cos(t) * 280;
    const z = Math.sin(t) * 140 - Math.cos(t * 2) * 60;
    // 3 small bumps over headlands.
    const y = 8 + Math.abs(Math.sin(t * 3)) * 12;
    cp.push({ x, y, z });
  }
  return {
    cp,
    meta: {
      description: "Coastal ribbon along a steep fjord — flat run with three short headland punches.",
      seed: 2718,
      biome: "coastal",
      weather: "overcast",
      world: "fjord",
      segments: [
        { id: "headland_1", name: "Headland 1", startS:  300, endS:  500, kind: "sprint" },
        { id: "headland_2", name: "Headland 2", startS: 1200, endS: 1400, kind: "sprint" },
        { id: "headland_3", name: "Headland 3", startS: 2300, endS: 2500, kind: "sprint" },
      ],
    },
    scaleMperPx: 6,
    imgSize: 200,
  };
}

function desertOvalPreset(): Preset {
  // ~2 km flat oval — desert time-trial circuit. The "desert" world
  // height range (17..55m) is benign; we keep Y around 30..40 so the
  // track sits visibly on the mesa surface.
  const cp: TrackControlPoint[] = [];
  const N = 24;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const x = Math.cos(t) * 280;
    const z = Math.sin(t) * 160;
    // Almost flat — gentle 5m undulation only, designed for a TT.
    const y = 32 + Math.sin(t * 2) * 4;
    cp.push({ x, y, z });
  }
  return {
    cp,
    meta: {
      description: "Wide flat oval on a red mesa — built for time trials and sprints.",
      seed: 8128,
      biome: "desert",
      weather: "sunny",
      world: "desert",
      segments: [
        { id: "back_sprint", name: "Back-Stretch Sprint", startS: 600, endS: 900, kind: "sprint" },
      ],
    },
    scaleMperPx: 5,
    imgSize: 200,
  };
}

function sunsetDescentPreset(): Preset {
  // ~3.5 km out-and-back-style mesa descent. Climbs from y=30 to a
  // lookout at y=120, descends back to y=10, returns over a gentler
  // climb. Built for the "sunset_dunes" world (height -2..130).
  const cp: TrackControlPoint[] = [];
  const points: [number, number, number][] = [
    [   0,  30,    0],
    [ 180,  60, -120],
    [ 320,  95, -260],
    [ 380, 120, -400],
    [ 280, 110, -540],
    [ 100,  80, -600],
    [-100,  40, -560],
    [-280,  20, -460],
    [-380,  14, -300],
    [-340,  18, -140],
    [-200,  24,  -40],
    [ -50,  28,    0],
  ];
  for (const [x, y, z] of points) cp.push({ x, y, z });
  return {
    cp,
    meta: {
      description: "Climb from the dunes to the mesa lookout at sunset, then a long warm descent.",
      seed: 4242,
      biome: "desert",
      weather: "sunset",
      world: "sunset_dunes",
      segments: [
        { id: "mesa_climb",  name: "Mesa Climb",  startS:  100, endS: 1500, kind: "kom" },
        { id: "long_desc",   name: "Long Descent", startS: 1500, endS: 3000, kind: "descent" },
      ],
    },
    scaleMperPx: 7,
    imgSize: 256,
  };
}

function volcanicCalderaPreset(): Preset {
  // ~3 km circular ridge around a caldera. Y oscillates between
  // 80 and 150 (rim level for the "volcanic" world, range 2..155).
  // Steep undulations because volcanic ridges are jagged.
  const cp: TrackControlPoint[] = [];
  const N = 30;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    // Roughly circular with small radial wobble (rim irregularity).
    const r = 320 + Math.sin(t * 4) * 30;
    const x = Math.cos(t) * r;
    const z = Math.sin(t) * r;
    // Y oscillates 80..150 to match the caldera rim.
    const y = 110 + Math.sin(t * 3) * 30 + Math.cos(t * 7) * 8;
    cp.push({ x, y, z });
  }
  return {
    cp,
    meta: {
      description: "Loop along a volcanic caldera rim — undulating ridge above the lava plain.",
      seed: 1666,
      biome: "alpine",
      weather: "overcast",
      world: "volcanic",
      segments: [
        { id: "rim_climb",  name: "Rim Climb",  startS:  500, endS: 1500, kind: "kom" },
        { id: "rim_desc",   name: "Rim Descent", startS: 1700, endS: 2700, kind: "descent" },
      ],
    },
    scaleMperPx: 8,
    imgSize: 256,
  };
}

const PRESETS: Record<string, () => Preset> = {
  oval: ovalPreset,
  figure8: figure8Preset,
  mountain_pass: mountainPassPreset,
  big_loop: bigLoopPreset,
  alpine_loop:      alpineLoopPreset,
  fjord_coast:      fjordCoastPreset,
  desert_oval:      desertOvalPreset,
  sunset_descent:   sunsetDescentPreset,
  volcanic_caldera: volcanicCalderaPreset,
};

// ---------- writers -------------------------------------------------------

async function writeJson(name: string, preset: Preset) {
  await mkdir(MAPS, { recursive: true });
  const meta: MapMeta = { name: titleCase(name), ...preset.meta };
  const file = { meta, controlPoints: preset.cp };
  await writeFile(join(MAPS, `${name}.json`), JSON.stringify(file, null, 2));
  console.log(`✓ wrote maps/${name}.json (${preset.cp.length} control points)`);
}

async function writePng(name: string, preset: Preset) {
  await mkdir(MAPS, { recursive: true });
  const W = preset.imgSize;
  const H = preset.imgSize;
  const scale = preset.scaleMperPx;
  const cx = W / 2;
  const cy = H / 2;

  // Build the road mask (R channel) by Bresenham-tracing line segments
  // between consecutive control points (after projecting onto pixel grid),
  // then thickening to ~3 px wide so the trace is robust.
  // Elevation (G channel) lerps along the segment between endpoints.
  const pixels = new Uint8Array(W * H * 4);
  // Default to dark green-ish "grass" (R=0, G=elevation_neutral, B=80).
  for (let i = 0; i < W * H; i++) {
    pixels[i * 4 + 3] = 255; // alpha
  }

  // Compute elevation range so we can encode normalised G channel.
  let yMin = Infinity, yMax = -Infinity;
  for (const p of preset.cp) {
    if (p.y < yMin) yMin = p.y;
    if (p.y > yMax) yMax = p.y;
  }
  const yRange = Math.max(yMax - yMin, 1);
  const elevMaxM = yMax - yMin;
  const elevOffsetM = yMin;

  const setRoad = (x: number, y: number, r: number, g: number) => {
    if (x < 0 || x >= W || y < 0 || y >= H) return;
    const o = (y * W + x) * 4;
    pixels[o] = r;
    pixels[o + 1] = g;
    pixels[o + 2] = 64;
    pixels[o + 3] = 255;
  };

  const cpPix = preset.cp.map((p) => ({
    x: Math.round(cx + p.x / scale),
    y: Math.round(cy + p.z / scale),
    elev: Math.round(((p.y - yMin) / yRange) * 255),
  }));

  for (let i = 0; i < cpPix.length; i++) {
    const a = cpPix[i];
    const b = cpPix[(i + 1) % cpPix.length];
    drawLine(a.x, a.y, b.x, b.y, a.elev, b.elev, (px, py, elev) => {
      // 3-px-wide centreline.
      setRoad(px, py, 255, elev);
      setRoad(px + 1, py, 255, elev);
      setRoad(px - 1, py, 255, elev);
      setRoad(px, py + 1, 255, elev);
      setRoad(px, py - 1, 255, elev);
    });
  }

  const png = encodePng(W, H, pixels);
  await writeFile(join(MAPS, `${name}.png`), png);

  const meta: MapMeta & {
    scale_m_per_px: number;
    elevation_max_m: number;
    elevation_offset_m: number;
  } = {
    name: titleCase(name),
    ...preset.meta,
    scale_m_per_px: scale,
    elevation_max_m: elevMaxM,
    elevation_offset_m: elevOffsetM,
  };
  await writeFile(join(MAPS, `${name}.json`), JSON.stringify(meta, null, 2));
  console.log(
    `✓ wrote maps/${name}.png (${W}x${H}) + maps/${name}.json (elev ${yMin.toFixed(1)}..${yMax.toFixed(1)}m)`
  );
}

// ---------- inspect -------------------------------------------------------

async function inspect(name: string) {
  const jsonPath = join(MAPS, `${name}.json`);
  const pngPath = join(MAPS, `${name}.png`);
  if (!existsSync(jsonPath)) throw new Error(`no maps/${name}.json`);
  const raw = JSON.parse(await readFile(jsonPath, "utf8"));
  console.log(`map: ${name}`);
  console.log(`  png-encoded: ${existsSync(pngPath) ? "yes" : "no"}`);
  console.log(`  meta:`, raw.meta ?? raw);
  if (raw.controlPoints) {
    let len = 0;
    for (let i = 0; i < raw.controlPoints.length; i++) {
      const a = raw.controlPoints[i];
      const b = raw.controlPoints[(i + 1) % raw.controlPoints.length];
      len += Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    }
    console.log(`  control points: ${raw.controlPoints.length}`);
    console.log(`  perimeter: ${len.toFixed(0)} m`);
    let yMin = Infinity, yMax = -Infinity;
    for (const p of raw.controlPoints) {
      if (p.y < yMin) yMin = p.y;
      if (p.y > yMax) yMax = p.y;
    }
    console.log(`  elevation: ${yMin.toFixed(1)} to ${yMax.toFixed(1)} m`);
  }
}

// ---------- helpers -------------------------------------------------------

function titleCase(s: string) {
  return s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

// Bresenham with elevation interpolation along the segment.
function drawLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  e0: number,
  e1: number,
  put: (x: number, y: number, e: number) => void
) {
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  const total = Math.max(dx, dy) || 1;
  let x = x0,
    y = y0;
  let step = 0;
  while (true) {
    const t = step / total;
    const elev = Math.round(e0 + (e1 - e0) * t);
    put(x, y, elev);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
    step++;
    if (step > total * 2) break; // safety
  }
}

// ---------- minimal PNG encoder (RGBA, 8-bit, deflate-compressed) --------

function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  // Filter type 0 (None) at the start of each row + raw bytes.
  const stride = width * 4;
  const filtered = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    filtered[y * (stride + 1)] = 0;
    filtered.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const compressed = deflateSync(filtered);

  // 8-byte signature.
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  // IHDR (13 bytes data).
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width);
  iv.setUint32(4, height);
  ihdr[8] = 8;       // bit depth
  ihdr[9] = 6;       // color type RGBA
  ihdr[10] = 0;      // compression
  ihdr[11] = 0;      // filter
  ihdr[12] = 0;      // interlace

  const ihdrChunk = makeChunk("IHDR", ihdr);
  const idatChunk = makeChunk("IDAT", compressed);
  const iendChunk = makeChunk("IEND", new Uint8Array(0));

  return concatBytes([sig, ihdrChunk, idatChunk, iendChunk]);
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + data.length + 4);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  // CRC over type + data.
  const crc = crc32(out.subarray(4, 8 + data.length));
  dv.setUint32(8 + data.length, crc);
  return out;
}

let CRC_TABLE: Uint32Array | null = null;
function crc32(buf: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// ---------- procedural helpers --------------------------------------------

/** Pick a sensible biome string per world (drives existing PolyHaven asset choice). */
const BIOME_FOR_WORLD: Record<string, string> = {
  alpine: "alpine",
  fjord: "coastal",
  desert: "desert",
  sunset_dunes: "desert",
  volcanic: "alpine",
};
const WEATHER_FOR_WORLD: Record<string, string> = {
  alpine: "sunny",
  fjord: "overcast",
  desert: "sunny",
  sunset_dunes: "sunset",
  volcanic: "overcast",
};

/** Parse --key=value flags from a string array. */
function parseFlags(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of argv) {
    const m = /^--([a-zA-Z0-9_-]+)(?:=(.+))?$/.exec(a);
    if (!m) continue;
    out[m[1]] = m[2] ?? "true";
  }
  return out;
}

// ---------- main ----------------------------------------------------------

async function main() {
  const [cmd, presetName, name] = process.argv.slice(2);
  switch (cmd) {
    case "json": {
      if (!presetName) throw new Error("usage: json <preset> [name]");
      const factory = PRESETS[presetName];
      if (!factory) throw new Error(`unknown preset: ${presetName}. Known: ${Object.keys(PRESETS).join(", ")}`);
      await writeJson(name ?? presetName, factory());
      break;
    }
    case "png": {
      if (!presetName) throw new Error("usage: png <preset> [name]");
      const factory = PRESETS[presetName];
      if (!factory) throw new Error(`unknown preset: ${presetName}. Known: ${Object.keys(PRESETS).join(", ")}`);
      await writePng(name ?? presetName, factory());
      break;
    }
    case "procedural": {
      // Generate a procedural map from seed + world.
      //   bun bin/genmap.ts procedural <name> --world=<w> [--seed=<n>] [--length=<km>] [--topology=loop|figure8]
      if (!presetName) throw new Error("usage: procedural <name> --world=<w> [--seed=<n>] [--length=<km>] [--topology=loop|figure8] [--title=<name>] [--about=<line>]");
      const argv = process.argv.slice(3);
      const flags = parseFlags(argv);
      const world = flags.world;
      if (!world || !ROAD_PROFILES[world]) {
        throw new Error(`--world=<name> required. Known: ${Object.keys(ROAD_PROFILES).join(", ")}`);
      }
      const seed = flags.seed !== undefined ? Number(flags.seed) : Math.floor(Math.random() * 1e9);
      const topology = (flags.topology as "loop" | "figure8" | undefined) ?? undefined;
      const lengthKm = flags.length !== undefined ? Number(flags.length) : undefined;
      const profile: Partial<typeof ROAD_PROFILES[string]> = {};
      if (topology) profile.topology = topology;
      if (lengthKm !== undefined && Number.isFinite(lengthKm) && lengthKm > 0) {
        profile.targetLengthM = lengthKm * 1000;
      }
      const result = generateRoad({ seed, world, profile: Object.keys(profile).length ? profile : undefined });
      // --title and --about: what riders read in the route list (the file name is only its slug).
      const meta: Preset["meta"] & { name?: string } = {
        ...(flags.title ? { name: flags.title } : {}),
        description: `${flags.about ?? `A ${world.replace("_", " ")} road`} · ${(result.estimatedLength / 1000).toFixed(1)} km`,
        seed,
        biome: BIOME_FOR_WORLD[world] ?? "temperate",
        weather: WEATHER_FOR_WORLD[world] ?? "sunny",
        world,
        segments: result.segments,
      };
      const preset: Preset = {
        cp: result.controlPoints,
        meta,
        scaleMperPx: 30,
        imgSize: 512,
      };
      await writeJson(presetName, preset);
      let minY = Infinity, maxY = -Infinity;
      for (const c of result.controlPoints) { if (c.y < minY) minY = c.y; if (c.y > maxY) maxY = c.y; }
      console.log(`  → ${result.controlPoints.length} CPs · ${(result.estimatedLength/1000).toFixed(1)} km · y=[${minY.toFixed(0)}..${maxY.toFixed(0)}]m · maxGrade=${(result.maxGradient*100).toFixed(1)}% · ${result.segments.length} segments`);
      break;
    }
    case "inspect": {
      if (!presetName) throw new Error("usage: inspect <name>");
      await inspect(presetName);
      break;
    }
    default:
      console.log(
        "usage: bun bin/genmap.ts <json|png|procedural|inspect> ...\n" +
          "  json <preset> [name]\n" +
          "    write maps/<name>.json from a HAND-AUTHORED preset\n" +
          "  png <preset> [name]\n" +
          "    write maps/<name>.png + .json from a hand-authored preset\n" +
          "  procedural <name> --world=<w> [--seed=<n>] [--topology=loop|figure8]\n" +
          "    seeded Fourier-harmonic road generator\n" +
          "  inspect <name>\n" +
          "    print stats on a saved map\n\n" +
          `hand presets:    ${Object.keys(PRESETS).join(", ")}\n` +
          `procedural worlds: ${Object.keys(ROAD_PROFILES).join(", ")}`
      );
      process.exit(cmd ? 2 : 0);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
