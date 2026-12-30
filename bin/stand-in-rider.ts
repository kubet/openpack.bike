#!/usr/bin/env bun
// Writes cyclist/stand-in/: a rider and bike of plain blocks and tubes, made here from numbers, for
// checkouts without OpenPack's own model (it isn't in the public source). server.ts serves these
// files when the model is missing. The node, material and clip names are the ones cyclistModel.ts,
// cyclistAppearance.ts and cyclistAnimation.ts look for.
//   bun bin/stand-in-rider.ts
import { deflateSync } from "node:zlib";
import { join } from "node:path";
import * as THREE from "three";
import { CYCLING_BLEND_SAMPLES, CYCLING_DROPS_SAMPLES } from "../src/client/scene/cyclistAnimation";

const OUT = join(import.meta.dir, "../cyclist/stand-in");
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// ── Colour cells: each part's UVs sit in one cell of an 8 × 1 texture; the masks say which kit
// colour paints it (cyclistAppearance.ts: jersey, shorts, accent · gloves, socks, shoes · …).
const CELL = { skin: 0, jersey: 1, shorts: 2, accent: 3, gloves: 4, socks: 5, shoes: 6, gear: 7 };
type Cell = keyof typeof CELL;
type RGBA = [number, number, number, number];
function png(pixel: (cell: number) => RGBA): Uint8Array {
  const crc = (b: Uint8Array) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; };
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, "latin1"); out.set(data, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out;
  };
  // 8 px to a cell and 8 rows, so filtering at a cell's middle stays inside it.
  const W = 64, H = 8, raw = Buffer.alloc(H * (1 + W * 4)), head = Buffer.alloc(13);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) raw.set(pixel(x >> 3), y * (1 + W * 4) + 1 + x * 4);
  head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())]);
}
const mask = (...cells: Cell[]) => png(c => { const i = cells.findIndex(name => CELL[name] === c); return [i === 0 ? 255 : 0, i === 1 ? 255 : 0, i === 2 ? 255 : 0, 255]; });

// ── The scene, in metres: Y up, the front at −Z.
const Z = .22, WHEEL_R = .34, CRANK_R = .17;
const FRONT = V(0, WHEEL_R, Z - .5), BACK = V(0, WHEEL_R, Z + .5), BB = V(0, .27, Z + .09);
const SADDLE = V(0, .95, Z + .3), SEAT = V(0, .8, Z + .254), HEAD_TOP = V(0, .86, Z - .31), HEAD_LOW = V(0, .7, Z - .36), BAR = V(0, .92, Z - .36);
const MATERIALS = ["Stand-in | Body | Kit", "Stand-in | Helmet | Kit", "Stand-in | Glasses | Kit", "Stand-in frame", "Stand-in dark", "Stand-in metal"] as const;
type Material = typeof MATERIALS[number];
const parts = new Map<THREE.Object3D, { geometry: THREE.BufferGeometry; material: Material }>();

function node(name: string, parent: THREE.Object3D | null, at = V(0, 0, 0)): THREE.Object3D {
  const n = new THREE.Object3D(); n.name = name; n.position.copy(at); parent?.add(n); return n;
}
function part(name: string, parent: THREE.Object3D, material: Material, geometry: THREE.BufferGeometry, cell: Cell = "gear") {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry, uv = flat.attributes.uv;
  flat.computeVertexNormals();
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (CELL[cell] + .5) / 8, .5);
  parts.set(node(name, parent), { geometry: flat, material });
}
/** A straight tube from a to b, its radius going from r to r2. */
function tube(a: THREE.Vector3, b: THREE.Vector3, r: number, r2 = r, sides = 7): THREE.BufferGeometry {
  const d = b.clone().sub(a), g = new THREE.CylinderGeometry(r2, r, d.length(), sides);
  return g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), d.normalize())).translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}
const box = (w: number, h: number, d: number, at = V(0, 0, 0)) => new THREE.BoxGeometry(w, h, d).translate(at.x, at.y, at.z);
const join3 = (...list: THREE.BufferGeometry[]) => {
  const flat = list.map(g => g.index ? g.toNonIndexed() : g), out = new THREE.BufferGeometry();
  for (const [key, size] of [["position", 3], ["normal", 3], ["uv", 2]] as const)
    out.setAttribute(key, new THREE.Float32BufferAttribute(flat.flatMap(g => [...g.attributes[key].array]), size));
  return out;
};

const assembly = node("CTRL.Assembly", null), bike = node("BikeRoot", assembly);
part("Frame", bike, "Stand-in frame", join3(
  tube(BB, SEAT, .017), tube(BB, HEAD_LOW, .022), tube(SEAT, HEAD_TOP, .016), tube(HEAD_LOW, HEAD_TOP, .021),
  ...[-1, 1].flatMap(s => [tube(V(s * .03, BB.y, BB.z), V(s * .06, BACK.y, BACK.z), .01), tube(V(s * .015, SEAT.y, SEAT.z), V(s * .06, BACK.y, BACK.z), .008),
    tube(V(s * .03, HEAD_LOW.y, HEAD_LOW.z), V(s * .05, FRONT.y, FRONT.z), .012)])));
part("Saddle", bike, "Stand-in dark", join3(tube(SEAT, SADDLE, .013), box(.13, .03, .13, V(0, .96, SADDLE.z + .06)), box(.05, .03, .16, V(0, .96, SADDLE.z - .08))));
part("Bars", bike, "Stand-in dark", join3(tube(HEAD_TOP, BAR, .015), tube(V(-.2, BAR.y, BAR.z), V(.2, BAR.y, BAR.z), .014),
  ...[-1, 1].flatMap(s => { const x = s * .2, p = [V(x, .92, BAR.z), V(x, .93, BAR.z - .08), V(x, .86, BAR.z - .1), V(x, .79, BAR.z - .05), V(x, .79, BAR.z + .04)]; return p.slice(1).map((q, i) => tube(p[i], q, .013)); })));
for (const [name, at, suffix] of [["Empty_FrontWheel", FRONT, ""], ["Empty_BackWheel", BACK, ".001"]] as const) {
  const hub = node(name, bike, at);
  part(`wheel${suffix}`, hub, "Stand-in dark", new THREE.TorusGeometry(WHEEL_R - .016, .016, 6, 28).rotateY(Math.PI / 2));
  part(`hub${suffix}`, hub, "Stand-in metal", join3(tube(V(-.05, 0, 0), V(.05, 0, 0), .018),
    ...Array.from({ length: 8 }, (_, i) => { const a = i / 8 * Math.PI * 2; return tube(V(0, 0, 0), V(0, Math.cos(a) * .31, Math.sin(a) * .31), .003, .003, 4); })));
}
const crank = node("Empty_Crank", bike, BB);
part("Cranks", crank, "Stand-in metal", join3(tube(V(.045, 0, 0), V(.052, 0, 0), .095, .095, 20), box(.016, .024, CRANK_R, V(-.065, 0, CRANK_R / 2)), box(.016, .024, CRANK_R, V(.065, 0, -CRANK_R / 2)), tube(V(-.07, 0, 0), V(.07, 0, 0), .015)));

const SIDES = [["L", -1], ["R", 1]] as const;
const pedals = SIDES.map(([side, s]) => { const p = node(`CTRL.Pedal.${side}`, assembly); part(`Pedal.${side}`, p, "Stand-in dark", box(.08, .016, .07)); return { p, s }; });
for (const [side, s] of SIDES) node(`CTRL.Hand.${side}`, assembly, V(s * .2, .95, BAR.z - .06));

const TORSO = .5, UPPER_ARM = .3, FOREARM = .28, THIGH = .43, SHIN = .42;
const BODY = MATERIALS[0], rig = node("CyclistRig", assembly), root = node("Root", rig), spine = node("Spine", root);
part("Body", spine, BODY, join3(new THREE.CylinderGeometry(.19, .135, TORSO, 7).scale(1, 1, .62).translate(0, TORSO / 2 + .03, 0)), "jersey");
part("Hips", root, BODY, new THREE.IcosahedronGeometry(.15, 1).scale(1, .8, .95), "shorts");
const head = node("Head", spine, V(0, TORSO + .06, 0));
part("Face", head, BODY, join3(new THREE.CylinderGeometry(.05, .055, .12, 7).translate(0, .02, 0), new THREE.IcosahedronGeometry(.095, 1).scale(.85, 1.1, 1).translate(0, .14, -.02)), "skin");
part("Helmet", head, MATERIALS[1], new THREE.SphereGeometry(.118, 9, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(.88, .95, 1.2).translate(0, .165, .005));
part("Glasses", head, MATERIALS[2], box(.14, .035, .03, V(0, .155, -.108)));
const limbs = SIDES.map(([side, s]) => {
  const upperArm = node(`UpperArm.${side}`, spine, V(s * .18, TORSO, 0)), foreArm = node(`ForeArm.${side}`, upperArm, V(0, UPPER_ARM, 0)), hand = node(`Hand.${side}`, foreArm, V(0, FOREARM, 0));
  part(`Sleeve.${side}`, upperArm, BODY, new THREE.CylinderGeometry(.044, .058, UPPER_ARM * .7, 6).translate(0, UPPER_ARM * .35, 0), "jersey");
  part(`Cuff.${side}`, upperArm, BODY, new THREE.CylinderGeometry(.045, .046, .025, 6).translate(0, UPPER_ARM * .72, 0), "accent");
  part(`Arm.${side}`, upperArm, BODY, new THREE.CylinderGeometry(.036, .04, UPPER_ARM * .3, 6).translate(0, UPPER_ARM * .87, 0), "skin");
  part(`Fore.${side}`, foreArm, BODY, new THREE.CylinderGeometry(.027, .038, FOREARM, 6).translate(0, FOREARM / 2, 0), "skin");
  part(`Glove.${side}`, hand, BODY, box(.05, .09, .06, V(0, .02, 0)), "gloves");
  const upperLeg = node(`UpperLeg.${side}`, root, V(s * .085, 0, 0)), lowerLeg = node(`LowerLeg.${side}`, upperLeg, V(0, THIGH, 0)), foot = node(`Foot.${side}`, lowerLeg, V(0, SHIN, 0));
  part(`Short.${side}`, upperLeg, BODY, new THREE.CylinderGeometry(.066, .088, THIGH * .7, 7).translate(0, THIGH * .35, 0), "shorts");
  part(`Knee.${side}`, upperLeg, BODY, new THREE.CylinderGeometry(.05, .062, THIGH * .32, 7).translate(0, THIGH * .85, 0), "skin");
  part(`Calf.${side}`, lowerLeg, BODY, new THREE.CylinderGeometry(.045, .054, SHIN * .6, 7).translate(0, SHIN * .3, 0), "skin");
  part(`Sock.${side}`, lowerLeg, BODY, new THREE.CylinderGeometry(.034, .045, SHIN * .4, 7).translate(0, SHIN * .8, 0), "socks");
  part(`Shoe.${side}`, foot, BODY, box(.075, .065, .25, V(0, -.055, -.055)), "shoes");
  return { s, upperArm, foreArm, hand, upperLeg, lowerLeg, foot };
});

// ── Poses: where the hips, back and hands are; the legs follow the pedals.
interface Pose { hip: THREE.Vector3; lean: number; hand: THREE.Vector3; elbow: THREE.Vector3 }
const SEATED: Pose = { hip: V(0, 1.02, Z + .27), lean: .87, hand: V(.2, .96, BAR.z - .06), elbow: V(.5, -1, .3) };
const STANDING: Pose = { hip: V(0, 1.03, Z + .12), lean: .75, hand: V(.2, .96, BAR.z - .06), elbow: V(.8, -.8, .3) };
const VICTORY: Pose = { hip: V(0, 1.02, Z + .27), lean: .15, hand: V(.42, 1.93, Z + .1), elbow: V(1, -.3, .2) };
const DROPS: Pose = { hip: V(0, 1.02, Z + .27), lean: 1.06, hand: V(.2, .81, BAR.z), elbow: V(.6, -1, .4) };
const mix = (a: Pose, b: Pose, t: number): Pose => ({ hip: a.hip.clone().lerp(b.hip, t), lean: a.lean + (b.lean - a.lean) * t, hand: a.hand.clone().lerp(b.hand, t), elbow: a.elbow.clone().lerp(b.elbow, t) });

/** Turns a node so its +Y runs along `dir` (world), its X staying near the bike's. */
function aim(n: THREE.Object3D, dir: THREE.Vector3) {
  const y = dir.clone().normalize(), z = V(1, 0, 0).cross(y).normalize(), x = y.clone().cross(z);
  turn(n, new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)));
}
function turn(n: THREE.Object3D, world: THREE.Quaternion) {
  n.quaternion.copy(n.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world)); n.updateMatrixWorld(true);
}
/** Two bones from `upper` to `target`, the joint bent toward `pole`. */
function reach(upper: THREE.Object3D, lower: THREE.Object3D, a: number, b: number, target: THREE.Vector3, pole: THREE.Vector3) {
  const from = upper.getWorldPosition(V(0, 0, 0)), d = target.clone().sub(from), span = THREE.MathUtils.clamp(d.length(), Math.abs(a - b) + .001, a + b - .001);
  d.normalize();
  const side = pole.clone().addScaledVector(d, -pole.dot(d)).normalize(), cos = (a * a + span * span - b * b) / (2 * a * span);
  const joint = d.clone().multiplyScalar(cos * a).addScaledVector(side, a * Math.sqrt(Math.max(0, 1 - cos * cos)));
  aim(upper, joint); aim(lower, d.multiplyScalar(span).sub(joint));
}
function pose(p: Pose, phase: number) {
  const angle = -phase * Math.PI * 2;
  crank.rotation.x = angle; root.position.copy(p.hip); assembly.updateMatrixWorld(true);
  aim(spine, V(0, Math.cos(p.lean), -Math.sin(p.lean)));
  turn(head, new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), -.12));
  limbs.forEach((l, i) => {
    // At phase 0 the cranks are level, the left one behind and rising.
    const arm = V(0, 0, -l.s * CRANK_R).applyAxisAngle(V(1, 0, 0), angle), at = BB.clone().add(arm).setX(l.s * .11);
    pedals[i].p.position.copy(at);
    reach(l.upperLeg, l.lowerLeg, THIGH, SHIN, at.clone().add(V(-l.s * .01, .1, .06)), V(0, .3, -1));
    turn(l.foot, new THREE.Quaternion());
    reach(l.upperArm, l.foreArm, UPPER_ARM, FOREARM, p.hand.clone().setX(l.s * p.hand.x), p.elbow.clone().setX(l.s * p.elbow.x));
    l.hand.quaternion.identity();
  });
  assembly.updateMatrixWorld(true);
}

// ── The GLB.
const chunks: Uint8Array[] = [], bufferViews: object[] = [], accessors: object[] = [];
let length = 0;
function view(data: Uint8Array, target?: number): number {
  bufferViews.push({ buffer: 0, byteOffset: length, byteLength: data.length, ...(target ? { target } : {}) });
  const pad = (4 - data.length % 4) % 4; chunks.push(data, new Uint8Array(pad)); length += data.length + pad;
  return bufferViews.length - 1;
}
function accessor(values: ArrayLike<number>, type: "SCALAR" | "VEC2" | "VEC3" | "VEC4", bounds = false, target?: number): number {
  const data = Float32Array.from(values), size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
  const at = (pick: (...v: number[]) => number) => Array.from({ length: size }, (_, k) => data.reduce((m, v, i) => i % size === k ? pick(m, v) : m, data[k]));
  accessors.push({ bufferView: view(new Uint8Array(data.buffer), target), componentType: 5126, count: data.length / size, type, ...(bounds ? { min: at(Math.min), max: at(Math.max) } : {}) });
  return accessors.length - 1;
}

pose(SEATED, 0);
const order: THREE.Object3D[] = []; assembly.traverse(n => { order.push(n); });
const meshes: object[] = [], nodes = order.map(n => {
  const drawn = parts.get(n), out: Record<string, unknown> = { name: n.name, translation: n.position.toArray(), rotation: n.quaternion.toArray() };
  if (n.children.length) out.children = n.children.map(c => order.indexOf(c));
  if (drawn) {
    const { position, normal, uv } = drawn.geometry.attributes;
    out.mesh = meshes.push({ name: n.name, primitives: [{ material: MATERIALS.indexOf(drawn.material), attributes: { POSITION: accessor(position.array, "VEC3", true, 34962), NORMAL: accessor(normal.array, "VEC3", false, 34962), TEXCOORD_0: accessor(uv.array, "VEC2", false, 34962) } }] }) - 1;
  }
  return out;
});
const KEYS = 24, times = accessor(Array.from({ length: KEYS + 1 }, (_, i) => i / KEYS), "SCALAR", true);
const moved = [root, crank, ...pedals.map(p => p.p)], turned = [crank, spine, head, ...limbs.flatMap(l => [l.upperArm, l.foreArm, l.hand, l.upperLeg, l.lowerLeg, l.foot])];
const clip = (name: string, p: Pose) => {
  const at = moved.map(() => [] as number[]), rot = turned.map(() => [] as number[]);
  for (let i = 0; i <= KEYS; i++) { pose(p, i / KEYS); moved.forEach((n, k) => at[k].push(...n.position.toArray())); turned.forEach((n, k) => rot[k].push(...n.quaternion.toArray())); }
  const samplers: object[] = [], channels: object[] = [];
  const track = (n: THREE.Object3D, path: string, output: number) => { channels.push({ sampler: samplers.push({ input: times, output, interpolation: "LINEAR" }) - 1, target: { node: order.indexOf(n), path } }); };
  moved.forEach((n, k) => track(n, "translation", accessor(at[k], "VEC3")));
  turned.forEach((n, k) => track(n, "rotation", accessor(rot[k], "VEC4")));
  return { name, samplers, channels };
};
const animations = [
  ...CYCLING_BLEND_SAMPLES.map(s => clip(s.name, mix(SEATED, s.position < 0 ? STANDING : VICTORY, Math.abs(s.position)))),
  ...CYCLING_DROPS_SAMPLES.map(s => clip(s.name, mix(SEATED, DROPS, s.drops))),
];
const image = view(png(c => c === CELL.skin ? [205, 150, 112, 255] : [255, 255, 255, 255]));
const paint = (name: Material) => {
  const kit = name.includes("|"), metal = name.endsWith("metal");
  return { name, pbrMetallicRoughness: { metallicFactor: metal ? .5 : 0, roughnessFactor: metal ? .4 : .8, ...(kit ? { baseColorTexture: { index: 0 } } : { baseColorFactor: metal ? [.5, .52, .55, 1] : name.endsWith("dark") ? [.03, .03, .035, 1] : [1, 1, 1, 1] }) } };
};
const json = Buffer.from(JSON.stringify({
  asset: { version: "2.0", generator: "OpenPack bin/stand-in-rider.ts" }, scene: 0, scenes: [{ nodes: [0] }], nodes, meshes, animations, accessors, bufferViews,
  materials: MATERIALS.map(paint), textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 9728, minFilter: 9728 }], images: [{ mimeType: "image/png", bufferView: image }], buffers: [{ byteLength: length }],
}));
const text = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, " ")]), body = Buffer.concat(chunks);
const header = Buffer.alloc(20), second = Buffer.alloc(8);
header.write("glTF", 0, "latin1"); header.writeUInt32LE(2, 4); header.writeUInt32LE(28 + text.length + body.length, 8); header.writeUInt32LE(text.length, 12); header.write("JSON", 16, "latin1");
second.writeUInt32LE(body.length, 0); second.write("BIN\0", 4, "latin1");

await Bun.write(join(OUT, "cyclist-animation-suite.glb"), Buffer.concat([header, text, second, body]));
await Bun.write(join(OUT, "appearance/Body_Kit.png"), mask("jersey", "shorts", "accent"));
await Bun.write(join(OUT, "appearance/Body_Gear.png"), mask("gloves", "socks", "shoes"));
for (const name of ["Helmet", "Glasses"]) await Bun.write(join(OUT, `appearance/${name}.png`), mask("gear"));
await Bun.write(join(OUT, "appearance/Bike_Livery.png"), png(() => [0, 0, 0, 255]));
console.log(`Stand-in rider: ${meshes.length} parts, ${animations.length} clips, ${Math.round((28 + text.length + body.length) / 1024)} KB`);
