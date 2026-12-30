// Shared materials for mapped real-world surroundings. One program per kind;
// every streamed chunk reuses them.
import * as THREE from "three";
import { loadPolyAsset } from "../polyhaven";
import { SUN_DIR } from "./atmosphericFog";
import { MASK, MASK_RANGE, MASK_SCALE, ROW_CODES, SURFACE_TINT, WATER_FACET } from "../world/worldField";
import { DASH_EVERY, DASH_ON, EDGE_IN, EDGE_WIDTH, VEC_BLEND, VEC_CAP, VEC_CELL, VEC_JOIN_EPS, VEC_NEAR, VEC_UNIT, VEC_WIDTH } from "../world/vectorRoads";
import { renderOrigin, WORLD_PHASE_GLSL } from "./renderOrigin";
/** The exact roads are looked up only where the masks put a surface within VEC_SKIP, and an edge
 *  within VEC_EDGE (or paint may be there) (m). */
const VEC_SKIP = 2.5, VEC_EDGE = 1.6;
/** Painted surfaces take the ground's smooth normal, easing back to its facets over this verge (m). */
const ROAD_SHADE_VERGE = 1.5;
/** Land-cover texture size (texels per chunk side), as in WorldField.paint. */
const TEXTURE_SIZE = 256;

/** Keep fine aggregate, remove the photo's broad skid marks and baked shading. Those repeated
 *  every 6 m and made flat asphalt look dented. The mean stays unchanged so surfaces still match. */
const ASPHALT_GRAIN = .12, ASPHALT_SIZE = 512;
export function flattenAsphalt(source: THREE.Texture): THREE.Texture {
  if (typeof document === "undefined" || !source.image) return source;
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = ASPHALT_SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return source;
  context.drawImage(source.image as CanvasImageSource, 0, 0, ASPHALT_SIZE, ASPHALT_SIZE);
  const data = context.getImageData(0, 0, ASPHALT_SIZE, ASPHALT_SIZE), px = data.data, mean = [0, 0, 0], n = px.length / 4;
  for (let i = 0; i < px.length; i += 4) { mean[0] += px[i]; mean[1] += px[i + 1]; mean[2] += px[i + 2]; }
  for (let c = 0; c < 3; c++) mean[c] /= n;
  const low=document.createElement("canvas");low.width=low.height=32;
  const lowContext=low.getContext("2d");if(!lowContext)return source;
  lowContext.drawImage(canvas,0,0,32,32);context.drawImage(low,0,0,ASPHALT_SIZE,ASPHALT_SIZE);
  const broad=context.getImageData(0,0,ASPHALT_SIZE,ASPHALT_SIZE).data;
  for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) px[i + c] = mean[c] + (px[i + c] - broad[i+c]) * ASPHALT_GRAIN;
  context.putImageData(data, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.anisotropy = 16; texture.colorSpace = THREE.NoColorSpace;
  return texture;
}

let asphaltTexture: THREE.Texture | null = null;
let asphaltPromise: Promise<THREE.Texture> | null = null;
/** The streets' and the ridden road's asphalt, repeating every 6 m in world space, decoded without
 *  colour-space conversion and flattened (see flattenAsphalt); one texture for both, so side
 *  streets meet the ride in the same tone. */
export function worldAsphalt(): Promise<THREE.Texture> {
  asphaltPromise ??= loadPolyAsset("aerial_asphalt_01", "texture", "1k", "diffuse").then(url => new THREE.TextureLoader().loadAsync(url)).then(texture => {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.anisotropy = 16; texture.colorSpace = THREE.NoColorSpace;
    asphaltTexture = flattenAsphalt(texture); return asphaltTexture;
  });
  return asphaltPromise;
}

let roads: THREE.MeshStandardMaterial | null = null;
export function networkRoadMaterial(): THREE.MeshStandardMaterial {
  if (roads) return roads;
  roads = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .92, metalness: .04, map: asphaltTexture });
  roads.name = "Mapped roads";
  if (!asphaltTexture) worldAsphalt().then(texture => { roads!.map = texture; roads!.needsUpdate = true; }).catch(() => {});
  return roads;
}
/** Planar UVs: overlapping road pieces sample identical texels, so junction overlaps are invisible. */
export function planarUv(geometry: THREE.BufferGeometry, metresPerTile = 6) {
  const position = geometry.getAttribute("position") as THREE.BufferAttribute, uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) { uv[i * 2] = position.getX(i) / metresPerTile; uv[i * 2 + 1] = position.getZ(i) / metresPerTile; }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

// ─── ground detail ──────────────────────────────────────────────────

const groundDetail = { value: null as THREE.Texture | null }, groundDetailMean = { value: 0 };
let groundDetailPromise: Promise<void> | null = null;
/** Grass/soil photo texture used only for its brightness variation (mean-normalised). */
function loadGroundDetail() {
  groundDetailPromise ??= loadPolyAsset("aerial_grass_rock", "texture", "1k", "diffuse").then(url => new THREE.TextureLoader().loadAsync(url)).then(texture => {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.drawImage(texture.image as CanvasImageSource, 0, 0, 64, 64);
    const pixels = context.getImageData(0, 0, 64, 64).data;
    let sum = 0; for (let i = 0; i < pixels.length; i += 4) sum += (pixels[i] * .299 + pixels[i + 1] * .587 + pixels[i + 2] * .114) / 255;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.anisotropy = 4; texture.colorSpace = THREE.NoColorSpace; texture.needsUpdate = true;
    groundDetail.value = texture; groundDetailMean.value = sum / (pixels.length / 4);
  }).catch(() => {});
}
/** Land-cover chunks: up close the 2 m cover texels get grass-scale brightness detail.
 *  The cover texture's alpha is the detail strength (full on grass, low on paving, none on water). */
/** Painted asphalt albedo relative to the asphalt tint, per channel (see roadTints), shared by
 *  the ridden road: a neutral grey on screen under the sky-blue fill, as the reference shots'
 *  (102, 96, 101) sRGB. The earlier blue-heavy gain (3.25, 3.75, 4.5), tuned under a weaker fill,
 *  turned town asphalt navy (86, 87, 104) and its shade blue-black (37, 53, 84). */
const ASPHALT_GAIN = [4.2, 4.4, 3.9] as const;
const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
white.needsUpdate = true;
const roadAsphalt = { value: white as THREE.Texture };
const tint = (c: readonly number[]) => ({ value: new THREE.Color(c[0], c[1], c[2]) });
// The ground is matte and lit warm (Lambert, no image lighting), so the painted asphalt needs a
// brighter, cooler albedo than the ridden road's standard material to read as the same grey.
const scaled = (c: readonly number[], k: readonly number[]) => c.map((v, i) => v * k[i]);
/** Red cycle-track albedo on the matte ground (linear, times the asphalt texture): tuned on screen
 *  to the brick red of the references, (146, 55, 50) sRGB in sun at the Novi Sad quay; the asphalt
 *  gain on the cycle tint made it crimson, (149, 22, 29). Shared by the ridden cycle track. */
const CYCLE_TINT = [.8, .28, .25] as const;
/** Footpath asphalt: the street asphalt a little lighter (gameplay2's grey path). */
const FOOTPATH_LIGHT = 1.3;
/** Unpaved tracks and paths: fine gravel, a light tan grey (sRGB), not mud brown (was the brown
 *  SURFACE_TINT.dirt, 0x7f6b52); close up speckled with grit (see applyGroundDetail). Shared by
 *  the ridden road's unpaved pieces. */
const GRAVEL_PATH = 0xa6977a;
const roadTints = { uRoadTint: tint(scaled(SURFACE_TINT.asphalt, ASPHALT_GAIN)), uPathTint: tint(SURFACE_TINT.paving), uDirtTint: { value: new THREE.Color(GRAVEL_PATH) }, uWaterTint: tint(SURFACE_TINT.water), uCycleTint: tint(CYCLE_TINT), uFootTint: tint(scaled(SURFACE_TINT.asphalt, ASPHALT_GAIN.map(g => g * FOOTPATH_LIGHT))) };

/** Painted paving: slabs GROUND_SLAB deep by GROUND_SLAB_LONG in running bond with joints this
 *  half-width (m), courses turned in steps of GROUND_SLAB_ANGLE (rad) along the paving (as the
 *  raised sidewalks' slabs). */
const GROUND_SLAB = .6, GROUND_SLAB_LONG = 1.2, GROUND_JOINT = .012, GROUND_SLAB_ANGLE = Math.PI / 30;
/** The painted surfaces' albedo uniforms themselves (shared, not copied): the ridden road on
 *  real-world routes draws its asphalt, cycle track, paving and gravel with them, so where it
 *  meets a painted street the two stay one surface whatever the tints are tuned to. */
export function paintedSurfaceTints(): typeof roadTints { return roadTints; }

/** A chunk without exact roads (`vectorRoads.ts`): one empty texel, and the shader skips them. */
const emptyVectors = new THREE.DataTexture(new Uint32Array(4), 1, 1, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
emptyVectors.internalFormat = "RGBA32UI"; emptyVectors.needsUpdate = true;
/** Road paint (linear, as the markings' vertex colour was). */
const LINE_WHITE = "vec3(0.716, 0.716, 0.672)";
/** Chunk cells per side, and the rows the cell table takes (see `VectorPacker.pack`). */
const VEC_CELLS = Math.round(512 / VEC_CELL), VEC_TABLE_ROWS = Math.ceil(VEC_CELLS * VEC_CELLS / VEC_WIDTH);
/**
 * The exact ground roads (`vectorRoads.ts`): per fragment its cell's primitives, the distance to
 * each (negative inside), the least per surface: carriageway, paving, unpaved, footpath in `a`;
 * cycleway, cycle lane in `b`; white paint's coverage (dashes in their rhythm); and the direction
 * along the nearest paving edge. False where the chunk has none or the cell is over its cap.
 */
const VECTOR_GLSL = `
      uniform highp usampler2D uVec;
      uniform vec4 uVecInfo;
      float vecTriangle(vec2 p, vec2 a, vec2 b, vec2 c, int flags) {
        vec2 e0 = b - a, e1 = c - b, e2 = a - c, v0 = p - a, v1 = p - b, v2 = p - c;
        float area = e0.x * e2.y - e0.y * e2.x;
        if (abs(area) < 0.0000001) return 1e3;
        vec2 pq0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0), pq1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0), pq2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
        float s = sign(area);
        float d = min(min(dot(pq0, pq0), dot(pq1, pq1)), dot(pq2, pq2));
        // Lap internal joins by 15 cm: sampled kerbs and analytic road arcs differ
        // slightly. Keep the exposed curve exact while covering those narrow seams.
        vec3 side = s * vec3(v0.x * e0.y - v0.y * e0.x, v1.x * e1.y - v1.y * e1.x, v2.x * e2.y - v2.y * e2.x);
        vec3 joined = vec3((flags & 1) != 0 ? 1.0 : 0.0, (flags & 2) != 0 ? 1.0 : 0.0, (flags & 4) != 0 ? 1.0 : 0.0);
        vec3 internal = vec3((flags & 32) != 0 ? 1.0 : 0.0, (flags & 64) != 0 ? 1.0 : 0.0, (flags & 128) != 0 ? 1.0 : 0.0);
        vec3 lap = max(0.15 * joined, ${VEC_JOIN_EPS} * internal) * vec3(length(e0), length(e1), length(e2));
        if (any(lessThan(side, -lap))) return sqrt(d);
        // Offset half-planes form an unbounded mitre at a thin triangle's tip.
        // A join overlaps by 15 cm in distance, never metres along that mitre.
        if (any(lessThan(side * joined, vec3(0.0)))) return sqrt(d) - 0.15;
        float outer = 16.0;
        if ((flags & 32) == 0) outer = min(outer, dot(pq0, pq0));
        if ((flags & 64) == 0) outer = min(outer, dot(pq1, pq1));
        if ((flags & 128) == 0) outer = min(outer, dot(pq2, pq2));
        return -sqrt(outer);
      }
      bool groundVectors(vec2 world, float px, bool edge, out vec4 a, out vec4 b, out float paint, out vec2 paveDir) {
        a = vec4(1e3); b = vec4(1e3); paint = 0.0; paveDir = vec2(1.0, 0.0);
        if (uVecInfo.z < 0.5) return false;
        // (\`world\` is about the render origin; both origins are exact, so their difference is.)
        vec2 p = world + (uRenderOrigin.xz - uVecInfo.xy);
        ivec2 c = clamp(ivec2(floor(p / ${VEC_CELL.toFixed(1)})), ivec2(0), ivec2(${VEC_CELLS - 1}));
        int ci = c.y * ${VEC_CELLS} + c.x;
        uvec4 tab = texelFetch(uVec, ivec2(ci % ${VEC_WIDTH}, ci / ${VEC_WIDTH}), 0);
        int marks = int(tab.z >> 8u);
        if (tab.y == 0xffffffffu || (!edge && marks == 0)) return false;
        // Surfaces the cell lies wholly inside of (their primitives not listed).
        if ((tab.z & 1u) != 0u) a.x = -${MASK_RANGE.toFixed(1)};
        // Relative to the cell's centre, as the records are.
        p -= (vec2(c) + 0.5) * ${VEC_CELL.toFixed(1)};
        int start = int(tab.x), count = int(tab.y), first = edge ? 0 : count - marks;
        float nearPave = 1e3;
        for (int i = 0; i < ${VEC_CAP}; i++) {
          if (first + i >= count) break;
          int k = ${VEC_TABLE_ROWS * VEC_WIDTH} + start + first + i;
          uvec4 r = texelFetch(uVec, ivec2(k % ${VEC_WIDTH}, k / ${VEC_WIDTH}), 0);
          int code = int(r.x & 0xffffu), type = code & 3, surf = (code >> 2) & 15, flags = code >> 6;
          vec2 a0 = vec2(float(r.x >> 16u), float(r.y & 0xffffu)) * ${VEC_UNIT} - ${(32768 * VEC_UNIT).toFixed(1)}, b0 = vec2(float(r.y >> 16u), float(r.z & 0xffffu)) * ${VEC_UNIT} - ${(32768 * VEC_UNIT).toFixed(1)};
          float d = 1e3, along = 0.0, phase = float(r.w >> 16u) * ${(DASH_EVERY / 65535).toFixed(8)};
          vec2 dir = vec2(1.0, 0.0);
          if (type == 0) {
            // Straight: a to b, half width h0 to h1; square ends where flagged.
            vec2 ab = b0 - a0;
            float len = max(length(ab), 1e-5), h0 = float(r.z >> 16u) * ${VEC_UNIT}, h1 = float(r.w & 0xffffu) * ${VEC_UNIT};
            dir = ab / len;
            float tl = dot(p - a0, dir), tc = clamp(tl, 0.0, len), h = mix(h0, h1, tc / len);
            d = length(p - a0 - dir * tc) - h;
            if ((flags & 3) != 0 && (tl < 0.0 || tl > len)) {
              float across = abs(dir.x * (p.y - a0.y) - dir.y * (p.x - a0.x));
              if ((flags & 1) != 0 && tl < 0.0) d = max(across - h, -tl);
              if ((flags & 2) != 0 && tl > len) d = max(across - h, tl - len);
            }
            along = tc;
          } else if (type == 1) {
            // Arc from a to b of curvature k (positive turning from +x toward +z), half width h:
            // within its sector the distance to the circle, else to the nearer end.
            float k = unpackHalf2x16(r.z >> 16u).x, h = float(r.w & 0xffffu) * ${VEC_UNIT}, rr = 1.0 / abs(k), sg = sign(k);
            vec2 ch = b0 - a0, mid = 0.5 * (a0 + b0);
            float hc = 0.5 * length(ch);
            vec2 cc = mid + sg * normalize(vec2(-ch.y, ch.x)) * sqrt(max(rr * rr - hc * hc, 0.0)), v = p - cc, va = a0 - cc, vb = b0 - cc;
            float lv = max(length(v), 1e-5);
            bool within = sg * (va.x * v.y - va.y * v.x) >= 0.0 && sg * (v.x * vb.y - v.y * vb.x) >= 0.0;
            d = within ? abs(lv - rr) - h : min(length(p - a0), length(p - b0)) - h;
            dir = sg * vec2(-v.y, v.x) / lv;
            if (surf == 6 && (flags & 4) != 0) along = within ? atan(va.x * v.y - va.y * v.x, dot(va, v)) * sg * rr : (length(p - a0) < length(p - b0) ? 0.0 : 2.0 * rr * asin(clamp(hc / rr, 0.0, 1.0)));
          } else if (type == 2) {
            // Kerb return: between the tangents from the kerbs' crossing (a) to the fillet circle
            // (centre b, radius h0), outside it, on the crossing's side (grown under the kerb).
            float rr = float(r.z >> 16u) * ${VEC_UNIT};
            vec2 v = p - b0, n = a0 - b0;
            float dist = max(length(n), 1e-4);
            n /= dist;
            float cb = clamp(rr / dist, 0.0, 1.0), sb = sqrt(1.0 - cb * cb);
            vec2 ua = vec2(n.x * cb - n.y * sb, n.x * sb + n.y * cb), ub = vec2(n.x * cb + n.y * sb, n.y * cb - n.x * sb);
            d = max(max(rr - length(v), rr * cb - dot(v, n)), max(dot(v, ua), dot(v, ub)) - rr) - 0.15;
          } else d = vecTriangle(p, a0, b0, vec2(float(r.z >> 16u), float(r.w & 0xffffu)) * ${VEC_UNIT} - ${(32768 * VEC_UNIT).toFixed(1)}, flags);
          if (surf == 0) a.x = min(a.x, d);
          else if (surf == 1) { a.y = min(a.y, d); if (abs(d) < nearPave) { nearPave = abs(d); paveDir = dir; } }
          else if (surf == 2) a.z = min(a.z, d);
          else if (surf == 3) a.w = min(a.w, d);
          else if (surf == 4) b.x = min(b.x, d);
          else if (surf == 5) b.y = min(b.y, d);
          else {
            float cover = clamp(0.5 - d / px, 0.0, 1.0);
            if ((flags & 4) != 0) {
              float m = mod(phase + ((flags & 8) != 0 ? -along : along), ${DASH_EVERY.toFixed(1)});
              cover *= clamp((${DASH_ON.toFixed(1)} - m) / px + 0.5, 0.0, 1.0) * clamp(m / px + 0.5, 0.0, 1.0);
            }
            paint = max(paint, cover);
          }
        }
        return true;
      }`;

/**
 * Close-up ground detail, and with `masks` (see `WorldField.roadMask` and `streamMask`) the mapped
 * streets, paths and streams painted into the ground: crisp anti-aliased edges from the distance
 * channels near the camera, the mipmapped street coverage far away.
 */
export function applyGroundDetail<T extends THREE.MeshLambertMaterial>(material: T, masks?: { roads: THREE.Texture; streams: THREE.Texture; lines: THREE.Texture; vectors?: THREE.Texture | null; origin?: [number, number] }): T {
  loadGroundDetail();
  const roadMask = masks?.roads;
  if (roadMask) worldAsphalt().then(texture => { roadAsphalt.value = texture; }).catch(() => {});
  material.onBeforeCompile = shader => {
    shader.uniforms.uGroundDetail = groundDetail;
    shader.uniforms.uGroundDetailMean = groundDetailMean;
    shader.uniforms.uRenderOrigin = renderOrigin;
    if (roadMask) {
      shader.defines = { ...shader.defines, USE_ROAD_MASK: "" };
      Object.assign(shader.uniforms, roadTints, { uRoadMask: { value: roadMask }, uStreamMask: { value: masks!.streams }, uLineMask: { value: masks!.lines }, uRoadAsphalt: roadAsphalt,
        uVec: { value: masks!.vectors ?? emptyVectors }, uVecInfo: { value: new THREE.Vector4(masks!.origin?.[0] ?? 0, masks!.origin?.[1] ?? 0, masks!.vectors ? 1 : 0, 0) } });
    }
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vGroundWorld;\n#ifdef USE_ROAD_MASK\nvarying vec3 vRoadNormal;\n#endif")
      // The world position about the render origin (renderOrigin.ts): small and exact near the camera.
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGroundWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;")
      // The ground's own smooth normal, for the painted surfaces (see below).
      .replace("#include <defaultnormal_vertex>", "#include <defaultnormal_vertex>\n#ifdef USE_ROAD_MASK\nvRoadNormal = transformedNormal;\n#endif");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
      varying vec3 vGroundWorld;
      #ifdef USE_ROAD_MASK
      varying vec3 vRoadNormal;
      #endif
      uniform sampler2D uGroundDetail;
      uniform float uGroundDetailMean;
      ${WORLD_PHASE_GLSL}
      #ifdef USE_ROAD_MASK
      uniform sampler2D uRoadMask, uStreamMask, uLineMask, uRoadAsphalt;
      ${VECTOR_GLSL}
      uniform vec3 uRoadTint, uPathTint, uDirtTint, uWaterTint, uCycleTint, uFootTint;
      // Share of a pixel footprint aa wide (box filter) centred on x within [a, b], and joint lines
      // of half-width w at every integer of x (paving).
      float groundBand(float x, float a, float b, float aa) { return clamp((min(x + 0.5 * aa, b) - max(x - 0.5 * aa, a)) / aa, 0.0, 1.0); }
      float groundLines(float x, float w, float aa) { float d = abs(x - floor(x + 0.5)); return groundBand(d, -w, w, aa); }
      float groundHash(vec2 p) { vec3 q = fract(p.xyx * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      // The hash eased across its lattice: soft speckles (the lattice's own squares read as blocks).
      // (Its lattice cell and the fraction within it: \`worldCells\`.)
      float groundNoise(vec4 cell) { vec2 i = cell.xy, f = cell.zw; f = f * f * (3.0 - 2.0 * f); return mix(mix(groundHash(i), groundHash(i + vec2(1.0, 0.0)), f.x), mix(groundHash(i + vec2(0.0, 1.0)), groundHash(i + vec2(1.0, 1.0)), f.x), f.y); }
      #endif`)
      .replace("#include <map_fragment>", `#include <map_fragment>
      float roadCover = 0.0, roadShade = 0.0;
      #ifdef USE_ROAD_MASK
      {
        // Metres per pixel; the distances are exact to about a texel (2 m), so beyond that the
        // mipmapped coverage takes over.
        vec4 mask = texture2D(uRoadMask, vMapUv);
        float px = max(0.5 * length(fwidth(vGroundWorld.xz)), 0.01), crisp = 1.0 - smoothstep(0.9, 2.2, px);
        // The masks are projected from above: on steep faces (embankments, cuttings) they would
        // stretch into streaks, and nothing flat is painted there anyway.
        vec3 faceNormal = normalize(cross(dFdx(vGroundWorld), dFdy(vGroundWorld)));
        crisp *= smoothstep(0.62, 0.8, abs(faceNormal.y));
        vec3 d = (mask.rgb * 255.0 - 128.0) / ${MASK_SCALE.toFixed(1)};
        // Unpaved tracks and paths are narrow: two fields, inside where both are (see \`WorldField.paintStrip\`).
        // The line mask also holds the cycle lane, footpath and unpaved coverage (G, B, A) for far away.
        vec4 lineMask = texture2D(uLineMask, vMapUv);
        d.b = max(d.b, (lineMask.r * 255.0 - 128.0) / ${MASK_SCALE.toFixed(1)});
        // Near the camera the drawn surfaces themselves (\`vectorRoads.ts\`): exact distances.
        vec4 vA = vec4(${MASK_RANGE.toFixed(1)}), vB = vec4(${MASK_RANGE.toFixed(1)}); float vPaint = 0.0; vec2 vDir = vec2(1.0, 0.0);
        float vNear = (1.0 - smoothstep(${(VEC_NEAR - VEC_BLEND).toFixed(1)}, ${VEC_NEAR.toFixed(1)}, distance(vGroundWorld, cameraPosition))) * crisp;
        // (Only near a painted surface by the masks: they are exact to a metre or so.)
        vec4 sm = texture2D(uStreamMask, vMapUv), smNear = sm;
        float smc = (max(smNear.g, smNear.a) * 255.0 - 128.0) / ${MASK_SCALE.toFixed(1)}, smf = (smNear.b * 255.0 - 128.0) / ${MASK_SCALE.toFixed(1)};
        float maskNear = min(min(min(d.r, d.g), d.b), min(smc, smf));
        // Near an edge by the masks, or on a carriageway (its paint and lanes); deep inside one with
        // neither, the masks are as good.
        bool edge = min(min(min(abs(d.r), abs(d.g)), abs(d.b)), min(abs(smc), abs(smf))) < ${VEC_EDGE.toFixed(1)};
        bool exact = vNear > 0.0 && maskNear < ${VEC_SKIP.toFixed(1)} && (edge || d.r < 0.0) && groundVectors(vGroundWorld.xz, px, edge, vA, vB, vPaint, vDir);
        vA = clamp(vA, -${MASK_RANGE.toFixed(1)}, ${MASK_RANGE.toFixed(1)}); vB = clamp(vB, -${MASK_RANGE.toFixed(1)}, ${MASK_RANGE.toFixed(1)});
        // (Sidewalk bands stay the masks': painted from the kerb, their edges are exact there.)
        if (!exact) vPaint = 0.0;
        // Away from an edge the lookup read paint only; retain the existing surface distances.
        exact = exact && edge;
        if (exact) d = mix(d, vec3(vA.x, min(d.g, vA.y), vA.z), vNear);
        vec3 cover = clamp(0.5 - d / px, 0.0, 1.0) * crisp;
        float far = smoothstep(0.9, 2.2, px), level = smoothstep(0.62, 0.8, abs(faceNormal.y));
        // Far away the coverages take over from the distances (averaged away by the mipmaps there):
        // streets, and the unpaved tracks, cycle lanes and footpaths beside them, run on as far.
        cover.r = max(cover.r, mask.a * far * level);
        cover.b = max(cover.b, lineMask.a * far * level);
        vec2 asphaltUv = worldWrap(uRenderOrigin.xz / 6.0, vGroundWorld.xz / 6.0);
        vec3 asphalt = uRoadTint * texture2D(uRoadAsphalt, asphaltUv).rgb;
        // Streams: darker wet banks, then water, deeper in the middle; under streets and paths.
        // Cycle lanes and tracks in two fields (G, A) as the unpaved paths.
        float ds = (sm.r * 255.0 - 128.0) / ${MASK_SCALE.toFixed(1)}, dc = (max(sm.g, sm.a) * 255.0 - 128.0) / ${MASK_SCALE.toFixed(1)}, df = (sm.b * 255.0 - 128.0) / ${MASK_SCALE.toFixed(1)};
        // Exact: painted lanes over the carriageway, cycleways under it.
        float vWay = max(vB.x, -vA.x);
        if (exact) { dc = mix(dc, min(vB.y, vWay), vNear); df = mix(df, vA.w, vNear); }
        float cycle = max(clamp(0.5 - dc / px, 0.0, 1.0) * crisp, lineMask.g * far * level), foot = max(clamp(0.5 - df / px, 0.0, 1.0) * crisp, lineMask.b * far * level);
        float stream = clamp(0.5 - ds / px, 0.0, 1.0) * crisp, bank = (1.0 - smoothstep(0.0, 1.5, ds)) * crisp;
        diffuseColor.rgb *= 1.0 - 0.18 * bank;
        diffuseColor.rgb = mix(diffuseColor.rgb, uWaterTint * mix(0.7, 1.0, smoothstep(-1.2, 0.0, ds)), stream);
        // Gravel: its tone, and close up a fine grit (9 and 4 cm soft speckles, gone before they could shimmer).
        mat2 gritTurn = mat2(0.8, -0.6, 0.6, 0.8);
        float grit = (0.65 * groundNoise(worldCells(uRenderOrigin.xz * 11.0, vGroundWorld.xz * 11.0)) + 0.35 * groundNoise(worldCells(gritTurn * uRenderOrigin.xz * 23.0, gritTurn * vGroundWorld.xz * 23.0)) - 0.5) * (1.0 - smoothstep(0.012, 0.05, px));
        diffuseColor.rgb = mix(diffuseColor.rgb, uDirtTint * (1.0 + 0.4 * grit), cover.b * 0.95);
        // Painted paving (paths, promenades, sidewalks beyond the raised network): close up, square
        // slabs in courses parallel to the paving's edge; the course direction is the gradient of
        // its distance (over a texel, toward the chunk's inside), quantized so it never swims.
        vec3 pave = uPathTint;
        float slabs = cover.g * crisp * (1.0 - smoothstep(0.035, 0.09, px));
        if (slabs > 0.0) {
          vec2 st = sign(0.5 - vMapUv) * ${(0.5 / MASK).toFixed(6)};
          float gx = textureLod(uRoadMask, vMapUv + vec2(st.x, 0.0), 0.0).g - mask.g, gz = textureLod(uRoadMask, vMapUv + vec2(0.0, st.y), 0.0).g - mask.g;
          vec2 grad = vec2(gx, gz) * sign(st) * ${(255 / MASK_SCALE).toFixed(4)};
          // Exact: across the nearest paving edge.
          if (exact && vNear > 0.5) grad = vec2(-vDir.y, vDir.x);
          slabs *= smoothstep(0.5, 0.8, length(grad));
          // Where the distance is clamped flat (under a street whose sidewalks cover it, deep inside
          // wide paving) it has no direction: atan(0, 0) is undefined (NaN on some GPUs), and a NaN
          // survives mix(…, 0) and painted whole texels white. No slabs there, and nothing computed.
          if (slabs > 0.0) {
            float angle = floor(atan(grad.y, grad.x) / ${GROUND_SLAB_ANGLE.toFixed(5)} + 0.5) * ${GROUND_SLAB_ANGLE.toFixed(5)};
            vec2 course = vec2(-sin(angle), cos(angle));
            float across = -d.g / ${GROUND_SLAB.toFixed(2)};
            vec2 along = worldCells(dot(uRenderOrigin.xz, course) / ${GROUND_SLAB_LONG.toFixed(2)}, dot(vGroundWorld.xz, course) / ${GROUND_SLAB_LONG.toFixed(2)} + 0.5 * mod(floor(across), 2.0) + 0.37 * angle);
            // Pixel footprint in slab units from px (the distance field has unit slope): no
            // derivatives inside this non-uniform branch.
            vec2 aa = vec2(px / ${GROUND_SLAB.toFixed(2)}, px / ${GROUND_SLAB_LONG.toFixed(2)});
            float joint = max(groundLines(across, ${(GROUND_JOINT / GROUND_SLAB).toFixed(4)}, aa.x), groundLines(along.y, ${(GROUND_JOINT / GROUND_SLAB_LONG).toFixed(4)}, aa.y));
            float tone = 0.95 + 0.09 * groundHash(vec2(along.x, floor(across) + 17.0 * angle));
            pave *= mix(1.0, tone * (1.0 - 0.28 * joint), slabs);
          }
        }
        diffuseColor.rgb = mix(diffuseColor.rgb, pave, cover.g);
        // Kerb: a light stone edge on the paving side of every street edge, a shadow line below it.
        float kerbStone = cover.g * (1.0 - smoothstep(0.14, 0.2, d.r)) * step(0.0, d.r) * crisp;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.85, 0.82), kerbStone);
        // Footpaths (grey asphalt) and cycle lanes (red asphalt); their white edge lines are geometry
        // (\`WorldField.pathEdges\`): at the mask's texels a painted line cannot run straight.
        vec3 grain = texture2D(uRoadAsphalt, asphaltUv).rgb;
        diffuseColor.rgb = mix(diffuseColor.rgb, uFootTint * grain, foot);
        // Exact: white edge lines just inside a footpath's and a cycleway's edges, on the union of
        // them (round a bend, through a joint, into a junction of paths they run on unbroken).
        float edgeFoot = exact ? groundBand(vA.w, -${(EDGE_IN + EDGE_WIDTH).toFixed(3)}, -${EDGE_IN.toFixed(3)}, px) * vNear : 0.0;
        diffuseColor.rgb = mix(diffuseColor.rgb, ${LINE_WHITE}, edgeFoot * (1.0 - clamp(0.5 - vWay / px, 0.0, 1.0)));
        diffuseColor.rgb = mix(diffuseColor.rgb, asphalt, cover.r);
        // Cycle lanes on top: a street's painted lanes, and cycleways up to the kerbs of the streets they meet.
        diffuseColor.rgb = mix(diffuseColor.rgb, uCycleTint * grain, cycle);
        float edgeWay = exact ? groundBand(vWay, -${(EDGE_IN + EDGE_WIDTH).toFixed(3)}, -${EDGE_IN.toFixed(3)}, px) * vNear : 0.0;
        diffuseColor.rgb = mix(diffuseColor.rgb, ${LINE_WHITE}, max(edgeWay * (1.0 - clamp(0.5 - vB.y / px, 0.0, 1.0)), vPaint * vNear * cover.r));
        roadCover = max(max(max(cover.r, cover.g), max(cover.b, stream)), max(cycle, foot));
        // Streets, paths and tracks are shaded smooth, easing back to the ground's facets over a
        // verge: a flat track across the 8 m low-poly triangles read as a ridge of facets.
        roadShade = max(1.0 - smoothstep(0.0, ${ROAD_SHADE_VERGE.toFixed(1)}, min(min(min(d.r, d.g), d.b), min(dc, df))), roadCover);
      }
      #endif
      // Fields: crop rows in the direction the texel's alpha encodes (1–${ROW_CODES}, 10° steps),
      // read from the nearest texel so neighbouring cover never mixes into the code.
      #ifdef USE_MAP
      {
        vec2 texel = (floor(vMapUv * ${TEXTURE_SIZE.toFixed(1)}) + 0.5) / ${TEXTURE_SIZE.toFixed(1)};
        float code = floor(textureLod(map, texel, 0.0).a * 255.0 + 0.5);
        if (code >= 1.0 && code <= ${ROW_CODES.toFixed(1)}) {
          float angle = (code - 1.0) * 0.17453, rowPx = length(fwidth(vGroundWorld.xz)) / 0.9;
          vec2 row = vec2(-sin(angle), cos(angle));
          float across = worldWrap(dot(uRenderOrigin.xz, row) / 0.9, dot(vGroundWorld.xz, row) / 0.9);
          // Soft ridges and furrows (a cosine across the row), fading before they could alias.
          float furrow = (0.5 + 0.5 * cos(across * 6.2831)) * (1.0 - smoothstep(0.18, 0.45, rowPx));
          diffuseColor.rgb *= 1.0 - 0.13 * furrow;
          sampledDiffuseColor.a = 0.55;
        }
      }
      #endif
      // Two scales, the second rotated, so the 5 m tile never reads as a grid. Gradients are
      // taken outside the branch, so skipping far fragments keeps mipmapping correct.
      mat2 detailTurn = mat2(0.866, -0.5, 0.5, 0.866);
      vec2 detailA = worldWrap(uRenderOrigin.xz / 5.0, vGroundWorld.xz / 5.0), detailB = worldWrap(detailTurn * uRenderOrigin.xz / 17.0, detailTurn * vGroundWorld.xz / 17.0);
      vec2 dAx = dFdx(detailA), dAy = dFdy(detailA), dBx = dFdx(detailB), dBy = dFdy(detailB);
      float detailFade = (1.0 - smoothstep(35.0, 140.0, distance(vGroundWorld, cameraPosition))) * sampledDiffuseColor.a * (1.0 - roadCover);
      if (uGroundDetailMean > 0.0 && detailFade > 0.0) {
        float a = dot(textureGrad(uGroundDetail, detailA, dAx, dAy).rgb, vec3(0.299, 0.587, 0.114));
        float b = dot(textureGrad(uGroundDetail, detailB, dBx, dBy).rgb, vec3(0.299, 0.587, 0.114));
        float detail = clamp(a / uGroundDetailMean, 0.55, 1.45) * clamp(b / uGroundDetailMean, 0.75, 1.25);
        diffuseColor.rgb *= mix(1.0, detail, 0.6 * detailFade);
      }`)
      .replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>
      #ifdef USE_ROAD_MASK
      if (roadShade > 0.0) normal = normalize(mix(normal, normalize(vRoadNormal), roadShade));
      #endif`);
  };
  material.customProgramCacheKey = () => roadMask ? "ground-detail-roads" : "ground-detail";
  return material;
}

let sidewalks: THREE.MeshLambertMaterial | null = null;
/** Paving detail on the street network's raised bands (streetNetwork.ts): rectangular slabs
 *  SLAB_LONG along the kerb by SLAB deep in running bond (the `paving` attribute gives metres along
 *  it and out from it, and a surface code), thin joints and a few per cent of tone per slab; kerb
 *  stones KERB_BLOCK long; a fine grain on the red cycle track; studs on tactile strips. Joints
 *  fade out before they are a pixel wide. */
const SLAB = .6, SLAB_LONG = 1.2, SLAB_JOINT = .012, KERB_BLOCK = 1;
export function sidewalkMaterial(): THREE.MeshLambertMaterial {
  if (sidewalks) return sidewalks;
  sidewalks = new THREE.MeshLambertMaterial({ vertexColors: true, name: "Mapped sidewalks" });
  sidewalks.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 paving;\nvarying vec3 vPaving;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPaving = paving;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
      varying vec3 vPaving;
      // Share of a pixel footprint aa wide (box filter) centred on x within [a, b].
      float paveBand(float x, float a, float b, float aa) { return clamp((min(x + 0.5 * aa, b) - max(x - 0.5 * aa, a)) / aa, 0.0, 1.0); }
      // Joint lines of half-width w at every integer of x.
      float paveLines(float x, float w, float aa) { float d = abs(x - floor(x + 0.5)); return paveBand(d, -w, w, aa); }
      float paveHash(vec2 p) { vec3 q = fract(p.xyx * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
      {
        float code = floor(vPaving.z + 0.5);
        vec2 uv = vPaving.xy, fw = max(fwidth(uv), vec2(1e-4));
        float px = max(fw.x, fw.y), near = 1.0 - smoothstep(0.03, 0.09, px);
        if (code < 0.5) {
          vec2 g = uv / vec2(${SLAB_LONG.toFixed(2)}, ${SLAB.toFixed(2)});
          g.x += 0.5 * mod(floor(g.y), 2.0);
          vec2 cell = floor(g);
          float joint = max(paveLines(g.x, ${(SLAB_JOINT / SLAB_LONG).toFixed(4)}, fw.x / ${SLAB_LONG.toFixed(2)}), paveLines(g.y, ${(SLAB_JOINT / SLAB).toFixed(4)}, fw.y / ${SLAB.toFixed(2)}));
          float tone = 0.95 + 0.09 * paveHash(cell + 7.0);
          diffuseColor.rgb *= mix(1.0, tone * (1.0 - 0.28 * joint), near);
        } else if (code < 2.5 || (code > 3.5 && code < 4.5)) {
          float joint = paveLines(uv.x / ${KERB_BLOCK.toFixed(1)}, ${(SLAB_JOINT / KERB_BLOCK).toFixed(4)}, fw.x / ${KERB_BLOCK.toFixed(1)});
          float tone = 0.97 + 0.05 * paveHash(vec2(floor(uv.x / ${KERB_BLOCK.toFixed(1)}), code));
          diffuseColor.rgb *= mix(1.0, tone * (1.0 - 0.3 * joint), near);
          // The face darkens toward the gutter.
          if (code > 1.5) diffuseColor.rgb *= 0.82 + 0.18 * smoothstep(-0.06, 0.12, uv.y);
        } else if (code < 3.5) {
          diffuseColor.rgb *= mix(1.0, 0.96 + 0.08 * paveHash(floor(uv * 9.0)), near * 0.6);
        } else if (code > 4.5 && code < 5.5) {
          vec2 stud = fract(uv / 0.1) - 0.5;
          diffuseColor.rgb *= mix(1.0, 1.0 - 0.2 * (1.0 - smoothstep(0.18, 0.28, length(stud))), 1.0 - smoothstep(0.01, 0.03, px));
        }
      }`);
  };
  sidewalks.customProgramCacheKey = () => "street-paving";
  return sidewalks;
}

let markings: THREE.MeshLambertMaterial | null = null;
/** Centre dashes on painted streets: a depth offset keeps them on top of the ground they lie on. */
export function markingsMaterial() {
  return markings ??= Object.assign(new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }), { name: "Mapped markings" });
}

let structures: THREE.MeshLambertMaterial | null = null;
export function structureMaterial() {
  return structures ??= Object.assign(new THREE.MeshLambertMaterial({ vertexColors: true }), { name: "Mapped structures" });
}

let buildings: THREE.MeshLambertMaterial | null = null;
/** Vertex-coloured walls/roofs; facade coordinates draw floors of windows. */
export function buildingMaterial(): THREE.MeshLambertMaterial {
  if (buildings) return buildings;
  buildings = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: false });
  buildings.name = "Mapped buildings";
  buildings.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 facade;\nvarying vec3 vFacade;\nvarying float vUp;\nvarying float vWorldY;")
      .replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\nvUp = normalize((modelMatrix * vec4(objectNormal, 0.0)).xyz).y;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvFacade = facade;\nvWorldY = (modelMatrix * vec4(transformed, 1.0)).y;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vFacade;\nvarying float vUp;\nvarying float vWorldY;")
      .replace("#include <color_fragment>", `#include <color_fragment>
      // Facade coordinates: x counts window bays fitted to the wall (-1: a wall too short for one),
      // y is metres up from the street; z = kind (0 shed, 1 house, 2 block, 3 industrial, 4 block
      // with shops, 5 low block, 6 office) + 10 for face brick + 0.1 × variant (0–9) + 20 × wall height (m).
      float wallTop = floor((vFacade.z + 0.001) / 20.0);
      float zc = vFacade.z - wallTop * 20.0 + 0.001;
      bool brick = zc > 9.5;
      float styleZ = brick ? zc - 10.0 : zc;
      float kind = floor(styleZ), variant = floor(fract(styleZ) * 10.0 + 0.1);
      bool industrial0 = kind > 2.5 && kind < 3.5, block0 = kind > 1.5 && kind < 2.5 || kind > 3.5;
      // Nominal bay (m): x × bay is metres along the wall, near enough for courses and filtering.
      float bay = industrial0 ? 6.0 : block0 ? 3.1 : 3.6;
      bool blank = vFacade.x < -0.5;
      float xm = vFacade.x * bay;
      vec2 px = max(fwidth(vec2(xm, vFacade.y)), vec2(1e-4));
      float near = 1.0 - smoothstep(0.12, 0.3, max(px.x, px.y));
      if (brick) {
        // Running-bond courses of 0.25 × 0.075 m, mortar lighter, fading where a course is under a pixel.
        float course = floor(vFacade.y / 0.075), bx = fract(xm / 0.25 + 0.5 * mod(course, 2.0)), by = fract(vFacade.y / 0.075);
        float mortar = max(1.0 - smoothstep(0.0, 0.08 + px.x * 4.0, min(bx, 1.0 - bx)), 1.0 - smoothstep(0.0, 0.14 + px.y * 13.0, min(by, 1.0 - by)));
        float fade = 1.0 - smoothstep(0.012, 0.03, max(px.x, px.y));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.6, 0.56), mortar * 0.45 * fade);
      }
      // Pitched roofs: tile courses every 0.32 m up the slope, each with a shadow line under its lip.
      if (vUp > 0.3 && vUp < 0.97) {
        float ty = fwidth(vWorldY) + 1e-4, course = fract(vWorldY / 0.32);
        float lip = (1.0 - smoothstep(0.0, 0.12 + ty * 3.0, course)) * (1.0 - smoothstep(0.02, 0.06, ty));
        diffuseColor.rgb *= 1.0 - 0.18 * lip;
      }
      // Plinth: a darker base band where walls meet the ground; walls a touch darker low down (occlusion).
      bool blockLike = kind > 1.5 && kind < 2.5 || kind > 3.5;
      bool lowBlock = kind > 4.5 && kind < 5.5, officeBlock = kind > 5.5;
      if (kind > 0.5 && (!blockLike || lowBlock) && vFacade.y < 0.5) diffuseColor.rgb *= 0.74;
      if (kind > 0.5) diffuseColor.rgb *= mix(0.88, 1.0, smoothstep(0.0, 1.8, vFacade.y));
      if (officeBlock) {
        // Office curtain wall: storey-high glass between white floor bands (spandrels), graphite
        // mullions every half bay, a white parapet; the glass reflects the sky, lighter upward.
        float storeyO = 3.5, groundO = 4.5, yO = vFacade.y;
        float cyO = yO < groundO ? yO : mod(yO - groundO, storeyO);
        float band = yO < groundO ? step(groundO - 0.35, yO) : 1.0 - step(0.7, cyO);
        band = max(band, step(wallTop - 0.8, yO)) * step(0.0, yO);
        float halfBay = fract(vFacade.x * 2.0), edge = min(halfBay, 1.0 - halfBay) * bay * 0.5;
        float mull = 1.0 - smoothstep(0.035, 0.035 + px.x, edge);
        float transom = yO < groundO ? 1.0 - smoothstep(0.03, 0.03 + px.y, abs(cyO - 3.3)) : 0.0;
        float floorIndex = yO < groundO ? -1.0 : floor((yO - groundO) / storeyO);
        float shadeO = fract(sin(dot(vec2(floor(vFacade.x * 2.0), floorIndex), vec2(12.9898, 78.233))) * 43758.5453);
        vec3 glassO = mix(vec3(0.12, 0.19, 0.26), vec3(0.42, 0.53, 0.63), smoothstep(yO < groundO ? 0.0 : 0.7, yO < groundO ? groundO : storeyO, cyO));
        glassO *= mix(0.86, 1.06, shadeO);
        vec3 frameO = vec3(0.05, 0.055, 0.062);
        vec3 nearO = mix(mix(glassO, frameO, max(mull, transom)), diffuseColor.rgb, band);
        if (blank) nearO = diffuseColor.rgb;
        vec3 farO = mix(diffuseColor.rgb, vec3(0.27, 0.35, 0.43), blank ? 0.0 : 0.72);
        diffuseColor.rgb = mix(farO, nearO, near);
      } else if (kind > 0.5) {
        bool shops = kind > 3.5 && kind < 4.5, industrial = kind > 2.5 && kind < 3.5, block = blockLike, house = kind < 1.5;
        // Classic blocks (variants 7–9): light stone, white frames, iron French balconies.
        bool classic = block && variant > 6.5;
        // Blocks of two or more storeys stand on a 4 m ground floor: graphite shopfronts, or a
        // rusticated stone base with tall windows; one-storey blocks are one plain floor.
        float groundFloor = block && !lowBlock ? 4.0 : 0.0;
        bool ground = block && vFacade.y < groundFloor;
        bool shopFloor = shops && ground;
        // Windows in real proportions (m): houses 1.2 × 1.45 in 3.6 m bays; blocks 1.4 × 1.75 in
        // 3.1 m bays; industrial ribbons; shop floors glazed almost wall to wall.
        float storey = industrial ? 4.5 : block && ground ? groundFloor : 3.0;
        float winW = industrial ? 3.6 : block ? 1.4 : 1.2, winH = industrial ? 1.1 : block ? 1.75 : 1.45, sill = industrial ? 2.6 : block ? 0.75 : 0.9;
        float yy = block ? (ground ? vFacade.y : vFacade.y - groundFloor) : vFacade.y - (industrial ? 0.0 : 0.3);
        // Towers (walls 30 m and taller, as the reference high rises): tall windows over dark
        // spandrel panels, so each window column reads as one vertical strip up the tower.
        bool tower = block && !classic && wallTop >= 30.0;
        if (shopFloor) { winW = bay - 0.35; winH = 3.0; sill = 0.12; }
        else if (ground) { winW = 1.5; winH = 2.0; sill = 1.0; }
        else if (tower) { winW = 1.5; winH = 2.05; sill = 0.55; }
        float cell = floor(vFacade.x), cx = fract(vFacade.x) * bay, cy = ground ? yy : yy - floor(yy / storey) * storey;
        float x0 = (bay - winW) * 0.5, x1 = x0 + winW, y0 = sill, y1 = sill + winH, fw = shopFloor ? 0.09 : 0.07;
        float inX = smoothstep(x0 - px.x, x0 + px.x, cx) * (1.0 - smoothstep(x1 - px.x, x1 + px.x, cx));
        float inY = smoothstep(y0 - px.y, y0 + px.y, cy) * (1.0 - smoothstep(y1 - px.y, y1 + px.y, cy)) * step(0.0, yy);
        // No window on a wall too short for one, nor in a storey whose window the roof would cut.
        float storeyTop = vFacade.y - cy + y1;
        float fits = blank ? 0.0 : step(storeyTop, wallTop - 0.45);
        inX *= fits;
        float win = inX * inY;
        float glass = smoothstep(x0 + fw - px.x, x0 + fw + px.x, cx) * (1.0 - smoothstep(x1 - fw - px.x, x1 - fw + px.x, cx))
                    * smoothstep(y0 + fw - px.y, y0 + fw + px.y, cy) * (1.0 - smoothstep(y1 - fw - px.y, y1 - fw + px.y, cy)) * step(0.0, yy) * fits;
        // Glazing bars: a centre mullion and a transom (shopfronts: two mullions and a transom).
        float midBar = 1.0 - smoothstep(0.018, 0.018 + px.x, abs(cx - (x0 + x1) * 0.5));
        float transom = 1.0 - smoothstep(0.018, 0.018 + px.y, abs(cy - (y0 + winH * (shopFloor ? 0.78 : 0.7))));
        float thirds = shopFloor ? max(1.0 - smoothstep(0.02, 0.02 + px.x, abs(cx - (x0 + winW / 3.0))), 1.0 - smoothstep(0.02, 0.02 + px.x, abs(cx - (x0 + winW * 2.0 / 3.0)))) : midBar;
        float bars = industrial ? 0.0 : max(thirds, transom);
        vec3 wallColor = diffuseColor.rgb;
        // Ground floor cladding: graphite under shops, a darker stone under plain blocks; a fascia
        // band and a light cornice where the render begins.
        if (shopFloor) wallColor = vec3(0.1, 0.108, 0.12);
        else if (ground) wallColor = wallColor * (0.84 - 0.1 * (1.0 - smoothstep(0.02, 0.05 + px.y, (0.5 - abs(fract(yy / 0.5) - 0.5)) * 0.5)) * near);
        if (shopFloor && cy > 3.3 && cy < 3.85) wallColor = vec3(0.05, 0.055, 0.062);
        if (block && abs(vFacade.y - groundFloor) < 0.14) wallColor = vec3(0.62, 0.6, 0.56);
        // Upper floors of blocks: a light string course at every floor line.
        if (block && !ground) { float band = 1.0 - smoothstep(0.05, 0.08 + px.y, abs(cy - 0.02)); wallColor = mix(wallColor, wallColor * 1.08 + 0.02, band * near); }
        if (tower && !ground) wallColor = mix(wallColor, vec3(0.3, 0.32, 0.35), inX * step(0.04, cy) * step(cy, y0) * step(0.0, yy) * near);
        // Sill: a light projecting ledge under each window; lintel shade just above it.
        float sillBand = inX * step(y0 - 0.07, cy) * step(cy, y0) * step(0.0, yy) * (shopFloor ? 0.0 : 1.0);
        float lintel = inX * smoothstep(y1 + 0.18, y1, cy) * step(y1, cy) * step(0.0, yy);
        wallColor = mix(wallColor, wallColor * 0.82, lintel * 0.6);
        wallColor = mix(wallColor, vec3(0.8, 0.79, 0.76), sillBand);
        // Shutters on some houses: a louvred leaf beside each window.
        bool shutters = house && mod(variant, 3.0) < 1.0;
        vec3 shutterColor = mod(variant, 2.0) < 1.0 ? vec3(0.17, 0.3, 0.2) : vec3(0.36, 0.22, 0.14);
        float shutter = shutters ? (step(x0 - 0.55, cx) * step(cx, x0 - 0.04) + step(x1 + 0.04, cx) * step(cx, x1 + 0.55)) * inY * fits : 0.0;
        float louvre = 0.85 + 0.15 * step(0.5, fract(cy / 0.09));
        wallColor = mix(wallColor, shutterColor * mix(1.0, louvre, near), shutter);
        // Frames: graphite on modern blocks and shopfronts, white on houses and classic blocks.
        vec3 frame = industrial ? vec3(0.55, 0.57, 0.58) : shopFloor || block && !classic ? vec3(0.035, 0.04, 0.047) : vec3(0.82, 0.81, 0.78);
        // Glass reflects the sky: blue-grey, lighter toward the top, some panes darker (curtains,
        // open rooms) so a facade is not a grid of identical tiles.
        float lit = fract(sin(dot(vec2(cell, floor(yy / storey)), vec2(12.9898, 78.233))) * 43758.5453);
        vec3 sky = mix(vec3(0.13, 0.19, 0.26), vec3(0.4, 0.5, 0.6), smoothstep(y0, y1, cy));
        if (shopFloor) sky = mix(vec3(0.1, 0.12, 0.14), vec3(0.34, 0.39, 0.44), smoothstep(y0, y1, cy));
        vec3 pane = mix(sky, sky * 0.55, step(0.74, lit));
        // Reveal: the window sits in the wall, so its top and one side fall in shadow.
        float reveal = max(smoothstep(y1 - fw - 0.2, y1 - fw, cy), 1.0 - smoothstep(x0 + fw, x0 + fw + 0.14, cx));
        pane *= 1.0 - 0.4 * reveal;
        vec3 nearColor = mix(mix(wallColor, frame, win), mix(pane, frame, bars), glass);
        // Classic blocks: an iron French balcony across the lower part of each upper window.
        if (classic && !ground) {
          float railY = step(y0 - 0.05, cy) * step(cy, y0 + 0.95) * inX;
          float pickets = 1.0 - smoothstep(0.012, 0.012 + px.x, abs(fract((cx - x0) / 0.12) - 0.5) * 0.12);
          float rails = max(1.0 - smoothstep(0.02, 0.02 + px.y, abs(cy - (y0 + 0.93))), 1.0 - smoothstep(0.015, 0.015 + px.y, abs(cy - (y0 + 0.05))));
          nearColor = mix(nearColor, vec3(0.02, 0.022, 0.025), railY * max(pickets, rails) * near);
        }
        // Far away (a window smaller than a few pixels) the facade takes its average tone.
        float coverage = winW * winH / (bay * storey) * fits;
        vec3 average = mix(wallColor, pane * 0.8 + frame * 0.2, coverage * 0.9);
        diffuseColor.rgb = mix(average, nearColor, near);
      }
      // Exposed downhill foundations use small masonry courses, not an extra
      // stretched blank storey or the average colour of windows below ground.
      if (kind > 0.5 && abs(vUp) < 0.3 && vFacade.y < 0.0) {
        float course = min(fract(vFacade.y / 0.4), 1.0 - fract(vFacade.y / 0.4)) * 0.4;
        float joint = 1.0 - smoothstep(0.012, 0.022 + px.y, course);
        diffuseColor.rgb = vColor.rgb * (0.76 - joint * 0.07 * near);
      }`);
  };
  return buildings;
}

// ─── rivers and lakes ───────────────────────────────────────────────

// Low-poly water: a world-anchored triangle lattice (WATER_FACET) whose vertices rise and fall
// in a gentle swell; each facet is shaded flat from its own plane (sun, a faint sparkle on facets
// turned to the sun) and carries a tone of its own, so the surface reads as clean light and dark
// facets (the reference water tile), deeper blue near, lighter toward the far bank. Vertex colour
// r marks wet vertices; dry edge vertices (under the bank) stay still. Positions are about the
// render origin (renderOrigin.ts); the lattice is rebuilt about it (`waterLattice`).
const WATER_LATTICE_GLSL = `
  ${WORLD_PHASE_GLSL}
  // Lattice coordinates (the inverse of the lattice skew) of a world position about the render
  // origin, as the origin's whole cells (exact) and the position's share from there (small).
  vec2 waterSkew(vec2 a) { return vec2(a.x - a.y * 0.57735, a.y * 1.1547); }
  vec4 waterLattice(vec2 render) { vec2 o = waterSkew(uRenderOrigin.xz / ${WATER_FACET.toFixed(1)}), w = floor(o); return vec4(w, o - w + waterSkew(render / ${WATER_FACET.toFixed(1)})); }`;
const RIVER_VERTEX = `
  #include <common>
  #include <fog_pars_vertex>
  attribute vec3 color;
  uniform float uTime;
  varying vec3 vWorldPos;
  ${WATER_LATTICE_GLSL}
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    // The lattice vertex this is, for a stable per-vertex phase.
    vec4 lattice = waterLattice(world.xz);
    vec2 v = lattice.xy + floor(lattice.zw + 0.5);
    float phase = fract(sin(dot(v, vec2(127.1, 311.7))) * 43758.5453) * 6.2831;
    float swell = sin(v.x * 0.55 + uTime * 0.6 + phase) * 0.24 + sin(v.y * 0.8 - uTime * 0.45 + phase * 0.5) * 0.15;
    world.y += swell * color.r;
    vWorldPos = world.xyz;
    vec4 mvPosition = viewMatrix * world;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;
const RIVER_FRAGMENT = `
  #include <common>
  #include <fog_pars_fragment>
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform vec3 uSky;
  uniform vec3 uFar;
  uniform vec3 uWaterSunDir;
  uniform vec3 uSunColor;
  varying vec3 vWorldPos;
  ${WATER_LATTICE_GLSL}
  void main() {
    // The facet's own plane: flat shading from screen-space derivatives.
    vec3 N = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
    if (N.y < 0.0) N = -N;
    vec3 V = normalize(cameraPosition - vWorldPos), L = normalize(uWaterSunDir);
    // The lattice triangle this fragment lies in (x and z never move, only y swells), for a tone
    // of its own: the lower (i + j < 1 within the cell) or upper triangle of the cell.
    vec4 lattice = waterLattice(vWorldPos.xz);
    vec2 near = floor(lattice.zw), cell = lattice.xy + near;
    float upper = step(1.0, dot(lattice.zw - near, vec2(1.0)));
    float facet = fract(sin(dot(cell + upper * vec2(0.37, 0.71), vec2(127.1, 311.7))) * 43758.5453);
    // The facet's centre, so the glint lights whole facets rather than a disc across them: in
    // lattice units from the origin's own position in its cell, back to metres about the origin.
    vec2 c = near + (1.0 + upper) / 3.0 - (waterSkew(uRenderOrigin.xz / ${WATER_FACET.toFixed(1)}) - lattice.xy);
    vec3 Vc = normalize(cameraPosition - vec3((c.x + c.y * 0.5) * ${WATER_FACET.toFixed(1)}, vWorldPos.y, c.y * ${(WATER_FACET * Math.sqrt(3) / 2).toFixed(4)}));
    // Lighter or darker by how far the facet tilts toward the sun compared with flat water.
    float tilt = dot(N, L) - L.y;
    vec3 col = mix(uDeep, uShallow, clamp(0.45 + tilt * 4.0 + (facet - 0.5) * 0.38, 0.0, 1.0));
    // The gradient: deep blue under the camera to a lighter blue toward the far bank (grazing view).
    float graze = 1.0 - clamp(abs(V.y) * 2.2, 0.0, 1.0);
    col = mix(col, uFar, graze * graze * 0.5);
    col = mix(col, uSky, pow(1.0 - max(dot(N, V), 0.0), 5.0) * 0.18);
    float spec = pow(max(dot(reflect(-L, N), Vc), 0.0), 60.0);
    col += uSunColor * step(0.5, spec) * 0.12;
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;
let river: THREE.ShaderMaterial | null = null;
export function riverMaterial(): THREE.ShaderMaterial {
  if (river) return river;
  river = new THREE.ShaderMaterial({
    name: "Mapped water",
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uTime: { value: 0 }, uDeep: { value: new THREE.Color(0x1d6fc6) }, uShallow: { value: new THREE.Color(0x5aaeee) },
      uFar: { value: new THREE.Color(0x8cc4ef) }, uSky: { value: new THREE.Color(0xd2ecfb) }, uWaterSunDir: { value: SUN_DIR.clone() }, uSunColor: { value: new THREE.Color(0xfff0d6) },
    }]),
    vertexShader: RIVER_VERTEX, fragmentShader: RIVER_FRAGMENT, fog: true, transparent: false, depthWrite: true,
  });
  river.uniforms.uRenderOrigin = renderOrigin;
  return river;
}
export function tickWorldMaterials(elapsed: number) { if (river) river.uniforms.uTime.value = elapsed; }
