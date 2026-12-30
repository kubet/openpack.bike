/** Street furniture silhouettes after the reference sheets (lamps, signals, signs, benches, bins,
 *  bollards, bike racks, planters, stone cubes): a few flat-shaded, vertex-coloured primitives
 *  each, merged by `worldAssetGeometry` into one instanced draw per kind (the traffic signs one
 *  draw for all of them, in variants: `ASSET_VARIANTS`). Local +x is the side an asset faces (a
 *  lamp's arm, a signal's lenses, a sign's face, a bench's seat); y up from the ground, which
 *  `worldAssetGeometry` sets at the lowest point (the worker seats it a few cm deep). */
import * as THREE from "three";
import { ASSET_VARIANTS, type WorldAssetKind } from "../../terrain/scatter/worldScatter";

export type FurnitureAssetKind = Extract<WorldAssetKind, "lampCurved" | "lantern" | "signal" | "sign" | "directionSign" | "bench" | "benchBlock" | "bin" | "bollard" | "post" | "bikeRack" | "planter" | "planterTree" | "stoneCube" | "railing">;
export const FURNITURE_ASSETS: readonly FurnitureAssetKind[] = ["lampCurved", "lantern", "signal", "sign", "directionSign", "bench", "benchBlock", "bin", "bollard", "post", "bikeRack", "planter", "planterTree", "stoneCube", "railing"];
export type SignVariant = typeof ASSET_VARIANTS.sign[number];
export const isFurnitureAsset = (kind: WorldAssetKind): kind is FurnitureAssetKind => (FURNITURE_ASSETS as readonly string[]).includes(kind);
/** Low furniture casts a shadow to sit on the paving; poles and signs do not (as the lamps). */
export const FURNITURE_SHADOWS: ReadonlySet<WorldAssetKind> = new Set<WorldAssetKind>(["bench", "benchBlock", "bin", "planter", "planterTree", "stoneCube"]);
/** Height of a tree planter's soil, where its tree stands (m). */
export const PLANTER_TREE_SOIL = .86;

// Palette (sRGB), from the reference crops.
const GALVANIZED = 0x959ba2, GALVANIZED_DARK = 0x747a81, IRON = 0x222427, STEEL = 0x3a3d42, BOLLARD_BLACK = 0x2a2c30;
const CONCRETE = 0x94908a, CONCRETE_LIGHT = 0xb3afa7, CONCRETE_DARK = 0x7e7b77, TIMBER = 0x74503a, TIMBER_DARK = 0x5e3f2b, SOIL = 0x5b4634;
const SIGNAL_BODY = 0x33373c, SIGNAL_BACK = 0x26292d, SIGNAL_RING = 0x141517, SIGNAL_RED_DARK = 0x4a1c19, SIGNAL_AMBER_DARK = 0x4d3c19, SIGNAL_GREEN_LIT = 0x52f08c;
const WARM_GLASS = 0xf6d98e, LENS = 0xf2ecd8, SIGN_BLUE = 0x1f5fbf, SIGN_WHITE = 0xf2f2ee, SIGN_BACK = 0xa7adb3, SIGN_INK = 0x1b1d20;
const SIGN_RED = 0xc4282b, SIGN_YELLOW = 0xf0bf2a, POLE_CONCRETE = 0x9d9a94, LUMINAIRE = 0x4b4f55;

function paint(geometry: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  if (flat !== geometry) geometry.dispose();
  flat.deleteAttribute("uv");
  const c = new THREE.Color(hex), values = new Float32Array(flat.attributes.position.count * 3);
  for (let i = 0; i < values.length; i += 3) { values[i] = c.r; values[i + 1] = c.g; values[i + 2] = c.b; }
  flat.setAttribute("color", new THREE.BufferAttribute(values, 3));
  return flat;
}
/** Add a primitive: turned `ry` about y, then placed at (x, y, z). */
function add(parts: THREE.BufferGeometry[], geometry: THREE.BufferGeometry, hex: number, x = 0, y = 0, z = 0, ry = 0) {
  if (ry) geometry.rotateY(ry);
  geometry.translate(x, y, z); parts.push(paint(geometry, hex));
}
/** A box from y0 to y1, centred on (x, z). */
const block = (parts: THREE.BufferGeometry[], w: number, y0: number, y1: number, d: number, hex: number, x = 0, z = 0, ry = 0) => add(parts, new THREE.BoxGeometry(w, y1 - y0, d), hex, x, (y0 + y1) / 2, z, ry);
/** A round rod from a to b in the x–y plane at depth z (open ends: always joined or capped). */
function rod(parts: THREE.BufferGeometry[], ax: number, ay: number, bx: number, by: number, r: number, sides: number, hex: number, z = 0) {
  const len = Math.hypot(bx - ax, by - ay), g = new THREE.CylinderGeometry(r, r, len, sides, 1, true);
  g.rotateZ(Math.atan2(-(bx - ax), by - ay)); g.translate((ax + bx) / 2, (ay + by) / 2, z); parts.push(paint(g, hex));
}
/** A flat face toward +x at depth x (toward -x where `toward` is -1): a convex polygon of (z, y)
 *  corners in order round it (as seen from the front, +z is to the viewer's left). */
function face(parts: THREE.BufferGeometry[], x: number, corners: [number, number][], hex: number, toward = 1) {
  const g = new THREE.BufferGeometry(), p: number[] = [];
  // Counter-clockwise in (z, y) faces +x.
  let area = 0; for (let k = 0; k < corners.length; k++) { const a = corners[k], b = corners[(k + 1) % corners.length]; area += a[0] * b[1] - b[0] * a[1]; }
  const pts = area * toward < 0 ? [...corners].reverse() : corners;
  for (let k = 1; k + 1 < pts.length; k++) for (const [z, y] of [pts[0], pts[k + 1], pts[k]]) p.push(x, y, z);
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3)); g.computeVertexNormals(); parts.push(paint(g, hex));
}
const rect = (z: number, y: number, w: number, h: number): [number, number][] => [[z - w / 2, y - h / 2], [z + w / 2, y - h / 2], [z + w / 2, y + h / 2], [z - w / 2, y + h / 2]];
/** A clipped shrub: a once-subdivided icosahedron with its vertices nudged in and out (the
 *  reference's leafy lumps), each facet its own green. */
function shrub(parts: THREE.BufferGeometry[], r: number, y: number, hex: number) {
  const g = new THREE.IcosahedronGeometry(r, 1), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const k = 1 + .14 * Math.sin(p.getX(i) * 9.1 + p.getY(i) * 5.3) * Math.cos(p.getZ(i) * 7.7); p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * .9, p.getZ(i) * k); }
  g.translate(0, y, 0);
  const flat = g.index ? g.toNonIndexed() : g; if (flat !== g) g.dispose(); flat.deleteAttribute("uv");
  const base = new THREE.Color(hex), yellow = new THREE.Color(0xb8cc4a), c = new THREE.Color(), values = new Float32Array(flat.attributes.position.count * 3);
  for (let f = 0; f < values.length / 9; f++) {
    const t = Math.abs(Math.sin((f + 1) * 12.9898) * 43758.5453) % 1;
    c.copy(base).lerp(yellow, t > .72 ? (t - .72) * .8 : 0).multiplyScalar(.86 + t * .28);
    for (let v = 0; v < 3; v++) values.set([c.r, c.g, c.b], f * 9 + v * 3);
  }
  flat.setAttribute("color", new THREE.BufferAttribute(values, 3)); parts.push(flat);
}
/** A square planter box of concrete: a slightly wider foot, the box, a soil top at `h`. */
function planterBox(parts: THREE.BufferGeometry[], w: number, h: number, hex: number) {
  block(parts, w + .04, 0, .08, w + .04, CONCRETE_DARK);
  block(parts, w, .08, h + .04, w, hex);
  const soil = new THREE.PlaneGeometry(w - .12, w - .12); soil.rotateX(-Math.PI / 2); add(parts, soil, SOIL, 0, h, 0);
}

/** Mark primitives as one variant's (index `variant` of its kind's `ASSET_VARIANTS`): the world
 *  asset material draws them only on instances of that variant. */
export function tagVariant(parts: THREE.BufferGeometry[], variant: number) {
  for (const g of parts) g.setAttribute("variant", new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(variant + 1), 1));
}
/** The back of a sign plate (normal -x) at depth x: the same corners as `face` takes. */
const back = (parts: THREE.BufferGeometry[], x: number, pts: [number, number][], hex: number) => face(parts, x, pts, hex, -1);
/** A stroke `t` wide from (z0, y0) to (z1, y1), as `face` takes it. */
const stroke = (z0: number, y0: number, z1: number, y1: number, t: number): [number, number][] => { const l = Math.hypot(z1 - z0, y1 - y0) || 1, nz = -(y1 - y0) / l * t / 2, ny = (z1 - z0) / l * t / 2; return [[z0 + nz, y0 + ny], [z0 - nz, y0 - ny], [z1 - nz, y1 - ny], [z1 + nz, y1 + ny]]; };
/** A regular polygon of `n` corners round (z, y), the first at angle `a0` from +z, as `face` takes them. */
const ngon = (z: number, y: number, r: number, n: number, a0 = 0): [number, number][] => Array.from({ length: n }, (_, k) => [z + r * Math.cos(a0 + k * 2 * Math.PI / n), y + r * Math.sin(a0 + k * 2 * Math.PI / n)] as [number, number]);
/** A sign post: a slim galvanized tube, four-sided (8 triangles; open ends: the plate hides its top), at z. */
const signPost = (parts: THREE.BufferGeometry[], h: number, z = 0) => add(parts, new THREE.CylinderGeometry(.034, .038, h, 4, 1, true), GALVANIZED, 0, h / 2, z, Math.PI / 4);
/** Stroke glyphs on a sign face at depth x, as rects (z centre, y centre, width, height) in a
 *  glyph box `w` × `h` whose centre is (z, y); +z is the viewer's left, so a glyph's "left" stroke is at +z. */
function glyph(parts: THREE.BufferGeometry[], x: number, ch: string, z: number, y: number, w: number, h: number, t: number, hex: number) {
  const L = z + (w - t) / 2, R = z - (w - t) / 2, T = y + (h - t) / 2, B = y - (h - t) / 2, M = y, full = (zc: number) => rect(zc, y, t, h);
  const bar = (yc: number) => rect(z, yc, w, t), upper = (zc: number) => rect(zc, (M + T) / 2, t, T - M), lower = (zc: number) => rect(zc, (M + B) / 2, t, M - B);
  const strokes: Record<string, [number, number][][]> = {
    S: [bar(T), bar(M), bar(B), upper(L), lower(R)], T: [bar(T), rect(z, y - t / 4, t, h - t / 2)], O: [full(L), full(R), rect(z, T, w - 2 * t, t), rect(z, B, w - 2 * t, t)],
    P: [full(L), rect(z - t / 2, T, w - t, t), rect(z - t / 2, M, w - t, t), rect(R, (M + T) / 2, t, T - M - t)],
    "5": [bar(T), bar(M), bar(B), upper(L), lower(R)], "0": [full(L), full(R), rect(z, T, w - 2 * t, t), rect(z, B, w - 2 * t, t)],
    "8": [full(L), full(R), rect(z, T, w - 2 * t, t), rect(z, M, w - 2 * t, t), rect(z, B, w - 2 * t, t)],
  };
  for (const p of strokes[ch]) face(parts, x, p, hex);
}
/**
 * Traffic signs after ref2's SIGNS row, each at most ~60 triangles: a slim galvanized post, the
 * plate's grey back, its face toward +x. Plates 0.7 m (the European middle size), their centres
 * about 2.3 m up (a sidewalk's clearance beneath); the place-name board 1.4 m wide on two posts.
 */
function signParts(variant: SignVariant): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [], y = 2.35;
  if (variant === "crossing") {
    // Pedestrian crossing sign (reference: the blue square sign): a blue panel in a white rim, a
    // white triangle with a dark walking figure on zebra bars.
    signPost(parts, 2.84); back(parts, .045, rect(0, 2.52, .64, .64), SIGN_BACK);
    face(parts, .05, rect(0, 2.52, .64, .64), SIGN_WHITE);
    face(parts, .052, rect(0, 2.52, .56, .56), SIGN_BLUE);
    face(parts, .054, [[-.22, 2.34], [.22, 2.34], [0, 2.73]], SIGN_WHITE);
    for (let k = -1; k <= 1; k++) face(parts, .056, rect(k * .09, 2.39, .05, .04), SIGN_INK);
    face(parts, .056, rect(.01, 2.61, .045, .045), SIGN_INK);
    face(parts, .056, [[-.02, 2.44], [.035, 2.44], [.03, 2.58], [-.01, 2.58]], SIGN_INK);
  } else if (variant === "stop") {
    // STOP: a red octagon (flat on top) in a white rim, the word in white strokes.
    const oct = (r: number) => ngon(0, y, r, 8, Math.PI / 8);
    signPost(parts, y); back(parts, .04, oct(.38), SIGN_BACK);
    face(parts, .05, oct(.38), SIGN_WHITE); face(parts, .052, oct(.345), SIGN_RED);
    [..."STOP"].forEach((ch, k) => glyph(parts, .054, ch, .165 - k * .11, y, .085, .15, .03, SIGN_WHITE));
  } else if (variant === "yield") {
    // Yield: a white triangle, point down, in a red border.
    const tri = (s: number, top: number): [number, number][] => [[-s / 2, top], [0, top - s * Math.sqrt(3) / 2], [s / 2, top]];
    signPost(parts, 2.4); back(parts, .04, tri(.8, 2.55), SIGN_BACK);
    face(parts, .05, tri(.8, 2.55), SIGN_RED); face(parts, .052, tri(.49, 2.46), SIGN_WHITE);
  } else if (variant === "priority") {
    // Priority road: a yellow square on its corner in a white rim with a dark edge.
    const diamond = (r: number) => ngon(0, y, r, 4);
    signPost(parts, y); back(parts, .04, diamond(.44), SIGN_BACK);
    face(parts, .05, diamond(.44), SIGN_WHITE); face(parts, .052, diamond(.31), SIGN_YELLOW);
  } else if (variant === "cycle") {
    // Cycle track (a round blue mandatory sign in a white rim): a white bicycle, two wheels and
    // a frame between them.
    const disc = (r: number) => ngon(0, y, r, 10, Math.PI / 2);
    signPost(parts, y); back(parts, .04, disc(.32), SIGN_BACK);
    face(parts, .05, disc(.32), SIGN_WHITE); face(parts, .052, disc(.3), SIGN_BLUE);
    for (const z of [.12, -.12]) { face(parts, .054, ngon(z, y - .06, .08, 6), SIGN_WHITE); face(parts, .056, ngon(z, y - .06, .05, 6), SIGN_BLUE); }
    face(parts, .058, stroke(-.12, y - .06, .01, y + .06, .032), SIGN_WHITE); face(parts, .058, stroke(.01, y + .06, .12, y - .06, .032), SIGN_WHITE);
  } else if (variant === "speed50" || variant === "speed80") {
    // Speed limit: a white disc in a red ring, the limit in dark strokes.
    const disc = (r: number) => ngon(0, y, r, 10, Math.PI / 2);
    signPost(parts, y); back(parts, .04, disc(.33), SIGN_BACK);
    face(parts, .05, disc(.33), SIGN_RED); face(parts, .052, disc(.25), SIGN_WHITE);
    [...variant.slice(5)].forEach((ch, k) => glyph(parts, .054, ch, .07 - k * .14, y, .11, .2, .035, SIGN_INK));
  } else {
    // Place-name board at a settlement's entry: yellow in a dark rim on two posts, the name as
    // dark word bars; its back, for traffic leaving, the same board struck through in red.
    for (const z of [.55, -.55]) signPost(parts, 1.98, z);
    const by = 1.75, name = (x: number, s: number, draw: typeof face) => { let z = .58 * s; for (const w of [.34, .5]) { draw(parts, x, rect(z - s * .025, by + .015, .05, .19), SIGN_INK); draw(parts, x, rect(z - s * (.07 + w / 2), by - .015, w, .13), SIGN_INK); z -= s * (w + .15); } };
    face(parts, .05, rect(0, by, 1.4, .5), SIGN_INK); face(parts, .052, rect(0, by, 1.34, .44), SIGN_YELLOW); name(.054, 1, face);
    back(parts, .04, rect(0, by, 1.4, .5), SIGN_INK); back(parts, .038, rect(0, by, 1.34, .44), SIGN_YELLOW); name(.036, -1, back);
    back(parts, .034, stroke(-.6, by - .19, .6, by + .19, .07), SIGN_RED);
  }
  return parts;
}
/**
 * Village street light ("bandera": ref2 STREET LIGHTS, the pole of European village and
 * suburban streets): a tapered round concrete pole 9 m tall, a galvanized bracket arm rising over
 * the road (+x) on a diagonal strut, a slim luminaire with a pale lens tilted up a little.
 */
export function banderaParts(): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [];
  add(parts, new THREE.CylinderGeometry(.085, .16, 9, 7, 1, true), POLE_CONCRETE, 0, 4.5, 0);
  const cap = new THREE.CircleGeometry(.085, 7); cap.rotateX(-Math.PI / 2); add(parts, cap, POLE_CONCRETE, 0, 9, 0);
  rod(parts, .05, 7.7, 1.72, 8, .035, 5, GALVANIZED);
  rod(parts, .08, 7.05, .9, 7.85, .025, 4, GALVANIZED);
  const head = new THREE.BoxGeometry(.64, .1, .26); head.rotateZ(.14); add(parts, head, LUMINAIRE, 1.98, 8.05, 0);
  const lens = new THREE.PlaneGeometry(.54, .2); lens.rotateX(Math.PI / 2); lens.rotateZ(.14); add(parts, lens, LENS, 1.99, 7.995, 0);
  return parts;
}

/** Primitives of one furniture asset (merged and grounded by `worldAssetGeometry`; a tree
 *  planter's tree is added there, standing on PLANTER_TREE_SOIL). */
export function furnitureParts(kind: FurnitureAssetKind): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [];
  if (kind === "lampCurved") {
    // Main-street lamp (reference: second street light): a galvanized pole on a square base, the
    // top bending over in a curve to a slim luminaire with a pale lens.
    block(parts, .3, 0, .95, .3, GALVANIZED_DARK);
    add(parts, new THREE.CylinderGeometry(.055, .075, 6.05, 8, 1, true), GALVANIZED, 0, .95 + 3.025, 0);
    const R = .6, top = 7;
    for (let k = 0; k < 4; k++) {
      const a0 = Math.PI - k * Math.PI / 8, a1 = Math.PI - (k + 1) * Math.PI / 8;
      rod(parts, R + R * Math.cos(a0), top + R * Math.sin(a0), R + R * Math.cos(a1), top + R * Math.sin(a1), .052, 6, GALVANIZED);
    }
    rod(parts, R, top + R, R + .3, top + R - .05, .05, 6, GALVANIZED);
    const head = new THREE.CylinderGeometry(.22, .29, .16, 6); head.scale(1.55, 1, 1); head.rotateZ(-.1);
    add(parts, head, 0x5e6368, R + .55, top + R - .1, 0);
    const lens = new THREE.CylinderGeometry(.24, .24, .02, 6); lens.scale(1.45, 1, 1);
    add(parts, lens, LENS, R + .57, top + R - .19, 0);
  } else if (kind === "lantern") {
    // Historic lantern (reference: third street light): a black pole on an octagonal plinth with
    // collars, a four-sided lantern of warm glass in a dark frame under a pyramid cap.
    add(parts, new THREE.CylinderGeometry(.15, .19, .75, 8), IRON, 0, .375, 0);
    add(parts, new THREE.CylinderGeometry(.11, .13, .1, 8), IRON, 0, .8, 0);
    add(parts, new THREE.CylinderGeometry(.045, .065, 2.95, 8, 1, true), IRON, 0, .85 + 1.475, 0);
    add(parts, new THREE.CylinderGeometry(.075, .075, .08, 8), IRON, 0, 2.55, 0);
    add(parts, new THREE.CylinderGeometry(.17, .09, .16, 4), IRON, 0, 3.86, 0, Math.PI / 4);
    add(parts, new THREE.CylinderGeometry(.23, .16, .52, 4, 1, true), WARM_GLASS, 0, 4.2, 0, Math.PI / 4);
    for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const g = new THREE.BoxGeometry(.03, .54, .03); g.rotateX(z * .07); g.rotateZ(-x * .07);
      add(parts, g, IRON, x * .135, 4.2, z * .135);
    }
    add(parts, new THREE.CylinderGeometry(.06, .34, .28, 4), IRON, 0, 4.6, 0, Math.PI / 4);
    add(parts, new THREE.ConeGeometry(.045, .2, 4), IRON, 0, 4.84, 0, Math.PI / 4);
  } else if (kind === "signal") {
    // Traffic signal (ref2 STREET LIGHTS / SIGNALS): a slim galvanized pole on a square base plate,
    // a charcoal head on a wider backplate, each lamp recessed in a dark ring under a hood with side
    // cheeks. One lamp lit (green); red and amber dark, as a real head shows them.
    block(parts, .26, 0, .04, .26, GALVANIZED_DARK);
    add(parts, new THREE.CylinderGeometry(.048, .055, 2.4, 6, 1, true), GALVANIZED, 0, 1.24, 0);
    block(parts, .02, 2.3, 3.42, .42, SIGNAL_BACK, -.13);
    block(parts, .22, 2.36, 3.36, .3, SIGNAL_BODY);
    [[3.18, SIGNAL_RED_DARK], [2.86, SIGNAL_AMBER_DARK], [2.54, SIGNAL_GREEN_LIT]].forEach(([y, hex]) => {
      // Flat discs facing +x (the ring, then the lens a little proud of it): nothing behind them is seen.
      const ring = new THREE.CircleGeometry(.118, 8); ring.rotateY(Math.PI / 2);
      add(parts, ring, SIGNAL_RING, .112, y, 0);
      const lens = new THREE.CircleGeometry(.092, 8); lens.rotateY(Math.PI / 2);
      add(parts, lens, hex, .118, y, 0);
      block(parts, .15, y + .125, y + .14, .26, SIGNAL_BODY, .185);
      for (const side of [1, -1]) block(parts, .15, y - .02, y + .125, .012, SIGNAL_BODY, .185, side * .124);
    });
  } else if (kind === "sign") {
    // Every traffic sign in one draw: each variant's triangles tagged with it (`ASSET_VARIANTS`).
    ASSET_VARIANTS.sign.forEach((variant, k) => { const own = signParts(variant); tagVariant(own, k); parts.push(...own); });
  } else if (kind === "directionSign") {
    // Direction sign (reference: the stacked white finger panels): a galvanized post carrying
    // three white panels with a dark rim line, each an arrow (left, right, ahead) and a word (a
    // capital and lower-case letter strokes: Centar, Reka, Most), read by traffic approaching along +x.
    add(parts, new THREE.CylinderGeometry(.045, .05, 3.1, 6, 1, true), GALVANIZED, 0, 1.55, 0);
    add(parts, new THREE.CylinderGeometry(.045, .045, .01, 6), GALVANIZED, 0, 3.105, 0);
    const words = [6, 4, 4];
    [2.95, 2.62, 2.29].forEach((y, row) => {
      block(parts, .03, y - .14, y + .14, 1.2, SIGN_BACK, .06, -.42);
      face(parts, .077, rect(-.42, y, 1.2, .28), SIGN_INK);
      face(parts, .079, rect(-.42, y, 1.16, .24), SIGN_WHITE);
      // The arrow sits at the panel's near end (the viewer's left, +z), the word after it.
      const ax = .07;
      if (row === 2) { face(parts, .081, [[ax - .06, y - .01], [ax + .06, y - .01], [ax, y + .09]], SIGN_INK); face(parts, .081, rect(ax, y - .055, .03, .09), SIGN_INK); }
      else {
        const dir = row === 0 ? 1 : -1;
        face(parts, .081, dir > 0 ? [[ax, y - .065], [ax + .08, y], [ax, y + .065]] : [[ax - .08, y], [ax, y - .065], [ax, y + .065]], SIGN_INK);
        face(parts, .081, rect(ax - dir * .06, y, .08, .028), SIGN_INK);
      }
      // Letters: a capital, then lower case (x-height), strokes a little apart.
      for (let k = 0, z = -.06; k < words[row]; k++) {
        const w = k ? .045 : .06, h = k ? .075 : .115;
        face(parts, .081, rect(z - w / 2, y - .05 + h / 2, w, h), SIGN_INK);
        face(parts, .082, rect(z - w / 2, y - .05 + h / 2 - .012, w - .026, h - .05), SIGN_WHITE);
        z -= w + .03;
      }
    });
  } else if (kind === "bench") {
    // Bench (reference sheet one): two concrete end blocks with a thick timber seat between them,
    // flush with their tops, slatted on top; a sitter faces +x.
    for (const z of [-.78, .78]) block(parts, .52, 0, .5, .34, CONCRETE, 0, z);
    block(parts, .48, .35, .47, 1.22, TIMBER_DARK);
    for (let k = 0; k < 4; k++) block(parts, .108, .47, .5, 1.22, k % 2 ? TIMBER : 0x6a4832, -.18 + k * .12, 0);
  } else if (kind === "benchBlock") {
    // Block bench (the promenade shot): a solid concrete block 1.8 × 0.5 m, 0.45 m high, its top
    // a shade lighter, on a slightly recessed foot.
    block(parts, 1.7, 0, .06, .42, CONCRETE_DARK, 0, 0, Math.PI / 2);
    block(parts, 1.8, .06, .41, .5, CONCRETE, 0, 0, Math.PI / 2);
    block(parts, 1.8, .41, .45, .5, CONCRETE_LIGHT, 0, 0, Math.PI / 2);
  } else if (kind === "bin") {
    // Litter bin (both sheets): timber slats in a dark steel frame, a dark cap with a slot on
    // every side and the opening on top.
    block(parts, .46, 0, .12, .46, STEEL);
    block(parts, .4, .12, .8, .4, TIMBER);
    for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) block(parts, .05, .1, .82, .05, STEEL, x * .205, z * .205);
    for (let side = 0; side < 4; side++) for (const o of [-.066, .066]) {
      const g = new THREE.PlaneGeometry(.014, .66); g.rotateY(Math.PI / 2 + side * Math.PI / 2);
      const a = side * Math.PI / 2; g.translate(Math.cos(a) * .202 - Math.sin(a) * o, .46, -Math.sin(a) * .202 - Math.cos(a) * o); parts.push(paint(g, TIMBER_DARK));
    }
    block(parts, .48, .8, 1, .48, STEEL);
    for (let side = 0; side < 4; side++) {
      const g = new THREE.PlaneGeometry(.3, .08), a = side * Math.PI / 2; g.rotateY(Math.PI / 2 + a); g.translate(Math.cos(a) * .242, .9, -Math.sin(a) * .242); parts.push(paint(g, 0x0e0f10));
    }
    const hole = new THREE.PlaneGeometry(.3, .3); hole.rotateX(-Math.PI / 2); add(parts, hole, 0x111213, 0, 1.002, 0);
  } else if (kind === "bollard") {
    // Bollard (reference sheet one, the town street shot): a dark post with a rounded top and a
    // pale reflective band.
    add(parts, new THREE.CylinderGeometry(.085, .095, .85, 8, 1, true), BOLLARD_BLACK, 0, .425, 0);
    add(parts, new THREE.SphereGeometry(.085, 8, 3, 0, Math.PI * 2, 0, Math.PI / 2), BOLLARD_BLACK, 0, .85, 0);
    add(parts, new THREE.CylinderGeometry(.088, .088, .05, 8, 1, true), 0xc9ccd0, 0, .73, 0);
  } else if (kind === "post") {
    // Square post (the Danube path shot): a dark grey post 0.9 m high with a bevelled cap, at
    // cycle tracks' verges and entrances.
    block(parts, .13, 0, .84, .13, 0x4a4d52);
    add(parts, new THREE.CylinderGeometry(.045, .092, .06, 4), 0x55585d, 0, .87, 0, Math.PI / 4);
    block(parts, .135, .7, .74, .135, 0xc9ccd0);
  } else if (kind === "bikeRack") {
    // Bike rack (reference: street furniture): two galvanized hoops, each in the x–y plane on
    // small foot plates, 0.75 m apart along z.
    for (const z of [-.375, .375]) {
      const w = .32, leg = .55;
      for (const x of [-w, w]) { rod(parts, x, 0, x, leg, .035, 6, GALVANIZED, z); block(parts, .14, 0, .02, .08, GALVANIZED_DARK, x, z); }
      for (let k = 0; k < 6; k++) {
        const a0 = Math.PI - k * Math.PI / 6, a1 = Math.PI - (k + 1) * Math.PI / 6;
        rod(parts, w * Math.cos(a0), leg + w * Math.sin(a0), w * Math.cos(a1), leg + w * Math.sin(a1), .035, 6, GALVANIZED, z);
      }
    }
  } else if (kind === "planter") {
    // Planter (the town street shot, reference hedges and planters): a dark grey square box,
    // soil, a clipped shrub.
    planterBox(parts, .86, .58, 0x5f6166);
    shrub(parts, .5, 1.02, 0x679a36);
  } else if (kind === "planterTree") {
    // Tree planter (the promenade shot): a large square box of concrete 1.2 m wide, 0.9 m high;
    // its tree is added by `worldAssetGeometry` on the soil.
    planterBox(parts, 1.2, PLANTER_TREE_SOIL, 0x8a8783);
  } else if (kind === "railing") {
    // Guard railing panel (reference: street furniture): 2 m along z between square posts on a
    // low concrete kerb, top and bottom rails and a crossed brace in each half, dark galvanized.
    block(parts, .16, 0, .08, 2, CONCRETE_LIGHT);
    for (const z of [-.97, .97]) block(parts, .06, .08, 1.02, .06, GALVANIZED_DARK, 0, z);
    for (const y of [.18, .96]) block(parts, .04, y - .025, y + .025, 1.9, GALVANIZED_DARK);
    block(parts, .04, .55, .58, 1.9, GALVANIZED_DARK);
    for (const zc of [-.475, .475]) for (const s of [1, -1]) {
      const g = new THREE.BoxGeometry(.025, 1.03, .025); g.rotateX(s * .72); add(parts, g, GALVANIZED_DARK, 0, .57, zc);
    }
  } else {
    // Stone cube (reference sheet one): a plain block of concrete at a plaza's edge.
    block(parts, .6, 0, .6, .6, CONCRETE);
  }
  return parts;
}
