// Ghost riders — translucent riders you race: your lap record on the lap under way (`GhostRider`)
// and your last saved ride on this route at the same second of the ride clock (`RideGhost`).
// Both use the rider's own model with a ghost material; the pause menu turns them off.

import { useRef, useMemo, useEffect, useCallback } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import { OverheadTag, TAG_HEIGHT, paintTag } from "./OverheadTags";
import type { TrackPath } from "../track";
import { getMap } from "../mapClient";
import { CYCLIST_GLTF_URL, buildCyclistInstance } from "./cyclistModel";
import { CyclistAnimator } from "./cyclistAnimation";
import { useGame, liveRef } from "../store";
import { applyCyclistAppearance } from "./cyclistAppearance";
import { useAppearanceTextures } from "./useAppearanceTextures";
import {ridingHeight} from "./riderSurface";
import { routeStation } from "@shared/routeCurve";
import { useBikeAppearance } from "./useBikeAppearance";
import { warmScene } from "./shaderWarmup";

/** The ghost is drawn only this close to the camera (m), like other riders. */
const GHOST_DRAW_DISTANCE = 450;

/** Where a ghost is this frame (station, m; speed, m/s), or null: hidden. */
type GhostAt = () => { s: number; v: number } | null;

/** Your personal best on this route, ridden alongside the lap under way (see liveRef.lapStartedAt). */
export function GhostRider({ track }: { track: TrackPath }) {
  const pbKey = useMemo(() => { const map = getMap(); return `op:pb:${map.meta.routeId ?? map.meta.name}`; }, []);
  // The PB is read again whenever a lap is completed: a new one shows from the next lap on.
  const pb = useRef({ lapsDone: -1, ms: 0 });
  const at = useCallback<GhostAt>(() => {
    if (pb.current.lapsDone !== liveRef.lapsDone) pb.current = { lapsDone: liveRef.lapsDone, ms: parseInt(localStorage.getItem(pbKey) ?? "0", 10) || 0 };
    const pbLapTime = pb.current.ms, started = liveRef.lapStartedAt;
    // No PB yet, the lap not started, or a continued ride's partial lap: nothing to ride against.
    if (pbLapTime === 0 || started === null || liveRef.lapPartial) return null;
    // (On the ride clock, as the lap's start is: page time ran it ahead by every pause and the load.)
    const progress = (liveRef.rideClock - started) / pbLapTime;
    if (!track.closed && progress >= 1) return null;
    // It wraps round the loop when it finishes.
    return { s: routeStation(progress * track.length, track.length, track.closed), v: track.length / (pbLapTime / 1000) };
  }, [pbKey, track]);
  // perf: mounted (hidden) before there is a PB, so its translucent programs link with the rest
  // of the scene behind the loading screen instead of at the lap line.
  return <Ghost track={track} at={at} tint={0x00aaff} label={() => "PB"} tone="ghost-best" />;
}

/** A ride raced as a ghost at this second of the ride clock: your last ride saved on this route, or
 *  the ride recorded in the route's file (or a ride file chosen to race here). The ride steps where
 *  it is (`useRideGhost`, rideGhostLive.ts); this draws it there. */
export function RideGhost({ track }: { track: TrackPath }) {
  const at = useCallback<GhostAt>(() => liveRef.ghostS === null ? null : { s: liveRef.ghostS, v: liveRef.ghostV }, []);
  return <Ghost track={track} at={at} tint={0xffa033} label={() => (liveRef.ghostLabel || "Ghost").toUpperCase()} tone="ghost-ride" />;
}

/** A translucent rider at `at()`, in `tint`, with whose ride it is over its head. */
function Ghost({ track, at, tint, label, tone }: { track: TrackPath; at: GhostAt; tint: number; label: () => string; tone: "ghost-best" | "ghost-ride" }) {
  const gltf = useGLTF(CYCLIST_GLTF_URL) as unknown as {
    scene: THREE.Group;
    animations: THREE.AnimationClip[];
  };
  const instance = useMemo(() => {
    const inst = buildCyclistInstance(gltf.scene);
    for (const m of inst.allMaterials) {
      m.transparent = true;
      m.opacity = 0.35;
      m.emissive = new THREE.Color(tint);
      m.emissiveIntensity = 0.3;
      m.depthWrite = false;
      // perf: one pass for a two-sided translucent material; without it three.js draws each part
      // twice and resolves its program twice, every frame.
      m.forceSinglePass = true;
    }
    // A see-through rider casts no solid shadow.
    inst.wrapper.traverse((o) => { o.castShadow = false; });
    return inst;
  }, [gltf.scene, tint]);
  const appearance = useGame((state) => state.myAppearance);
  const bikeAppearance=useGame(state=>state.myBikeAppearance);
  const show = useGame((state) => state.ghostChoice !== "off");
  useBikeAppearance(instance,bikeAppearance);
  const appearanceTextures = useAppearanceTextures();
  useEffect(() => applyCyclistAppearance(instance, appearance, appearanceTextures), [instance, appearance, appearanceTextures]);
  const animatorRef = useRef<CyclistAnimator | null>(null);

  useEffect(() => {
    const animator = new CyclistAnimator(instance.wrapper, gltf.animations, { wheelRadius: instance.wheelRadius });
    animatorRef.current = animator;
    return () => {
      animator.dispose();
      animatorRef.current = null;
    };
  }, [instance, gltf.animations]);
  useEffect(() => () => instance.allMaterials.forEach((material) => material.dispose()), [instance]);

  const ref = useRef<THREE.Group>(null), tagRef = useRef<HTMLSpanElement | null>(null);
  // perf: the ghost's translucent materials are new programs (two passes each); it shows once
  // they are linked off-frame instead of stalling the lap it appears on.
  const { gl, scene, camera } = useThree();
  const linked = useRef(false);
  useEffect(() => {
    let live = true; linked.current = false;
    if (ref.current) void warmScene(gl, ref.current, camera, scene).then(() => { if (live) linked.current = true; });
    return () => { live = false; };
  }, [instance, gl, scene, camera]);

  useFrame(({ camera }, dt) => {
    const where = show ? at() : null;
    if (!ref.current) return;
    if (!where) { ref.current.visible = false; paintTag(tagRef.current, null); return; }
    track.positionAt(GHOST_POS, where.s);
    ref.current.visible = linked.current && GHOST_POS.distanceTo(camera.position) < GHOST_DRAW_DISTANCE;
    paintTag(tagRef.current, ref.current.visible ? label() : null);
    if (!ref.current.visible) return;
    track.tangentAt(GHOST_TAN, where.s);
    // No power on record: seated, and in the drops on fast descents.
    animatorRef.current?.update(dt, { speedMps: where.v, gradePct: 100 * GHOST_TAN.y / (Math.hypot(GHOST_TAN.x, GHOST_TAN.z) || 1) });
    ref.current.position.copy(GHOST_POS);
    ref.current.position.y = ridingHeight(track,where.s,GHOST_POS.x,GHOST_POS.z,GHOST_POS.y);

    const base=instance.frontAxleOffset*2;track.positionAt(GHOST_REAR,where.s-base);
    const rearY=ridingHeight(track,where.s-base,GHOST_POS.x-GHOST_TAN.x*base,GHOST_POS.z-GHOST_TAN.z*base,GHOST_REAR.y);
    ref.current.rotation.set(-Math.atan2(ref.current.position.y-rearY,base*Math.hypot(GHOST_TAN.x,GHOST_TAN.z)),Math.atan2(GHOST_TAN.x,GHOST_TAN.z),0,"YXZ");
   }, -1);

  return (
    <group ref={ref} visible={false}>
      <group position={[0,0,-instance.frontAxleOffset]}><primitive object={instance.wrapper} dispose={null} /></group>
      <group position={[0, TAG_HEIGHT, 0]}><OverheadTag tagRef={tagRef} tone={tone} /></group>
    </group>
  );
}

const GHOST_POS = new THREE.Vector3();
const GHOST_TAN = new THREE.Vector3();
const GHOST_REAR = new THREE.Vector3();
