// Road: continuous tarmac base + per-segment surface overlays at unified
// halfwidth. Painted markings are inset edge stripes + dashed centerline on
// tarmac only. Finish line is a small checker decal straddling S=0.

import { Suspense, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useTexture } from "@react-three/drei";
import { OWN_ROAD_VERGE, TrackPath } from "../track";
import { usePolyAsset } from "../polyhaven";
import { getMap, getLakes, getRavines, getRouteWorld } from "../mapClient";
import { routeOverlap, type RouteOverlap } from "./routeOverlap";
import { planarUv, flattenAsphalt } from "./worldMaterials";
import { RoadEdgeProps } from "./RoadEdgeProps";
import { SegmentPaint } from "./SegmentPaint";
import { computeRoadSegments, RoadSegment, RoadSurface, surfaceModeOf } from "./RoadSegments";
import { buildRoadRibbonChunks, buildRoadShoulderChunks, roadSections } from "./roadGeometry";
import { buildRideMarkings, buildRideSections, networkStretches, ownSections, rideNetwork, sectionBoxes, sectionCovered } from "./rideCrossSection";
import { rideEdgeMaterial, rideMarkingsMaterial, rideSurfaceMaterial } from "./rideMaterials";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { ROAD_SURFACE_LIFT } from "@shared/roadProfile";
import { SURFACE_TEXTURES } from "@shared/surfaceTextures";
import { getBridgeSpans } from "./bridgeProfile";
import { AssetBoundary } from "./AssetBoundary";
import { useDistanceCull } from "./distanceCull";

/** Road sections further than this are not drawn (fog and scale hide them anyway). */
const ROAD_DRAW_DISTANCE = 3500;

// Stripes inset from the asphalt edge so they land on tarmac, not on the
// grass boundary.
const EDGE_LINE_INSET = 0.45;
const EDGE_LINE_HALF = 0.06;
const CENTER_LINE_HALF = 0.05;
// Centerline cycle at the default ~2 m/seg ribbon density:
// dashOn=2, dashEvery=5 → 4 m dash + 6 m gap (10 m cycle), close to road
// markings standard.
const DASH_EVERY = 5;
const DASH_ON = 2;
const FINISH_LINE_HALF_LEN = 1.25;

// One shared white material across every painted-marking mesh. vertexColors
// + transparent so lines can carry per-vertex alpha that fades to 0 wherever
// a non-tarmac overlay is dominant — lane markings die into worn surfaces
// the same way they do in real life.
const LINE_MATERIAL = new THREE.MeshBasicMaterial({
  color: 0xfafafa,
  vertexColors: true,
  transparent: true,
  depthWrite: false,
  // Stay above the ridden asphalt, which itself sits above mapped side streets.
  polygonOffset: true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -4,
});

// Surface-overlay edge blending. Each non-tarmac segment extends past its
// own bounds by a per-segment random fade length and carries a per-vertex
// alpha (ramp + noise) so the transition reads as organic wear rather than
// a machine cut. Tuned so most patches blend over 4–12 m, with occasional
// long blends of 25–35 m that mimic real asphalt-patch feathering.
const FADE_BASE = 3;
const FADE_VAR = 9;
const FADE_LONG_CHANCE = 0.25;
const FADE_LONG_EXTRA = 22;
// Noise amplitude added to the alpha ramp. 0.4 means the fade boundary
// undulates by ~40% of the ramp's local width — visible variation, not
// stippling.
const OVERLAY_NOISE_AMP = 0.4;
// One noise cycle per OVERLAY_NOISE_PERIOD metres along the track. ~5 m
// gives a few visible undulations per fade region.
const OVERLAY_NOISE_PERIOD = 5;
// Voronoi cell scale used in the boundary noise. 3 m cells give crater-
// shaped lobes where one surface "bites" into the other.
const OVERLAY_CELL_SIZE = 3;

function hash01(seed: number): number {
  let x = seed | 0;
  x = (x ^ 61) ^ (x >>> 16);
  x = (x + (x << 3)) | 0;
  x = x ^ (x >>> 4);
  x = Math.imul(x, 0x27d4eb2d);
  x = x ^ (x >>> 15);
  return (x >>> 0) / 0xffffffff;
}

// Smooth value-noise in [-1, 1]. Interpolates two hash samples per integer
// interval with a smoothstep curve — cheap, deterministic, good enough at
// the macro scale we're modulating.
function noise1(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const h0 = hash01((i ^ seed) + 0x9e37);
  const h1 = hash01(((i + 1) ^ seed) + 0x9e37);
  const u = f * f * (3 - 2 * f);
  return (h0 + (h1 - h0) * u) * 2 - 1;
}

function pickFadeLen(seed: number): number {
  const base = FADE_BASE + hash01(seed) * FADE_VAR;
  return base + (hash01(seed + 1000) < FADE_LONG_CHANCE ? FADE_LONG_EXTRA : 0);
}

// Distance to the nearest seeded feature point in unit-spaced cells.
// Returns 0 at a cell centre, ~0.5 at a cell border. Cheap (4 hashes).
function voronoi1(x: number, seed: number): number {
  const i = Math.floor(x);
  let minD = 1;
  for (let k = -1; k <= 2; k++) {
    const featureX = (i + k) + hash01((i + k) ^ seed);
    const d = Math.abs(x - featureX);
    if (d < minD) minD = d;
  }
  return minD;
}

interface BlendedOverlay {
  seg: RoadSegment;
  fadeIn: number;
  fadeOut: number;
  seed: number;
}

// Precompute fade lengths + RNG seed per non-tarmac segment. Both the
// overlay geometry builder and the line-alpha lookup consume the same
// BlendedOverlay so they stay perfectly synced at every boundary.
function withFades(segments: RoadSegment[]): BlendedOverlay[] {
  const out: BlendedOverlay[] = [];
  for (const seg of segments) {
    if (seg.surface === "tarmac") continue;
    const seed = Math.floor(seg.start * 137) | 0;
    out.push({
      seg,
      fadeIn: pickFadeLen(seed * 7),
      fadeOut: pickFadeLen(seed * 11),
      seed,
    });
  }
  return out;
}

// Alpha contribution of a single blended overlay at arc-length s. A smooth
// fade ramp + value-noise + voronoi-cell undulations at the boundary
// (tent-weighted so the interior stays fully opaque).
function alphaAt(s: number, b: BlendedOverlay): number {
  const { seg, fadeIn, fadeOut, seed } = b;
  if (s < seg.start - fadeIn || s > seg.end + fadeOut) return 0;
  let ramp = 1;
  if (s < seg.start) ramp = (s - (seg.start - fadeIn)) / fadeIn;
  else if (s > seg.end) ramp = 1 - (s - seg.end) / fadeOut;
  ramp = ramp < 0 ? 0 : ramp > 1 ? 1 : ramp;
  const tent = 1 - Math.abs(2 * ramp - 1);
  const valueN = noise1(s / OVERLAY_NOISE_PERIOD, seed);
  const cellD = voronoi1(s / OVERLAY_CELL_SIZE, seed);
  const noise = (valueN * 0.5 + (cellD - 0.4) * 1.2) * OVERLAY_NOISE_AMP * tent;
  const a = ramp + noise;
  return a < 0 ? 0 : a > 1 ? 1 : a;
}

function maxOverlayAlpha(s: number, blends: BlendedOverlay[]): number {
  let max = 0;
  for (const b of blends) {
    const a = alphaAt(s, b);
    if (a > max) max = a;
  }
  return max;
}

const SURFACE_CONFIG: Record<
  RoadSurface,
  { id: string; roughness: number; tint: number }
> = {
  // A touch warm of neutral: the road takes the blue-sky image light (Standard material), which
  // turned a 0x555555 tarmac navy on the stylized worlds (lit b − r +5 to +16); this reads as grey
  // asphalt in every world (lit ≈ (93–117, 88–114, 86–105) sRGB, fjord's overcast a little cool).
  tarmac: { id: SURFACE_TEXTURES.tarmac, roughness: 0.92, tint: 0x6e6e62 },
  dirt:   { id: SURFACE_TEXTURES.dirt,   roughness: 1.00, tint: 0x4a3020 },
  cobble: { id: SURFACE_TEXTURES.cobble, roughness: 0.85, tint: 0x2a2a2a },
  mud:    { id: SURFACE_TEXTURES.mud,    roughness: 1.00, tint: 0x3a2818 },
  sand:   { id: SURFACE_TEXTURES.sand,   roughness: 0.95, tint: 0x7a6545 },
  paver:  { id: SURFACE_TEXTURES.paver,  roughness: 0.80, tint: 0x555555 },
  gravel: { id: SURFACE_TEXTURES.gravel, roughness: 0.95, tint: 0x444444 },
};

function prepareTexture(tex: THREE.Texture) {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 16;
  tex.needsUpdate = true;
}

function useSurfaceTexture(id: string) {
  const url = usePolyAsset(id, "texture", "1k", "diffuse");
  const tex = useTexture(url);
  useMemo(() => prepareTexture(tex), [tex]);
  return tex;
}

// ─── Full-track tarmac base ───────────────────────────────────────────

function TarmacBase({ geometries }: { geometries: THREE.BufferGeometry[] }) {
  // The streets' flattened asphalt (no repeating skid-mark arcs), as the real-world roads.
  const photo = useSurfaceTexture("aerial_asphalt_01"), diffuse = useMemo(() => flattenAsphalt(photo), [photo]);

  // Pulled slightly toward the camera so mapped side streets tuck underneath at junctions.
  const material = useMemo(() => new THREE.MeshStandardMaterial({ map: diffuse, color: SURFACE_CONFIG.tarmac.tint, vertexColors: !!geometries[0]?.getAttribute("color"), roughness: .92, metalness: .05, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }), [diffuse, geometries]);
  useEffect(() => () => material.dispose(), [material]);
  return <>{geometries.map((geometry, i) => <mesh key={i} name={`Road asphalt ${i}`} geometry={geometry} material={material} receiveShadow matrixAutoUpdate={false} dispose={null} />)}</>;
}

function FlatRoad({ geometries }: { geometries: THREE.BufferGeometry[] }) {
  const material = useMemo(() => new THREE.MeshStandardMaterial({ color: 0x333333, roughness: .95 }), []);
  useEffect(() => () => material.dispose(), [material]);
  return <>{geometries.map((geometry,i) => <mesh key={i} name={`Road loading ${i}`} geometry={geometry} material={material} receiveShadow matrixAutoUpdate={false} dispose={null} />)}</>;
}

// ─── Surface overlay (center strip) ───────────────────────────────────

function SurfaceOverlay({
  track,
  y,
  surface,
  segments,
}: {
  track: TrackPath;
  y: number;
  surface: RoadSurface;
  segments: RoadSegment[];
}) {
  const config = SURFACE_CONFIG[surface];
  const diffuse = useSurfaceTexture(config.id);
  const material = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        map: diffuse,
        color: config.tint,
        roughness: config.roughness,
        metalness: 0.05,
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        // Win the depth test over the tarmac base (which is pulled toward the camera with
        // polygonOffset -1/-2 so side streets tuck under junctions). Without this the base
        // pokes through the overlay at distance/grazing angles — a "double road" under cobble.
        polygonOffset: true,
        polygonOffsetFactor: -1.5,
        polygonOffsetUnits: -3,
      }),
    [diffuse, config.tint, config.roughness],
  );
  const geoms = useMemo(
    () => withFades(segments).map((b) => buildBlendedOverlay(track, b, y)),
    [track, y, segments],
  );
  useEffect(() => () => geoms.forEach(geometry => geometry.dispose()), [geoms]);
  useEffect(() => () => material.dispose(), [material]);

  return (
    <>
      {geoms.map((geom, i) => (
        <mesh key={i} name={`Road ${surface} ${i}`} geometry={geom} material={material} receiveShadow matrixAutoUpdate={false} dispose={null} />
      ))}
    </>
  );
}

// Ribbon for one overlay segment, extended past its bounds and decorated
// with the alphaAt(s) function as per-vertex RGBA alpha.
function buildBlendedOverlay(
  track: TrackPath,
  b: BlendedOverlay,
  y: number,
): THREE.BufferGeometry {
  const start = b.seg.start - b.fadeIn;
  const end = b.seg.end + b.fadeOut;
  const totalLen = end - start;
  // 0.5 m per vertex — fine enough that the noise + voronoi modulation
  // resolve cleanly in the alpha gradient at fade boundaries and in pits.
  const segs = Math.max(24, Math.round(totalLen * 2));

  const g = track.buildRibbon({
    halfWidth: s => track.halfWidthAt(s),
    y,
    start,
    end,
    segs,
    uvRepeatV: Math.max(2, Math.round(totalLen / 3)),
  });

  const colors = new Float32Array((segs + 1) * 2 * 4);
  for (let i = 0; i <= segs; i++) {
    const s = start + (i / segs) * totalLen;
    const a = alphaAt(s, b);
    const idx = i * 2 * 4;
    colors[idx + 0] = 1; colors[idx + 1] = 1; colors[idx + 2] = 1; colors[idx + 3] = a;
    colors[idx + 4] = 1; colors[idx + 5] = 1; colors[idx + 6] = 1; colors[idx + 7] = a;
  }
  g.setAttribute("color", new THREE.BufferAttribute(colors, 4));
  g.computeBoundingSphere();
  return g;
}

// ─── Road lines ──────────────────────────────────────────────────────
// Three whole-track ribbons (left edge, right edge, dashed centerline).
// Per-vertex alpha = 1 - maxOverlayAlpha(s) so the lines fade out exactly
// where the surface fades in, sharing fade lengths and noise via the
// BlendedOverlay precompute.

function RoadLines({
  track,
  segments,
  y,
  overlap,
}: {
  track: TrackPath;
  segments: RoadSegment[];
  y: number;
  overlap?: RouteOverlap;
}) {
  const geoms = useMemo(() => {
    const blends = withFades(segments);
    const inset = (s: number) => track.halfWidthAt(s) - EDGE_LINE_INSET;
    const result: THREE.BufferGeometry[] = [];
    for (const section of roadSections(track.length)) {
    const segs = section.segments;
    const localBlends = blends.filter(b => b.seg.end + b.fadeOut >= section.start && b.seg.start - b.fadeIn <= section.end);
    const build = (
      halfWidth: number,
      lateralOffset: number | ((s: number) => number),
      dashed: boolean,
    ): THREE.BufferGeometry => {
      const g = track.buildRibbon({
        halfWidth,
        lateralOffset,
        y,
        start: section.start,
        end: section.end,
        segs,
        dashed,
        dashEvery: DASH_EVERY,
        dashOn: DASH_ON,
        dashOffset: section.firstSegment,
        skip: overlap ? (s0) => overlap.hidden(track.closed && s0 >= track.length ? 0 : s0) : undefined,
      });
      const colors = new Float32Array((segs + 1) * 2 * 4);
      for (let i = 0; i <= segs; i++) {
        // Match the position weld at the lap seam: alpha at i=segs reads
        // s=0 not s=length so the seam doesn't show a colour jump when a
        // non-tarmac segment sits near the start.
        const station = section.start + i / segs * (section.end - section.start);
        const s = track.closed && station >= track.length ? 0 : station;
        // Cycle lanes keep their edge lines but carry no centre dashes.
        const a = (1 - maxOverlayAlpha(s, station >= track.length ? blends : localBlends)) * (overlap ? overlap.paint(s, typeof lateralOffset === "function" ? lateralOffset(s) : lateralOffset) : 1) * (dashed ? 1 - track.cycleAt(s) : 1);
        const idx = i * 2 * 4;
        colors[idx + 0] = 1; colors[idx + 1] = 1; colors[idx + 2] = 1; colors[idx + 3] = a;
        colors[idx + 4] = 1; colors[idx + 5] = 1; colors[idx + 6] = 1; colors[idx + 7] = a;
      }
      g.setAttribute("color", new THREE.BufferAttribute(colors, 4));
      g.computeBoundingSphere();
      return g;
    };

    const parts = [
      build(EDGE_LINE_HALF, s => -inset(s), false),
      build(EDGE_LINE_HALF, inset, false),
      build(CENTER_LINE_HALF, 0, true),
    ];
    const merged = mergeGeometries(parts)!;
    merged.computeBoundingSphere(); result.push(merged);
    parts.forEach(part => part.dispose());
    }
    return result;
  }, [track, y, segments, overlap]);
  useEffect(() => () => geoms.forEach(geometry => geometry.dispose()), [geoms]);

  return (
    <>
      {geoms.map((geom, i) => (
        <mesh key={i} name={`Road markings ${i}`} geometry={geom} material={LINE_MATERIAL} matrixAutoUpdate={false} dispose={null} />
      ))}
    </>
  );
}

// ─── Real-world routes: the ride as the way it follows ───────────────

/** The ride's own surface, its edges (kerbs, sidewalks, verges) and its markings, section by
 *  section (see rideCrossSection.ts), where the road network does not draw the road it lies on. */
function RideWay({ track, y, overlap }: { track: TrackPath; y: number; overlap?: RouteOverlap }) {
  // One-network routes: only the stretches the network does not draw (decks, tunnels) are built,
  // with crossings looked up round them alone; nothing else is computed for the ride's own road.
  const elsewhere = useMemo(() => networkStretches(track, getRouteWorld(),getMap().meta.realWorld?.structures.tunnels), [track]);
  const own = useMemo(() => track.roads ? ownSections(track, elsewhere) : null, [track, elsewhere]);
  const sections = useMemo(() => {
    const world = getRouteWorld();
    if (own && !own.length) return [];
    const network = world ? rideNetwork(world, own ? sectionBoxes(track, own) : undefined) : null;
    return buildRideSections(track, y, network, getBridgeSpans(track, getLakes(), getRavines()), overlap, elsewhere, own ?? undefined);
  }, [track, y, overlap, elsewhere, own]);
  const markings = useMemo(() => (own ?? roadSections(track.length)).filter(section => !sectionCovered(elsewhere, section)).map(section => buildRideMarkings(track, section, y + .005, overlap, elsewhere)), [track, y, overlap, elsewhere, own]);
  useEffect(() => () => { sections.forEach(section => { section.surface?.dispose(); section.edges?.dispose(); }); }, [sections]);
  useEffect(() => () => markings.forEach(geometry => geometry?.dispose()), [markings]);
  const surface = rideSurfaceMaterial(), edges = rideEdgeMaterial();
  return <>
    {sections.map((section, i) => section.surface && <mesh key={`surface-${i}`} name={`Road asphalt ${i}`} geometry={section.surface} material={surface} receiveShadow matrixAutoUpdate={false} dispose={null} />)}
    {sections.map((section, i) => section.edges && <mesh key={`edges-${i}`} name={`Road edges ${i}`} geometry={section.edges} material={edges} receiveShadow castShadow={false} matrixAutoUpdate={false} dispose={null} />)}
    {markings.map((geometry, i) => geometry && <mesh key={`lines-${i}`} name={`Road markings ${i}`} geometry={geometry} material={rideMarkingsMaterial()} receiveShadow matrixAutoUpdate={false} dispose={null} />)}
  </>;
}

// ─── Main export ─────────────────────────────────────────────────────

export function Road({ track }: { track: TrackPath }) {
  const map = getMap();
  const y = ROAD_SURFACE_LIFT;
  // Imported rides: a street covered twice is drawn once; lines stop at junctions. (On one-network
  // routes the network draws the ridden roads: RideWay builds only where it draws none.)
  const overlap = useMemo(() => map.meta.imported && !track.roads ? routeOverlap(track, getRouteWorld()) : undefined, [track, map.meta.imported]);
  // Real-world routes with street data: the ride is built as the way it follows.
  const rideWay = !!map.meta.realWorld && !!track.sections;
  const baseGeometries = useMemo(() => {
    if (rideWay) return [];
    const geometries = buildRoadRibbonChunks(track, s => track.halfWidthAt(s), y, 6, overlap ? (s0) => overlap.hidden(track.closed && s0 >= track.length ? 0 : s0) : undefined);
    // World-space UVs: where two ribbons overlap (junctions) they sample the same texels.
    geometries.forEach(geometry => planarUv(geometry));
    return geometries;
  }, [track, y, overlap, rideWay]);
  useEffect(() => () => baseGeometries.forEach(geometry => geometry.dispose()), [baseGeometries]);
  // Mapped routes: a slim kerb-grey edge; the land-cover texture carries the verge beyond it.
  // Generated scenery: a narrow gravel verge (a wide brown band read as a smear on green ground).
  const mapped = !!map.meta.realWorld;
  const shoulderColor=mapped ? 0x8e8b84 : map.meta.biome === "desert" ? 0xb29068 : map.meta.world === "volcanic" ? 0x66605a : 0x8d887a;
  const shoulderGeometries = useMemo(() => rideWay ? [] : buildRoadShoulderChunks(track,y,getBridgeSpans(track,getLakes(),getRavines()),shoulderColor,overlap,mapped?.9:OWN_ROAD_VERGE), [track,y,shoulderColor,overlap,mapped,rideWay]);
  const shoulderMaterial = useMemo(() => new THREE.MeshLambertMaterial({ vertexColors:true,transparent:true,depthWrite:false,flatShading: true }), []);
  useEffect(() => () => shoulderGeometries.forEach(geometry=>geometry.dispose()), [shoulderGeometries]);
  useEffect(() => () => shoulderMaterial.dispose(), [shoulderMaterial]);

  const segments = useMemo(
    () => computeRoadSegments(track, map.meta.world, map.meta.biome, surfaceModeOf(map.meta)),
    [track, map.meta]
  );

  // One Suspense boundary per surface — each surface waits on its own
  // Poly Haven texture, so the tarmac never blocks on a missing cobble.
  const overlaysBySurface = useMemo(() => {
    const m = new Map<RoadSurface, RoadSegment[]>();
    for (const seg of segments) {
      if (seg.surface === "tarmac") continue;
      if (!m.has(seg.surface)) m.set(seg.surface, []);
      m.get(seg.surface)!.push(seg);
    }
    return m;
  }, [segments]);

  // Sections beyond view distance are switched off (they are hundreds on long routes), and their GPU
  // copies let go twice as far off (each section owns its geometry).
  const cullRef = useRef<THREE.Group>(null);
  useDistanceCull(cullRef, ROAD_DRAW_DISTANCE, 12, 2 * ROAD_DRAW_DISTANCE);
  return (
    <group ref={cullRef}>
      {rideWay && <RideWay track={track} y={y} overlap={overlap} />}
      {shoulderGeometries.map((geometry,i)=><mesh key={`shoulder-${i}`} name={`Road gravel verge ${i}`} geometry={geometry} material={shoulderMaterial} matrixAutoUpdate={false} dispose={null} />)}
      {/* Base tarmac - entire track */}
      {!rideWay && <AssetBoundary name="asphalt texture" fallback={<FlatRoad geometries={baseGeometries} />}>
        <Suspense fallback={<FlatRoad geometries={baseGeometries} />}>
          <TarmacBase geometries={baseGeometries} />
        </Suspense>
      </AssetBoundary>}

      {/* Per-segment surface overlays sit flush atop the tarmac at unified width. */}
      {Array.from(overlaysBySurface.entries()).map(([surface, segs]) => (
        <AssetBoundary key={surface} name={`${surface} texture`} fallback={null}>
          <Suspense fallback={null}>
            <SurfaceOverlay
              track={track}
              y={y + 0.003}
              surface={surface}
              segments={segs}
            />
          </Suspense>
        </AssetBoundary>
      ))}

      {!rideWay && <RoadLines track={track} segments={segments} y={y + 0.005} overlap={overlap} />}

      <FinishLineDecal track={track} y={y + 0.006} seamTurn={!!overlap?.seamTurn} />
      <SegmentPaint track={track} y={y + 0.006} />

      {/* Mapped routes get their surroundings from land cover; generic roadside rocks would be clutter. */}
      {!map.meta.realWorld && <RoadEdgeProps track={track} />}
    </group>
  );
}

// Module-scope checker texture + material — deterministic, shared across all
// remounts, so we never recreate (or leak) it on map switches.
const FINISH_TEXTURE = (() => {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext("2d")!;
  const cols = 16;
  const rows = 4;
  const cw = c.width / cols;
  const rh = c.height / rows;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      ctx.fillStyle = (r + col) % 2 === 0 ? "#fafafa" : "#0e0e10";
      ctx.fillRect(col * cw, r * rh, cw, rh);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
})();
const FINISH_MATERIAL = new THREE.MeshBasicMaterial({ map: FINISH_TEXTURE, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });

function FinishLineDecal({ track, y, seamTurn }: { track: TrackPath; y: number; seamTurn: boolean }) {
  const geom = useMemo(() => {
    // A loop that closes with a U-turn keeps the line on the departing side of the tip.
    const g = track.buildRibbon({
      halfWidth: s => track.halfWidthAt(s) - 0.05,
      y,
      start: seamTurn ? 1 : track.length - FINISH_LINE_HALF_LEN,
      end: seamTurn ? 1 + FINISH_LINE_HALF_LEN * 2 : track.closed?track.length + FINISH_LINE_HALF_LEN:track.length,
      segs: 6,
      uvRepeatV: 1,
    });
    g.computeBoundingSphere();
    return g;
  }, [track, y, seamTurn]);

  return <mesh geometry={geom} material={FINISH_MATERIAL} frustumCulled={false} />;
}
