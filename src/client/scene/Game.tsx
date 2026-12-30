// The ride in 3D: the world, the chase camera and every rider, drawn from the ride engine
// (useRideEngine), which this scene steps once a frame.

import { useEffect } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { useLoading, selectContentReady } from "../loadingStore";
import { warmScene } from "./shaderWarmup";
import { logEvent } from "../perfTrace";
import { Rider } from "./Rider";
import { ChaseCamera } from "./ChaseCamera";
import { World } from "./World";
import { GhostRider, RideGhost } from "./GhostRider";
import { DebugPerfStats } from "./DebugPerfStats";
import type { RideEngine } from "./rideEngine";
import { photoFrame, photoSource, photoWanted } from "../ridePhotos";
import { useGame } from "../store";
import { jerseyKit } from "@shared/appearance";

/** The ride engine lives on the ride page, so the 3D scene can come and go (the simple mode) while
 *  the ride, its connection and its recording carry on. */
export function Game({ engine }: { engine: RideEngine }) {
  const { track, myStateRef, peersRef, stepRef, myAppearance, myBikeAppearance } = engine, myJersey = useGame(s => s.myJersey);
  // Per frame: the ride's step (prediction, trainer, laps, peers' interpolation) before drawing.
  useFrame(() => stepRef.current(), -10);

  const peersForRender = Array.from(peersRef.current.values());

  return (
    <>
      <World track={track} />
      <ChaseCamera track={track} state={myStateRef.current} />
      <Rider appearance={jerseyKit(myAppearance, myJersey)} bikeAppearance={myBikeAppearance} state={myStateRef.current} track={track} isLocal />
      <GhostRider track={track} />
      <RideGhost track={track} />
      {peersForRender.map((p) => (
        <Rider key={p.id} appearance={jerseyKit(p.appearance, p.jersey)} bikeAppearance={p.bikeAppearance} state={p.state} track={track} seed={p.id} />
      ))}
      <DebugPerfStats />
      <ShaderWarmup />
      <PhotoTaker />
    </>
  );
}

/** perf: once the ride has loaded, link every program its scene can need (far or hidden parts
 *  such as bridges, both passes of transparent two-sided materials, the shadow-depth variant of
 *  every caster) before the loading screen lifts, so no first sight blocks a frame while riding.
 *  A slow compiler holds the ride WARMUP_CAP_MS at most; the rest links in the background. */
const WARMUP_CAP_MS = 10000;
function ShaderWarmup() {
  const content = useLoading(selectContentReady), { gl, scene, camera } = useThree();
  useEffect(() => {
    if (!content || useLoading.getState().shadersWarm) return;
    let live = true;
    const started = performance.now(), done = (label: string) => () => { if (!live || useLoading.getState().shadersWarm) return; logEvent(label, performance.now() - started); useLoading.getState().setShadersWarm(true); };
    const cap = setTimeout(done("shader-warmup-capped"), WARMUP_CAP_MS);
    void warmScene(gl, scene, camera, scene).then(done("shader-warmup"));
    return () => { live = false; clearTimeout(cap); };
  }, [content, gl, scene, camera]);
  return null;
}

/** Ride photos (ridePhotos.ts): asked for one, draw a frame and copy it once it's drawn. The copy runs
 *  as a microtask queued before the frame's render, so it runs after the whole frame (post-processing
 *  included) and before the browser presents and clears the canvas. */
function PhotoTaker() {
  const { gl, invalidate } = useThree();
  useEffect(() => { photoSource(() => invalidate()); return () => photoSource(null); }, [invalidate]);
  useFrame(() => { if (photoWanted()) queueMicrotask(() => photoFrame(gl.domElement)); });
  return null;
}
