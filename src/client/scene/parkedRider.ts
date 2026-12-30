// A rider standing over the bike, as at a start line: feet down either side of the top tube, in
// front of the saddle, hands on the hoods. Built from the model's own standing rest pose: the arms
// and fingers take the seated clip's hood grip (so wrists and fingers sit as in the ride), the
// torso leans until the grip reaches, and two-bone IK puts the feet on the ground and the wrists on
// the hoods. A slow idle keeps him alive: breathing, a weight shift from foot to foot, and glances
// (at you, up the road, down at the bike).
import * as THREE from "three";

const key = (name: string) => name.replace(/[^a-z0-9]/gi, "").toLowerCase();
const FINGERS = ["Index", "Middle", "Ring", "Little", "Thumb"].flatMap(f => ["01", "02", "03"].map(n => `${f}.${n}`));

/** Where the head looks, in degrees: yaw left (+) / right (−) of straight ahead, pitch up (+). */
interface Gaze { yaw: number; pitch: number }

interface Saved { node: THREE.Object3D; position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3 }

const V1 = new THREE.Vector3(), V2 = new THREE.Vector3(), V3 = new THREE.Vector3(), V4 = new THREE.Vector3();
const Q1 = new THREE.Quaternion(), Q2 = new THREE.Quaternion();
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);

/** Critically damped approach of `value` to `target` (rate per second). */
const damp = (value: number, target: number, rate: number, dt: number) => target + (value - target) * Math.exp(-rate * dt);

export class ParkedRider {
  private nodes = new Map<string, THREE.Object3D>();
  private rest: Saved[] = [];
  private assembly: THREE.Object3D;
  private toAssembly = new THREE.Matrix4();
  /** Seated clip, in assembly space and parents' space: the hood grip. */
  private grip = new Map<string, THREE.Quaternion>();
  private hood = { L: new THREE.Vector3(), R: new THREE.Vector3() };
  private handTurn = { L: new THREE.Quaternion(), R: new THREE.Quaternion() };
  private elbowSide = { L: new THREE.Vector3(), R: new THREE.Vector3() };
  private headRest = new THREE.Quaternion();
  private footRest = { L: new THREE.Quaternion(), R: new THREE.Quaternion() };
  private ground = 0;
  private ankleHeight = 0;
  private hip = new THREE.Vector3();
  private lean = 0;
  private time = 0;
  private gaze: Gaze = { yaw: 0, pitch: 0 };
  private gazeGoal: Gaze = { yaw: 0, pitch: 0 };
  private nextGlance = 2.5;
  private held: { gaze: Gaze; until: number } | null = null;
  private random: () => number;
  readonly ready: boolean;

  constructor(root: THREE.Object3D, clips: THREE.AnimationClip[], seed = 7) {
    let s = seed >>> 0;
    this.random = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    root.traverse(node => { const k = key(node.name); if (!this.nodes.has(k)) this.nodes.set(k, node); });
    const assembly = this.get("CTRL.Assembly");
    const needed = ["Root", "Hip", "Spine", "Chest", "Neck", "Head", ...["L", "R"].flatMap(s => ["Shoulder", "UpperArm", "ForeArm", "Hand", "UpperLeg", "LowerLeg", "Foot"].map(b => `${b}.${s}`))];
    const seated = clips.find(c => c.name === "Seated");
    this.ready = !!assembly && !!seated && needed.every(n => this.get(n));
    this.assembly = assembly ?? root;
    if (!this.ready) return;
    root.traverse(node => this.rest.push({ node, position: node.position.clone(), quaternion: node.quaternion.clone(), scale: node.scale.clone() }));
    root.updateMatrixWorld(true);
    this.toAssembly.copy(this.assembly.matrixWorld).invert();

    // Ground: the bottom of the tyres. Ankle height: the rest pose's ankle over the sole.
    let ground = Infinity, sole = Infinity;
    root.traverse(node => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      const name = key(mesh.name);
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox!.clone().applyMatrix4(V1.set(0, 0, 0) && new THREE.Matrix4().multiplyMatrices(this.toAssembly, mesh.matrixWorld));
      if (/^wheel/.test(name)) ground = Math.min(ground, box.min.y);
      if (name === "body") sole = Math.min(sole, box.min.y);
    });
    this.ground = Number.isFinite(ground) ? ground : 0;
    this.ankleHeight = Number.isFinite(sole) ? this.local(this.get("Foot.L")!, V1).y - sole : .08;
    this.headRest.copy(this.assemblyQuaternion(this.get("Head")!));
    for (const side of ["L", "R"] as const) this.footRest[side].copy(this.assemblyQuaternion(this.get(`Foot.${side}`)!));

    // The seated clip at the top of the stroke: where the wrists meet the hoods, how the arms,
    // hands and fingers hold them.
    const mixer = new THREE.AnimationMixer(root);
    mixer.clipAction(seated!).play();
    mixer.update(0);
    root.updateMatrixWorld(true);
    for (const side of ["L", "R"] as const) {
      this.local(this.get(`Hand.${side}`)!, this.hood[side]);
      this.handTurn[side].copy(this.assemblyQuaternion(this.get(`Hand.${side}`)!));
      // The elbow's side of the shoulder–wrist line: the bend plane the clip holds the hoods in.
      const a = this.local(this.get(`UpperArm.${side}`)!, V1), b = this.local(this.get(`ForeArm.${side}`)!, V2), c = this.local(this.get(`Hand.${side}`)!, V3);
      const dir = V4.subVectors(c, a).normalize();
      this.elbowSide[side].subVectors(b, a).addScaledVector(dir, -V2.clone().sub(a).dot(dir)).normalize();
      for (const bone of ["Shoulder", "UpperArm", "ForeArm", "Hand", ...FINGERS]) {
        const node = this.get(`${bone}.${side}`);
        if (node) this.grip.set(`${bone}.${side}`, node.quaternion.clone());
      }
    }
    mixer.stopAllAction();
    mixer.uncacheRoot(root);
    this.restore();
    root.traverse(node => { const mesh = node as THREE.Mesh; if (mesh.morphTargetInfluences) mesh.morphTargetInfluences.fill(0); });

    // Stance: hips over the top tube just in front of the saddle nose, knees a little soft.
    const seat = this.get("seat");
    let nose = this.hood.L.z + .6;
    if (seat) { const box = (seat as THREE.Mesh).geometry.boundingBox!.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(this.toAssembly, seat.matrixWorld)); nose = box.min.z; }
    const hipRest = this.local(this.get("Hip")!, new THREE.Vector3());
    const legs = this.local(this.get("LowerLeg.L")!, V1).distanceTo(this.local(this.get("UpperLeg.L")!, V2)) + this.local(this.get("Foot.L")!, V3).distanceTo(V1);
    const spread = .24 - Math.abs(this.local(this.get("UpperLeg.L")!, V4).x);
    this.hip.set(0, this.ground + this.ankleHeight + Math.sqrt(Math.max(0, (legs * .975) ** 2 - spread * spread)), nose - .17);
    void hipRest;
    this.lean = this.solveLean();
  }

  private get(name: string) { return this.nodes.get(key(name)); }

  private restore() { for (const r of this.rest) { r.node.position.copy(r.position); r.node.quaternion.copy(r.quaternion); r.node.scale.copy(r.scale); } this.assembly.updateMatrixWorld(true); }

  /** Assembly-space position of a node. */
  private local(node: THREE.Object3D, out: THREE.Vector3) { return out.setFromMatrixPosition(node.matrixWorld).applyMatrix4(this.toAssembly); }

  private assemblyQuaternion(node: THREE.Object3D) {
    return this.assembly.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(node.getWorldQuaternion(new THREE.Quaternion()));
  }

  /** Sets a node's orientation, given in assembly space. */
  private setAssemblyQuaternion(node: THREE.Object3D, q: THREE.Quaternion) {
    const world = this.assembly.getWorldQuaternion(Q1).multiply(q);
    node.quaternion.copy(node.parent!.getWorldQuaternion(Q2).invert().multiply(world));
    node.updateMatrixWorld(true);
  }

  /** Turns a node about an assembly-space axis through its own origin. */
  private turn(node: THREE.Object3D, axis: THREE.Vector3, angle: number) {
    if (!angle) return;
    this.setAssemblyQuaternion(node, new THREE.Quaternion().setFromAxisAngle(axis, angle).multiply(this.assemblyQuaternion(node)));
  }

  /** Moves the rig root so the hips sit at `at` (assembly space). */
  private placeHips(at: THREE.Vector3) {
    const root = this.get("Root")!, hip = this.get("Hip")!;
    const delta = V1.subVectors(at, this.local(hip, V2));
    const parent = root.parent!;
    const inv = new THREE.Matrix4().copy(parent.matrixWorld).invert().multiply(this.assembly.matrixWorld);
    const from = V3.set(0, 0, 0).applyMatrix4(inv), to = V4.copy(delta).applyMatrix4(inv);
    root.position.add(to.sub(from));
    root.updateMatrixWorld(true);
  }

  /** Two-bone IK in assembly space: the middle joint goes toward `pole`, the end reaches `target`. */
  private reach(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3, pole: THREE.Vector3) {
    const a = this.local(upper, new THREE.Vector3()), b = this.local(lower, new THREE.Vector3()), c = this.local(end, new THREE.Vector3());
    const l1 = a.distanceTo(b), l2 = b.distanceTo(c);
    const toTarget = new THREE.Vector3().subVectors(target, a), dist = THREE.MathUtils.clamp(toTarget.length(), Math.abs(l1 - l2) + 1e-4, l1 + l2 - 1e-4);
    const dir = toTarget.normalize();
    const side = pole.clone().addScaledVector(dir, -pole.dot(dir));
    if (side.lengthSq() < 1e-10) return;
    side.normalize();
    const cos = THREE.MathUtils.clamp((l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist), -1, 1);
    const joint = a.clone().addScaledVector(dir, l1 * cos).addScaledVector(side, l1 * Math.sqrt(1 - cos * cos));
    this.setAssemblyQuaternion(upper, Q1.setFromUnitVectors(b.clone().sub(a).normalize(), joint.clone().sub(a).normalize()).clone().multiply(this.assemblyQuaternion(upper)));
    const bent = this.local(lower, new THREE.Vector3()), tip = this.local(end, new THREE.Vector3());
    const goal = a.clone().addScaledVector(dir, dist);
    this.setAssemblyQuaternion(lower, Q1.setFromUnitVectors(tip.sub(bent).normalize(), goal.sub(bent).normalize()).clone().multiply(this.assemblyQuaternion(lower)));
  }

  /** Arms and fingers as they hold the hoods in the seated clip (relative to the chest). */
  private takeGrip() {
    for (const [name, q] of this.grip) this.get(name)!.quaternion.copy(q);
    this.assembly.updateMatrixWorld(true);
  }

  /** The torso lean (radians) at which the gripping arms reach the hoods with the elbows a little bent. */
  private solveLean(): number {
    let lo = 0, hi = THREE.MathUtils.degToRad(70);
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      this.pose(mid, 0, 0, { yaw: 0, pitch: 0 }, false);
      const shoulder = this.local(this.get("UpperArm.L")!, new THREE.Vector3()), elbow = this.local(this.get("ForeArm.L")!, new THREE.Vector3()), wrist = this.local(this.get("Hand.L")!, new THREE.Vector3());
      const arm = shoulder.distanceTo(elbow) + elbow.distanceTo(wrist);
      if (shoulder.distanceTo(this.hood.L) > arm * .93) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  /** Builds the stance: lean (radians), hip sway (m), breath (−1..1), head gaze. */
  private pose(lean: number, sway: number, breath: number, gaze: Gaze, limbs = true) {
    this.restore();
    this.placeHips(V1.set(this.hip.x + sway, this.hip.y + .003 * breath, this.hip.z));
    // A little of the weight shift rolls the pelvis toward the loaded leg.
    this.turn(this.get("Hip")!, Z, -sway * 1.1);
    // Forward lean, most of it low in the back; the breath lifts the chest.
    this.turn(this.get("Spine")!, X, -lean * .55);
    this.turn(this.get("Chest")!, X, -lean * .45 + THREE.MathUtils.degToRad(.8) * breath);
    this.takeGrip();
    if (limbs) {
      for (const side of ["L", "R"] as const) {
        const sign = side === "L" ? -1 : 1;
        this.reach(this.get(`UpperArm.${side}`)!, this.get(`ForeArm.${side}`)!, this.get(`Hand.${side}`)!, this.hood[side], this.elbowSide[side]);
        this.setAssemblyQuaternion(this.get(`Hand.${side}`)!, this.handTurn[side]);
        const foot = V4.set(sign * .24, this.ground + this.ankleHeight, this.hip.z - .02);
        this.reach(this.get(`UpperLeg.${side}`)!, this.get(`LowerLeg.${side}`)!, this.get(`Foot.${side}`)!, foot, new THREE.Vector3(sign * .25, 0, -1));
        // Shoes flat on the ground, toes a little out.
        this.setAssemblyQuaternion(this.get(`Foot.${side}`)!, new THREE.Quaternion().setFromAxisAngle(Y, -sign * THREE.MathUtils.degToRad(7)).multiply(this.footRest[side]));
      }
    }
    // The neck takes part of the lean back, the head the rest: it looks where the gaze says.
    this.turn(this.get("Neck")!, X, lean * .45);
    const look = new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(gaze.pitch), THREE.MathUtils.degToRad(gaze.yaw), 0, "YXZ"));
    this.setAssemblyQuaternion(this.get("Head")!, look.multiply(this.headRest));
  }

  /** Looks at something for a while (degrees), then goes back to glancing around. */
  hold(gaze: Gaze, seconds: number) { this.held = { gaze, until: this.time + seconds }; }

  /** `viewer`: the camera, in world space; he glances at it now and then. */
  update(dt: number, viewer?: THREE.Vector3) {
    if (!this.ready) return;
    const step = THREE.MathUtils.clamp(dt, 0, .1);
    this.time += step;
    this.assembly.updateWorldMatrix(true, false);
    this.toAssembly.copy(this.assembly.matrixWorld).invert();
    // Glances: at you, up the road, down at the bars, back over a shoulder.
    if (this.held && this.time > this.held.until) this.held = null;
    if (this.time >= this.nextGlance && !this.held) {
      const r = this.random();
      let toViewer = 25;
      if (viewer) { const at = V1.copy(viewer).applyMatrix4(this.toAssembly); toViewer = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(Math.atan2(-at.x, -at.z)), -55, 55); }
      this.gazeGoal = r < .42 ? { yaw: toViewer, pitch: 2 } : r < .7 ? { yaw: (this.random() - .5) * 16, pitch: 0 } : r < .86 ? { yaw: 6, pitch: -24 } : { yaw: (this.random() < .5 ? -1 : 1) * 48, pitch: -4 };
      this.nextGlance = this.time + 2.8 + this.random() * 4.2;
    }
    const goal = this.held?.gaze ?? this.gazeGoal;
    this.gaze.yaw = damp(this.gaze.yaw, goal.yaw, 3.2, step);
    this.gaze.pitch = damp(this.gaze.pitch, goal.pitch, 3.2, step);
    const breath = Math.sin(this.time * Math.PI * 2 / 4.3);
    const sway = .016 * Math.sin(this.time * Math.PI * 2 / 11) + .004 * Math.sin(this.time * Math.PI * 2 / 3.7);
    this.pose(this.lean, sway, breath, this.gaze);
  }

  dispose() { if (this.ready) this.restore(); }
}
