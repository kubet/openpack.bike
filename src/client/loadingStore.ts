// Loading store: tracks every gate the boot overlay waits on so we can
// show real progress and only fade out once the world is genuinely
// renderable.
//
// Three independent signals feed it:
//   1. assetProgress — drei's useProgress (THREE.DefaultLoadingManager).
//      Covers GLTF + textures + Poly Haven HDRI.
//   2. terrainProgress — emitted by ChunkedTerrain as the initial ring of
//      chunks around the camera finalises on the main thread.
//   3. framesRendered — bumped by an in-Canvas hook each useFrame, so we
//      can hold the overlay until at least a couple of real frames have
//      gone through after the Suspense boundary resolved.
//
// `ready` flips true only when all three are done. The overlay multiplies
// the three into a single 0–1 bar.

import { create } from "zustand";
import { needsRideSetup } from "./firstRide";
import { debugParam } from "./debugTools";

interface LoadingState {
  assetProgress: number;       // 0..1 from drei useProgress
  assetsDone: boolean;         // useProgress.active flipped false at least once after work
  hasAssetWork: boolean;       // any item ever went through the manager (avoid 0/0 = NaN)
  // terrainExpected: null = unknown yet, true = a chunked-world map mounted,
  // false = legacy / no-world map (Ground.tsx covers it; nothing to gate on).
  terrainExpected: boolean | null;
  terrainNeeded: number;       // chunks expected in initial ring
  terrainReady: number;        // chunks finalised in initial ring
  terrainError: string | null;
  setTerrainError: (error:string|null)=>void;
  framesRendered: number;      // bumped each frame from inside the Canvas
  /** perf: every shader program the loaded scene can need is linked (scene/shaderWarmup.ts),
   *  so no first sight during the ride blocks a frame on a compile. */
  shadersWarm: boolean;
  /** The simple mode: a ride without the 3D world, nothing to load. */
  bare: boolean;
  /** The first ride's setup is up on the loading screen: the ride waits for it, loaded or not. */
  setupOpen: boolean;
  closeSetup: () => void;
  setShadersWarm: (warm: boolean) => void;
  setAssets: (p: { progress: number; active: boolean; total: number }) => void;
  setTerrainExpected: (expected: boolean) => void;
  setTerrainTarget: (count: number) => void;
  bumpTerrainReady: () => void;
  bumpFrame: () => void;
  reset: () => void;
}

export const useLoading = create<LoadingState>((set) => ({
  assetProgress: 0,
  assetsDone: false,
  hasAssetWork: false,
  terrainExpected: null,
  terrainNeeded: 0,
  terrainReady: 0,
  terrainError:null,
  setTerrainError:error=>set({terrainError:error}),
  framesRendered: 0,
  shadersWarm: false,
  setShadersWarm: (warm) => set({ shadersWarm: warm }),
  bare: false,
  setupOpen: needsRideSetup(),
  closeSetup: () => set({ setupOpen: false }),
  setAssets: ({ progress, active, total }) =>
    set((s) => ({
      assetProgress: total > 0 ? Math.min(1, progress / 100) : s.assetProgress,
      hasAssetWork: s.hasAssetWork || total > 0,
      // Once any work was seen, treat "no longer active" as done.
      assetsDone: (s.hasAssetWork || total > 0) && !active,
    })),
  setTerrainExpected: (expected) =>
    set((s) => ({
      terrainExpected: expected,
      // Switching to "not expected" satisfies the gate trivially.
      terrainNeeded: expected ? s.terrainNeeded : 0,
      terrainReady: expected ? s.terrainReady : 0,
    })),
  setTerrainTarget: (count) =>
    set({ terrainNeeded: Math.max(1, count), terrainReady: 0 }),
  bumpTerrainReady: () =>
    set((s) => ({ terrainReady: Math.min(s.terrainNeeded || 1, s.terrainReady + 1) })),
  bumpFrame: () => set((s) => ({ framesRendered: s.framesRendered + 1 })),
  reset: () =>
    set({
      assetProgress: 0,
      assetsDone: false,
      hasAssetWork: false,
      terrainExpected: null,
      terrainNeeded: 0,
      terrainReady: 0,
      terrainError:null,
      framesRendered: 0,
      shadersWarm: false,
      setupOpen: needsRideSetup(),
    }),
}));

// Derived selectors. Components subscribe via useLoading(selectReady) etc.
// so they only re-render when the boolean / number they care about flips.

export function selectTerrainFraction(s: LoadingState): number {
  if (s.terrainExpected === false) return 1;
  if (s.terrainExpected === null || s.terrainNeeded === 0) return 0;
  return Math.min(1, s.terrainReady / s.terrainNeeded);
}

export function selectAssetsFraction(s: LoadingState): number {
  // If no work was ever queued, treat as instantly done (e.g. everything
  // was cached on warm reload).
  if (!s.hasAssetWork) return s.assetsDone ? 1 : 0;
  return s.assetProgress;
}

export function selectOverallProgress(s: LoadingState): number {
  // Weight: assets 55%, terrain 35%, frame settle 10%.
  const a = selectAssetsFraction(s);
  const t = selectTerrainFraction(s);
  const f = Math.min(1, s.framesRendered / 2);
  return Math.min(1, a * 0.55 + t * 0.35 + f * 0.10);
}

/** Everything is loaded and drawn; only the shader warm-up (started by this) remains. */
export function selectContentReady(s: LoadingState): boolean {
  // Assets gate: only require this once at least one item has gone through
  // the manager. On a fully warm cache useProgress never fires, so we'd
  // hang otherwise — but in that case Suspense resolves instantly too,
  // and the frame counter will tick over.
  const assetsOk = s.hasAssetWork ? s.assetsDone : true;
  const terrainOk =
    s.terrainExpected === false ||
    (s.terrainExpected === true && s.terrainNeeded > 0 && s.terrainReady >= s.terrainNeeded);
  const framesOk = s.framesRendered >= 2;
  return assetsOk && terrainOk && framesOk && !s.terrainError;
}

/** The world is loaded and drawn, its shaders compiled. */
export function selectWorldReady(s: LoadingState): boolean {
  return s.bare || (selectContentReady(s) && s.shadersWarm);
}

/** The ride is shown: the world is ready and the first ride's setup, if any, is done. */
export function selectReady(s: LoadingState): boolean {
  return selectWorldReady(s) && !s.setupOpen;
}

// Profile mode: the gates' state from outside the page, to time a load (`bin/`-style scripts).
if (typeof window !== "undefined" && debugParam("profile")) {
  (window as unknown as { __openpackLoading: () => LoadingState }).__openpackLoading = () => useLoading.getState();
}
