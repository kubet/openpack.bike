// Cinematic procedural biome backdrop used by the landing + ride-setup
// pages. Five purely-procedural scenes (alpine / fjord / desert /
// sunset_dunes / volcanic) — each one is built from a seeded curve, a
// rolling ground plane, an instanced tree+rock population, and a horizon
// ring of mountains. No asset loads, no Suspense, no texture decodes —
// the whole thing paints in the first R3F frame.
//
// On biome change the parent simply changes the `biome` prop. We animate
// a smooth transitionPhase (0 → 1 → 0) via useFrame; the camera lifts
// 400m at the peak; at the apex we swap the rendered biome group (key
// remount, geometry is rebuilt at the new biome's seed); then the camera
// descends onto the new road. The CSS blur overlay masks the apex.

import { useEffect, useMemo, useRef, useState, Suspense } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import * as THREE from "three";
import { CYCLIST_GLTF_URL, buildCyclistInstance } from "./cyclistModel";
import { CyclistAnimator } from "./cyclistAnimation";
import { APPEARANCE_PRESETS } from "@shared/appearance";
import { applyCyclistAppearance } from "./cyclistAppearance";
import { useAppearanceTextures } from "./useAppearanceTextures";
import { applyBikeAppearance } from "./bikeAppearance";
import { useBikeLiveryTexture, useBicycleEnvironment } from "./useBikeAppearance";
import { BIKE_APPEARANCE_PRESETS } from "@shared/bikeAppearance";
import { shadowTexture } from "./Rider";
import { useLiteRendering } from "../renderQuality";
import { buildTerrain, footing, roadHeights, type Terrain } from "./backdropTerrain";

export type BiomeName =
  | "alpine"
  | "fjord"
  | "desert"
  | "sunset_dunes"
  | "volcanic"
  | "default";

interface BiomeConfig {
  /** Sky gradient bottom → top (drawn on the inside of a backside sphere). */
  sky: string[];
  fogColor: string;
  fogNear: number;
  fogFar: number;
  ambient: string;
  sun: { color: string; pos: [number, number, number]; intensity: number };
  hemisphere: { sky: string; ground: string; intensity: number };
  groundColor: string;
  /** Vertical noise amplitude applied to the ground mesh. */
  groundRoughness: number;
  road: { ribbonColor: string; lineColor: string; width: number };
  trees: {
    count: number;
    crownColor: string;
    trunkColor: string;
    crownSize: number;
    trunkHeight: number;
    spread: number;     // max lateral metres from the road
    /** "cone" (alpine pines), "cactus" (desert columnar), "spike" (volcanic char), "none". */
    shape: "cone" | "cactus" | "spike" | "none";
  };
  rocks: { count: number; color: string; size: number; spread: number };
  cliffs: { enabled: boolean; color: string; height: number };
  water: { enabled: boolean; color: string; level: number };
  mountains: {
    count: number;
    colorA: string;
    colorB: string;
    minH: number;
    maxH: number;
    minDist: number;
    maxDist: number;
  };
  /** Determines the road curve shape — same seed gives same road (its heights are the ground's: roadHeights). */
  seed: number;
}

const BIOMES: Record<BiomeName, BiomeConfig> = {
  default: undefined as unknown as BiomeConfig, // filled below
  alpine: {
    sky: ["#a9cbea", "#7fb0e0", "#4a8ad4", "#1f64c8"],
    fogColor: "#b5d2ec",
    fogNear: 70,
    fogFar: 1600,
    ambient: "#cdd9e8",
    sun: { color: "#ffe9c8", pos: [90, 70, 60], intensity: 1.5 },
    hemisphere: { sky: "#cee0ec", ground: "#3a4a30", intensity: 0.4 },
    groundColor: "#6f9a3e",
    groundRoughness: 14,
    road: { ribbonColor: "#55585c", lineColor: "#eeede8", width: 7 },
    trees: { count: 220, crownColor: "#4f8a3a", trunkColor: "#5a4030", crownSize: 5.5, trunkHeight: 4, spread: 320, shape: "cone" },
    rocks: { count: 70, color: "#5a5e62", size: 3.5, spread: 240 },
    cliffs: { enabled: false, color: "#000", height: 0 },
    water: { enabled: false, color: "#000", level: 0 },
    mountains: { count: 30, colorA: "#4b5762", colorB: "#374049", minH: 120, maxH: 340, minDist: 900, maxDist: 1500 },
    seed: 0xa1b2c3,
  },
  fjord: {
    sky: ["#b2c8d8", "#8eaecb", "#6a92bb", "#4d78a8"],
    fogColor: "#9caebb",
    fogNear: 60,
    fogFar: 1400,
    ambient: "#b8c8d8",
    sun: { color: "#fff0d8", pos: [70, 120, 40], intensity: 0.95 },
    hemisphere: { sky: "#a5b8cd", ground: "#283440", intensity: 0.5 },
    groundColor: "#4f7a4a",
    groundRoughness: 22,
    road: { ribbonColor: "#505358", lineColor: "#eeede8", width: 7 },
    trees: { count: 130, crownColor: "#3f6e46", trunkColor: "#4a3626", crownSize: 4.4, trunkHeight: 3.6, spread: 240, shape: "cone" },
    rocks: { count: 130, color: "#3c454c", size: 4.5, spread: 280 },
    cliffs: { enabled: true, color: "#2a323a", height: 55 },
    water: { enabled: true, color: "#1d3a4a", level: -16 },
    mountains: { count: 40, colorA: "#2b3640", colorB: "#1a242e", minH: 150, maxH: 420, minDist: 800, maxDist: 1400 },
    seed: 0xd4e5f6,
  },
  desert: {
    sky: ["#e6d6b4", "#a9c8e4", "#6fa2d8", "#3f7dc8"],
    fogColor: "#e0c8a4",
    fogNear: 80,
    fogFar: 1500,
    ambient: "#e8dcc0",
    sun: { color: "#fff0d0", pos: [60, 110, 50], intensity: 1.35 },
    hemisphere: { sky: "#e8d3a4", ground: "#7e5a36", intensity: 0.55 },
    groundColor: "#a87a4c",
    groundRoughness: 10,
    road: { ribbonColor: "#5a5752", lineColor: "#f2ece0", width: 7 },
    trees: { count: 80, crownColor: "#6f9a44", trunkColor: "#6f9a44", crownSize: 2.6, trunkHeight: 5, spread: 280, shape: "cactus" },
    rocks: { count: 160, color: "#9a7048", size: 2.6, spread: 360 },
    cliffs: { enabled: false, color: "#000", height: 0 },
    water: { enabled: false, color: "#000", level: 0 },
    mountains: { count: 28, colorA: "#7a5638", colorB: "#5a3e26", minH: 110, maxH: 260, minDist: 900, maxDist: 1400 },
    seed: 0x18293a,
  },
  sunset_dunes: {
    sky: ["#7e3046", "#c45c5a", "#ec8e60", "#f8c590"],
    fogColor: "#cf7c5a",
    fogNear: 70,
    fogFar: 1350,
    ambient: "#ecb494",
    sun: { color: "#ffb070", pos: [-60, 70, 90], intensity: 1.45 },
    hemisphere: { sky: "#ec8e60", ground: "#5a2c1a", intensity: 0.6 },
    groundColor: "#80473a",
    groundRoughness: 14,
    road: { ribbonColor: "#4a403c", lineColor: "#f6dcc0", width: 7 },
    trees: { count: 28, crownColor: "#42481a", trunkColor: "#3a3018", crownSize: 2.4, trunkHeight: 4.4, spread: 380, shape: "cactus" },
    rocks: { count: 150, color: "#7a4830", size: 3.4, spread: 360 },
    cliffs: { enabled: false, color: "#000", height: 0 },
    water: { enabled: false, color: "#000", level: 0 },
    mountains: { count: 32, colorA: "#603428", colorB: "#42201a", minH: 100, maxH: 280, minDist: 900, maxDist: 1400 },
    seed: 0x2a3b4c,
  },
  volcanic: {
    sky: ["#3a1816", "#5a261e", "#8a3a30", "#a45448"],
    fogColor: "#5a3026",
    fogNear: 50,
    fogFar: 1200,
    ambient: "#a07c70",
    sun: { color: "#ff7050", pos: [40, 90, 30], intensity: 1.15 },
    hemisphere: { sky: "#5a261e", ground: "#1a0e0c", intensity: 0.6 },
    groundColor: "#28181a",
    groundRoughness: 16,
    road: { ribbonColor: "#2e2826", lineColor: "#f0a070", width: 7 },
    trees: { count: 70, crownColor: "#0d0808", trunkColor: "#0d0808", crownSize: 2.2, trunkHeight: 3.6, spread: 280, shape: "spike" },
    rocks: { count: 200, color: "#180c0c", size: 3.8, spread: 360 },
    cliffs: { enabled: false, color: "#000", height: 0 },
    water: { enabled: false, color: "#000", level: 0 },
    mountains: { count: 40, colorA: "#2c1614", colorB: "#160a0a", minH: 130, maxH: 360, minDist: 800, maxDist: 1400 },
    seed: 0x3c4d5e,
  },
};
BIOMES.default = BIOMES.alpine;

// ─────────────────────────────────────────────────────────────────────
// Resolve a route's biome/world string to a known biome name.
// ─────────────────────────────────────────────────────────────────────

export function resolveBiome(world?: string | null, biome?: string | null): BiomeName {
  const key = (world ?? biome ?? "").toString().toLowerCase();
  if (key in BIOMES) return key as BiomeName;
  if (key === "coastal") return "fjord";
  if (key === "sunny") return "alpine";
  return "default";
}

// ─────────────────────────────────────────────────────────────────────
// Top-level export. The parent passes a biome name + we manage the
// smooth transition: animate a hidden phase 0→1→0, swap the visible
// biome at the apex (key remount), camera reads phase to lift altitude.
// ─────────────────────────────────────────────────────────────────────

export function BiomeBackdrop({ biome = "default" }: { biome?: BiomeName }) {
  const [shown, setShown] = useState<BiomeName>(biome);
  const phaseRef = useRef(0);     // 0..1, used by camera to lift
  const stage = useRef<"idle" | "rising" | "falling">("idle");
  const pendingRef = useRef<BiomeName>(biome);

  // Whenever the target biome changes, queue a transition.
  useEffect(() => {
    pendingRef.current = biome;
    // Reduced motion asked for: the new route at once, no drone lift (it can make a rider dizzy).
    if (biome !== shown && typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) { setShown(biome); return; }
    if (biome !== shown && stage.current === "idle") {
      stage.current = "rising";
    }
  }, [biome, shown]);

  // Drive transitionPhase via useFrame so animation is silky smooth
  // independent of React re-render cadence.
  useFrame((_, dt) => {
    const RISE_SPEED = 2.4;    // 1 / 2.4 ≈ 420ms to reach apex
    const FALL_SPEED = 1.5;    // ~660ms descend
    if (stage.current === "rising") {
      phaseRef.current = Math.min(1, phaseRef.current + dt * RISE_SPEED);
      if (phaseRef.current >= 1) {
        // Apex — swap biome and start descent.
        setShown(pendingRef.current);
        stage.current = "falling";
      }
    } else if (stage.current === "falling") {
      phaseRef.current = Math.max(0, phaseRef.current - dt * FALL_SPEED);
      if (phaseRef.current <= 0) {
        stage.current = "idle";
        // If another biome was queued during the descent, start a fresh
        // transition without resetting (rare but supported).
        if (pendingRef.current !== shown) stage.current = "rising";
      }
    }
  });

  return <BiomeScene key={shown} biome={shown} phaseRef={phaseRef} />;
}

// ─────────────────────────────────────────────────────────────────────
// Single biome scene. Remounted on biome change via key.
// ─────────────────────────────────────────────────────────────────────

function BiomeScene({
  biome,
  phaseRef,
}: {
  biome: BiomeName;
  phaseRef: React.MutableRefObject<number>;
}) {
  const config = BIOMES[biome] ?? BIOMES.default;
  const curve = useMemo(() => buildRoadCurve(config), [config]);
  // One ground for drawing and for standing things on (backdropTerrain.ts).
  const terrain = useMemo(() => {
    const road = [], p = new THREE.Vector3();
    for (let i = 0; i < 384; i++) { curve.getPointAt(i / 384, p); road.push({ x: p.x, y: p.y, z: p.z }); }
    return buildTerrain({ size: 3000, seg: 168, amp: config.groundRoughness, road, roadHalfWidth: config.road.width / 2 });
  }, [config, curve]);

  // The peloton leader's progress along the curve. Shared between the
  // <Peloton> (positions riders relative to it) and <DroneCamera> (so the
  // drone follows the pack instead of running independently). Advanced
  // once per frame by <PelotonClock> so the cadence is unified.
  const leadRef = useRef(0);

  return (
    <>
      <Sky config={config} />
      <fog attach="fog" args={[config.fogColor, config.fogNear, config.fogFar]} />
      <ambientLight intensity={0.55} color={config.ambient} />
      <PelotonSun config={config} curve={curve} leadRef={leadRef} />
      <hemisphereLight
        args={[config.hemisphere.sky, config.hemisphere.ground, config.hemisphere.intensity]}
      />

      <Ground config={config} terrain={terrain} />
      {config.water.enabled && <WaterPlane config={config} />}
      <MountainRing config={config} terrain={terrain} />
      <RoadRibbon config={config} curve={curve} />
      <RoadBanks config={config} curve={curve} terrain={terrain} />
      <CenterLine config={config} curve={curve} />
      <InstancedTrees config={config} curve={curve} terrain={terrain} />
      <InstancedRocks config={config} curve={curve} terrain={terrain} />
      {config.cliffs.enabled && <CliffWall config={config} curve={curve} terrain={terrain} />}

      <PelotonClock leadRef={leadRef} curve={curve} />
      <Peloton curve={curve} leadRef={leadRef} />
      <DroneCamera curve={curve} phaseRef={phaseRef} leadRef={leadRef} />
    </>
  );
}

// Ticks the peloton's lead-rider along the curve at a steady real-world
// pace (~9 m/s). Speed in curve-parameter space is scaled by curve length.
function PelotonClock({
  leadRef,
  curve,
}: {
  leadRef: React.MutableRefObject<number>;
  curve: THREE.CatmullRomCurve3;
}) {
  // Approximate curve length once; we use it to convert m/s to dt/(per unit t).
  const lenInv = useMemo(() => {
    const probe = new THREE.Vector3();
    const last = new THREE.Vector3();
    let total = 0;
    const N = 64;
    curve.getPointAt(0, last);
    for (let i = 1; i <= N; i++) {
      curve.getPointAt(i / N, probe);
      total += probe.distanceTo(last);
      last.copy(probe);
    }
    return 1 / Math.max(1, total);
  }, [curve]);
  const PELOTON_MPS = 9; // ~32 km/h — realistic peloton pace
  useFrame((_, dt) => {
    leadRef.current = (leadRef.current + dt * PELOTON_MPS * lenInv) % 1;
  });
  return null;
}

// ─────────────────────────────────────────────────────────────────────
// Procedural road curve. Seeded — same biome always gives same road.
// CatmullRom closed loop with varying radius + elevation.
// ─────────────────────────────────────────────────────────────────────

function buildRoadCurve(config: BiomeConfig): THREE.CatmullRomCurve3 {
  const rand = mulberry32(config.seed);
  const N = 16;
  const baseRadius = 280;
  const plan: THREE.Vector3[] = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    const r = baseRadius * (0.65 + rand() * 0.7);
    rand(); // (a random height once came next: skipped, so each biome's road keeps its line)
    plan.push(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
  }
  // The line sampled evenly, each sample at the height of the ground it crosses (roadHeights).
  const flat = new THREE.CatmullRomCurve3(plan, true, "catmullrom", 0.5), M = 96;
  const line = Array.from({ length: M }, (_, k) => flat.getPointAt(k / M));
  const heights = roadHeights(line, config.groundRoughness);
  return new THREE.CatmullRomCurve3(line.map((p, k) => new THREE.Vector3(p.x, heights[k], p.z)), true, "catmullrom", 0.5);
}

function mulberry32(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ─────────────────────────────────────────────────────────────────────
// Sky — backside-rendered sphere with a vertical gradient texture.
// ─────────────────────────────────────────────────────────────────────

function Sky({ config }: { config: BiomeConfig }) {
  const material = useMemo(() => {
    const stops = config.sky;
    const data = new Uint8Array(stops.length * 4);
    stops.forEach((hex, i) => {
      const c = new THREE.Color(hex);
      data[i * 4 + 0] = Math.round(c.r * 255);
      data[i * 4 + 1] = Math.round(c.g * 255);
      data[i * 4 + 2] = Math.round(c.b * 255);
      data[i * 4 + 3] = 255;
    });
    const tex = new THREE.DataTexture(data, 1, stops.length, THREE.RGBAFormat);
    tex.needsUpdate = true;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return new THREE.MeshBasicMaterial({
      map: tex,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
  }, [config.sky]);

  // Background colour fallback set on scene so the sphere can't produce
  // any seam — and the very first frame has correct sky colour even
  // before the sphere mesh has been uploaded.
  return (
    <>
      <color attach="background" args={[config.sky[Math.floor(config.sky.length / 2)]]} />
      <mesh>
        <sphereGeometry args={[900, 32, 16]} />
        <primitive object={material} attach="material" />
      </mesh>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Ground — a large plane at the heights of the shared grid (backdropTerrain.ts): rolling noise,
// a flat shoulder under the road, held below the tarmac wherever a triangle could reach it.
// ─────────────────────────────────────────────────────────────────────

function Ground({ config, terrain }: { config: BiomeConfig; terrain: Terrain }) {
  const geom = useMemo(() => {
    const g = new THREE.PlaneGeometry(terrain.size, terrain.size, terrain.seg, terrain.seg);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) pos.setY(i, terrain.heights[i]);
    g.computeVertexNormals();
    return g;
  }, [terrain]);

  return (
    <mesh geometry={geom} receiveShadow>
      <meshLambertMaterial color={config.groundColor} flatShading />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Water plane (fjord only). Sits below the road.
// ─────────────────────────────────────────────────────────────────────

function WaterPlane({ config }: { config: BiomeConfig }) {
  return (
    <mesh position={[600, config.water.level, 200]} rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[1600, 1600]} />
      <meshLambertMaterial color={config.water.color} flatShading transparent opacity={0.92} />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Distant mountain horizon ring.
// ─────────────────────────────────────────────────────────────────────

function MountainRing({ config, terrain }: { config: BiomeConfig; terrain: Terrain }) {
  const seeds = useMemo(() => {
    const rand = mulberry32(config.seed ^ 0x70554d);
    const arr: { x: number; z: number; h: number; w: number; rot: number; tone: number }[] = [];
    for (let i = 0; i < config.mountains.count; i++) {
      const a = (i / config.mountains.count) * Math.PI * 2 + (rand() - 0.5) * 0.05;
      const d = config.mountains.minDist + rand() * (config.mountains.maxDist - config.mountains.minDist);
      arr.push({
        x: Math.cos(a) * d,
        z: Math.sin(a) * d,
        h: config.mountains.minH + rand() * (config.mountains.maxH - config.mountains.minH),
        w: 200 + rand() * 260,
        rot: rand() * Math.PI,
        tone: rand(),
      });
    }
    return arr;
  }, [config]);
  return (
    <group>
      {seeds.map((s, i) => (
        // Its foot a few metres into the lowest ground under it: no mountain stands on air.
        <mesh key={i} position={[s.x, Math.min(-12, footing(terrain, s.x, s.z, s.w / 2) - 4) + s.h / 2, s.z]} rotation={[0, s.rot, 0]}>
          <coneGeometry args={[s.w / 2, s.h, 5, 1]} />
          <meshLambertMaterial
            color={s.tone > 0.5 ? config.mountains.colorA : config.mountains.colorB}
            flatShading
            fog
          />
        </mesh>
      ))}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Road ribbon. Built from a custom BufferGeometry that sweeps a
// rectangle along the curve.
// ─────────────────────────────────────────────────────────────────────

function RoadRibbon({ config, curve }: { config: BiomeConfig; curve: THREE.CatmullRomCurve3 }) {
  // Lift the ribbon a touch above the ground shoulder (which sits at
  // roadY − 0.30m) so it always reads as the topmost surface even with
  // mesh interpolation noise.
  const geom = useMemo(() => buildRibbon(curve, config.road.width / 2, 0.25), [curve, config.road.width]);
  return (
    <mesh geometry={geom} receiveShadow>
      <meshLambertMaterial color={config.road.ribbonColor} flatShading side={THREE.DoubleSide} />
    </mesh>
  );
}

/** The road's banks: from each edge of the tarmac down to the drawn ground BANK_M out, in the
 *  ground's colour. The ground's 18 m grid lies a metre or two under the road beside it (held below
 *  the lowest road it could reach), and dark sides hung from the tarmac read as a slab on a plinth. */
const BANK_M = 4;
function RoadBanks({ config, curve, terrain }: { config: BiomeConfig; curve: THREE.CatmullRomCurve3; terrain: Terrain }) {
  const geom = useMemo(() => {
    const segments = 256, half = config.road.width / 2, positions: number[] = [], indices: number[] = [];
    const pos = new THREE.Vector3(), tan = new THREE.Vector3();
    for (let i = 0; i <= segments; i++) {
      curve.getPointAt(i / segments, pos); curve.getTangentAt(i / segments, tan);
      const l = Math.hypot(tan.x, tan.z) || 1, ux = tan.z / l, uz = -tan.x / l, top = pos.y + 0.25;
      for (const side of [1, -1]) {
        const ox = pos.x + ux * side * (half + BANK_M), oz = pos.z + uz * side * (half + BANK_M);
        positions.push(pos.x + ux * side * half, top, pos.z + uz * side * half, ox, Math.min(terrain.surface(ox, oz), top - 0.3), oz);
      }
    }
    for (let i = 0; i < segments; i++) for (const k of [0, 2]) {
      const a = i * 4 + k, b = a + 1, c = a + 4, d = a + 5;
      indices.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    return g;
  }, [curve, terrain, config.road.width]);
  return (
    <mesh geometry={geom} receiveShadow>
      <meshLambertMaterial color={config.groundColor} flatShading side={THREE.DoubleSide} />
    </mesh>
  );
}

function CenterLine({ config, curve }: { config: BiomeConfig; curve: THREE.CatmullRomCurve3 }) {
  const geom = useMemo(() => buildRibbon(curve, 0.12, 0.27), [curve]);
  return (
    <mesh geometry={geom}>
      <meshBasicMaterial color={config.road.lineColor} fog />
    </mesh>
  );
}

function buildRibbon(curve: THREE.CatmullRomCurve3, halfWidth: number, lift: number): THREE.BufferGeometry {
  const segments = 256;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const tan = new THREE.Vector3();
  const pos = new THREE.Vector3();
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    curve.getPointAt(t, pos);
    curve.getTangentAt(t, tan);
    // Right-hand perpendicular in XZ (Y up).
    const nx = tan.z;
    const nz = -tan.x;
    const length = Math.hypot(nx, nz) || 1;
    const ux = nx / length;
    const uz = nz / length;
    positions.push(pos.x + ux * halfWidth, pos.y + lift, pos.z + uz * halfWidth);
    positions.push(pos.x - ux * halfWidth, pos.y + lift, pos.z - uz * halfWidth);
    uvs.push(0, t * 8);
    uvs.push(1, t * 8);
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    indices.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

// ─────────────────────────────────────────────────────────────────────
// Instanced trees. Crown + trunk = 2 draw calls regardless of count.
// Shape adapts to biome: cone, cactus column, or spike.
// ─────────────────────────────────────────────────────────────────────

function InstancedTrees({ config, curve, terrain }: { config: BiomeConfig; curve: THREE.CatmullRomCurve3; terrain: Terrain }) {
  if (config.trees.shape === "none" || config.trees.count === 0) return null;
  // Clear of the road and its shoulder; each trunk stands on the lowest ground under it, sunk a
  // little, so no root shows over a slope.
  const data = useMemo(
    () => placeAlongCurve(curve, config.trees.count, 30, config.trees.spread, config.seed ^ 0x7e5e)
      .map(d => ({ ...d, y: footing(terrain, d.x, d.z, 0.4 * d.scale) - 0.25 })),
    [curve, terrain, config.trees.count, config.trees.spread, config.seed]
  );

  const crownGeom = useMemo(() => {
    switch (config.trees.shape) {
      case "cactus":
        return new THREE.CylinderGeometry(config.trees.crownSize * 0.4, config.trees.crownSize * 0.5, config.trees.crownSize * 2.2, 6);
      case "spike":
        return new THREE.ConeGeometry(config.trees.crownSize * 0.5, config.trees.crownSize * 2.4, 4, 1);
      default:
        return new THREE.ConeGeometry(config.trees.crownSize * 0.7, config.trees.crownSize * 1.6, 6, 1);
    }
  }, [config.trees.shape, config.trees.crownSize]);
  const trunkGeom = useMemo(() => new THREE.CylinderGeometry(0.22, 0.32, config.trees.trunkHeight, 5), [config.trees.trunkHeight]);

  const crownRef = useRef<THREE.InstancedMesh>(null);
  const trunkRef = useRef<THREE.InstancedMesh>(null);

  useEffect(() => {
    if (!crownRef.current || !trunkRef.current) return;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < data.length; i++) {
      const d = data[i];
      // Trunk: from ground up to trunkHeight (offset half-height because
      // CylinderGeometry is centred at origin).
      dummy.position.set(d.x, d.y + config.trees.trunkHeight * 0.5, d.z);
      dummy.scale.setScalar(d.scale);
      dummy.rotation.set(0, d.rot, 0);
      dummy.updateMatrix();
      trunkRef.current.setMatrixAt(i, dummy.matrix);
      // Crown: above the trunk.
      const crownY =
        config.trees.shape === "cactus"
          ? d.y + config.trees.trunkHeight + (config.trees.crownSize * 1.1)
          : d.y + config.trees.trunkHeight + (config.trees.crownSize * 0.8);
      dummy.position.set(d.x, crownY, d.z);
      dummy.updateMatrix();
      crownRef.current.setMatrixAt(i, dummy.matrix);
    }
    crownRef.current.instanceMatrix.needsUpdate = true;
    trunkRef.current.instanceMatrix.needsUpdate = true;
  }, [data, config.trees.shape, config.trees.crownSize, config.trees.trunkHeight]);

  return (
    <>
      <instancedMesh ref={trunkRef} args={[trunkGeom, undefined, data.length] as any} castShadow={false}>
        <meshLambertMaterial attach="material" color={config.trees.trunkColor} flatShading />
      </instancedMesh>
      <instancedMesh ref={crownRef} args={[crownGeom, undefined, data.length] as any} castShadow={false}>
        <meshLambertMaterial attach="material" color={config.trees.crownColor} flatShading />
      </instancedMesh>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Instanced rocks. Dodecahedron, one draw call.
// ─────────────────────────────────────────────────────────────────────

function InstancedRocks({ config, curve, terrain }: { config: BiomeConfig; curve: THREE.CatmullRomCurve3; terrain: Terrain }) {
  if (config.rocks.count === 0) return null;
  // A boulder sits a third out of the lowest ground under it: bedded in on a slope, never on air.
  const data = useMemo(
    () => placeAlongCurve(curve, config.rocks.count, 22, config.rocks.spread, config.seed ^ 0x70cc).map(d => {
      const r = config.rocks.size * d.scale * 0.7;
      return { ...d, y: footing(terrain, d.x, d.z, r * 0.8) + r * 0.3 };
    }),
    [curve, terrain, config.rocks.count, config.rocks.size, config.rocks.spread, config.seed]
  );
  const geom = useMemo(() => new THREE.DodecahedronGeometry(config.rocks.size, 0), [config.rocks.size]);
  const ref = useRef<THREE.InstancedMesh>(null);

  useEffect(() => {
    if (!ref.current) return;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < data.length; i++) {
      const d = data[i];
      dummy.position.set(d.x, d.y, d.z);
      dummy.scale.setScalar(d.scale * 0.7);
      dummy.rotation.set(d.rot, d.rot * 0.7, d.rot * 1.3);
      dummy.updateMatrix();
      ref.current.setMatrixAt(i, dummy.matrix);
    }
    ref.current.instanceMatrix.needsUpdate = true;
  }, [data]);

  return (
    <instancedMesh ref={ref} args={[geom, undefined, data.length] as any}>
      <meshLambertMaterial attach="material" color={config.rocks.color} flatShading />
    </instancedMesh>
  );
}

interface PlacedItem { x: number; y: number; z: number; scale: number; rot: number; }

// Place N items along a curve with seeded lateral offsets (their height is the ground's, set by
// the caller from the terrain).
function placeAlongCurve(
  curve: THREE.CatmullRomCurve3,
  count: number,
  minOff: number,
  maxOff: number,
  seed: number,
): PlacedItem[] {
  const rand = mulberry32(seed);
  const out: PlacedItem[] = [];
  const pos = new THREE.Vector3();
  const tan = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    const t = rand();
    curve.getPointAt(t, pos);
    curve.getTangentAt(t, tan);
    const nx = tan.z;
    const nz = -tan.x;
    const len = Math.hypot(nx, nz) || 1;
    const ux = nx / len;
    const uz = nz / len;
    const side = rand() > 0.5 ? 1 : -1;
    const off = (minOff + rand() * maxOff) * side;
    const x = pos.x + ux * off;
    const z = pos.z + uz * off;
    out.push({
      x,
      y: 0,
      z,
      scale: 0.7 + rand() * 0.7,
      rot: rand() * Math.PI * 2,
    });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────
// Peloton — 6 independently animated cyclist clones riding the curve. Uses the
// same loading pattern as <Rider> in /play (drei `useGLTF` + skeleton
// clone), tints each clone's "teamColor" material a different jersey
// shade, and runs an AnimationMixer per clone so legs pedal correctly.
// Wrapped in <Suspense> so a slow GLTF decode doesn't block the rest of
// the biome scene from rendering.
// ─────────────────────────────────────────────────────────────────────

useGLTF.preload(CYCLIST_GLTF_URL);

const PELOTON_RIDERS: Array<{ dt: number; lateral: number; jersey: string }> = [
  // dt = curve-parameter offset BEHIND the leader (small numbers ≈ tight pack)
  { dt: 0.0000, lateral:  0.00, jersey: "#f0c93a" },  // leader — yellow jersey
  { dt: 0.0020, lateral: -0.55, jersey: "#e9eef3" },
  { dt: 0.0032, lateral:  0.55, jersey: "#d04848" },
  { dt: 0.0046, lateral: -0.30, jersey: "#5da0d8" },
  { dt: 0.0058, lateral:  0.30, jersey: "#7ac57a" },
  { dt: 0.0074, lateral:  0.00, jersey: "#a070c8" },
];

const PACK_SPAN = PELOTON_RIDERS[PELOTON_RIDERS.length - 1].dt;

function Peloton({
  curve,
  leadRef,
}: {
  curve: THREE.CatmullRomCurve3;
  leadRef: React.MutableRefObject<number>;
}) {
  return (
    <Suspense fallback={null}>
      <PelotonImpl curve={curve} leadRef={leadRef} />
    </Suspense>
  );
}

function PelotonImpl({
  curve,
  leadRef,
}: {
  curve: THREE.CatmullRomCurve3;
  leadRef: React.MutableRefObject<number>;
}) {
  const gltf = useGLTF(CYCLIST_GLTF_URL) as unknown as {
    scene: THREE.Group;
    animations: THREE.AnimationClip[];
  };

  // Build one wrapper per rider via the shared auto-fit helper and tint
  // the frame material to each rider's jersey hex.
  const instances = useMemo(() => {
    return PELOTON_RIDERS.map((r) => {
      // The landing scene is staged around the original 3 m bike.
      const inst = buildCyclistInstance(gltf.scene, 3);
      for (const m of inst.frameMaterials) {
        m.color.setStyle(r.jersey);
        m.needsUpdate = true;
      }
      // Riders throw the sun shadow onto the road (PelotonSun); with lite rendering only the blob stays.
      inst.wrapper.traverse((obj) => {
        const o = obj as THREE.Mesh;
        if (o.isMesh) o.castShadow = true;
      });
      return inst;
    });
  }, [gltf.scene]);

  const animatorsRef = useRef<CyclistAnimator[]>([]);
  const appearanceTextures = useAppearanceTextures();
  const bikeLivery = useBikeLiveryTexture();
  useBicycleEnvironment(instances);
  useEffect(() => {
    const palettes = [3, 6, 4, 1, 7, 5];
    instances.forEach((instance, i) => {
      applyCyclistAppearance(instance, APPEARANCE_PRESETS[palettes[i]].colors, appearanceTextures);
      applyBikeAppearance(instance,BIKE_APPEARANCE_PRESETS[i%BIKE_APPEARANCE_PRESETS.length].style,bikeLivery);
    });
  }, [instances, appearanceTextures, bikeLivery]);
  useEffect(() => {
    const animators = instances.map((instance, i) => new CyclistAnimator(instance.wrapper, gltf.animations, {
      wheelRadius: instance.wheelRadius,
      initialPhase: i * .13,
    }));
    animatorsRef.current = animators;
    return () => {
      animators.forEach((animator) => animator.dispose());
      animatorsRef.current = [];
    };
  }, [instances, gltf.animations]);
  useEffect(() => () => instances.forEach((instance) => instance.allMaterials.forEach((material) => material.dispose())), [instances]);
  const curveLength = useMemo(() => curve.getLength(), [curve]);
  const previousLead = useRef(leadRef.current);

  const groupRefs = useRef<Array<THREE.Group | null>>([]);
  const pos = useMemo(() => new THREE.Vector3(), []);
  const tan = useMemo(() => new THREE.Vector3(), []);

  useFrame((_, dt) => {
    const advance = (leadRef.current - previousLead.current + 1) % 1;
    previousLead.current = leadRef.current;
    const speedMps = dt > 0 && advance < .5 ? Math.min(40, advance * curveLength / dt) : 0;
    for (const animator of animatorsRef.current) animator.update(dt, { speedMps, cadenceRpm: 84, posture: "seated" });

    for (let i = 0; i < PELOTON_RIDERS.length; i++) {
      const g = groupRefs.current[i];
      if (!g) continue;
      const r = PELOTON_RIDERS[i];
      const u = (leadRef.current - r.dt + 1) % 1;
      curve.getPointAt(u, pos);
      curve.getTangentAt(u, tan);
      const nx = tan.z;
      const nz = -tan.x;
      const len = Math.hypot(nx, nz) || 1;
      const ux = nx / len;
      const uz = nz / len;
      // Riders sit on the road ribbon (lifted +0.25m above the curve).
      g.position.set(pos.x + ux * r.lateral, pos.y + 0.25, pos.z + uz * r.lateral);
      // Face along the tangent — +Z is the rider's forward (post axis fix) — and pitch with the
      // road's slope, so both tyres stay on it (yaw alone left a wheel in the air on climbs).
      g.rotation.set(-Math.atan2(tan.y, Math.hypot(tan.x, tan.z)), Math.atan2(tan.x, tan.z), 0, "YXZ");
    }
  });

  const blob = shadowTexture();
  return (
    <group>
      {instances.map((instance, i) => (
        <group
          key={i}
          ref={(g) => { groupRefs.current[i] = g; }}
        >
          <primitive object={instance.wrapper} dispose={null} />
          {/* The soft contact shadow of /play, wider and darker: the drone sees it past the wheels from
              behind, on darker tarmac. Depth-tested here, as the camera looks along the pack and a
              blob must not draw over the rider behind. */}
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 0]} scale={[0.9, 1.9, 1]} renderOrder={1}>
            <planeGeometry args={[1, 1]} />
            <meshBasicMaterial map={blob} transparent depthWrite={false} opacity={0.5} color={0x000000} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

// The sun, its shadow camera kept on the pack: a tight box around the six riders gives them
// crisp shadows on the road wherever they are on the loop (a fixed light only covers the origin).
function PelotonSun({
  config,
  curve,
  leadRef,
}: {
  config: BiomeConfig;
  curve: THREE.CatmullRomCurve3;
  leadRef: React.MutableRefObject<number>;
}) {
  // The landing <Canvas shadows={!lite}> owns the shadow map (R3F resets it on every render).
  const lite = useLiteRendering();
  const scene = useThree((s) => s.scene);
  const firstLite = useRef(lite);
  useEffect(() => {
    if (lite === firstLite.current) return;
    firstLite.current = lite;
    // Programs are compiled with or without shadow sampling: rebuild them for the new setting.
    scene.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) (Array.isArray(m) ? m : [m]).forEach((x) => { x.needsUpdate = true; }); });
  }, [scene, lite]);
  const sun = useMemo(() => new THREE.Vector3(...config.sun.pos).normalize().multiplyScalar(60), [config]);
  const lightRef = useRef<THREE.DirectionalLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  useFrame(() => {
    const light = lightRef.current;
    if (!light) return;
    // The middle of the pack (the last rider is PACK_SPAN behind the leader).
    curve.getPointAt((leadRef.current - PACK_SPAN / 2 + 1) % 1, target.position);
    target.updateMatrixWorld();
    light.position.copy(target.position).add(sun);
  });
  return (
    <>
      <directionalLight
        ref={lightRef}
        position={config.sun.pos}
        intensity={config.sun.intensity}
        color={config.sun.color}
        target={target}
        castShadow={!lite}
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-18}
        shadow-camera-right={18}
        shadow-camera-top={18}
        shadow-camera-bottom={-18}
        shadow-camera-near={20}
        shadow-camera-far={110}
        shadow-bias={-0.0005}
        shadow-normalBias={0.04}
      />
      <primitive object={target} />
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Cliffs (fjord only) — tall wall along one side of the curve.
// ─────────────────────────────────────────────────────────────────────

function CliffWall({ config, curve, terrain }: { config: BiomeConfig; curve: THREE.CatmullRomCurve3; terrain: Terrain }) {
  const geom = useMemo(() => {
    const segments = 192;
    const height = config.cliffs.height;
    const positions: number[] = [];
    const indices: number[] = [];
    const tan = new THREE.Vector3();
    const pos = new THREE.Vector3();
    const rand = mulberry32(config.seed ^ 0xc1ff);
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      curve.getPointAt(t, pos);
      curve.getTangentAt(t, tan);
      const nx = tan.z;
      const nz = -tan.x;
      const length = Math.hypot(nx, nz) || 1;
      const ux = nx / length;
      const uz = nz / length;
      const offset = 36 + rand() * 18;
      const baseX = pos.x + ux * offset;
      const baseZ = pos.z + uz * offset;
      // Its foot below the road and below the ground there, whichever is lower: no wall on air.
      const baseY = Math.min(pos.y - 6, footing(terrain, baseX, baseZ, 3) - 2);
      const topY = baseY + height + (rand() - 0.5) * 18;
      positions.push(baseX, baseY, baseZ);
      positions.push(baseX, topY, baseZ);
    }
    for (let i = 0; i < segments; i++) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    return g;
  }, [curve, config.cliffs.height, config.seed, terrain]);

  return (
    <mesh geometry={geom}>
      <meshLambertMaterial color={config.cliffs.color} flatShading side={THREE.DoubleSide} />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Drone camera. CHASE angle behind the peloton leader by default
// (Tour-de-France motorbike POV) so cyclists are always in frame at a
// readable size. During the biome transition phase the camera lerps up
// to a high god-view that hides the geometry swap.
// ─────────────────────────────────────────────────────────────────────

const CHASE_BACK = 16;      // metres behind the leader along the road
const CHASE_UP = 5.5;       // metres above road height
const CHASE_LOOK_AHEAD = 0.002; // tiny look-ahead so we frame just AHEAD of the leader
/** On the wide landing layout the route card covers the left ~58 % of the screen: the pack is
 *  framed this far (fraction of the width) right of centre, in the open space beside the card,
 *  instead of riding behind it as a dark smear through the glass. */
const WIDE_LAYOUT_FROM = 1081, WIDE_FRAME_SHIFT = 0.16;

export function DroneCamera({
  curve,
  phaseRef,
  leadRef,
}: {
  curve: THREE.CatmullRomCurve3;
  phaseRef: React.MutableRefObject<number>;
  /** Optional shared progress ref (e.g. peloton leader). If supplied, the
   * camera locks behind the leader; otherwise it runs its own clock. */
  leadRef?: React.MutableRefObject<number>;
}) {
  const sRef = useRef(0);
  const posTmp = useRef(new THREE.Vector3());
  const tanTmp = useRef(new THREE.Vector3());
  const lookTmp = useRef(new THREE.Vector3());
  const size = useThree(state => state.size), framed = useRef("");
  useFrame(({ camera, clock }, dt) => {
    const perspective = camera as THREE.PerspectiveCamera, shift = size.width >= WIDE_LAYOUT_FROM ? Math.round(size.width * WIDE_FRAME_SHIFT) : 0, key = `${size.width}x${size.height}:${shift}`;
    if (framed.current !== key) {
      if (shift) perspective.setViewOffset(size.width, size.height, -shift, 0, size.width, size.height);
      else perspective.clearViewOffset();
      framed.current = key;
    }
    if (leadRef) {
      sRef.current = leadRef.current;
    } else {
      sRef.current = (sRef.current + dt * 0.018) % 1;
    }
    const t = clock.getElapsedTime();
    curve.getPointAt(sRef.current, posTmp.current);
    curve.getTangentAt(sRef.current, tanTmp.current);
    curve.getPointAt((sRef.current + CHASE_LOOK_AHEAD) % 1, lookTmp.current);

    // Normalised forward direction along the road.
    const tx = tanTmp.current.x;
    const tz = tanTmp.current.z;
    const tanLen = Math.hypot(tx, tz) || 1;
    const fx = tx / tanLen;
    const fz = tz / tanLen;
    // Perpendicular (right-hand normal in XZ for lateral wobble).
    const rx = fz;
    const rz = -fx;

    // ── Chase camera target (phase = 0): tucked behind the leader. ──
    const wobble = Math.sin(t * 0.6) * 1.2;                // slight side-to-side
    const bob = Math.sin(t * 0.9) * 0.18;                  // gentle vertical bob
    const chaseX = posTmp.current.x - fx * CHASE_BACK + rx * wobble;
    const chaseY = posTmp.current.y + CHASE_UP + bob;
    const chaseZ = posTmp.current.z - fz * CHASE_BACK + rz * wobble;
    const chaseLookX = posTmp.current.x + fx * 1.5;
    const chaseLookY = posTmp.current.y + 1.4;             // leader's chest height
    const chaseLookZ = posTmp.current.z + fz * 1.5;

    // ── God-view target (phase = 1): straight up above the leader. ──
    const godX = posTmp.current.x;
    const godY = posTmp.current.y + 320;
    const godZ = posTmp.current.z;
    const godLookX = posTmp.current.x;
    const godLookY = posTmp.current.y;
    const godLookZ = posTmp.current.z;

    // Smoothstep on the transition phase so the camera spends time near
    // the apex where the biome swap is hidden by the blur overlay.
    const p = phaseRef.current;
    const pEased = p * p * (3 - 2 * p);

    camera.position.set(
      chaseX * (1 - pEased) + godX * pEased,
      chaseY * (1 - pEased) + godY * pEased,
      chaseZ * (1 - pEased) + godZ * pEased
    );
    camera.lookAt(
      chaseLookX * (1 - pEased) + godLookX * pEased,
      chaseLookY * (1 - pEased) + godLookY * pEased,
      chaseLookZ * (1 - pEased) + godLookZ * pEased
    );
  });
  return null;
}
