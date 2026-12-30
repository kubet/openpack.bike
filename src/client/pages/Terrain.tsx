// Terrain playground — live test page for the standalone @terrain library.
//
// Sidebar of controls on the left (preset selector + every TerrainGen
// option as a slider/dropdown/toggle), R3F preview on the right. Every
// param change regenerates the chunks and updates the BufferGeometry.
//
// Page is a CONSUMER of @terrain — only public API.

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  TerrainGen,
  createTerrainGeometry,
  createTerrainShaderMaterial,
  createWaterShaderMaterial,
  loadTerrainTextures,
  bindTerrainTextures,
  disposeTerrainTextures,
  PRESETS,
  WORLD_PRESETS,
  applyWorld,
  WHITTAKER_COLORS,
  whittakerBiome,
  DEFAULT_WHITTAKER_THRESHOLDS,
  DEFAULT_BIOME_COLORS,
  Biome,
  SHADER_LOOKS,
  SURFACE_STYLES,
  type ChunkData,
  type TerrainGenOptions,
  type IslandMode,
  type ShaderLookName,
  type SurfaceStyleName,
  type WorldName,
  type WaterLookName,
  type TerrainTextureSet,
} from "@terrain";

// ------------------------------------------------------------------------
// Param state — flat record so React state updates are cheap.
// ------------------------------------------------------------------------

type RenderMode = "shader" | "vertex";
type ColorMode = "biome" | "whittaker" | "elevation" | "slope" | "moisture";
type ShadingMode = "flat" | "smooth";

interface ParamState {
  preset: string;
  // World
  seed: number;
  chunkSize: number;
  resolution: number;
  chunksPerSide: number;
  heightScale: number;
  heightOffset: number;
  // Continent
  contFreq: number;
  contAmp: number;
  contOctaves: number;
  // Mountains
  mtnFreq: number;
  mtnAmp: number;
  mtnOctaves: number;
  mtnMode: "fbm" | "ridged" | "billow" | "eroded";
  mtnExp: number;
  // Hills
  hillFreq: number;
  hillAmp: number;
  // Detail
  detailFreq: number;
  detailAmp: number;
  // Mask
  maskEdge0: number;
  maskEdge1: number;
  // Warp
  warpEnabled: boolean;
  warpStrength: number;
  warpFreq: number;
  // Island
  islandMode: IslandMode;
  islandStrength: number;
  islandRadius: number;
  islandEdgeDrop: number;
  // Terraces
  terracesEnabled: boolean;
  terraceLevels: number;
  terraceBand: number;
  terraceSmoothness: number;
  // Display
  renderMode: RenderMode;
  shading: ShadingMode;
  colorMode: ColorMode;
  showWireframe: boolean;
  contoursEnabled: boolean;
  contourSpacing: number;
  // Shader-only visualisation override
  shaderVis: 0 | 1 | 2;
  // Shader visual presets — pick by NAME, not sliders.
  shaderLook: string;     // "" = none, otherwise a SHADER_LOOKS key
  shaderSurface: string;  // "" = none, otherwise a SURFACE_STYLES key
  waterLook: WaterLookName;
}

const DEFAULTS: ParamState = {
  preset: "default",
  seed: 1337,
  chunkSize: 256,
  resolution: 96,
  chunksPerSide: 2,
  heightScale: 1.0,
  heightOffset: 0,
  contFreq: 0.0008, contAmp: 60, contOctaves: 5,
  mtnFreq: 0.0040, mtnAmp: 90, mtnOctaves: 6, mtnMode: "ridged", mtnExp: 1.5,
  hillFreq: 0.0140, hillAmp: 12,
  detailFreq: 0.0600, detailAmp: 3,
  maskEdge0: 0, maskEdge1: 0.55,
  warpEnabled: true, warpStrength: 80, warpFreq: 0.0008,
  islandMode: "none", islandStrength: 1, islandRadius: 800, islandEdgeDrop: 80,
  terracesEnabled: false, terraceLevels: 12, terraceBand: 100, terraceSmoothness: 0,
  renderMode: "shader",
  shading: "flat",
  colorMode: "whittaker",
  showWireframe: false,
  contoursEnabled: false,
  contourSpacing: 12,
  shaderLook: "",
  shaderSurface: "",
  waterLook: "clear_lake",
  shaderVis: 0,
};

function paramsToOptions(p: ParamState): TerrainGenOptions {
  return {
    seed: p.seed,
    chunkSize: p.chunkSize,
    resolution: p.resolution,
    heightScale: p.heightScale,
    heightOffset: p.heightOffset,
    continent: { frequency: p.contFreq, amplitude: p.contAmp, octaves: p.contOctaves, mode: "fbm" },
    mountains: { frequency: p.mtnFreq, amplitude: p.mtnAmp, octaves: p.mtnOctaves, mode: p.mtnMode, exponent: p.mtnExp },
    hills:     { frequency: p.hillFreq, amplitude: p.hillAmp, octaves: 4 },
    detail:    { frequency: p.detailFreq, amplitude: p.detailAmp, octaves: 3 },
    mountainMask: { edge0: p.maskEdge0, edge1: p.maskEdge1 },
    warp:    { enabled: p.warpEnabled, strength: p.warpStrength, frequency: p.warpFreq },
    island:  { mode: p.islandMode, strength: p.islandStrength, mapRadius: p.islandRadius, edgeDrop: p.islandEdgeDrop },
    terraces:{ enabled: p.terracesEnabled, levels: p.terraceLevels, bandHeight: p.terraceBand, smoothness: p.terraceSmoothness },
    withBiomes: true,
    withMoisture: true,
  };
}

// Build a ParamState from a TerrainGenOptions preset (filling missing keys
// from DEFAULTS so the page always has something to render).
function optionsToParams(name: string, opts: TerrainGenOptions): ParamState {
  return {
    ...DEFAULTS,
    preset: name,
    seed: opts.seed ?? DEFAULTS.seed,
    chunkSize: opts.chunkSize ?? DEFAULTS.chunkSize,
    resolution: opts.resolution ?? DEFAULTS.resolution,
    heightScale: opts.heightScale ?? DEFAULTS.heightScale,
    heightOffset: opts.heightOffset ?? DEFAULTS.heightOffset,
    contFreq: opts.continent?.frequency ?? DEFAULTS.contFreq,
    contAmp:  opts.continent?.amplitude ?? DEFAULTS.contAmp,
    contOctaves: opts.continent?.octaves ?? DEFAULTS.contOctaves,
    mtnFreq: opts.mountains?.frequency ?? DEFAULTS.mtnFreq,
    mtnAmp:  opts.mountains?.amplitude ?? DEFAULTS.mtnAmp,
    mtnOctaves: opts.mountains?.octaves ?? DEFAULTS.mtnOctaves,
    mtnMode: (opts.mountains?.mode ?? DEFAULTS.mtnMode) as ParamState["mtnMode"],
    mtnExp:  opts.mountains?.exponent ?? DEFAULTS.mtnExp,
    hillFreq: opts.hills?.frequency ?? DEFAULTS.hillFreq,
    hillAmp:  opts.hills?.amplitude ?? DEFAULTS.hillAmp,
    detailFreq: opts.detail?.frequency ?? DEFAULTS.detailFreq,
    detailAmp:  opts.detail?.amplitude ?? DEFAULTS.detailAmp,
    maskEdge0: opts.mountainMask?.edge0 ?? DEFAULTS.maskEdge0,
    maskEdge1: opts.mountainMask?.edge1 ?? DEFAULTS.maskEdge1,
    warpEnabled:  opts.warp?.enabled  ?? DEFAULTS.warpEnabled,
    warpStrength: opts.warp?.strength ?? DEFAULTS.warpStrength,
    warpFreq:     opts.warp?.frequency ?? DEFAULTS.warpFreq,
    islandMode:    opts.island?.mode      ?? DEFAULTS.islandMode,
    islandStrength: opts.island?.strength ?? DEFAULTS.islandStrength,
    islandRadius:   opts.island?.mapRadius ?? DEFAULTS.islandRadius,
    islandEdgeDrop: opts.island?.edgeDrop  ?? DEFAULTS.islandEdgeDrop,
    terracesEnabled: opts.terraces?.enabled ?? DEFAULTS.terracesEnabled,
    terraceLevels:   opts.terraces?.levels  ?? DEFAULTS.terraceLevels,
    terraceBand:     opts.terraces?.bandHeight ?? DEFAULTS.terraceBand,
    terraceSmoothness: opts.terraces?.smoothness ?? DEFAULTS.terraceSmoothness,
  };
}

// ------------------------------------------------------------------------
// Page
// ------------------------------------------------------------------------

export function Terrain() {
  const [params, setParams] = useState<ParamState>(DEFAULTS);
  // Async-load the four Poly Haven texture sets once. Cached for the
  // page's lifetime; disposed on unmount.
  const [textures, setTextures] = useState<TerrainTextureSet | null>(null);
  useEffect(() => {
    let alive = true;
    let local: TerrainTextureSet | null = null;
    loadTerrainTextures("/textures").then((set) => {
      if (alive) { local = set; setTextures(set); }
      else disposeTerrainTextures(set);
    }).catch((err) => {
      console.error("[terrain] texture load failed", err);
    });
    return () => {
      alive = false;
      if (local) disposeTerrainTextures(local);
    };
  }, []);
  const update = <K extends keyof ParamState>(k: K, v: ParamState[K]) =>
    setParams((p) => ({ ...p, [k]: v, preset: "custom" }));

  const applyPreset = (name: string) => {
    const opts = PRESETS[name];
    if (!opts) return;
    setParams(optionsToParams(name, opts));
  };

  // World preset — sets terrain noise + shader look + surface in one
  // shot. Designed for "pick a name and ship".
  const applyWorldPreset = (name: WorldName) => {
    const w = applyWorld(name);
    setParams((p) => ({
      ...optionsToParams("custom", w.terrain),
      ...{
        renderMode: "shader" as const,
        shaderLook: w.shader,
        shaderSurface: "",
        waterLook: w.water,
        shading: p.shading,
        colorMode: p.colorMode,
        showWireframe: p.showWireframe,
        contoursEnabled: p.contoursEnabled,
        contourSpacing: p.contourSpacing,
        shaderVis: p.shaderVis,
        chunksPerSide: p.chunksPerSide,
      },
    }));
  };

  // Build the generator + chunks from params.
  const { chunks, totalGenMs } = useMemo(() => {
    const gen = new TerrainGen(paramsToOptions(params));
    const cps = params.chunksPerSide;
    const chunks: ChunkData[] = [];
    let total = 0;
    const half = Math.floor(cps / 2);
    for (let cz = -half; cz < cps - half; cz++) {
      for (let cx = -half; cx < cps - half; cx++) {
        const c = gen.generateChunk(cx, cz);
        total += c.stats.genTimeMs;
        chunks.push(c);
      }
    }
    return { chunks, totalGenMs: total };
  }, [params]);

  // Aggregate stats.
  const stats = useMemo(() => {
    let minH = Infinity, maxH = -Infinity, verts = 0, tris = 0;
    for (const c of chunks) {
      if (c.stats.minHeight < minH) minH = c.stats.minHeight;
      if (c.stats.maxHeight > maxH) maxH = c.stats.maxHeight;
      verts += c.stats.vertexCount;
      tris += c.stats.triangleCount;
    }
    return { minH, maxH, verts, tris };
  }, [chunks]);

  return (
    <div className="terrain-page">
      <div className="terrain-controls">
        <h2>terrain playground</h2>

        <Section title="World">
          <p className="terrain-hint">
            Pick a name → terrain + shader + surface + water are all
            configured at once. Photo-referenced.
          </p>
          <div className="terrain-preset-grid">
            {Object.keys(WORLD_PRESETS).map((name) => (
              <button
                key={name}
                className={"terrain-preset-btn"}
                onClick={() => applyWorldPreset(name as WorldName)}
                title={WORLD_PRESETS[name].description}
              >
                {name}
              </button>
            ))}
          </div>
        </Section>

        <Section title="Preset">
          <div className="terrain-row terrain-preset-row">
            <Select
              label="preset"
              value={params.preset}
              options={["custom", ...Object.keys(PRESETS)]}
              onChange={(v) => v !== "custom" ? applyPreset(v) : undefined}
            />
          </div>
          <div className="terrain-preset-grid">
            {Object.keys(PRESETS).map((name) => (
              <button
                key={name}
                className={"terrain-preset-btn" + (params.preset === name ? " active" : "")}
                onClick={() => applyPreset(name)}
              >
                {name}
              </button>
            ))}
          </div>
        </Section>

        <Section title="World">
          <Slider label="seed"        min={1} max={9999} step={1}
            value={params.seed} onChange={(v) => update("seed", v)} />
          <Slider label="chunkSize (m)" min={32} max={512} step={16}
            value={params.chunkSize} onChange={(v) => update("chunkSize", v)} />
          <Slider label="resolution" min={16} max={192} step={8}
            value={params.resolution} onChange={(v) => update("resolution", v)} />
          <Slider label="chunks/side" min={1} max={4} step={1}
            value={params.chunksPerSide} onChange={(v) => update("chunksPerSide", v)} />
          <Slider label="heightScale" min={0.1} max={3.0} step={0.05}
            value={params.heightScale} onChange={(v) => update("heightScale", v)} />
          <Slider label="heightOffset" min={-50} max={50} step={1}
            value={params.heightOffset} onChange={(v) => update("heightOffset", v)} />
        </Section>

        <Section title="Continent (low-freq base)">
          <Slider label="frequency" min={0.0002} max={0.005} step={0.0001}
            value={params.contFreq} onChange={(v) => update("contFreq", v)} fixed={4} />
          <Slider label="amplitude" min={0} max={200} step={2}
            value={params.contAmp} onChange={(v) => update("contAmp", v)} />
          <Slider label="octaves" min={1} max={8} step={1}
            value={params.contOctaves} onChange={(v) => update("contOctaves", v)} />
        </Section>

        <Section title="Mountains">
          <Select label="mode" value={params.mtnMode}
            options={["fbm", "ridged", "billow", "eroded"]}
            onChange={(v) => update("mtnMode", v as ParamState["mtnMode"])} />
          <Slider label="frequency" min={0.0005} max={0.02} step={0.0005}
            value={params.mtnFreq} onChange={(v) => update("mtnFreq", v)} fixed={4} />
          <Slider label="amplitude" min={0} max={300} step={5}
            value={params.mtnAmp} onChange={(v) => update("mtnAmp", v)} />
          <Slider label="octaves" min={1} max={8} step={1}
            value={params.mtnOctaves} onChange={(v) => update("mtnOctaves", v)} />
          <Slider label="exponent" min={0.5} max={3.0} step={0.05}
            value={params.mtnExp} onChange={(v) => update("mtnExp", v)} />
        </Section>

        <Section title="Hills + Detail">
          <Slider label="hill freq" min={0.001} max={0.05} step={0.001}
            value={params.hillFreq} onChange={(v) => update("hillFreq", v)} fixed={3} />
          <Slider label="hill amp" min={0} max={50} step={1}
            value={params.hillAmp} onChange={(v) => update("hillAmp", v)} />
          <Slider label="detail freq" min={0.01} max={0.20} step={0.005}
            value={params.detailFreq} onChange={(v) => update("detailFreq", v)} fixed={3} />
          <Slider label="detail amp" min={0} max={20} step={0.5}
            value={params.detailAmp} onChange={(v) => update("detailAmp", v)} />
        </Section>

        <Section title="Mountain mask">
          <Slider label="edge0" min={-1} max={1} step={0.02}
            value={params.maskEdge0} onChange={(v) => update("maskEdge0", v)} />
          <Slider label="edge1" min={-1} max={1} step={0.02}
            value={params.maskEdge1} onChange={(v) => update("maskEdge1", v)} />
        </Section>

        <Section title="Domain warp">
          <Toggle label="enabled"
            value={params.warpEnabled} onChange={(v) => update("warpEnabled", v)} />
          <Slider label="strength" min={0} max={300} step={2}
            value={params.warpStrength} onChange={(v) => update("warpStrength", v)} />
          <Slider label="frequency" min={0.0001} max={0.005} step={0.0001}
            value={params.warpFreq} onChange={(v) => update("warpFreq", v)} fixed={4} />
        </Section>

        <Section title="Island shaping">
          <Select label="distance fn" value={params.islandMode}
            options={["none", "square_bump", "euclidean", "radial"]}
            onChange={(v) => update("islandMode", v as IslandMode)} />
          <Slider label="strength" min={0} max={1.5} step={0.05}
            value={params.islandStrength} onChange={(v) => update("islandStrength", v)} />
          <Slider label="map radius" min={100} max={2000} step={50}
            value={params.islandRadius} onChange={(v) => update("islandRadius", v)} />
          <Slider label="edge drop" min={0} max={300} step={5}
            value={params.islandEdgeDrop} onChange={(v) => update("islandEdgeDrop", v)} />
        </Section>

        <Section title="Terraces">
          <Toggle label="enabled"
            value={params.terracesEnabled} onChange={(v) => update("terracesEnabled", v)} />
          <Slider label="levels" min={2} max={32} step={1}
            value={params.terraceLevels} onChange={(v) => update("terraceLevels", v)} />
          <Slider label="band height" min={20} max={300} step={5}
            value={params.terraceBand} onChange={(v) => update("terraceBand", v)} />
          <Slider label="smoothness" min={0} max={1} step={0.05}
            value={params.terraceSmoothness} onChange={(v) => update("terraceSmoothness", v)} />
        </Section>

        <Section title="Render">
          <Select label="material" value={params.renderMode}
            options={["shader", "vertex"]}
            onChange={(v) => update("renderMode", v as RenderMode)} />
          <Select label="shading" value={params.shading}
            options={["flat", "smooth"]}
            onChange={(v) => update("shading", v as ShadingMode)} />
          <Select label="colour" value={params.colorMode}
            options={["whittaker", "biome", "elevation", "slope", "moisture"]}
            onChange={(v) => update("colorMode", v as ColorMode)} />
          {params.renderMode === "shader" && (
            <>
              <Select label="shader vis" value={String(params.shaderVis)}
                options={["0", "1", "2"]}
                onChange={(v) => update("shaderVis", Number(v) as ParamState["shaderVis"])} />
              <Select label="look" value={params.shaderLook}
                options={["", ...Object.keys(SHADER_LOOKS)]}
                onChange={(v) => update("shaderLook", v)} />
              <Select label="surface" value={params.shaderSurface}
                options={["", ...Object.keys(SURFACE_STYLES)]}
                onChange={(v) => update("shaderSurface", v)} />
            </>
          )}
          <Toggle label="wireframe"
            value={params.showWireframe} onChange={(v) => update("showWireframe", v)} />
          <Toggle label="contours (shader)"
            value={params.contoursEnabled} onChange={(v) => update("contoursEnabled", v)} />
          {params.contoursEnabled && (
            <Slider label="contour spacing" min={2} max={50} step={1}
              value={params.contourSpacing} onChange={(v) => update("contourSpacing", v)} />
          )}
        </Section>

        <Section title="Stats">
          <Stat label="vertices" value={stats.verts.toLocaleString()} />
          <Stat label="triangles" value={stats.tris.toLocaleString()} />
          <Stat label="height range" value={`${stats.minH.toFixed(1)} → ${stats.maxH.toFixed(1)} m`} />
          <Stat label="gen time" value={`${totalGenMs.toFixed(1)} ms`} />
        </Section>

        <button className="terrain-reset" onClick={() => setParams(DEFAULTS)}>
          reset defaults
        </button>
      </div>

      <div className="terrain-canvas">
        <Canvas
          camera={{ position: [200, 180, 200], fov: 55, near: 1, far: 5000 }}
          shadows
        >
          <color attach="background" args={[0x0d1117]} />
          <ambientLight intensity={0.45} color={0xb8c8e0} />
          <hemisphereLight args={[0xffe6b8, 0x303030, 0.55]} />
          <directionalLight
            intensity={2.4}
            color={0xffd089}
            position={[120, 200, 80]}
            castShadow
          />
          <TerrainPreview chunks={chunks} params={params} stats={stats} waterLook={params.waterLook} textures={textures} />
          <CameraOrbit />
          <gridHelper args={[2000, 40, 0x303a44, 0x202830]} position={[0, -0.02, 0]} />
        </Canvas>
      </div>
    </div>
  );
}

// ---- Preview meshes -----------------------------------------------------

function TerrainPreview({
  chunks, params, stats, waterLook, textures,
}: {
  chunks: ChunkData[];
  params: ParamState;
  stats: { minH: number; maxH: number };
  waterLook?: WaterLookName;
  textures: TerrainTextureSet | null;
}) {
  const waterSize = useMemo(() => {
    if (chunks.length === 0) return 0;
    const c0 = chunks[0];
    const side = Math.ceil(Math.sqrt(chunks.length));
    return c0.size * side * 1.4;
  }, [chunks]);
  const showWater = stats.minH < 0 && params.renderMode === "shader";

  return (
    <>
      {chunks.map((c) => (
        <ChunkMesh
          key={`${c.cx},${c.cz}`}
          chunk={c}
          params={params}
          heightMin={stats.minH}
          heightMax={stats.maxH}
          textures={textures}
        />
      ))}
      {showWater && waterSize > 0 && (
        <WaterPlane size={waterSize} look={waterLook ?? "clear_lake"} />
      )}
    </>
  );
}

// Animated procedural water plane. Sized to chunk extent, sits at y=0.
// uTime is advanced per frame so waves animate.
function WaterPlane({ size, look }: { size: number; look: WaterLookName }) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  // Build geometry once — flat plane with the `shore` attribute baked
  // to 1.0 (deep everywhere; we don't have a real shoreline in the
  // playground so the foam ring stays off).
  const geom = useMemo(() => {
    const segs = 8;
    const g = new THREE.PlaneGeometry(size, size, segs, segs);
    g.rotateX(-Math.PI / 2);
    const verts = (g.getAttribute("position") as THREE.BufferAttribute).count;
    const shore = new Float32Array(verts).fill(1.0);
    g.setAttribute("shore", new THREE.BufferAttribute(shore, 1));
    return g;
  }, [size]);
  const mat = useMemo(() => {
    return createWaterShaderMaterial({ look });
  }, [look]);
  matRef.current = mat;
  // Advance time on the material every frame.
  useFrame((state) => {
    if (matRef.current) {
      (matRef.current.uniforms.uTime as { value: number }).value =
        state.clock.elapsedTime;
    }
  });
  useEffect(() => () => { mat.dispose(); geom.dispose(); }, [mat, geom]);
  return <mesh geometry={geom} material={mat} renderOrder={1} />;
}

function ChunkMesh({
  chunk, params, heightMin, heightMax, textures,
}: {
  chunk: ChunkData;
  params: ParamState;
  heightMin: number;
  heightMax: number;
  textures: TerrainTextureSet | null;
}) {
  const isShader = params.renderMode === "shader";

  // Geometry — same regardless of material. We attach extra vertex
  // attributes the shader expects (moisture).
  const geom = useMemo(() => {
    const g = createTerrainGeometry(chunk);
    if (params.shading === "flat") g.computeVertexNormals();
    g.setAttribute("moisture", new THREE.BufferAttribute(chunk.moisture, 1));
    if (!isShader) {
      // Vertex-color path: bake colors per the chosen colour mode.
      const colors = new Float32Array(chunk.heights.length * 3);
      const tmp = new THREE.Color();
      const palette = (params.colorMode === "whittaker")
        ? WHITTAKER_COLORS as Record<number, number>
        : DEFAULT_BIOME_COLORS as Record<number, number>;
      for (let i = 0; i < chunk.heights.length; i++) {
        if (params.colorMode === "biome") {
          tmp.setHex(palette[chunk.biomes[i]] ?? 0x808080);
        } else if (params.colorMode === "whittaker") {
          // Use Whittaker chart on (heightNorm, moisture).
          const hN = (chunk.heights[i] - heightMin) / Math.max(0.001, heightMax - heightMin);
          const id = whittakerBiome(Math.max(0, Math.min(1, hN)), chunk.moisture[i], DEFAULT_WHITTAKER_THRESHOLDS);
          tmp.setHex(palette[id] ?? 0x808080);
        } else if (params.colorMode === "elevation") {
          const t = (chunk.heights[i] - heightMin) / Math.max(0.001, heightMax - heightMin);
          tmp.setHSL(0.62 - t * 0.62, 0.55, 0.30 + t * 0.45);
        } else if (params.colorMode === "moisture") {
          const m = chunk.moisture[i];
          tmp.setHSL(0.10 - m * 0.55 + 0.55, 0.5, 0.35 + m * 0.30);
        } else {
          // slope
          const ny = chunk.normals[i * 3 + 1];
          const slope = Math.acos(Math.max(0, Math.min(1, ny))) / (Math.PI / 2);
          tmp.setHSL(0.30 - slope * 0.20, 0.50, 0.60 - slope * 0.40);
        }
        colors[i * 3    ] = tmp.r;
        colors[i * 3 + 1] = tmp.g;
        colors[i * 3 + 2] = tmp.b;
      }
      g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    }
    return g;
    // Avoid unused Biome.
    void Biome;
  }, [chunk, params.shading, params.colorMode, isShader, heightMin, heightMax]);

  // Shader material — built whenever the visual preset (look) changes.
  // Lighter param changes (heights, vis mode) reach in and update
  // individual uniforms below; uCameraPos + uTime are advanced per
  // frame in CameraSync (CRITICAL — without this, fog and animation
  // are stuck on stale state and the scene white-outs).
  const shaderMat = useMemo(() => {
    if (!isShader) return null;
    return createTerrainShaderMaterial({
      look: (params.shaderLook || undefined) as ShaderLookName | undefined,
      surface: (params.shaderSurface || undefined) as SurfaceStyleName | undefined,
      heightMin, heightMax,
      visMode: params.shaderVis as 0 | 1 | 2 | undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShader, params.shaderLook, params.shaderSurface]);
  useEffect(() => {
    if (!shaderMat) return;
    const u = shaderMat.uniforms as Record<string, { value: number | THREE.Color | THREE.Vector3 }>;
    (u.uHeightMin as { value: number }).value = heightMin;
    (u.uHeightMax as { value: number }).value = heightMax;
    (u.uVisMode as { value: number }).value = params.shaderVis;
    shaderMat.wireframe = params.showWireframe;
    shaderMat.needsUpdate = true;
  }, [shaderMat, heightMin, heightMax, params.shaderVis, params.showWireframe]);
  // Per-frame: camera position + time. THIS IS WHAT THE FOG NEEDS.
  useFrame((state) => {
    if (!shaderMat) return;
    const u = shaderMat.uniforms as Record<string, { value: number | THREE.Vector3 }>;
    (u.uCameraPos as { value: THREE.Vector3 }).value.copy(state.camera.position);
    (u.uTime as { value: number }).value = state.clock.elapsedTime;
  });
  // Bind Poly Haven textures into the material once both are ready.
  useEffect(() => {
    if (shaderMat && textures) bindTerrainTextures(shaderMat, textures);
  }, [shaderMat, textures]);
  useEffect(() => () => { shaderMat?.dispose(); }, [shaderMat]);

  if (isShader && shaderMat) {
    return <mesh geometry={geom} material={shaderMat} receiveShadow />;
  }
  return (
    <mesh geometry={geom} receiveShadow>
      <meshStandardMaterial
        vertexColors
        flatShading={params.shading === "flat"}
        wireframe={params.showWireframe}
        roughness={1}
        metalness={0}
      />
    </mesh>
  );
}

// ---- Orbit camera (no extra dep) ---------------------------------------

function CameraOrbit() {
  const { camera, gl } = useThree();
  const target = useRef(new THREE.Vector3(0, 0, 0));
  const sph = useRef({ r: 350, theta: Math.PI / 4, phi: Math.PI / 4 });
  const dragging = useRef<null | { x: number; y: number; mode: "rotate" | "pan" }>(null);

  useEffect(() => {
    const dom = gl.domElement;
    const onDown = (e: PointerEvent) => {
      dragging.current = {
        x: e.clientX, y: e.clientY,
        mode: e.button === 2 || e.shiftKey ? "pan" : "rotate",
      };
      dom.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging.current) return;
      const dx = e.clientX - dragging.current.x;
      const dy = e.clientY - dragging.current.y;
      dragging.current.x = e.clientX;
      dragging.current.y = e.clientY;
      if (dragging.current.mode === "rotate") {
        sph.current.theta -= dx * 0.005;
        sph.current.phi = Math.max(0.05, Math.min(Math.PI / 2 - 0.05, sph.current.phi - dy * 0.005));
      } else {
        const right = new THREE.Vector3(Math.cos(sph.current.theta), 0, -Math.sin(sph.current.theta));
        const fwd = new THREE.Vector3(-Math.sin(sph.current.theta), 0, -Math.cos(sph.current.theta));
        target.current.addScaledVector(right, -dx * sph.current.r * 0.0015);
        target.current.addScaledVector(fwd, dy * sph.current.r * 0.0015);
      }
    };
    const onUp = (e: PointerEvent) => {
      dragging.current = null;
      try { dom.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    const onWheel = (e: WheelEvent) => {
      sph.current.r = Math.max(20, Math.min(2000, sph.current.r * Math.exp(e.deltaY * 0.001)));
      e.preventDefault();
    };
    const onContext = (e: Event) => e.preventDefault();
    dom.addEventListener("pointerdown", onDown);
    dom.addEventListener("pointermove", onMove);
    dom.addEventListener("pointerup", onUp);
    dom.addEventListener("pointercancel", onUp);
    dom.addEventListener("wheel", onWheel, { passive: false });
    dom.addEventListener("contextmenu", onContext);
    return () => {
      dom.removeEventListener("pointerdown", onDown);
      dom.removeEventListener("pointermove", onMove);
      dom.removeEventListener("pointerup", onUp);
      dom.removeEventListener("pointercancel", onUp);
      dom.removeEventListener("wheel", onWheel);
      dom.removeEventListener("contextmenu", onContext);
    };
  }, [gl]);

  useFrame(() => {
    const { r, theta, phi } = sph.current;
    camera.position.set(
      target.current.x + r * Math.cos(phi) * Math.sin(theta),
      target.current.y + r * Math.sin(phi),
      target.current.z + r * Math.cos(phi) * Math.cos(theta),
    );
    camera.lookAt(target.current);
  });
  return null;
}

// ---- UI primitives -----------------------------------------------------

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="terrain-section">
      <div className="terrain-section-title">{title}</div>
      {children}
    </div>
  );
}

function Slider({ label, min, max, step, value, onChange, fixed }: {
  label: string; min: number; max: number; step: number;
  value: number; onChange: (v: number) => void; fixed?: number;
}) {
  return (
    <div className="terrain-row">
      <div className="terrain-label">{label}</div>
      <input
        type="range"
        min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <div className="terrain-value">{fixed != null ? value.toFixed(fixed) : value}</div>
    </div>
  );
}

function Toggle({ label, value, onChange }: {
  label: string; value: boolean; onChange: (v: boolean) => void;
}) {
  return (
    <div className="terrain-row">
      <div className="terrain-label">{label}</div>
      <input
        type="checkbox"
        checked={value}
        onChange={(e) => onChange(e.target.checked)}
        className="terrain-toggle"
      />
      <div className="terrain-value">{value ? "on" : "off"}</div>
    </div>
  );
}

function Select({ label, value, options, onChange }: {
  label: string; value: string; options: string[]; onChange: (v: string) => void;
}) {
  return (
    <div className="terrain-row">
      <div className="terrain-label">{label}</div>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="terrain-row terrain-stat">
      <div className="terrain-label">{label}</div>
      <div className="terrain-value terrain-stat-value">{value}</div>
    </div>
  );
}
