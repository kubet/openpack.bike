// 3rd-person chase camera — the model used by Zwift / Tour de France games.
//
// Position rule: rider_pos + (-tangent * BACK) + (0, UP, 0)
//   → exactly behind the rider's heading, fixed offset, no smoothing on the
//   horizontal axes. This is what gives a steady, locked-in chase feel.
//   Smoothing the back-direction causes a steady-state tilt on continuous
//   curves (tested-and-rejected). Smoothing horizontal position causes
//   the rider to drift off-center on turns (tested-and-rejected).
//
// Look-at rule: rider_pos + (0, LOOK_HEIGHT, 0)
//   → look STRAIGHT AT the rider's body (around saddle height). No forward
//   bias — that's what was pushing the cyclist off-center every time the
//   track curved. With this rule the rider is always pinned to the centre
//   of the frame; the road's bend appears organically in the surrounding view.
//
// Vertical Y-smoothing: the camera's Y *position* is exponentially eased so
//   that on hill crests/dips the camera doesn't snap. Doesn't introduce any
//   horizontal drift.
//
// Speed FOV bump: small +6° at top speed for a Forza-style "speed sense".
// Speed pull-back: +1.5 m extra distance at top speed.

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { RIDER_FRAME_SCALE } from "./cyclistModel";
import { useFrame, useThree } from "@react-three/fiber";
import type { TrackPath } from "../track";
import { liveRef, useGame } from "../store";
import {ridingHeight} from "./riderSurface";

interface Props {
  track: TrackPath;
  state: { s: number; v: number; lat: number };
}

// Camera sits on a sphere of radius ~7.62 m around the rider. As the rider
// speeds up we ease the camera *down* the arc (UP decreases, BACK increases)
// without changing the radius — so the zoom feel stays constant but the
// viewpoint transitions from "Garmin-grade aerial when parked" to
// "chase-cam behind shoulder at speed".
//   v=0       → UP=5.00, BACK=5.75  (~31° pitch down)
//   v=TOP     → UP=3.20, BACK=6.91  (~13° pitch down)
// Distances are for the old 3 m bike, scaled with the rider (RIDER_FRAME_SCALE): same framing.
const UP_STILL = 5.0 * RIDER_FRAME_SCALE;
const UP_FAST = 3.2 * RIDER_FRAME_SCALE;
const CAM_RADIUS = Math.sqrt(5.75 * 5.75 + 5.0 * 5.0) * RIDER_FRAME_SCALE; // ≈ 7.62 × scale
// Time constant for the UP/BACK ease vs. raw speedNorm. ~600 ms feels
// natural — fast enough to follow a sprint, slow enough to ignore the
// tiny v-bobbles you get on uneven terrain.
const CAM_PITCH_SMOOTH = 1.5;
const LOOK_HEIGHT = 1.5 * RIDER_FRAME_SCALE;

const Y_SMOOTH = 6.0;      // vertical position easing — absorbs grade bumps
const FOV_BASE = 65;
const FOV_BUMP = 6;        // base bump from speed
const FOV_PUNCH = 5;       // extra FOV "punch" on hard accelerations
const FOV_SMOOTH = 4.5;
const TOP_SPEED = 22;
// Camera roll lerps toward a fraction of the bike's curve lean — keeps the
// cyclist visually "into the corner" without making the view nauseating.
// SMOOTH=2.6 (was 5.0) gives a ~380ms time constant — slow enough that an
// S-curve direction reversal (lean swinging from +X to -X) doesn't snap
// the view through neutral. Combined with the pre-smoothed camera signal
// from Rider, the total response is critically-damped.
const CAMERA_ROLL_FACTOR = 0.30;
const CAMERA_ROLL_SMOOTH = 2.6;

export function ChaseCamera({ track, state }: Props) {
  const { camera, gl } = useThree();
  const smoothedY = useRef(0);
  const smoothedFov = useRef(FOV_BASE);
  const smoothedRoll = useRef(0);
  const smoothedPitchT = useRef(0); // 0=parked, 1=top speed — smooths UP/BACK
  const initialized = useRef(false);
  const debugOrbit = useGame((s) => s.debugOrbit);

  // Orbit input: pointer drag updates yaw/pitch on liveRef; wheel zooms in/out.
  // Only attached when orbit mode is on so the regular chase camera isn't
  // affected by stray pointer events or scrolling on the page.
  useEffect(() => {
    if (!debugOrbit) return;
    const canvas = gl.domElement;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    const onDown = (e: PointerEvent) => {
      // Only left mouse / primary pointer — leave right-click free for menus.
      if (e.button !== 0) return;
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      liveRef.orbitYaw -= dx * 0.005;
      liveRef.orbitPitch = THREE.MathUtils.clamp(
        liveRef.orbitPitch - dy * 0.005,
        -Math.PI / 2 + 0.05,
        Math.PI / 2 - 0.05
      );
    };
    const onUp = (e: PointerEvent) => {
      dragging = false;
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      liveRef.orbitDist = THREE.MathUtils.clamp(
        liveRef.orbitDist + e.deltaY * 0.01,
        2,
        40
      );
    };
    canvas.style.cursor = "grab";
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      canvas.style.cursor = "";
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("wheel", onWheel);
    };
  }, [debugOrbit, gl]);

  // When orbit mode is engaged, seed orbitYaw so we start LOOKING at the rider
  // from behind (matches where the chase camera was an instant before).
  useEffect(() => {
    if (!debugOrbit) return;
    track.tangentAt(TMP_TAN, state.s);
    liveRef.orbitYaw = Math.atan2(TMP_TAN.x, TMP_TAN.z) + Math.PI;
    liveRef.orbitPitch = -0.15;
    liveRef.orbitDist = 7;
  }, [debugOrbit, track, state]);

  useFrame((_s, rawDt) => {
    const dt = Math.min(rawDt, 0.05);

    track.positionAt(TMP_RIDER, state.s, state.lat);
    TMP_RIDER.y=ridingHeight(track,state.s,TMP_RIDER.x,TMP_RIDER.z,TMP_RIDER.y);
    track.tangentAt(TMP_TAN, state.s);

    // Debug free-orbit branch — bypasses the chase rules entirely. Position
    // is on a sphere of radius `orbitDist` around the rider's torso, with the
    // camera always looking at the rider. Snap (no smoothing) so the user
    // sees their input applied instantly.
    if (debugOrbit && liveRef.debugLook) {
      const [fx, fy, fz, tx, ty, tz] = liveRef.debugLook;
      camera.position.set(fx, fy, fz); camera.up.set(0, 1, 0); camera.lookAt(tx, ty, tz);
      initialized.current = false;
      return;
    }
    if (debugOrbit) {
      const torsoY = TMP_RIDER.y + LOOK_HEIGHT;
      const cp = Math.cos(liveRef.orbitPitch);
      const sp = Math.sin(liveRef.orbitPitch);
      camera.position.set(
        TMP_RIDER.x + liveRef.orbitDist * Math.sin(liveRef.orbitYaw) * cp,
        torsoY + liveRef.orbitDist * sp,
        TMP_RIDER.z + liveRef.orbitDist * Math.cos(liveRef.orbitYaw) * cp
      );
      camera.up.set(0, 1, 0);
      camera.lookAt(TMP_RIDER.x, torsoY, TMP_RIDER.z);
      if (camera instanceof THREE.PerspectiveCamera && camera.fov !== FOV_BASE) {
        camera.fov = FOV_BASE;
        camera.updateProjectionMatrix();
      }
      // Force chase-camera state to re-initialise next time orbit is disabled.
      initialized.current = false;
      return;
    }

    const speedNorm = THREE.MathUtils.clamp(state.v / TOP_SPEED, 0, 1);
    // Ease UP/BACK along the constant-radius arc as speed rises. Smoothing
    // applies to the *parameter* so a quick speed spike doesn't whip the
    // camera angle around.
    const aP = 1 - Math.exp(-CAM_PITCH_SMOOTH * dt);
    smoothedPitchT.current += (speedNorm - smoothedPitchT.current) * aP;
    const pitchT = smoothedPitchT.current;
    const up = UP_STILL + (UP_FAST - UP_STILL) * pitchT;
    const back = Math.sqrt(Math.max(0, CAM_RADIUS * CAM_RADIUS - up * up));

    // Target camera Y (rider Y + UP). Smoothed so grade transitions are gentle.
    const targetY = TMP_RIDER.y + up;
    if (!initialized.current) {
      smoothedY.current = targetY;
      smoothedFov.current = FOV_BASE;
      smoothedRoll.current = 0;
      smoothedPitchT.current = speedNorm;
      initialized.current = true;
    } else {
      const aY = 1 - Math.exp(-Y_SMOOTH * dt);
      smoothedY.current += (targetY - smoothedY.current) * aY;
    }

    // Position: rigid behind in xz, smoothed in y.
    camera.position.set(
      TMP_RIDER.x - TMP_TAN.x * back,
      smoothedY.current,
      TMP_RIDER.z - TMP_TAN.z * back
    );

    // Look STRAIGHT at the rider — no tangent forward-bias. This is the
    // single biggest factor for keeping the cyclist pinned to the centre
    // of frame regardless of track curvature.
    TMP_LOOK.set(TMP_RIDER.x, TMP_RIDER.y + LOOK_HEIGHT, TMP_RIDER.z);
    camera.lookAt(TMP_LOOK);

    // Subtle roll into the corner — camera leans a fraction of the bike's
    // curve lean so the view feels "in" the turn. Smoothed so it doesn't
    // jitter on the cadence-rate sway. Bike's bikeLean (curve component
    // only) is exposed via liveRef so this stays decoupled from the
    // pedal-stroke wobble that would otherwise shake the camera.
    const targetRoll = liveRef.bikeLean * CAMERA_ROLL_FACTOR;
    const aR = 1 - Math.exp(-CAMERA_ROLL_SMOOTH * dt);
    smoothedRoll.current += (targetRoll - smoothedRoll.current) * aR;
    // lookAt() resets the up-axis; rotate around the camera's local Z to
    // tilt the view without moving the rider out of frame centre.
    camera.rotateZ(smoothedRoll.current);

    // Speed-aware FOV bump + acceleration "punch" — Forza/GT trick.
    // Steady pace → calm FOV. Hard sprint → momentary widen feels like force.
    if (camera instanceof THREE.PerspectiveCamera) {
      const targetFov =
        FOV_BASE + FOV_BUMP * speedNorm + FOV_PUNCH * liveRef.accelNorm;
      const aF = 1 - Math.exp(-FOV_SMOOTH * dt);
      smoothedFov.current += (targetFov - smoothedFov.current) * aF;
      if (Math.abs(camera.fov - smoothedFov.current) > 0.05) {
        camera.fov = smoothedFov.current;
        camera.updateProjectionMatrix();
      }
    }
  });

  return null;
}

const TMP_RIDER = new THREE.Vector3();
const TMP_TAN = new THREE.Vector3();
const TMP_LOOK = new THREE.Vector3();
