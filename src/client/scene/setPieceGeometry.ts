// Set pieces: the catalog routes' landmarks (blueprints place them, setPieces in the map's meta),
// built here as low-poly, flat-shaded, vertex-coloured meshes, one per piece (one draw each). In
// metres, +y up, the road running along +z through the origin (a ride-through piece spans it; one
// beside it stands at its own origin, its front facing −x, toward the road on the left). Each
// stands on a plinth of stone reaching PLINTH_M down: on a slope, a bank or the water's edge it
// reads as a foundation or a rock, and nothing hangs in the air (SetPieces seats it on the ground).
// Generic forms only: no real building is copied (research: maps-research.md, IP section).
import * as THREE from "three";
import type { SetPieceKind } from "@shared/mapFormat";

/** Kinds that span the road (ridden through), sized to its width; the others stand beside it. */
export const RIDE_THROUGH: ReadonlySet<SetPieceKind> = new Set(["gate", "rockArch"]);

type Part = { geometry: THREE.BufferGeometry; color: string };

/** How far each piece's plinth reaches below its base (m). */
export const PLINTH_M = 30;
const STONE = "#8d877b";

/** A piece: its body, parts merged, each part's colour in its vertices (flat faces); and its
 *  rotors, each its own mesh turning about x at its hub. `width`: the road's width at it (m), for
 *  the pieces that span it. */
export interface SetPieceMeshes { body: THREE.BufferGeometry; rotors: { hub: [number, number, number]; geometry: THREE.BufferGeometry }[] }
export function setPieceGeometry(kind: SetPieceKind, width = 8, seed = 1): SetPieceMeshes {
  const rotors: SetPieceMeshes["rotors"] = [];
  const body = merge(BUILD[kind](width, seed, (hub, parts) => rotors.push({ hub, geometry: merge(parts) })));
  for (const g of [body, ...rotors.map(r => r.geometry)]) { g.computeVertexNormals(); g.computeBoundingBox(); g.computeBoundingSphere(); }
  return { body, rotors };
}

type Rotor = (hub: [number, number, number], parts: Part[]) => void;
const BUILD: Record<SetPieceKind, (width: number, seed: number, rotor: Rotor) => Part[]> = {
  // A summit observatory: a squat concrete block, a white dome on a drum, a lattice mast.
  observatory: () => [
    box(26, PLINTH_M, 18, 1, -PLINTH_M / 2, 0, STONE),
    box(24, 9, 16, 1, 4.5, 0, "#6f6a62"),
    box(24.6, .8, 16.6, 1, 9.4, 0, "#4b4741"),
    box(10, 5, 10, -6, 11.5, 0, "#7e786e"),
    cyl(7, 7, 4, 6, 11, 0, 16, "#e9e7e1"),
    dome(7.2, 6, 13, 0, 16, "#f4f3ef"),
    box(1.6, 1.8, 7.4, 6 - 6.2, 15, 0, "#3a3f45"), // the dome's slit, facing the road
    cyl(.45, .45, 22, -6, 25, 0, 6, "#8a8f94"),
    cyl(.8, .05, 2.6, -6, 37.3, 0, 6, "#d9534f"),
  ],
  // A coastal lighthouse: a tapering white tower in red bands, a gallery, a lantern, a cottage.
  lighthouse: () => {
    const parts: Part[] = [cyl(4.4, 5.2, PLINTH_M, 0, -PLINTH_M / 2, 0, 10, STONE), box(10, PLINTH_M, 7, 7.5, -PLINTH_M / 2, 2, STONE)];
    const H = 26, bands = 5;
    for (let b = 0; b < bands; b++) {
      const y0 = b * H / bands, r0 = 3.4 - 1.2 * (y0 / H), r1 = 3.4 - 1.2 * ((y0 + H / bands) / H);
      parts.push(cyl(r1, r0, H / bands, 0, y0 + H / bands / 2, 0, 12, b % 2 ? "#c8423b" : "#f2f1ec"));
    }
    parts.push(cyl(3.1, 3.1, .5, 0, H + .25, 0, 12, "#2f3338"));
    parts.push(cyl(1.6, 1.6, 2.6, 0, H + 1.8, 0, 8, "#ffe8a3"));
    parts.push(cyl(.2, 2, 1.8, 0, H + 4, 0, 8, "#c8423b"));
    parts.push(box(9, 4, 6, 7.5, 2, 2, "#ece9e0"), prism(9.4, 2.4, 6.4, 7.5, 5.2, 2, "#8e3b33"));
    return parts;
  },
  // A town gate over the road: two square towers, an arch between them, battlements.
  gate: width => {
    const span = width + 3, t = 4.2, h = 11, half = span / 2 + t / 2, parts: Part[] = [];
    for (const side of [-1, 1]) {
      parts.push(box(t + .6, PLINTH_M, t + 1.6, side * half, -PLINTH_M / 2, 0, STONE));
      parts.push(box(t, h, t + 1, side * half, h / 2, 0, "#b9a98f"));
      parts.push(prism(t + .6, 2.6, t + 1.6, side * half, h + 1.3, 0, "#7a4b38"));
    }
    parts.push(box(span, 2.4, t, 0, 8.8, 0, "#a99a80"));
    for (let k = 0; k < 5; k++) parts.push(box(1, 1, t, -span / 2 + span * (k + .5) / 5, 10.5, 0, "#a99a80"));
    parts.push(arch(span / 2, 1.2, t + .02, 0, 6.4, 0, "#9b8d74"));
    return parts;
  },
  // A row of three wind turbines along a ridge, their rotors (turned by SetPieces) facing the road.
  turbines: (_w, _s, addRotor) => {
    const parts: Part[] = [];
    for (let k = 0; k < 3; k++) {
      const z = (k - 1) * 70, H = 48;
      parts.push(cyl(2.6, 3, PLINTH_M, 0, -PLINTH_M / 2, z, 8, STONE), cyl(1.1, 1.9, H, 0, H / 2, z, 10, "#eef0f2"));
      parts.push(box(3, 2.4, 5, .4, H + 1, z, "#e2e5e8"));
      addRotor([-1.4, H + 1, z], blades(22, k * .7));
    }
    return parts;
  },
  // A desert rock arch over the road: one weathered span of sandstone, thick legs down to the
  // ground (and below it), its outline broken by the seed; two fallen blocks at its feet.
  rockArch: (width, seed) => {
    const inner = width / 2 + 3, outer = inner + 5.5, rise = 11;
    const rand = (k: number) => .5 + .5 * Math.sin(k * 12.9898 + seed * 78.233);
    const outline: THREE.Vector2[] = [];
    // Outer edge left to right (over the top), then the inner edge back: an arch with legs.
    outline.push(new THREE.Vector2(-outer - 1.5, -PLINTH_M));
    for (let k = 0; k <= 12; k++) { const a = Math.PI - k / 12 * Math.PI, r = outer + (rand(k) - .5) * 1.6; outline.push(new THREE.Vector2(Math.cos(a) * r, rise * .4 + Math.sin(a) * (rise * .9 + (rand(k + 20) - .5) * 1.4))); }
    outline.push(new THREE.Vector2(outer + 1.5, -PLINTH_M), new THREE.Vector2(inner, -PLINTH_M));
    for (let k = 12; k >= 0; k--) { const a = Math.PI - k / 12 * Math.PI; outline.push(new THREE.Vector2(Math.cos(a) * inner, rise * .4 + Math.sin(a) * rise * .62)); }
    outline.push(new THREE.Vector2(-inner, -PLINTH_M));
    const body = new THREE.ExtrudeGeometry(new THREE.Shape(outline), { depth: 6.5, bevelEnabled: false });
    body.translate(0, 0, -3.25);
    return [
      place(body, 0, 0, 0, "#b8693f"),
      rock(4.5, 2.6, 3.8, -outer - 3.5, 1, 4, "#c47a4c"),
      rock(3.2, 2.2, 3, outer + 3, .8, -3.5, "#a65a35"),
    ];
  },
  // A stone watchtower on a rise: a round tower, a crenellated top, a small door.
  watchtower: () => {
    const parts: Part[] = [cyl(4.4, 5, PLINTH_M, 0, -PLINTH_M / 2, 0, 10, STONE), cyl(3.4, 4, 16, 0, 8, 0, 10, "#a8a297"), cyl(4.2, 4.2, 1.6, 0, 16.8, 0, 10, "#9c968b")];
    for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2; parts.push(box(1.3, 1.3, 1.3, Math.cos(a) * 3.7, 18.2, Math.sin(a) * 3.7, "#9c968b")); }
    parts.push(box(.4, 2.6, 1.6, -3.9, 1.3, 0, "#4a3a2c"));
    return parts;
  },
};

// ── Parts ────────────────────────────────────────────────────────────────────────────────────

function place(geometry: THREE.BufferGeometry, x: number, y: number, z: number, color: string): Part {
  geometry.translate(x, y, z);
  return { geometry: geometry.index ? geometry.toNonIndexed() : geometry, color };
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: string) => place(new THREE.BoxGeometry(w, h, d), x, y, z, color);
const cyl = (rTop: number, rBottom: number, h: number, x: number, y: number, z: number, segs: number, color: string) => place(new THREE.CylinderGeometry(rTop, rBottom, h, segs), x, y, z, color);
/** A half sphere, its flat face down. */
const dome = (r: number, x: number, y: number, z: number, segs: number, color: string) => place(new THREE.SphereGeometry(r, segs, Math.max(3, segs >> 1), 0, Math.PI * 2, 0, Math.PI / 2), x, y, z, color);
/** A pitched roof: a triangular prism along z (its ridge at the top). */
function prism(w: number, h: number, d: number, x: number, y: number, z: number, color: string): Part {
  const shape = new THREE.Shape([new THREE.Vector2(-w / 2, -h / 2), new THREE.Vector2(w / 2, -h / 2), new THREE.Vector2(0, h / 2)]);
  const g = new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: false });
  g.translate(0, 0, -d / 2);
  return place(g, x, y, z, color);
}
/** An arch's underside: a half ring in the x-y plane, `thick` deep along z, inner radius r. */
function arch(r: number, band: number, thick: number, x: number, y: number, z: number, color: string): Part {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, r + band, 0, Math.PI, false);
  shape.absarc(0, 0, r, Math.PI, 0, true);
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false, curveSegments: 8 });
  g.translate(0, 0, -thick / 2);
  return place(g, x, y, z, color);
}
/** A rough boulder: a low-poly icosahedron squashed to w × h × d. */
function rock(w: number, h: number, d: number, x: number, y: number, z: number, color: string): Part {
  const g = new THREE.IcosahedronGeometry(.5, 0);
  g.scale(w, h, d);
  return place(g, x, y, z, color);
}
/** A three-bladed rotor about its hub (the origin), turning about x: blades `r` long, turned by
 *  `phase`, each tapering from its root. */
function blades(r: number, phase: number): Part[] {
  const parts: Part[] = [place(new THREE.SphereGeometry(1.1, 8, 4), 0, 0, 0, "#f4f5f6")];
  for (let k = 0; k < 3; k++) {
    const blade = new THREE.CylinderGeometry(.25, .9, r, 4);
    blade.translate(0, r / 2, 0);
    blade.scale(.5, 1, 1.4);
    blade.rotateX(phase + k * Math.PI * 2 / 3);
    parts.push(place(blade, 0, 0, 0, "#f4f5f6"));
  }
  return parts;
}

function merge(parts: Part[]): THREE.BufferGeometry {
  let count = 0;
  for (const p of parts) count += p.geometry.attributes.position.count;
  const position = new Float32Array(count * 3), color = new Float32Array(count * 3), c = new THREE.Color();
  let at = 0;
  for (const p of parts) {
    const src = p.geometry.attributes.position.array as Float32Array;
    position.set(src, at * 3);
    c.set(p.color);
    for (let i = 0; i < p.geometry.attributes.position.count; i++) color.set([c.r, c.g, c.b], (at + i) * 3);
    at += p.geometry.attributes.position.count;
    p.geometry.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(position, 3));
  g.setAttribute("color", new THREE.BufferAttribute(color, 3));
  return g;
}
