// Ride page (/play?map=…): full-screen R3F canvas + DOM HUD overlay.
// Route choice, rider and setup live on the landing page (/). The map is
// guaranteed loaded by the time the game mounts (see main.tsx).

import { mapTitle, weatherLabel } from "../world/routeList";
import { Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fmtDistance, useUnits } from "../units";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { drawAboutCamera } from "../scene/renderOrigin";
import { CREDITS_PAGE, mapCredit } from "../mapCredit";
import { useProgress } from "@react-three/drei";
import { Game } from "../scene/Game";
import { Effects } from "../scene/Effects";
import { Hud } from "../ui/Hud";
import { getMap } from "../mapClient";
import {
  useLoading,
  selectReady,
  selectWorldReady,
  selectOverallProgress,
  selectAssetsFraction,
  selectTerrainFraction,
} from "../loadingStore";
import type { MapData } from "@shared/mapFormat";
import { AdaptiveResolution } from "../scene/AdaptiveResolution";
import { useFrameCap, useRenderQuality, useSimpleRide } from "../renderQuality";
import { useRideEngine } from "../scene/rideEngine";
import { Minimap } from "../ui/Minimap";
import { FrameCap } from "../scene/FrameCap";
import {focusRideCanvas,TOUCH_ONLY} from "../input";
import { useScreenAwake } from "../screenAwake";
import { applyRideSun } from "../scene/rideSun";
import { Onboarding } from "../ui/Onboarding";

export function Play() {
  return <PlayRide />;
}

// Wraps the in-game Canvas + HUD with a DOM-side GTA-style loading
// overlay. Holds until three gates are satisfied (see loadingStore):
//   1. Suspense boundary resolves (GLTF, textures, HDRI).
//   2. The initial 3×3 ring of terrain chunks finalises on the main
//      thread (otherwise the fade catches an empty horizon).
//   3. A couple of useFrame ticks have elapsed so the GPU has actually
//      pushed real pixels.
function PlayRide() {
  // Reset on mount — otherwise navigating /play → /play with a
  // different ?map carries over stale state from the previous ride.
  const resetLoading = useLoading((s) => s.reset);
  useEffect(() => {
    resetLoading();
  }, [resetLoading]);

  // The ride itself (connection, physics, trainer, recording): here, so the 3D can come and go.
  const engine = useRideEngine();
  useScreenAwake();
  // Simple: no 3D at all, the map and the numbers.
  const simple = useSimpleRide();
  useEffect(() => { useLoading.setState({ bare: simple }); }, [simple]);
  const ready = useLoading(selectReady), setupOpen = useLoading((s) => s.setupOpen);
  // The render scale is owned by AdaptiveResolution (quality mode, GPU load). Passing it here
  // keeps a re-render of this component from resetting the canvas to its initial range.
  const renderScale = useRenderQuality((s) => s.scale);
  // Light (or Auto on a weak device or low battery): a steady 30 fps, driven by FrameCap.
  const cap = useFrameCap();
  // The ride may aim the sun at its recorded time; other pages get the default back.
  useEffect(() => () => applyRideSun(null), []);
  useEffect(()=>{if(ready)focusRideCanvas();},[ready]);
  return (
    <div className="play-root" data-simple={simple}>
      {simple ? <SimpleView /> : <Canvas
        className="r3f-canvas"
        shadows
        // `flat` disables R3F's default ACES tone mapping on the renderer so
        // the post-process composer in <Effects /> is the single source of
        // truth for tone mapping (AgX).
        flat
        gl={{ antialias: false, powerPreference: "high-performance" }}
        camera={{ fov: 65, near: 0.1, far: 8000, position: [0, 4, 10] }}
        // Cap retina at 1.5× (AdaptiveResolution picks the scale; see renderScale above).
        dpr={renderScale}
        frameloop={cap ? "demand" : "always"}
      >
        <color attach="background" args={[0xdff2ff]} />
        <fog attach="fog" args={[0xbfe0ff, 900, 5500]} />
        <Suspense fallback={<LoadingFallback />}>
          <Game engine={engine} />
        </Suspense>
        <Effects />
        <AdaptiveResolution cap={cap} />
        {cap && <FrameCap fps={cap} />}
        <FrameBumper />
        <DrawAboutCamera />
      </Canvas>}
      <Hud />
      <AssetProgressBridge />
      {(!simple || setupOpen) && <RideLoadingOverlay visible={!ready} world={!simple} />}
    </div>
  );
}

/** The simple mode's view: the road around the rider on a large map, under the HUD. */
function SimpleView() {
  const [side, setSide] = useState(() => Math.min(innerWidth, innerHeight));
  useEffect(() => {
    const resize = () => setSide(Math.min(innerWidth, innerHeight));
    addEventListener("resize", resize);
    return () => removeEventListener("resize", resize);
  }, []);
  return <div className="simple-ride"><Minimap size={Math.round(side * .92)} className="simple-map" /></div>;
}

// Lives outside Canvas. Subscribes to drei's useProgress (a global zustand
// store wired to THREE.DefaultLoadingManager) and mirrors it into the
// loading store so the overlay can show a determinate bar.
function AssetProgressBridge() {
  const { active, loaded, total } = useProgress();
  const setAssets = useLoading((s) => s.setAssets);
  // drei's `progress` restarts at 0 with every batch the loader starts (the scene, then textures,
  // then the HDRI…), so the WORLD ASSETS row fell back to 00% between batches. Count this ride's
  // items instead: the manager's totals only grow, from what it held when the ride page opened.
  const base = useRef(loaded);
  useEffect(() => {
    const done = loaded - base.current, queued = total - base.current;
    setAssets({ progress: queued > 0 ? (done / queued) * 100 : 100, active, total });
  }, [active, loaded, total, setAssets]);
  return null;
}

// Lives inside Canvas. The first few useFrame ticks bump the rendered-
// frame counter in the loading store. We stop after 4 ticks so the
// per-frame zustand write isn't a permanent overhead.
function FrameBumper() {
  const bump = useLoading((s) => s.bumpFrame);
  const countRef = useRef(0);
  useFrame(() => {
    if (countRef.current >= 4) return;
    countRef.current++;
    bump();
  });
  return null;
}

// Lives inside Canvas: each frame is drawn about a render origin near the camera, so a route far
// from the world's origin draws as exactly as one near it (renderOrigin.ts).
function DrawAboutCamera() {
  const scene = useThree(s => s.scene);
  useLayoutEffect(() => drawAboutCamera(scene), [scene]);
  return null;
}

// Route preview and progress, and a first ride's setup beside them; stays mounted for the short
// opacity-only exit. Over the page (in <body>): the setup is a modal, and the page under it inert.
// `world`: there is a 3D world to load (the simple mode has none, and shows the setup alone).
function RideLoadingOverlay({ visible, world }: { visible: boolean; world: boolean }) {
  const [mounted, setMounted] = useState(true);
  const [tipIdx, setTipIdx] = useState(0);
  const progress = useLoading(selectOverallProgress);
  const assetsFrac = useLoading(selectAssetsFraction);
  const terrainFrac = useLoading(selectTerrainFraction);
  const terrainExpected = useLoading((s) => s.terrainExpected);
  const terrainError=useLoading(s=>s.terrainError);
  const assetsDone = useLoading((s) => s.assetsDone);
  const hasAssetWork = useLoading((s) => s.hasAssetWork);
  const terrainReady = useLoading((s) => s.terrainReady);
  const terrainNeeded = useLoading((s) => s.terrainNeeded);
  const setupOpen = useLoading((s) => s.setupOpen), worldReady = useLoading(selectWorldReady);
  // Highest fill each checklist row has shown: a batch of assets queued late lowers the live
  // fraction, and a row running backwards reads as a stall.
  const shown = useRef<Record<string, number>>({});

  // Smoothed bar — the underlying value can land hard (Suspense resolves
  // all-at-once on warm caches). Lerp toward target so the bar feels alive.
  const [smoothed, setSmoothed] = useState(0);
  // One loop for the overlay's life, reading the latest target: restarting it on every progress
  // change (each asset, each chunk) began each run with a zero step, and the bar sat near 0 %.
  const target = useRef(0);
  target.current = visible && !worldReady ? progress : 1;
  useEffect(() => {
    if (!mounted) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      // A frame's timestamp can precede the performance.now() this loop started at: never step back.
      const dt = Math.max(0, Math.min(64, now - last)) / 1000;
      last = now;
      setSmoothed((s) => {
        const k = 1 - Math.exp(-dt * 6); // ~250 ms time constant
        // Assets queued mid-load lower the fraction: the bar holds rather than run backwards.
        return Math.max(s, s + (target.current - s) * k);
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mounted]);

  useEffect(() => {
    if(visible){setMounted(true);return;}
    if (!visible) {
      const id = setTimeout(() => setMounted(false), 200);
      return () => clearTimeout(id);
    }
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    const id = setInterval(() => setTipIdx((i) => (i + 1) % TIPS.length), 3200);
    return () => clearInterval(id);
  }, [visible]);
  if (!mounted) return null;

  // Pull map info — main.tsx pre-loaded it before mounting so this is safe.
  let map: ReturnType<typeof safeGetMap>;
  try { map = safeGetMap(); }
  catch { map = null; }

  // Every row can be complete while the overlay still waits on the last gates (the first frames,
  // shader warm-up): say so, and keep the bar short of 100 % until the ride is really shown.
  // Loaded with the setup still up: the world waits, full, for the rider.
  const finishing = visible && progress >= 0.995;
  const pct = visible && !worldReady ? Math.min(99, Math.round(smoothed * 100)) : Math.round(smoothed * 100);

  // Stage rows feed the checklist. Each row reports its own 0..1 fill.
  // Map is always done (main.tsx blocked the mount on it). Horizon is
  // bundled into the asset gate but we show a separate row so the user
  // sees something tick over while drei resolves the HDRI.
  // Nothing has been queued before the scene starts loading: the asset rows are done once the
  // Suspense-held scene has mounted (its terrain reports in), not merely while the loader is idle.
  const sceneUp = terrainExpected !== null;
  const stages: Array<{ id: string; label: string; frac: number; done: boolean; count?: string }> = [
    { id: "map", label: "ROUTE TELEMETRY", frac: 1, done: true },
    {
      id: "assets",
      label: "WORLD ASSETS",
      frac: assetsFrac,
      done: sceneUp && (assetsDone || !hasAssetWork),
    },
    {
      id: "horizon",
      label: "HORIZON · LIGHTING",
      // Horizon comes in at the tail of asset loading; show it lagging assets.
      frac: Math.max(0, assetsFrac * 1.15 - 0.15),
      done: sceneUp && (assetsDone || !hasAssetWork),
    },
    {
      id: "terrain",
      label: "TERRAIN STREAM",
      frac: terrainFrac,
      done:
        terrainExpected === false ||
        (terrainExpected === true && terrainFrac >= 1),
      // Chunks arrive one at a time and can take seconds each: a count shows the stream moving.
      count: terrainExpected && terrainNeeded > 0 ? `${terrainReady}/${terrainNeeded}` : undefined,
    },
  ];
  // A row once done stays done (a texture queued late dips the live fraction); the bar and the
  // kicker carry what is left.
  for (const s of stages) {
    s.done ||= shown.current[s.id] === 1;
    const at = s.done ? 1 : Math.min(0.99, Math.max(shown.current[s.id] ?? 0, s.frac));
    if (visible) shown.current[s.id] = at;
    s.frac = at;
  }

  return createPortal(
    <div className={"op-loading" + (setupOpen ? " has-setup" : "") + (visible ? "" : " op-loading-out")}>
      {world && <div className="op-loading-content">
        <div className="op-loading-head">
          <span className="op-loading-kicker">
            <span className="op-loading-dot" />
            {!visible ? "ROLLING OUT" : worldReady ? "WORLD READY" : finishing ? "PREPARING GRAPHICS" : "SYNCING WORLD"}
          </span>
          {map && <span className="op-mono op-dim">[ {mapTitle(map, useUnits.getState().units)} ]</span>}
        </div>

        <h1 className="op-loading-title">
          {map ? mapTitle(map, useUnits.getState().units).toUpperCase() : "LOADING"}
        </h1>
        {map && (
          <div className="op-loading-sub">
            <span>{map.meta.realWorld ? "Real world" : map.meta.terrain ? "Real elevation" : ((map.meta.world ?? map.meta.biome) as string).replace("_", " ")}</span>
            <span className="op-dim">·</span>
            <span>{weatherLabel(map.meta.weather as string | undefined)}</span>
            <span className="op-dim">·</span>
            <span className="op-mono">{fmtDistance(map.length, useUnits.getState().units).toUpperCase()}</span>
          </div>
        )}

        <LoadingTrackPreview map={map} />
        {terrainError && <div className="terrain-error" role="alert"><p>{terrainError}</p><button type="button" onClick={()=>window.location.reload()}>Reload world</button><a href="/">Choose a route</a></div>}

        <ul className="op-loading-stages">
          {stages.map((s) => (
            <li
              key={s.id}
              className={
                "op-loading-stage" +
                (s.done ? " is-done" : s.frac > 0 ? " is-active" : "")
              }
            >
              <span className="op-loading-stage-mark" aria-hidden>
                {s.done ? "●" : "○"}
              </span>
              <span className="op-loading-stage-label">{s.label}</span>
              <span className="op-loading-stage-pct op-mono">
                {s.done ? "OK" : s.count ?? `${Math.round(s.frac * 100).toString().padStart(2, "0")}%`}
              </span>
              <span
                className="op-loading-stage-bar"
                style={{ ["--f" as string]: `${Math.round(s.frac * 100)}%` }}
              />
            </li>
          ))}
        </ul>
        {map && mapCredit(map) && <a className="op-loading-credit" href={CREDITS_PAGE} target="_blank" rel="noreferrer">{mapCredit(map)}</a>}

        <div className="op-loading-tip op-mono">
          <span className="op-dim">TIP ·</span>
          <span key={tipIdx} className="op-loading-tip-text">
            {TIPS[tipIdx]}
          </span>
        </div>

        <div className="op-loading-progress">
          <span
            className="op-loading-progress-fill is-determinate"
            style={{ width: `${pct}%` }}
          />
          <span className="op-loading-progress-pct op-mono">{pct.toString().padStart(3, "0")}%</span>
        </div>
      </div>}
      {setupOpen && <Onboarding worldReady={worldReady} pct={pct} />}
    </div>,
    document.body,
  );
}

// Each one true as the ride is (the draft's number as the home page says it; the keyboard is for
// play: races and boards count a trainer's or power meter's watts).
const RIDE_TIPS = [
  "HOLD W TO PEDAL · A/D TO STEER · SPACE TO BRAKE · ESC PAUSES",
  "SIT ON A WHEEL: THE DRAFT SAVES UP TO 40 % OF YOUR POWER",
  "ON A CLIMB IT IS WATTS PER KILO: EVERYONE RIDES THE SAME BIKE",
  "TAILWINDS BOOST SPEED · HEADWINDS COST WATTS",
  "PAIR A SMART TRAINER OR POWER METER IN ESC: RACES AND BOARDS COUNT ITS WATTS",
];
// Key tips mean nothing on a touch screen: it has its own buttons.
const TIPS = TOUCH_ONLY ? ["TAP PEDAL TO RIDE · HOLD ATTACK TO SURGE · HOLD BRAKE TO SLOW", ...RIDE_TIPS.filter((tip) => !/HOLD W|ESC/.test(tip))] : RIDE_TIPS;

function safeGetMap(): MapData | null {
  // The map cache is populated by main.tsx before /play?map= mounts,
  // so getMap() should succeed. Guard anyway.
  try { return getMap(); } catch { return null; }
}

// "proc_alpine_8" → "PROC ALPINE 8"

// A sharp, static route outline at the canvas's actual pixel resolution.
function LoadingTrackPreview({ map }: { map: ReturnType<typeof safeGetMap> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const draw = () => {
      // Height from CSS: short (landscape phone) screens get a shorter preview.
      const w = canvas.clientWidth || 560, H = canvas.clientHeight || 300;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, H);
      // faint radar grid
      ctx.strokeStyle = "rgba(255,255,255,0.035)";
      ctx.lineWidth = 1;
      const G = 36;
      for (let x = (w / 2) % G; x < w; x += G) {
        ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke();
      }
      for (let y = (H / 2) % G; y < H; y += G) {
        ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke();
      }
      ctx.strokeStyle = "rgba(240,201,58,0.08)";
      ctx.beginPath(); ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(w, H / 2); ctx.stroke();

      const pts = (map as { controlPoints?: Array<{ x: number; z: number }> })?.controlPoints;
      if (!pts?.length) return;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      }
      const pad = Math.min(30, H * .16);
      const sx = (w - pad * 2) / Math.max(1, maxX - minX);
      const sz = (H - pad * 2) / Math.max(1, maxZ - minZ);
      const scale = Math.min(sx, sz);
      const cx = (w - pad * 2 - (maxX - minX) * scale) / 2;
      const cz = (H - pad * 2 - (maxZ - minZ) * scale) / 2;
      const projected = pts.map((p) => ({
        x: pad + (p.x - minX) * scale + cx,
        y: pad + (p.z - minZ) * scale + cz,
      }));
      // Only loops close: a point-to-point route drawn back to its start reads as a loop.
      const closed = (map as { closed?: boolean } | null)?.closed !== false;
      if (closed) projected.push(projected[0]);

      const trace = () => {
        ctx.beginPath();
        ctx.moveTo(projected[0].x, projected[0].y);
        for (let i = 1; i < projected.length; i++) ctx.lineTo(projected[i].x, projected[i].y);
      };
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      trace();
      ctx.strokeStyle = "#f0c93a";
      ctx.lineWidth = 2.2;
      ctx.stroke();

      // Start marker.
      const s = projected[0];
      ctx.beginPath();
      ctx.arc(s.x, s.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = "#f0c93a";
      ctx.fill();

      ctx.fillStyle = "rgba(230, 237, 243, 0.85)";
      ctx.font = "bold 10px 'JetBrains Mono', monospace";
      // A label to the right of its marker, or to the left where the route runs to the right edge.
      const label = (text: string, x: number, y: number) => {
        const left = x + 11 + ctx.measureText(text).width > w - 4;
        ctx.textAlign = left ? "right" : "left";
        ctx.fillText(text, left ? x - 11 : x + 11, y + 3);
      };
      label("START", s.x, s.y);
      if (!closed) {
        const f = projected[projected.length - 1];
        ctx.fillStyle = "#f0c93a";
        ctx.fillRect(f.x - 3.5, f.y - 3.5, 7, 7);
        ctx.fillStyle = "rgba(230, 237, 243, 0.85)";
        label("FINISH", f.x, f.y);
      }

      if (map) {
        ctx.fillStyle = "rgba(240, 201, 58, 0.95)";
        ctx.font = "400 22px 'Bebas Neue', 'Inter', sans-serif";
        ctx.textAlign = "right";
        ctx.fillText(fmtDistance((map as { length: number }).length, useUnits.getState().units, 1).toUpperCase(), w - 16, H - 16);
      }
    };
    // Redrawn at the size it is laid out at: the window's, and the card's as the setup beside it closes.
    const resized = new ResizeObserver(() => draw());
    resized.observe(canvas);
    return () => resized.disconnect();
  }, [map]);
  return <canvas ref={ref} className="op-loading-canvas" role="img" aria-label="Route map" />;
}

function LoadingFallback() {
  return (
    <>
      <ambientLight intensity={0.8} />
      <directionalLight position={[10, 10, 5]} intensity={1.4} />
    </>
  );
}
