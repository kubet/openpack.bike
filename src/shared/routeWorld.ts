// Real-world surroundings for an imported GPS route.
//
// Built on the server from OpenStreetMap vector tiles (OpenMapTiles schema), with street
// cross-sections from OpenStreetMap tags (version 2, see `StreetSection`), and stored next to the
// saved route. Coordinates are route-local metres
// (x east, z south) in the same equirectangular frame as the route itself.
// Everything here is worker-safe: no three.js, no DOM.

export const ROUTE_WORLD_VERSION = 3;
/** Versions still read: version 1 worlds have no street cross-sections (the class rules apply);
 *  before version 3 the ridden streets were left out of `roads` (the ride drew its own road). */
export const ROUTE_WORLD_VERSIONS: readonly number[] = [1, 2, 3];
export const ROUTE_WORLD_ATTRIBUTION = "© OpenStreetMap contributors · © OpenMapTiles · OpenFreeMap";

/** Road classes, ordered roughly by rendered importance. */
export enum RoadKind { Motorway = 0, Trunk, Primary, Secondary, Tertiary, Minor, Service, Track, Path, Cycleway, Footway, Pedestrian, Steps }
/** Ground cover painted into the terrain texture and used for vegetation. */
export enum AreaKind {
  None = 0, Farmland, Grass, Park, Forest, Scrub, Wetland, Sand, Rock, Residential, Commercial, Industrial,
  Cemetery, Sports, Railway, Orchard, Vineyard, Water, Building, Paved,
}
export enum RoofShape { Flat = 0, Gable, Hip }
export enum BuildingKind { Shed = 0, House, Block, Industrial }
/** Mapped places of worship (OpenMapTiles poi class `place_of_worship`, subclass = religion). The
 *  Christian rite comes from the name (Orthodox, Catholic, Protestant markers) or, unnamed, from
 *  the rite most churches of the route world share; it decides the church's form. */
export enum Worship { Christian = 1, Orthodox, Catholic, Protestant, Muslim, Jewish, Other }
/** Fortification walls (OSM): a retaining wall (barrier=retaining_wall in a fortress) faces its
 *  lower side, the right of its line (OSM convention, city walls too); a wall (barrier=wall in a
 *  fortress) stands free; a city wall (barrier=city_wall, historic=citywalls, wall=castle_wall)
 *  is a curtain wall. */
export enum FortWallKind { Retaining = 0, Wall, CityWall }
export interface FortWall { kind: FortWallKind; pts: number[]; /** Mapped height (m). */ height?: number }
/** Mapped fortification buildings: a clock tower (tower:type=clock, building=clock_tower), a
 *  defensive tower (tower:type=defensive), a wall mapped as an area, a gatehouse (historic=city_gate). */
export enum FortPart { Clock = 1, Tower, Wall, Gate }
/** A fortification part mapped with no building of its own in the tiles (a tower mapped as a
 *  building part, a wall area): its footprint. */
export interface FortBlock { part: FortPart; ring: number[]; /** Mapped height (m). */ height?: number }

export interface WorldRoad {
  kind: RoadKind;
  /** Carriageway width in metres (from the mapped lanes or width where known, else the class). */
  width: number;
  bridge?: 1; tunnel?: 1; unpaved?: 1; layer?: number;
  /** Version 3: the ride follows this road along its whole length (ridden ways are split where
   *  the ride joins and leaves them). The road network draws it like any other road. */
  ride?: 1;
  /** Version 3: made from the GPS for a route stretch no mapped way carries (always ridden). */
  synthetic?: 1;
  /** Version 3: a duplicate mapping, lying on a more important way's centre line over most of
   *  its length. Kept (one network; the ride may name it) but not drawn. */
  dup?: 1;
  /** Version 3: a sidewalk mapped beside a street and recorded in its cross-section.
   *  Its alignment is retained: the renderer gives it or the street band ownership. */
  sidewalk?: 1;
  /** Interleaved x,z pairs. */
  pts: number[];
  /** Cross-section of each segment: an index into `RouteWorld.sections`, or -1 where unmapped.
   *  Everything but `walk` is the same along one road (roads are split where the carriageway changes). */
  sec?: number[];
}
/**
 * A street's layout from its OpenStreetMap tags (osm2lanes-style rules) and the separately mapped
 * sidewalks beside it. Sides are left, then right, of the line's direction. Absent fields are not
 * mapped: the class rules apply.
 */
export interface StreetSection {
  /** Travel lanes, both directions together. */
  lanes?: number;
  /** Lanes before the centre line, against the line's direction (two-way streets). */
  backward?: number;
  /** All lanes run one way. */
  oneway?: 1;
  /** Painted cycle lanes inside the carriageway edge, cycle tracks beside the kerb, parking lanes on
   *  the carriageway: [left, right] widths (m, 0 = none). */
  cycle?: [number, number]; track?: [number, number]; park?: [number, number];
  /** Sidewalk bands as offsets out from the kerb (the carriageway edge): [left from, left to, right
   *  from, right to] (m). A side with from = to has none; -1 where that side is not mapped. A
   *  sidewalk mapped as its own way beyond a verge starts where that way does (from > 0), so the
   *  verge between stays ground; a cycle track lies between the kerb and the sidewalk. */
  walk?: [number, number, number, number];
}
export interface WorldLine { kind: number; width: number; bridge?: 1; tunnel?: 1; pts: number[] }
export interface WorldArea {
  kind: AreaKind;
  /** Stable per-feature variation seed (crop colours, tint). */
  seed: number;
  /** First ring is the outline, the rest are holes. Interleaved x,z. */
  rings: number[][];
  /** Water surface height relative to the route datum. */
  level?: number;
}
export interface WorldBuilding {
  ring: number[];
  holes?: number[][];
  /** Wall height above the highest ground under the footprint. */
  height: number;
  roof: RoofShape;
  kind: BuildingKind;
  /** Optional mapped wall colour. */
  color?: number;
  seed: number;
  /** A place of worship mapped in this footprint: drawn as a landmark (church) fitted to it.
   *  Absent in worlds prepared before LANDMARKS_VERSION. */
  worship?: Worship;
  /** A fortification part mapped in this footprint (FORTS_VERSION). */
  fort?: FortPart;
}
export interface RouteWorld {
  version: 1 | 2 | typeof ROUTE_WORLD_VERSION;
  attribution: string;
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  roads: WorldRoad[];
  /** Explicitly tagged underground roads, kept separate from painted ground roads. */
  tunnels?: WorldLine[];
  rails: WorldLine[];
  waterways: WorldLine[];
  water: WorldArea[];
  areas: WorldArea[];
  buildings: WorldBuilding[];
  /** Piers and landing stages (OSM man_made=pier): deck outlines, interleaved x,z; mapped lines
   *  are buffered to PIER_LINE_WIDTH. Absent in worlds prepared before piers were read. */
  piers?: number[][];
  /** Cross-sections referenced by `WorldRoad.sec` (and `rideSides` in version 2). */
  sections?: StreetSection[];
  /** Mapped pedestrian crossings on streets: x, z, kind triples (1 marked, 2 marked with signals). */
  crossings?: number[];
  /** Version 2 only: the streets the ride follows (then not among `roads`), lines along the route
   *  with the cross-section of each segment. Version 3 keeps them in `roads`, flagged `ride`. */
  rideSides?: { pts: number[]; sec: number[] }[];
  /** Fortifications near the route (Overpass, FORTS_VERSION): fortress outlines (historic=fort|
   *  castle|citadel), the walls mapped in them and city walls, and parts with no building in the
   *  tiles. Absent in worlds prepared before FORTS_VERSION. */
  forts?: { outlines: number[][]; walls: FortWall[]; blocks?: FortBlock[] };
  /** Landmarks for the skyline beyond the buildings above (Overpass, SKYLINE_VERSION): places of
   *  worship, towers and tall buildings within 6 km of the route, and city walls beyond
   *  the fortifications' corridor. Drawn only far (`world/skyline.ts`). */
  skyline?: { buildings: WorldBuilding[]; walls: FortWall[] };
}
/** Width of a pier mapped as a line (m). */
export const PIER_LINE_WIDTH = 3;
/** Version of the pier data in a saved world; routes prepared before it get piers from the cached tiles. */
export const PIERS_VERSION = 1;
export const TUNNELS_VERSION = 1;
/** Version of the place-of-worship tags on saved buildings; routes prepared before it get them from the cached tiles. */
export const LANDMARKS_VERSION = 1;
/** Version of the fortification data in a saved world; routes prepared before it get it from the cached Overpass answer. */
export const FORTS_VERSION = 1;
/** Version of the skyline landmarks in a saved world; routes prepared before it get them from the cached Overpass answer. */
export const SKYLINE_VERSION = 1;
/** Station intervals along the prepared route. */
export interface RouteStructures { bridges: { start: number; end: number }[]; tunnels: { start: number; end: number }[] }

export interface RouteWorldManifest {
  version: 1 | 2 | typeof ROUTE_WORLD_VERSION;
  source: "openfreemap";
  hash: string;
  bytes: number;
  counts: { roads: number; buildings: number; water: number; areas: number; waterways: number; rails: number };
  /** Share of the route that follows mapped streets. */
  matched: number;
  structures: RouteStructures;
  /** Version of the per-point street data on the control points (`h`, `c`). */
  streets?: number;
  /** PIERS_VERSION once the saved world carries its piers. */
  piers?: number;
  /** TUNNELS_VERSION once surrounding mapped bores are retained. */
  tunnels?: number;
  /** Street cross-sections from OpenStreetMap tags: rule version and coverage (street lengths, m). */
  layout?: { version: number; source: "overpass"; streets: number; lanes: number; walks: number; crossings: number };
  /** LANDMARKS_VERSION once the saved world's buildings carry their places of worship. */
  landmarks?: number;
  /** FORTS_VERSION once the saved world carries its fortifications. */
  forts?: number;
  /** SKYLINE_VERSION once the saved world carries its skyline landmarks. */
  skyline?: number;
}

/** Carriageway width by class where the map gives none (m): lanes of 3–3.5 m in town as the
 *  reference streets measure against the rider (minor streets were 5.5 m, 2.75 m lanes). */
export function roadWidth(kind: RoadKind): number {
  return [12, 10, 8, 7, 6.5, 6, 3.6, 3, 1.8, 2.2, 1.8, 4, 1.5][kind] ?? 4;
}

function finiteList(value: unknown, max: number): value is number[] {
  return Array.isArray(value) && value.length <= max && value.every(v => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 400000);
}
function ringOk(value: unknown): value is number[] { return finiteList(value, 400000) && value.length >= 6 && value.length % 2 === 0; }

function sectionsOk(sec: unknown, segments: number, count: number): boolean {
  return Array.isArray(sec) && sec.length === segments && sec.every(v => Number.isInteger(v) && v >= -1 && v < count);
}
function fortPartOk(value: unknown): boolean { return Number.isInteger(value) && (value as number) >= FortPart.Clock && (value as number) <= FortPart.Gate; }
function pairOk(value: unknown): boolean { return value === undefined || finiteList(value, 2) && value.length === 2 && value.every(v => v >= 0 && v < 30); }

/** Structural validation for data read back from disk or the network. */
export function validateRouteWorld(value: unknown): RouteWorld {
  const world = value as RouteWorld;
  if (!world || !ROUTE_WORLD_VERSIONS.includes(world.version) || typeof world.attribution !== "string") throw new Error("Invalid real-world data.");
  const b = world.bounds;
  if (!b || ![b.minX, b.minZ, b.maxX, b.maxZ].every(v => Number.isFinite(v))) throw new Error("Invalid real-world bounds.");
  for (const key of ["roads", "rails", "waterways", "water", "areas", "buildings"] as const) if (!Array.isArray(world[key]) || world[key].length > 400000) throw new Error("Invalid real-world layers.");
  for (const line of [...world.roads, ...world.rails, ...world.waterways]) if (!finiteList(line.pts, 200000) || line.pts.length < 4 || line.pts.length % 2 || !(line.width > 0 && line.width < 60)) throw new Error("Invalid real-world line.");
  if(world.tunnels!==undefined&&(!Array.isArray(world.tunnels)||world.tunnels.length>100000||!world.tunnels.every(t=>t.tunnel===1&&finiteList(t.pts,200000)&&t.pts.length>=4&&t.pts.length%2===0&&t.width>0&&t.width<60)))throw new Error("Invalid mapped tunnel.");
  for (const road of world.roads) if ((road.ride !== undefined && road.ride !== 1) || (road.synthetic !== undefined && (road.synthetic !== 1 || road.ride !== 1)) || (road.dup !== undefined && road.dup !== 1) || (road.sidewalk !== undefined && road.sidewalk !== 1)) throw new Error("Invalid real-world line.");
  for (const area of [...world.water, ...world.areas]) if (!Array.isArray(area.rings) || !area.rings.length || !area.rings.every(ringOk)) throw new Error("Invalid real-world area.");
  for (const building of world.buildings) if (!ringOk(building.ring) || !(building.height > 0 && building.height < 400) || (building.holes && !building.holes.every(ringOk))
    || (building.worship !== undefined && !(Number.isInteger(building.worship) && building.worship >= Worship.Christian && building.worship <= Worship.Other))
    || (building.fort !== undefined && !fortPartOk(building.fort))) throw new Error("Invalid real-world building.");
  const forts = world.forts, heightOk = (h: unknown) => h === undefined || (typeof h === "number" && h > 0 && h < 120);
  if (forts !== undefined && !(forts && Array.isArray(forts.outlines) && forts.outlines.length <= 10000 && forts.outlines.every(ringOk) && Array.isArray(forts.walls) && forts.walls.length <= 100000
    && forts.walls.every(w => w && finiteList(w.pts, 200000) && w.pts.length >= 4 && w.pts.length % 2 === 0 && [FortWallKind.Retaining, FortWallKind.Wall, FortWallKind.CityWall].includes(w.kind) && heightOk(w.height))
    && (forts.blocks === undefined || Array.isArray(forts.blocks) && forts.blocks.length <= 100000 && forts.blocks.every(b => b && ringOk(b.ring) && fortPartOk(b.part) && heightOk(b.height))))) throw new Error("Invalid fortification.");
  const sky = world.skyline;
  if (sky !== undefined && !(sky && Array.isArray(sky.buildings) && sky.buildings.length <= 100000 && Array.isArray(sky.walls) && sky.walls.length <= 100000
    && sky.buildings.every(b => b && ringOk(b.ring) && b.height > 0 && b.height < 800 && (b.worship === undefined || Number.isInteger(b.worship) && b.worship >= Worship.Christian && b.worship <= Worship.Other) && (b.fort === undefined || fortPartOk(b.fort)))
    && sky.walls.every(w => w && finiteList(w.pts, 200000) && w.pts.length >= 4 && w.pts.length % 2 === 0 && w.kind === FortWallKind.CityWall && heightOk(w.height)))) throw new Error("Invalid skyline.");
  // Street layout (version 2): every reference resolves, every width is finite.
  const sections = world.sections ?? [];
  if (!Array.isArray(sections) || sections.length > 400000) throw new Error("Invalid street layout.");
  for (const s of sections) {
    if (!s || typeof s !== "object" || (s.lanes !== undefined && !(Number.isInteger(s.lanes) && s.lanes > 0 && s.lanes <= 16)) || (s.backward !== undefined && !(Number.isInteger(s.backward) && s.backward >= 0 && s.backward <= 16))
      || !pairOk(s.cycle) || !pairOk(s.track) || !pairOk(s.park) || (s.walk !== undefined && !(finiteList(s.walk, 4) && s.walk.length === 4 && s.walk.every(v => v >= -1 && v < 40)))) throw new Error("Invalid street layout.");
  }
  for (const road of world.roads) if (road.sec !== undefined && !sectionsOk(road.sec, road.pts.length / 2 - 1, sections.length)) throw new Error("Invalid street layout.");
  if (world.crossings !== undefined && !(finiteList(world.crossings, 300000) && world.crossings.length % 3 === 0)) throw new Error("Invalid street crossings.");
  if (world.rideSides !== undefined && !(Array.isArray(world.rideSides) && world.rideSides.length <= 100000 && world.rideSides.every(r => r && finiteList(r.pts, 200000) && r.pts.length >= 4 && r.pts.length % 2 === 0 && sectionsOk(r.sec, r.pts.length / 2 - 1, sections.length)))) throw new Error("Invalid street layout.");
  if (world.piers !== undefined && (!Array.isArray(world.piers) || world.piers.length > 100000 || !world.piers.every(ringOk))) throw new Error("Invalid real-world pier.");
  return world;
}
