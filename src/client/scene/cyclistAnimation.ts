import * as THREE from "three";

export type CyclingPosture = "auto" | "seated" | "standing" | "victory" | "drops";

export interface CyclingAnimationInput {
  speedMps: number;
  powerW?: number;
  cadenceRpm?: number;
  celebrating?: boolean;
  posture?: CyclingPosture;
  /** Road grade under the rider, percent (negative downhill): fast descents take the drops. */
  gradePct?: number;
}

export interface CyclingAnimationSample {
  phase: number;
  cadenceRpm: number;
  standing: number;
  victory: number;
  /** 0 on the hoods, 1 on the drops. */
  drops: number;
  posture: Exclude<CyclingPosture, "auto">;
  bikeRoll: number;
  bikeYaw: number;
}

// All clips have the same crank phase and skeleton/morph basis. Intermediate
// poses were solved with the rig's IK before export, keeping contact drift small
// while the runtime interpolates between adjacent samples.
export const CYCLING_BLEND_SAMPLES = [
  { name: "Standing", position: -1 },
  { name: "Stand87_5", position: -0.875 },
  { name: "Stand75", position: -0.75 },
  { name: "Stand62_5", position: -0.625 },
  { name: "Stand50", position: -0.5 },
  { name: "Stand37_5", position: -0.375 },
  { name: "Stand25", position: -0.25 },
  { name: "Stand12_5", position: -0.125 },
  { name: "Seated", position: 0 },
  { name: "Victory25", position: 0.25 },
  { name: "Victory50", position: 0.5 },
  { name: "Victory75", position: 0.75 },
  { name: "Victory", position: 1 },
] as const;

/** A branch off Seated (drops 0): hands from the hoods to the drops, the back rounding low into a
 *  tuck. Solved with the rig's IK like the axis samples above. */
export const CYCLING_DROPS_SAMPLES = [
  { name: "Drops25", drops: 0.25 },
  { name: "Drops50", drops: 0.5 },
  { name: "Drops75", drops: 0.75 },
  { name: "Drops", drops: 1 },
] as const;

/** Every clip the animator plays, in the order of `cyclingClipWeights`. */
export const CYCLING_CLIPS = [...CYCLING_BLEND_SAMPLES.map((s) => s.name), ...CYCLING_DROPS_SAMPLES.map((s) => s.name)];

/** A fast descent takes the drops: at least this steep downhill (%), this fast (m/s),
 *  short of a sprint (W), held DROPS_HOLD_S. Back on the hoods once the road levels (above
 *  DROPS_RELEASE_GRADE), the speed drops below DROPS_RELEASE_SPEED or the effort rises past
 *  DROPS_RELEASE_POWER, held DROPS_RELEASE_S. */
export const DROPS_GRADE = -3, DROPS_SPEED = 11, DROPS_MAX_POWER = 300, DROPS_HOLD_S = .8;
export const DROPS_RELEASE_GRADE = -1.5, DROPS_RELEASE_SPEED = 9, DROPS_RELEASE_POWER = 330, DROPS_RELEASE_S = .5;
/** On a steep pitch (STEEP_GRADE % and steeper, slower than STEEP_SPEED m/s, pedalling at STEEP_POWER W
 *  or more) a rider climbs out of the saddle in bouts: up for STAND_BOUT_S at the foot of the pitch,
 *  then seated for about SEAT_BOUT_S, and so on; seated again once the road eases below
 *  STEEP_RELEASE_GRADE, the speed rises past STEEP_SPEED + 1 or the pedalling stops (STEEP_COAST W). */
export const STEEP_GRADE = 7, STEEP_RELEASE_GRADE = 5.5, STEEP_SPEED = 7, STEEP_POWER = 120, STEEP_COAST = 60;
export const STAND_BOUT_S = 8, SEAT_BOUT_S = 24;
/** Unmeasured, the legs turn slower uphill, as riders' do: CLIMB_RPM_PER_PCT a minute fewer for each
 *  percent of grade past CLIMB_RPM_FROM, and no faster than STANDING_RPM out of the saddle on a pitch. */
export const CLIMB_RPM_PER_PCT = 3, CLIMB_RPM_FROM = 2, STANDING_RPM = 68;
/** Crank phases with the pedals level (3 and 9 o'clock; measured on the asset's pedals), where a
 *  rider coasting in the drops holds them. */
export const CRANK_LEVEL_PHASES = [.467, .967];

/** Out of the saddle at full effort the bike rocks this far each side (rad, ±4°), and yaws this much
 *  about the front wheel. The rider stays still above it (see BikeRock). */
export const STANDING_ROCK_ROLL = .07;
export const STANDING_ROCK_YAW = .0084;

export function cadenceFromPower(powerW: number): number {
  if (!Number.isFinite(powerW) || powerW <= 8) return 0;
  return THREE.MathUtils.clamp(58 + 18 * Math.log2(1 + powerW / 75), 55, 120);
}

/** An estimated cadence on a grade (%), out of the saddle on a pitch or not. */
export function climbingCadence(rpm: number, gradePct: number, standingUp: boolean): number {
  if (rpm <= 0) return 0;
  const climbing = Math.max(55, rpm - CLIMB_RPM_PER_PCT * Math.max(0, gradePct - CLIMB_RPM_FROM));
  return Math.min(rpm, standingUp ? Math.min(climbing, STANDING_RPM) : climbing);
}

/** Blend weights for a continuous standing -> seated -> victory axis. */
export function cyclingBlendWeights(position: number): number[] {
  const x = THREE.MathUtils.clamp(position, -1, 1);
  const weights = CYCLING_BLEND_SAMPLES.map(() => 0);
  for (let i = 0; i < CYCLING_BLEND_SAMPLES.length - 1; i++) {
    const a = CYCLING_BLEND_SAMPLES[i].position;
    const b = CYCLING_BLEND_SAMPLES[i + 1].position;
    if (x < a || x > b) continue;
    const t = (x - a) / (b - a);
    weights[i] = 1 - t;
    weights[i + 1] = t;
    return weights;
  }
  weights[x <= -1 ? 0 : weights.length - 1] = 1;
  return weights;
}

/** Weights for every clip (CYCLING_CLIPS): the standing–seated–victory axis, with Seated's share
 *  carried along the drops branch by `drops` (0–1). */
export function cyclingClipWeights(position: number, drops: number): number[] {
  const axis = cyclingBlendWeights(position);
  const seated = CYCLING_BLEND_SAMPLES.findIndex((sample) => sample.name === "Seated");
  const chain = [0, ...CYCLING_DROPS_SAMPLES.map((sample) => sample.drops)];
  const d = THREE.MathUtils.clamp(drops, 0, 1), branch = chain.map(() => 0);
  const i = Math.min(chain.length - 2, Math.max(0, chain.findIndex((value, k) => k + 1 < chain.length && d <= chain[k + 1])));
  const t = (d - chain[i]) / (chain[i + 1] - chain[i]);
  branch[i] = 1 - t; branch[i + 1] = t;
  const share = axis[seated];
  axis[seated] = share * branch[0];
  return [...axis, ...branch.slice(1).map((weight) => share * weight)];
}

/** Shared pedal clock and critically-damped posture selection. No React state. */
export class CyclingAnimationClock {
  phase: number;
  cadenceRpm = 0;
  position = 0;
  drops = 0;
  private velocity = 0;
  private dropsVelocity = 0;
  private standing = false;
  private descending = false;
  /** On a steep pitch, and how far into its stand-and-sit cycle (s). */
  private steep = false;
  private bout = 0;
  /** This rider's seated bouts: SEAT_BOUT_S ± 20 % by its initial phase, so a group that rose at the
   *  foot of a pitch together does not rise again in step. */
  private readonly seatBout: number;
  private highPowerTime = 0;
  private lowPowerTime = 0;
  private descendTime = 0;
  private levelTime = 0;

  constructor(initialPhase = 0) {
    this.phase = ((initialPhase % 1) + 1) % 1;
    this.seatBout = SEAT_BOUT_S * (.8 + .4 * this.phase);
  }

  update(deltaSeconds: number, input: CyclingAnimationInput): CyclingAnimationSample {
    const dt = THREE.MathUtils.clamp(Number.isFinite(deltaSeconds) ? deltaSeconds : 0, 0, 0.1);
    const power = Math.max(0, Number.isFinite(input.powerW) ? input.powerW! : 0);
    if (power >= 330) {
      this.highPowerTime += dt;
      this.lowPowerTime = 0;
      if (this.highPowerTime >= 0.25) this.standing = true;
    } else if (power <= 250) {
      this.lowPowerTime += dt;
      this.highPowerTime = 0;
      if (this.lowPowerTime >= 0.6) this.standing = false;
    } else {
      this.highPowerTime = 0;
      this.lowPowerTime = 0;
    }

    const speed = Math.max(0, Number.isFinite(input.speedMps) ? input.speedMps : 0);
    const grade = Number.isFinite(input.gradePct) ? input.gradePct! : 0;
    if (grade <= DROPS_GRADE && speed >= DROPS_SPEED && power <= DROPS_MAX_POWER) {
      this.descendTime += dt;
      this.levelTime = 0;
      if (this.descendTime >= DROPS_HOLD_S) this.descending = true;
    } else if (grade > DROPS_RELEASE_GRADE || speed < DROPS_RELEASE_SPEED || power > DROPS_RELEASE_POWER) {
      this.levelTime += dt;
      this.descendTime = 0;
      if (this.levelTime >= DROPS_RELEASE_S) this.descending = false;
    } else {
      this.descendTime = 0;
      this.levelTime = 0;
    }

    if (!this.steep && grade >= STEEP_GRADE && speed < STEEP_SPEED && power >= STEEP_POWER) { this.steep = true; this.bout = 0; }
    else if (this.steep && (grade < STEEP_RELEASE_GRADE || speed > STEEP_SPEED + 1 || power < STEEP_COAST)) this.steep = false;
    else if (this.steep) this.bout = (this.bout + dt) % (STAND_BOUT_S + this.seatBout);
    const climbingUp = this.steep && this.bout < STAND_BOUT_S;

    const override = input.posture ?? "auto";
    const posture = input.celebrating ? "victory"
      : override !== "auto" ? override
      : this.standing || climbingUp ? "standing" : this.descending ? "drops" : "seated";
    // The drops branch off Seated: the hands go down only once seated, and come back up to the
    // hoods before the rider stands or raises them.
    const target = this.drops > .02 ? 0 : posture === "standing" ? -1 : posture === "victory" ? 1 : 0;
    const omega = target > 0 || this.position > 0 ? 8 : 12;
    [this.position, this.velocity] = settle(this.position, this.velocity, target, omega, dt, -1, 1);
    const dropsTarget = posture === "drops" && Math.abs(this.position) < .05 ? 1 : 0;
    [this.drops, this.dropsVelocity] = settle(this.drops, this.dropsVelocity, dropsTarget, 9, dt, 0, 1);

    let requestedCadence = input.cadenceRpm != null && Number.isFinite(input.cadenceRpm)
      ? THREE.MathUtils.clamp(input.cadenceRpm, 0, 220)
      : input.powerW != null
        ? climbingCadence(cadenceFromPower(power), grade, climbingUp)
         : input.speedMps > 0.1 ? THREE.MathUtils.clamp(65 + input.speedMps * 2.5, 65, 110) : 0;
    // The victory loop keeps a light pedal stroke while rolling. An explicit
    // cadence (including zero from a sensor/preview) remains authoritative.
    if (input.cadenceRpm == null && posture === "victory" && input.speedMps > .1) {
      requestedCadence = Math.max(60, requestedCadence);
    }
    this.cadenceRpm += (requestedCadence - this.cadenceRpm) * (1 - Math.exp(-7 * dt));
    if (requestedCadence === 0 && this.cadenceRpm < 0.05) this.cadenceRpm = 0;
    this.phase = (this.phase + (this.cadenceRpm / 60) * dt) % 1;
    // Coasting in the drops, the pedals come level (the shorter way round, half a turn a second).
    if (requestedCadence === 0 && this.cadenceRpm < 1 && this.drops > .5 && speed > 1) {
      const offsets = CRANK_LEVEL_PHASES.map((level) => ((level - this.phase + 1.5) % 1) - .5);
      const offset = offsets.reduce((a, b) => Math.abs(b) < Math.abs(a) ? b : a);
      this.phase = (this.phase + THREE.MathUtils.clamp(offset, -.5 * dt, .5 * dt) + 1) % 1;
    }

    const standingWeight = Math.max(0, -this.position);
    const effort = standingWeight * THREE.MathUtils.clamp(this.cadenceRpm / 55, 0, 1);
    const stroke = this.phase * Math.PI * 2;

    return {
      phase: this.phase,
      cadenceRpm: this.cadenceRpm,
      standing: standingWeight,
      victory: Math.max(0, this.position),
      drops: this.drops,
      posture,
      bikeRoll: effort * STANDING_ROCK_ROLL * Math.cos(stroke),
      bikeYaw: effort * STANDING_ROCK_YAW * Math.sin(stroke),
    };
  }
}

/** Critically damped step of `value` toward `target`, held within [min, max]. */
function settle(value: number, velocity: number, target: number, omega: number, dt: number, min: number, max: number): [number, number] {
  const displacement = value - target;
  const c = velocity + omega * displacement;
  const decay = Math.exp(-omega * dt);
  value = target + (displacement + c * dt) * decay;
  velocity = (velocity - omega * c * dt) * decay;
  if (Math.abs(value - target) < 1e-4 && Math.abs(velocity) < 1e-3) return [target, 0];
  if (value < min || value > max) return [THREE.MathUtils.clamp(value, min, max), 0];
  return [value, velocity];
}

interface WheelBinding {
  object: THREE.Object3D;
  base: THREE.Quaternion;
}

const nodeKey = (name: string) => name.replace(/[^a-z0-9]/gi, "").toLowerCase();
const M1 = new THREE.Matrix4(), M2 = new THREE.Matrix4(), M3 = new THREE.Matrix4();
const V1 = new THREE.Vector3(), V2 = new THREE.Vector3(), V3 = new THREE.Vector3(), V4 = new THREE.Vector3(), V5 = new THREE.Vector3();
const Q1 = new THREE.Quaternion(), Q2 = new THREE.Quaternion(), Q3 = new THREE.Quaternion(), S1 = new THREE.Vector3();
// The bike rock's own scratch (apply runs per standing rider per frame: nothing made in it).
const V6 = new THREE.Vector3(), V7 = new THREE.Vector3(), V8 = new THREE.Vector3(), V9 = new THREE.Vector3(), V10 = new THREE.Vector3();
const Q4 = new THREE.Quaternion(), Q5 = new THREE.Quaternion(), Q6 = new THREE.Quaternion(), DROP_P = new THREE.Vector3(), DROP_S = new THREE.Vector3();
/** A node's world rotation from its world matrix, as Object3D.getWorldQuaternion reads it, without
 *  walking to the root again: the rock keeps every matrix it reads current. */
const worldQuaternion = (node: THREE.Object3D, out: THREE.Quaternion) => { node.matrixWorld.decompose(DROP_P, out, DROP_S); return out; };

interface Limb { upper: THREE.Object3D; lower: THREE.Object3D; end: THREE.Object3D; target: THREE.Matrix4 }

/**
 * Out of the saddle the bike rocks under a still rider, as on the road: the frame swings about
 * its tyre contact line on every pedal stroke while the head stays put and level ("chicken head").
 * The hips keep the clip's small sway; the spine leans against it so the head does not follow;
 * the arms push and pull the bars and the legs ride the pedals (two-bone IK to the rocked grips
 * and pedals). All in the model's assembly space, so it holds whatever the rider group does.
 */
class BikeRock {
  private bike: THREE.Object3D[];
  private rollPivot = new THREE.Vector3();
  private yawPivot = new THREE.Vector3();
  private forward = new THREE.Vector3();
  private lateral = new THREE.Vector3();
  private rock = new THREE.Matrix4();
  private toAssembly = new THREE.Matrix4();
  private limbs: Limb[];
  /** Every node this moved, with the pose the clips gave it. The mixer only writes a property when
   *  its clip value changes (the bike never moves in the clips), so without putting these back the
   *  rock would pile up frame after frame. */
  private touched: { node: THREE.Object3D; position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3 }[];

  private constructor(private assembly: THREE.Object3D, bike: THREE.Object3D[], private riderRoot: THREE.Object3D,
    private spine: THREE.Object3D, private head: THREE.Object3D, limbs: Omit<Limb, "target">[], front: THREE.Object3D, back: THREE.Object3D, wheels: THREE.Mesh[]) {
    this.bike = bike;
    this.limbs = limbs.map(limb => ({ ...limb, target: new THREE.Matrix4() }));
    this.touched = [...bike, spine, head, ...limbs.flatMap(limb => [limb.upper, limb.lower, limb.end])]
      .map(node => ({ node, position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3() }));
    // The nodes the rock reads as it goes (and those between them and the assembly): a turned joint
    // brings only these up to date; the rest (fingers, the face) the frame's render does.
    for (const node of [spine, head, ...limbs.flatMap(limb => [limb.upper, limb.lower, limb.end])])
      for (let n: THREE.Object3D | null = node; n && n !== assembly; n = n.parent) this.read.add(n);
    assembly.updateWorldMatrix(true, true);
    this.toAssembly.copy(assembly.matrixWorld).invert();
    const f = this.local(front, V1), b = this.local(back, V2);
    // The contact line runs under both hubs, at the bottom of the tyres.
    let ground = Infinity;
    for (const wheel of wheels) {
      if (!wheel.geometry.boundingBox) wheel.geometry.computeBoundingBox();
      const box = wheel.geometry.boundingBox!.clone().applyMatrix4(M1.multiplyMatrices(this.toAssembly, wheel.matrixWorld));
      ground = Math.min(ground, box.min.y);
    }
    if (!Number.isFinite(ground)) ground = Math.min(f.y, b.y);
    this.forward.set(f.x - b.x, 0, f.z - b.z).normalize();
    this.lateral.crossVectors(new THREE.Vector3(0, 1, 0), this.forward).normalize();
    this.rollPivot.set(b.x, ground, b.z);
    // The rider steers from the bars: the back wheel swings about the front one.
    this.yawPivot.set(f.x, ground, f.z);
  }

  static attach(root: THREE.Object3D): BikeRock | null {
    const nodes = new Map<string, THREE.Object3D>(), wheels: THREE.Mesh[] = [];
    root.traverse(node => {
      const key = nodeKey(node.name);
      if (!nodes.has(key)) nodes.set(key, node);
      if ((node as THREE.Mesh).isMesh && /^wheel/.test(key)) wheels.push(node as THREE.Mesh);
    });
    const get = (name: string) => nodes.get(nodeKey(name));
    const assembly = get("CTRL.Assembly"), bike = ["BikeRoot", "CTRL.Pedal.L", "CTRL.Pedal.R", "CTRL.Hand.L", "CTRL.Hand.R"].map(get);
    const rider = ["Root", "Spine", "Head", "Empty_FrontWheel", "Empty_BackWheel"].map(get);
    const limbs = ["L", "R"].flatMap(side => [["UpperArm", "ForeArm", "Hand"], ["UpperLeg", "LowerLeg", "Foot"]].map(([u, l, e]) => ({ upper: get(`${u}.${side}`), lower: get(`${l}.${side}`), end: get(`${e}.${side}`) })));
    // Only the rig this was built for: the bike parts are the assembly's own children.
    if (!assembly || bike.some(n => !n || n.parent !== assembly) || rider.some(n => !n) || limbs.some(l => !l.upper || !l.lower || !l.end)) return null;
    const [riderRoot, spine, head, front, back] = rider as THREE.Object3D[];
    return new BikeRock(assembly, bike as THREE.Object3D[], riderRoot, spine, head, limbs as Omit<Limb, "target">[], front, back, wheels);
  }

  private moved = false;
  /** The assembly's world rotation and its inverse, read once per apply. */
  private turn = new THREE.Quaternion();
  private turnInv = new THREE.Quaternion();
  private read = new Set<THREE.Object3D>();

  /** Puts back the clip pose; call before the mixer evaluates. */
  restore() {
    if (!this.moved) return;
    for (const t of this.touched) { t.node.position.copy(t.position); t.node.quaternion.copy(t.quaternion); t.node.scale.copy(t.scale); }
    this.moved = false;
  }

  /** Applies after the clips are evaluated; `roll` and `yaw` in radians (0 leaves the pose alone). */
  apply(roll: number, yaw: number) {
    if (Math.abs(roll) < 1e-5 && Math.abs(yaw) < 1e-5) return;
    for (const t of this.touched) { t.position.copy(t.node.position); t.quaternion.copy(t.node.quaternion); t.scale.copy(t.node.scale); }
    this.moved = true;
    this.assembly.updateWorldMatrix(true, true);
    this.toAssembly.copy(this.assembly.matrixWorld).invert();
    // The assembly's world rotation: nothing here moves it (only its children).
    worldQuaternion(this.assembly, this.turn);
    this.turnInv.copy(this.turn).invert();
    // rock = yaw about the front contact point · roll about the contact line (assembly space).
    const rollM = M1.makeRotationAxis(this.forward, roll), yawM = M2.makeRotationY(yaw);
    this.rock.makeTranslation(this.yawPivot.x, this.yawPivot.y, this.yawPivot.z).multiply(yawM)
      .multiply(M3.makeTranslation(-this.yawPivot.x + this.rollPivot.x, -this.yawPivot.y + this.rollPivot.y, -this.yawPivot.z + this.rollPivot.z))
      .multiply(rollM).multiply(M3.makeTranslation(-this.rollPivot.x, -this.rollPivot.y, -this.rollPivot.z));
    // Hands and feet stay where the clip put them on the bars and pedals: rocked with the bike.
    for (const limb of this.limbs) limb.target.multiplyMatrices(this.rock, M3.multiplyMatrices(this.toAssembly, limb.end.matrixWorld));
    // Only the bike's parts moved (the rider's nodes were brought up to date above).
    for (const part of this.bike) { part.matrix.premultiply(this.rock); part.matrix.decompose(part.position, part.quaternion, part.scale); part.updateMatrixWorld(true); }

    // The clip sways the hips sideways; lean the spine against it so the head does not travel.
    const sway = this.riderRoot.position.dot(this.lateral);
    const spineAt = this.local(this.spine, V1), headAt = this.local(this.head, V2);
    const reach = V3.subVectors(headAt, spineAt), along = reach.dot(this.forward);
    const radius = Math.sqrt(Math.max(0, reach.lengthSq() - along * along));
    if (radius > 1e-4 && Math.abs(sway) > 1e-6) {
      const side = reach.dot(this.lateral), wanted = THREE.MathUtils.clamp((side - sway) / radius, -1, 1);
      const angle = Math.asin(THREE.MathUtils.clamp(side / radius, -1, 1)) - Math.asin(wanted);
      // Rotating about +forward swings the top of the spine toward -lateral for a positive angle.
      const headLevel = worldQuaternion(this.head, Q3);
      this.rotate(this.spine, Q1.setFromAxisAngle(this.forward, this.lateral.dot(V4.crossVectors(this.forward, reach)) > 0 ? -angle : angle));
      this.setWorldQuaternion(this.head, headLevel);
    }

    for (const limb of this.limbs) this.reach(limb);
  }

  /** Assembly-space position of a node. */
  private local(node: THREE.Object3D, out: THREE.Vector3) { return out.setFromMatrixPosition(node.matrixWorld).applyMatrix4(this.toAssembly); }

  /** Rotates a node by an assembly-space rotation about its own origin. */
  private rotate(node: THREE.Object3D, delta: THREE.Quaternion) {
    const world = worldQuaternion(node, Q4);
    const worldDelta = Q5.copy(this.turn).multiply(delta).multiply(this.turnInv);
    this.setWorldQuaternion(node, worldDelta.multiply(world));
  }

  private setWorldQuaternion(node: THREE.Object3D, world: THREE.Quaternion) {
    const parent = worldQuaternion(node.parent!, Q6);
    node.quaternion.copy(parent.invert().multiply(world));
    this.refresh(node);
  }

  /** node.updateMatrixWorld(true), on the nodes the rock reads only (the same matrices for them). */
  private refresh(node: THREE.Object3D) {
    if (node.matrixAutoUpdate) node.updateMatrix();
    if (node.matrixWorldAutoUpdate) {
      if (node.parent === null) node.matrixWorld.copy(node.matrix);
      else node.matrixWorld.multiplyMatrices(node.parent.matrixWorld, node.matrix);
    }
    node.matrixWorldNeedsUpdate = false;
    for (const child of node.children) if (this.read.has(child)) this.refresh(child);
  }

  /** Two-bone IK: the joint bends in the plane the clip already bends it in, then the hand or foot
   *  takes the rocked orientation. */
  private reach(limb: Limb) {
    const a = this.local(limb.upper, V1), b = this.local(limb.lower, V2), c = this.local(limb.end, V3);
    const t = V4.setFromMatrixPosition(limb.target);
    const upper = a.distanceTo(b), lower = b.distanceTo(c);
    const toTarget = V5.subVectors(t, a), span = THREE.MathUtils.clamp(toTarget.length(), Math.abs(upper - lower) + 1e-4, upper + lower - 1e-4);
    const dir = toTarget.normalize();
    const ab = V6.subVectors(b, a), pole = V7.copy(ab).addScaledVector(dir, -ab.dot(dir));
    if (pole.lengthSq() < 1e-10) return;
    pole.normalize();
    const cos = THREE.MathUtils.clamp((upper * upper + span * span - lower * lower) / (2 * upper * span), -1, 1);
    const joint = V8.copy(a).addScaledVector(dir, upper * cos).addScaledVector(pole, upper * Math.sqrt(1 - cos * cos));
    this.rotate(limb.upper, Q1.setFromUnitVectors(V9.copy(b).sub(a).normalize(), V10.copy(joint).sub(a).normalize()));
    const bent = this.local(limb.lower, V9), tip = this.local(limb.end, V10);
    const goal = V6.copy(a).addScaledVector(dir, span);
    this.rotate(limb.lower, Q1.setFromUnitVectors(tip.sub(bent).normalize(), goal.sub(bent).normalize()));
    limb.target.decompose(S1, Q1, V5);
    this.setWorldQuaternion(limb.end, Q2.copy(this.turn).multiply(Q1));
  }
}

export interface CyclistAnimatorOptions {
  wheelRadius: number;
  initialPhase?: number;
}

/** One animator per SkeletonUtils clone; geometry/textures can remain shared. */
export class CyclistAnimator {
  readonly clock: CyclingAnimationClock;
  readonly mixer: THREE.AnimationMixer;
  private actions: THREE.AnimationAction[];
  private wheels: WheelBinding[] = [];
  private wheelAngle = 0;
  private wheelRotation = new THREE.Quaternion();
  private wheelAxis = new THREE.Vector3(1, 0, 0);
  private root: THREE.Object3D;
  private wheelRadius: number;
  private bikeRock: BikeRock | null = null;

  constructor(root: THREE.Object3D, clips: THREE.AnimationClip[], options: CyclistAnimatorOptions) {
    this.root = root;
    this.wheelRadius = Math.max(0.05, options.wheelRadius);
    this.clock = new CyclingAnimationClock(options.initialPhase);
    this.mixer = new THREE.AnimationMixer(root);
    root.traverse((object) => {
      const name = object.name.toLowerCase();
      if (name.includes("frontwheel") || name.includes("backwheel")) {
        this.wheels.push({ object, base: object.quaternion.clone() });
      }
    });
    this.actions = CYCLING_CLIPS.map((name) => {
      const clip = clips.find((candidate) => candidate.name === name);
      if (!clip) throw new Error(`Cyclist animation asset is missing ${name}`);
      // Wheel rotation follows distance travelled, not pedalling cadence.
      const tracks = clip.tracks.filter((track) => {
        const lower = track.name.toLowerCase();
        return !((lower.includes("frontwheel") || lower.includes("backwheel")) &&
          (lower.endsWith(".quaternion") || lower.includes(".rotation")));
      });
      const action = this.mixer.clipAction(new THREE.AnimationClip(name, clip.duration, tracks));
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.play();
      action.paused = true;
      action.setEffectiveWeight(name === "Seated" ? 1 : 0);
      return action;
    });
    this.evaluate();
    this.bikeRock = BikeRock.attach(root);
  }

  /** The standing rock (`bikeRoll`, `bikeYaw` in the sample) is applied here, to the bike under the
   *  rider; callers do not rotate the model for it. */
  update(dt: number, input: CyclingAnimationInput): CyclingAnimationSample {
    const sample = this.clock.update(dt, input);
    this.evaluate();
    this.bikeRock?.apply(sample.bikeRoll, sample.bikeYaw);
    const elapsed = THREE.MathUtils.clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    const speed = Math.max(0, Number.isFinite(input.speedMps) ? input.speedMps : 0);
    this.wheelAngle = (this.wheelAngle - speed * elapsed / this.wheelRadius) % (Math.PI * 2);
    this.wheelRotation.setFromAxisAngle(this.wheelAxis, this.wheelAngle);
    for (const wheel of this.wheels) wheel.object.quaternion.copy(wheel.base).multiply(this.wheelRotation);
    return sample;
  }

  private evaluate() {
    this.bikeRock?.restore();
    const weights = cyclingClipWeights(this.clock.position, this.clock.drops);
    for (let i = 0; i < this.actions.length; i++) {
      const action = this.actions[i];
      action.enabled = true;
      action.time = this.clock.phase * action.getClip().duration;
      action.setEffectiveWeight(weights[i]);
    }
    this.mixer.update(0);
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
  }
}
