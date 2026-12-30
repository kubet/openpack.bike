# Imported routes and optional real terrain

## Use

1. On `/`, choose **Custom route → Import GPX / FIT** (or open `/?setup=import`) and drop a GPX or FIT file.
2. Review the route preview: map, elevation profile and stats.
3. Choose **Real world** (default) or **Stylized** scenery.
   - **Real world** snaps the ride to the streets it followed and builds the surroundings from
     map data: streets you did not ride, buildings, rivers, lakes, woods, fields and rails, on
     real elevation.
   - **Stylized** keeps the GPS line and the recorded elevation in a generated world.
4. **Ride this route** prepares and saves the route and its world. Progress shows the stages
   (map, matching, elevation, road, world). Preparation can be cancelled. If it fails, the
   importer offers the stylized ride instead.

Repeated passes over the same street become one road with one height. Loops start on a
straight piece of road near the recorded start.

Previously imported routes need the original file imported again to get the real world: older
imports discarded their geographic origin. Existing saved routes remain usable.

See the [map and terrain credits](public/terrain-attribution.html) for data sources and licences.

## Map data

Streets, buildings, water, land cover and rails come from OpenFreeMap vector tiles
(OpenMapTiles schema, zoom 14, no API key):

```text
https://tiles.openfreemap.org/planet  (TileJSON; tile URLs carry the published data version)
```

Data © OpenStreetMap contributors (ODbL) and © OpenMapTiles. The HUD shows the credit on
real-world rides. Tiles are cached per data version in `maps/imported/osm/` (1 GiB budget).
Assembled worlds are stored as gzip JSON in `maps/imported/world/`, addressed by SHA-256. When
map data is unavailable, preparation continues with elevation only and says so.

Before deploying, check [OpenFreeMap's terms](https://openfreemap.org/tos/). Its public
service limits offline downloads to four parallel requests, 3,000 tiles and 50 MB per
user-initiated download. A disk cache limit is not a download limit. Arrange permission
for other usage or provide your own tiles.

## Data source

[Mapzen / Tilezen Terrain Tiles on AWS Open Data](https://registry.opendata.aws/terrain-tiles/)
provides a public, global elevation dataset. This integration uses the key-free S3 Terrarium endpoint:

```text
https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png
```

[Terrarium format](https://github.com/tilezen/joerd/blob/master/docs/formats.md):
`height metres = R × 256 + G + B / 256 − 32768`.

The in-game source credit links to `/terrain-attribution.html`, which includes the provider/source
attributions. Geographic coverage follows Web Mercator, approximately 85°S–85°N.

## Preparation, consistency and failure behavior

- Route-local X/Z coordinates retain latitude/longitude origin and projection latitude.
- A buffered rectangle covers the route plus **3,072 m** on each side. Source zoom is selected
  from 13 downward to fit a **64-tile maximum**. Long routes use coarser sampling.
- At most **four downloads** run concurrently, and at most **two preparations** are active.
  Provider requests have a 10-second timeout; encoded tile bodies are capped at 2 MB.
- PNG signature, dimensions, encoding, checksums, decompressed size and heights are validated.
- Decoded, content-addressed tiles are stored in `maps/imported/terrain/`. The height-data budget
  is 512 MiB; decoded server memory is an LRU capped at 32 tiles. Budget exhaustion offers the
  generated option rather than deleting saved worlds.
- The road and complete tile manifest are published only after successful preparation. Route JSON
  and tile files use atomic publication. All clients receive the same road and elevation datum.
- The client loads and validates the entire prepared set before mounting the world. Server-side
  hashes validate cached tiles; browsers with Web Crypto verify downloads as well.
- Terrain generation runs in the existing worker using the decoded height sampler. Riding does
  not depend on continuing upstream elevation requests. Prepared data reloads from the local server.
- Failed preparation preserves the import preview and offers **Ride with generated scenery**.
  Missing/damaged saved data prevents a partial scene and offers **Retry** or **Use generated scenery**.
- Cancellation and map replacement reject stale work; a late response cannot replace the current map.

This stores geographic terrain data only when the optional mode is used. GPX/FIT file contents
are not uploaded to the elevation provider; the server requests tiles covering the selected area.

## Transition fixes

- One shared bridge-span plan drives structure, shoulder geometry and road-surface classification.
- Continuous three-column shoulders narrow and change material through the approach, with an
  outer terrain fade. There are no deleted-strip rectangular ends.
- Deck ends descend into supported approaches; bridge walkways are narrower. Rails have returned,
  lowered terminals with endpoint posts. Piers fit under the deck and meet its underside.
- Instanced supports recompute their bounds after placement, preventing incorrect culling.
- Lake approaches keep a graded supporting embankment. Ravines feather along their ends instead
  of terminating in a rectangular height step.
- Post-conformance normals use the same neighbouring height samples across chunk borders,
  preventing hard colour changes at chunk seams. The worker avoids the now-redundant initial
  normal pass.
- Imported roads use continuous tarmac. Short staging/finish aprons support the whole bicycle;
  progression still begins and ends at the actual route endpoints.

## Verification

```sh
bunx tsc --noEmit
bun test
bun run build:client
# Explicit live-provider test, including a subsequent externally-offline cache run:
bun bin/verify-real-terrain.ts
```

The provider check writes `performance/real-terrain-provider.json` locally. Don't share
imported worlds or recordings without checking their location data.
