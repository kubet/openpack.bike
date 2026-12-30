// Rider: GLTF cyclist clone with skeletal animation.
// We share the loaded GLTF + animation clips across instances using SkeletonUtils.clone
// (drei's `useGLTF` caches the asset; SkeletonUtils gives us independently-skinned copies).

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useGLTF } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { TrackPath } from "../track";
import { liveRef } from "../store";
import { CYCLIST_GLTF_URL, buildCyclistInstance, RIDER_FRAME_SCALE } from "./cyclistModel";
import { CyclistAnimator } from "./cyclistAnimation";
import type { CyclistAppearance } from "@shared/appearance";
import { applyCyclistAppearance } from "./cyclistAppearance";
import { useAppearanceTextures } from "./useAppearanceTextures";
import {ridingHeight} from "./riderSurface";
import type { BikeAppearance } from "@shared/bikeAppearance";
import { useBikeAppearance } from "./useBikeAppearance";
import { warmScene } from "./shaderWarmup";

useGLTF.preload(CYCLIST_GLTF_URL);

export interface RiderHandle {
  setS(s: number): void;
  setV(v: number): void;
}

export interface RiderMotionState {
  s: number;
  v: number;
  lat: number;
  power?: number;
  cadenceRpm?: number;
  celebrating?: boolean;
}

interface Props {
  appearance: CyclistAppearance;
  bikeAppearance:BikeAppearance;
  // Imperative state ref the scene controller writes to each frame:
  //   s   = arc-length along track (m)
  //   v   = speed (m/s) — drives wheel rotation; power/cadence drive pedalling
  //   lat = lateral offset within road bounds (m, +right, -left)
  state: RiderMotionState;
  track: TrackPath;
  isLocal?: boolean;
  /** Another rider's id: its pedal stroke and climbing bouts out of step with everyone else's. */
  seed?: string;
}

/** A fraction in [0, 1) from a rider's id (FNV-1a). */
function seedPhase(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}

/** Other riders are drawn within this distance, and cast shadows within the shorter one. */
const PEER_DRAW_DISTANCE = 450;
const PEER_SHADOW_DISTANCE = 70;

export function Rider({ appearance, bikeAppearance, state, track, isLocal = false, seed }: Props) {
  const gltf = useGLTF(CYCLIST_GLTF_URL) as unknown as {
    scene: THREE.Group;
    animations: THREE.AnimationClip[];
  };

  // Auto-fit + orient + centre. See cyclistModel.ts for the math; this
  // returns a wrapper whose +Z is the bike's forward direction.
  const appearanceTextures = useAppearanceTextures();
  const instance = useMemo(
    () => buildCyclistInstance(gltf.scene),
    [gltf.scene]
  );
  const { wrapper: cloned, allMaterials, frontAxleOffset, wheelRadius } = instance;
  cloned.userData.localRider=isLocal;
  useEffect(() => applyCyclistAppearance(instance, appearance, appearanceTextures), [instance, appearance, appearanceTextures]);

  const groupRef = useRef<THREE.Group>(null);
  const animatorRef = useRef<CyclistAnimator | null>(null);
  // Other riders: shadows only close by, nothing at all far away (each rider is ~40 meshes).
  const casters = useMemo(() => { const list: THREE.Object3D[] = []; cloned.traverse(o => { if ((o as THREE.Mesh).isMesh && o.castShadow) list.push(o); }); return list; }, [cloned]);
  const detail = useRef({ visible: true, shadows: true });

  useBikeAppearance(instance,bikeAppearance);

  // perf: a rider who joins mid-ride can bring material variants of its own (appearance maps,
  // livery); it shows once they are linked off-frame instead of stalling the frame it first
  // draws. Appearance changes re-link in the background.
  const { gl, scene, camera: viewCamera } = useThree();
  const linked = useRef(isLocal);
  useEffect(() => {
    let live = true;
    if (groupRef.current) void warmScene(gl, groupRef.current, viewCamera, scene).then(() => { if (live) linked.current = true; });
    return () => { live = false; };
  }, [gl, scene, viewCamera, instance, appearance, appearanceTextures, bikeAppearance]);

  // A shared pedal clock drives phase-compatible posture samples. Posture
  // transitions continue even while coasting; wheel spin follows road speed.
  useEffect(() => {
    const animator = new CyclistAnimator(cloned, gltf.animations, { wheelRadius, initialPhase: seed ? seedPhase(seed) : 0 });
    animatorRef.current = animator;
    return () => {
      animator.dispose();
      animatorRef.current = null;
    };
  }, [cloned, gltf.animations, wheelRadius, seed]);

  useEffect(() => () => allMaterials.forEach((material) => material.dispose()), [allMaterials]);

  // Lean group: rolls (Z) and slightly yaws (Y) under hard pedaling.
  // Real bikes during a sprint do BOTH:
  //   - Roll: rider throws the bike side-to-side
  //   - Yaw: rear wheel "fishtails" as chain torque pulls it off-axis
  // We model both at very small amplitudes, 90° out of phase, so the bike
  // traces a believable little S-pattern instead of just rocking flat.
  const leanRef = useRef<THREE.Group>(null);
  const smoothedRoll = useRef(0);
  const smoothedYaw = useRef(0);
  // Separate smoothing of the COR-ONLY component (no rollOsc). Camera
  // reads this so its roll doesn't pick up cadence wobble OR snap on
  // S-curve direction reversals.
  const smoothedCurveLean = useRef(0);
  // Track previous speed to derive acceleration — sway only kicks in when
  // dv/dt > 0 (i.e. attacking). At steady pace, bike is calm.
  const lastSpeed = useRef(0);
  const smoothedAccel = useRef(0);

  // Per-frame placement on the track + cadence drive + lean.
  useFrame(({ camera }, dt) => {
    const g = groupRef.current;
    if (!g) return;
    if (!isLocal) {
      track.positionAt(TMP_V1, state.s, state.lat);
      const d = TMP_V1.distanceTo(camera.position), visible = linked.current && d < PEER_DRAW_DISTANCE, shadows = d < PEER_SHADOW_DISTANCE;
      // Hidden riders also skip the per-frame matrix update of their ~100 bones and parts.
      if (visible !== detail.current.visible) { g.visible = visible; g.matrixWorldAutoUpdate = visible; detail.current.visible = visible; }
      if (!visible) return;
      if (shadows !== detail.current.shadows) { for (const o of casters) o.castShadow = shadows; detail.current.shadows = shadows; }
    }
    track.tangentAt(TMP_V2, state.s);
    const animation = animatorRef.current?.update(dt, {
      speedMps: state.v,
      gradePct: 100 * TMP_V2.y / (Math.hypot(TMP_V2.x, TMP_V2.z) || 1),
      powerW: state.power,
      cadenceRpm: state.cadenceRpm,
      celebrating: state.celebrating || (isLocal && performance.now() < liveRef.celebrationUntil),
      posture: isLocal ? liveRef.riderPosture : "auto",
    });
    if (isLocal && animation) {
      liveRef.riderStanding = animation.standing;
      liveRef.riderVictory = animation.victory;
      liveRef.riderDrops = animation.drops;
      liveRef.riderCadence = animation.cadenceRpm; liveRef.riderCadenceAt = performance.now();
      liveRef.riderPhase = animation.phase;
    }
    // (Another rider's place is already in TMP_V1, from the distance check above.)
    if (isLocal) track.positionAt(TMP_V1, state.s, state.lat);
    g.position.copy(TMP_V1);
    const horizontal=Math.hypot(TMP_V2.x,TMP_V2.z)||1,base=frontAxleOffset*2,run=base*horizontal;
    track.positionAt(TMP_REAR,state.s-base,state.lat);
    const frontY=ridingHeight(track,state.s,TMP_V1.x,TMP_V1.z,TMP_V1.y),rearY=ridingHeight(track,state.s-base,TMP_V1.x-TMP_V2.x*base,TMP_V1.z-TMP_V2.z*base,TMP_REAR.y);
    const gradePitch=-Math.atan2(frontY-rearY,run);
    g.position.y=frontY;
    g.rotation.set(gradePitch, Math.atan2(TMP_V2.x, TMP_V2.z), 0, "YXZ");

    // -- Bike lean (centripetal, dynamic-range compressed) -------------
    // Linear `turnRate · v² · k` makes sharp corners FAR more lean than
    // gentle ones (raw input range spans 30×+ between a sweeper and a
    // hairpin at speed). Linear scaling either over-leans hairpins or
    // under-leans sweepers — there's no single coefficient that feels
    // right at both extremes.
    //
    // Solution: take the cube root of the raw signal. cbrt compresses
    // the dynamic range (5× input → 1.7× output) — SUBTLE turns get a
    // boost in lean visibility, SHARP turns get smoothly damped instead
    // of slamming the clamp. Final clamp at 0.40 rad (~23°) keeps the
    // worst-case from ever feeling arcade-aggressive.
    //
    // Calibrated for:
    //   v=15 R=500 gentle  → ~8°   (was barely visible)
    //   v=15 R=200 sweeper → ~10°
    //   v=15 R=30 hairpin  → ~19°  (was hitting 31° clamp)
    //   v=20 R=30 max      → ~23°  (clamped)
    const LOOK_AHEAD = 18;
    track.tangentAt(TMP_V3, state.s + LOOK_AHEAD);
    const turnRate = TMP_V2.x * TMP_V3.z - TMP_V2.z * TMP_V3.x;
    const v = state.v;
    const speedLeanGate = THREE.MathUtils.clamp((v - 1.5) / 1.5, 0, 1);
    const raw = turnRate * v * v * 0.018;
    const compressed = Math.sign(raw) * Math.cbrt(Math.abs(raw));
    const curveLean = THREE.MathUtils.clamp(
      compressed * 0.25 * speedLeanGate,
      -0.40,
      0.40
    );

    // -- Acceleration-driven sway --------------------------------------
    // dv/dt smoothed; only positive accel rocks the bike (braking doesn't).
    const dtSafe = Math.max(dt, 0.001);
    const rawAccel = (v - lastSpeed.current) / dtSafe;
    lastSpeed.current = v;
    const aA = 1 - Math.exp(-3 * dt);
    smoothedAccel.current += (rawAccel - smoothedAccel.current) * aA;
    const accelNorm = THREE.MathUtils.clamp(smoothedAccel.current / 1.5, 0, 1);
    if (isLocal) liveRef.accelNorm = accelNorm;

    // Sway gating — momentum-only wobble at LOW speeds. Reads as
    // "wrestling the bike off the line" and is gone well before any kind
    // of cruising speed. Onset pushed back to v ≈ 1.8 m/s so the bike
    // doesn't twitch the moment you start pedalling.
    //   • v ≤ 1.8 m/s  → 0 (no tipping at standstill / first push)
    //   • 1.8 → 3.3 m/s → ramp to full
    //   • 3.3 → 4 m/s  → full amplitude (low-speed accel feel)
    //   • 4 → 5.5 m/s  → fade out
    //   • v ≥ 5.5 m/s  → 0
    const speedRise = THREE.MathUtils.clamp((v - 1.8) / 1.5, 0, 1);
    const speedFalloff = 1 - THREE.MathUtils.clamp((v - 4) / 1.5, 0, 1);
    const speedGate = speedRise * speedFalloff;
    const phase = (animation?.phase ?? 0) * 2 * Math.PI;

    // Wobble peak amplitudes — dialled down ~30 % from the original tuning
    // so the launch-sway reads as "tipping the bike a bit" rather than
    // "wrestling it off the line".
    const celebration = animation?.victory ?? 0;
    const rollAmp = accelNorm * speedGate * 0.030 * (1 - celebration);
    const yawAmp = accelNorm * speedGate * 0.018 * (1 - celebration);
    const rollOsc = Math.sin(phase) * rollAmp;
    const yawOsc = Math.sin(phase + Math.PI / 2) * yawAmp;

    const targetRoll = curveLean + rollOsc;
    const a = 1 - Math.exp(-7 * dt);
    smoothedRoll.current += (targetRoll - smoothedRoll.current) * a;
    smoothedYaw.current += (yawOsc - smoothedYaw.current) * a;
    // Cornering lean and launch sway tip bike and rider together. The standing rock does not: the
    // animator rocks the bike under a still rider (CyclistAnimator), so it is not added here.
    const appliedRoll = smoothedRoll.current;
    const appliedYaw = smoothedYaw.current;
    if (leanRef.current) {
      leanRef.current.rotation.z = appliedRoll;
      leanRef.current.rotation.y = appliedYaw;
    }

    // Camera signal: send the SMOOTHED CURVE LEAN ONLY (no rollOsc, no
    // discrete oscillation — just the cornering tilt). The camera does its
    // own additional easing so total roll smoothing is critically damped
    // and doesn't snap when transitioning between curves on an S-bend.
    smoothedCurveLean.current += (curveLean - smoothedCurveLean.current) * a;

    // The lean pivot is on the tyre contact line. Its axle and wheel circle
    // tilt together, so adding R*(1-cos(lean)) would lift it off the surface.

    // Camera roll should follow ONLY cornering — not the pedal-stroke wobble.
    // Send the smoothed value so the camera's own easing layers cleanly on top.
    if (isLocal) liveRef.bikeLean = smoothedCurveLean.current;
  });

  return (
    <group ref={groupRef}>
      {/* Inner leanRef rolls the bike around its forward axis (curve lean +
          pedal sway) without touching the parent's yaw / position. The bike
          model is shifted BACKWARDS inside leanRef so the Y-rotation pivot
          sits at the FRONT wheel — that makes the rear wheel fishtail under
          a sprint, which is what real bikes do (the rider holds the bars
           fixed and the back end swings). frontAxleOffset is measured from
           the wheel hubs, so the pivot lands on the front hub regardless
          of asset re-export. */}
      <group ref={leanRef}>
        <group position={[0, 0, -frontAxleOffset]}>
          <primitive object={cloned} dispose={null} />
        </group>
      </group>
      <ShadowBlob />
    </group>
  );
}

// Subtle fake contact shadow under the rider. Critical that:
//   - Plane size is smaller than the bike's projection to avoid the rectangular
//     edge ever becoming visible (was the "cut in half" artefact).
//   - Opacity is low (≤0.35) so it reads as a soft contact cue, not a stamp.
//   - Alpha falloff is very gradual — no hard rim.
//   - depthTest disabled + tiny render-order bump → always behind the bike,
//     never z-fights with the tarmac.
function ShadowBlob() {
  const tex = shadowTexture();
  return (
    <mesh
      rotation={[-Math.PI / 2, 0, 0]}
      // Just above the shared road surface.
      position={[0, 0.003, 0]}
      // Tighter footprint: 0.55 × 1.5 of the 3 m bike, scaled with it. Stays inside the bike's
      // visual outline so the plane edge never shows.
      scale={[0.55 * RIDER_FRAME_SCALE, 1.5 * RIDER_FRAME_SCALE, 1]}
      renderOrder={1}
    >
      <planeGeometry args={[1, 1]} />
      <meshBasicMaterial
        map={tex}
        transparent
        depthWrite={false}
        depthTest={false}
        opacity={0.32}
        color={0x000000}
      />
    </mesh>
  );
}

// Very gentle radial alpha — a faint pool that fades to zero before reaching
// the plane edges. No hard rim → no visible plane boundary.
/** The soft shadow under every rider: one texture for all of them (made once, kept for the page). */
let SHADOW_TEXTURE: THREE.CanvasTexture | null = null;
export const shadowTexture = () => SHADOW_TEXTURE ??= makeRadialTexture(128);
function makeRadialTexture(size: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0.00, "rgba(255,255,255,0.85)");
  grad.addColorStop(0.30, "rgba(255,255,255,0.60)");
  grad.addColorStop(0.60, "rgba(255,255,255,0.20)");
  grad.addColorStop(0.85, "rgba(255,255,255,0.05)");
  grad.addColorStop(1.00, "rgba(255,255,255,0.00)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

const TMP_V1 = new THREE.Vector3();
const TMP_V2 = new THREE.Vector3();
const TMP_V3 = new THREE.Vector3();
const TMP_REAR = new THREE.Vector3();
