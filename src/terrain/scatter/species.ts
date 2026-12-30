// Tree species by land cover, after the reference sheet's TREES row: the round broadleaf, a
// smaller rounded tree, the small garden conifer (thuja), the tall narrow cypress/poplar, pines,
// and as rare accents in parks and gardens an autumn-orange and a pink-blossom tree. Accents grow
// in clusters (a smooth field decides where), never alternating tree by tree. Species of one
// shape in other proportions are variants (no draw of their own).
import type { WorldAssetKind } from "./worldScatter";

/** Land-cover classes (see @shared/routeWorld AreaKind). */
const GRASS = 2, PARK = 3, FOREST = 4, SCRUB = 5, WETLAND = 6, RESIDENTIAL = 9, CEMETERY = 12, ORCHARD = 15;
/** Accent groves: a smooth field on this grid (m) above ACCENT_LEVEL marks where park and garden
 *  trees turn autumn orange or blossom pink (a few per cent of them, in groups). One colour per
 *  district of ACCENT_DISTRICT metres (the chunk grid, so a chunk draws at most one accent kind),
 *  and only within ACCENT_REACH of the ride, where they can be seen (elsewhere a chunk draws none;
 *  park thujas follow the same rule). */
export const ACCENT_CELL = 70, ACCENT_LEVEL = .8, ACCENT_SHARE = .75, ACCENT_DISTRICT = 512, ACCENT_REACH = 300;

function hash(x: number, z: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ (seed | 0);
  h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function smoothField(x: number, z: number, seed: number): number {
  const a = Math.floor(x), b = Math.floor(z); let u = x - a, v = z - b;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  return (hash(a, b, seed) * (1 - u) + hash(a + 1, b, seed) * u) * (1 - v) + (hash(a, b + 1, seed) * (1 - u) + hash(a + 1, b + 1, seed) * u) * v;
}
/** The accent at a place: null, or which colour its grove takes (one per grove). */
export function accentAt(x: number, z: number, seed: number): "autumnTree" | "blossomTree" | null {
  if (smoothField(x / ACCENT_CELL, z / ACCENT_CELL, seed ^ 0x5ac1) <= ACCENT_LEVEL) return null;
  return hash(Math.floor(x / ACCENT_DISTRICT), Math.floor(z / ACCENT_DISTRICT), seed ^ 0x2b7) < .5 ? "autumnTree" : "blossomTree";
}

/** A species drawn as another kind's geometry in its own proportions and tone (no draw of its
 *  own): width and height factors on the instance scale, a tint factor. */
export interface Variant { kind: WorldAssetKind; w: number; h: number; tone: number }
/** The reference's smaller rounded tree: the broadleaf, narrower, a deeper green. */
export const ROUNDED: Variant = { kind: "broadleaf", w: .72, h: 1, tone: .82 };
/** The reference's small conifer (a garden thuja): the cypress spindle, short, squat and lighter. */
export const THUJA: Variant = { kind: "poplar", w: .68, h: .37, tone: 1.3 };
/** The side-street tree: the street tree, slimmer and a deeper green. */
export const SLIM_STREET: Variant = { kind: "streetTree", w: .76, h: .95, tone: .86 };

export interface Canopy { kind: WorldAssetKind; chance: number; scale: number; variant?: Variant }
const tree = (kind: WorldAssetKind, chance: number, scale: number): Canopy => ({ kind, chance, scale });
const as = (variant: Variant, chance: number, scale: number): Canopy => ({ kind: variant.kind, chance, scale, variant });
/**
 * The tree a canopy cell of land cover `cover` holds, if it holds one (`chance`); `random(k)` is
 * the cell's k-th stable random number (3 picks the species, 4 the size, 8 the accent); `seen`
 * says whether the ride passes within ACCENT_REACH (asked only for an accent or a park thuja).
 */
export function canopySpecies(cover: number, x: number, z: number, seed: number, random: (k: number) => number, seen: () => boolean = () => true): Canopy | null {
  const r = random(3), size = random(4), accent = cover === PARK || cover === RESIDENTIAL ? accentAt(x, z, seed) : null;
  if (accent && random(8) < ACCENT_SHARE && seen()) return tree(accent, cover === PARK ? .2 : .22, .8 + size * .4);
  switch (cover) {
    // Woods: mostly broadleaf with smaller rounded trees among them, a fifth pines.
    case FOREST: return r < .62 ? tree("broadleaf", .82, 1.2 + size * .8) : r < .78 ? as(ROUNDED, .82, 1.2 + size * .6) : tree("pine", .82, 1.2 + size * .8);
    // Parks: shade trees, rounded trees, a few thujas (where the ride passes; elsewhere a pine, so
    // a chunk away from it draws no spindle kind for them) and pines.
    case PARK: return r < .58 ? tree("broadleaf", .2, .9 + size * .6) : r < .83 ? as(ROUNDED, .2, .9 + size * .4) : r < .93 && seen() ? as(THUJA, .2, 1 + size * .4) : tree("pine", .2, .9 + size * .4);
    // Cemeteries: thujas and cypresses among broadleaf trees, as in Serbian graveyards.
    case CEMETERY: return r < .38 ? as(THUJA, .26, 1.05 + size * .5) : r < .55 ? tree("poplar", .26, .7 + size * .3) : r < .82 ? tree("broadleaf", .26, .9 + size * .5) : as(ROUNDED, .26, .9 + size * .3);
    // Gardens: small fruit trees, shade trees, a few pines (garden thujas stand by the house
    // fronts along the ride, `vegetation.ts`).
    case RESIDENTIAL: return r < .45 ? as(ROUNDED, .22, .6 + size * .25) : r < .85 ? tree("broadleaf", .22, .7 + size * .45) : tree("pine", .22, .7 + size * .45);
    case SCRUB: return r < .7 ? as(ROUNDED, .14, .65 + size * .4) : tree("broadleaf", .14, .6 + size * .4);
    // Orchard rows (placed on the grid by the caller): small rounded fruit trees.
    case ORCHARD: return as(ROUNDED, .92, .62 + size * .12);
    case GRASS: case 0: return r < .7 ? tree("broadleaf", .035, .9 + size * .7) : as(ROUNDED, .035, .9 + size * .6);
    // Wetland: willows (broadleaf) and a few poplars.
    case WETLAND: return r < .75 ? tree("broadleaf", .06, .8 + size * .4) : tree("poplar", .06, .8 + size * .25);
    default: return null;
  }
}
