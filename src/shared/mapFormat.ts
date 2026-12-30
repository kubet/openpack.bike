// Shared map format. The engine is map-agnostic — *any* map providing this
// shape boots the world. Three loaders are supported on the server:
//
//   1. Programmatic (built-in, used when no /maps file exists yet).
//   2. JSON: /maps/<name>.json with {meta, controlPoints} — cheap to author.
//   3. Image: /maps/<name>.png + /maps/<name>.json
//        - R channel of PNG marks road pixels (centerline trace).
//        - G channel encodes per-pixel elevation (0..255 → 0..elevation_max_m).
//        - JSON sidecar carries scale, seed, segments, biome, weather.
//
// The client never reads files directly — it always GETs /api/track which
// returns this exact MapData shape.

/** Optional Poly Haven asset id overrides for this map.
 *  Server returns whatever's set; client falls back to defaults if missing. */
export interface MapAssets {
  /** Texture for the asphalt road surface. */
  tarmac?: string;
  /** Texture for the gravel/dirt shoulder strip. */
  shoulder?: string;
  /** Texture used as ground material away from the road. */
  ground?: string;
  /** HDRI used for image-based lighting (env map only — not background). */
  hdri?: string;
}

export interface MapMeta {
  /** Human-readable name shown in the HUD. */
  name: string;
  /** One-line description for the landing page / map picker. */
  description?: string;
  /** Random seed for procedural details (tree placement, weather variation). */
  seed: number;
  /** Visual biome — "temperate" | "alpine" | "desert" | "coastal". */
  biome: string;
  /** Sunny / overcast / rainy / sunset — affects light + sky. */
  weather: string;
  /** Optional named segments (KOM, sprint, etc.) along the loop. */
  segments?: TrackSegment[];
  /** A catalog route's modes besides a free ride and a ghost race (routeBlueprint.ts RouteMode):
   *  what it is made for, in the ride as on the home page. Absent: any (your own routes). */
  modes?: readonly ("workout" | "coach" | "race" | "group")[];
  /** Optional per-map asset id overrides — biome defaults are used when absent. */
  assets?: MapAssets;
  /**
   * Optional @terrain WORLD_PRESETS reference. Drives the surrounding
   * scenery (mountains/lake/sky/atmosphere) when the renderer opts to
   * use the @terrain module. Loose-typed string so this shared format
   * stays engine-agnostic.
   *
   * Currently valid values: "alpine" | "fjord" | "desert"
   *                       | "sunset_dunes" | "volcanic"
   *
   * The cycling track itself (control points + road rendering) is
   * unaffected by this — only background scenery.
   */
  world?: string;
  /** Immutable server identity for a user-imported route. */
  routeId?: string;
  /** `recordedAt`: when the ride started (ISO), used to place the sun as it was. */
  imported?: { format: "gpx" | "fit"; sourcePoints: number; warnings: string[]; recordedAt?: string;
    /** The ride recorded in the file, raced as a ghost (`recordedRide.ts`). */
    ride?: number[];
    /** Its turns back the way it came are road (`routeHooks.ts`); a route saved before had them cut. */
    turns?: true };
  geoReference?: import("./geography").GeoReference;
  terrain?: import("./realTerrain").RealTerrainManifest;
  /** Streets, buildings, water and land cover around a real-world route. */
  realWorld?: import("./routeWorld").RouteWorldManifest;
  custom?: import("./customRoute").CustomRouteOptions;
  /** "authored": the road's heights are the map's own (a route blueprint's): the server keeps them
   *  and the scenery shapes itself around the road, instead of the road following the world's
   *  terrain. */
  profile?: "authored";
  /** A blueprint's set pieces (routeBlueprint.ts Leg.piece): each at a station, on a side (1 left,
   *  -1 right; 0 over the road), `off` metres out from the road's centre. */
  pieces?: SetPiece[];
  /** A blueprint's hairpins: where each begins (station, m), in order along the road. */
  hairpins?: number[];
  /** A blueprint's scenery zones (routeBlueprint.ts Leg.zone): where each begins (station, m), in
   *  order; each holds until the next (a loop's last runs on round to its first). */
  zones?: ZoneMark[];
}

/** Scenery along a route's stretch (`terrain/scatter/worldScatter.ts`): `forest` rides between
 *  trees, `open` keeps the views (few trees), `rocky` crosses boulder fields. In the desert: cactus
 *  scrub, open dunes, sandstone. */
export type SceneryZone = "forest" | "open" | "rocky";
export interface ZoneMark { s: number; zone: SceneryZone }

/** Landmarks the catalog's routes are built with (client: setPieceGeometry.ts). */
export type SetPieceKind = "observatory" | "lighthouse" | "gate" | "turbines" | "rockArch" | "watchtower";
export interface SetPiece { kind: SetPieceKind; s: number; side: 1 | -1 | 0; off: number;
  /** Beyond the station along the road's approach to it (m): where the rider coming up looks
   *  (a climb's top, when the road turns there). */
  ahead?: number }

export interface TrackSegment {
  /** Segment id used for leaderboards. */
  id: string;
  /** Segment label shown in the HUD. */
  name: string;
  /** Arc-length range covered by the segment, in metres. */
  startS: number;
  endS: number;
  /** Optional flavour: "sprint" | "kom" | "descent" | "feed". */
  kind?: string;
}

export interface TrackControlPoint {
  x: number;
  y: number;
  z: number;
  /** Real-world routes: half width of the mapped street here (m), from the road graph. */
  h?: number;
  /** Real-world routes: 1 where the ride follows a paved cycleway (drawn as a red cycle lane). */
  c?: 1;
  /** Real-world routes: the mapped street's class here (a RoadKind), and 1 where it is unpaved. */
  k?: number;
  u?: 1;
  /** Real-world routes (street data version 5): the road this point lies on, an index into the
   *  route world's `roads` (a ridden piece of a mapped way, or a way made for an unmapped stretch). */
  w?: number;
}

export interface MapData {
  meta: MapMeta;
  /** Absent on older maps means a closed circuit. False means start-to-finish. */
  closed?: boolean;
  /** Total perimeter in metres. */
  length: number;
  /** Closed-loop spline control points, ordered along the direction of travel. */
  controlPoints: TrackControlPoint[];
}
