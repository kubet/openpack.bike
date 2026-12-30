# OpenPack credits and licenses

The project’s code license does not replace the terms below. Keep the [in-game credits](public/terrain-attribution.html), [software notices](public/licenses/) and [roadside asset credit](public/lowpoly/license.txt) with distributions.

## Rider and bicycle

The rider and bicycle on openpack.bike, their animation and their textures are **not part of this repository and not covered by its license. All rights reserved.** Do not extract them from the hosted game or reuse them. The same applies to the OpenPack name, logo and icons, and to the rider shown in `public/og-image.jpg` and `docs/ride.jpg`.

The repository comes with a stand-in instead: `cyclist/stand-in/`, made by [`bin/stand-in-rider.ts`](bin/stand-in-rider.ts) and licensed like the code.

The hosted game's rider was adapted in part from MakeHuman's [base mesh and adult male target](https://github.com/makehumancommunity/makehuman), released under [CC0 1.0](https://github.com/makehumancommunity/makehuman/blob/master/LICENSE.ASSETS.md) by Data Collection AB, Joel Palmius and Jonas Hauquier; the target also credits Manuel Bastioni.

## Roadside scenery

`public/lowpoly/roadside.glb` and its external texture `public/lowpoly/textures/PandaMat_baseColor.png` are based on [Pandazole_Lowpoly_Asset_Bundle](https://sketchfab.com/3d-models/pandazole-lowpoly-asset-bundle-38de5975bbf04198a158a8aee0017f37) by [Pandazole](https://sketchfab.com/Pandazole), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). OpenPack selected 42 meshes, including vegetation, signs and traffic cones, removed unused scene data and repacked the selection as a GLB. Keep the texture at its relative path. When sharing an adaptation, retain the author, source and license links and identify your changes.

## Terrain materials and skies

[Poly Haven](https://polyhaven.com/license) releases its assets under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The [texture manifest](public/textures/manifest.json) maps each directory to a material. Each contains 1K JPEG diffuse, OpenGL normal and roughness maps renamed `diff.jpg`, `nor.jpg` and `rough.jpg`.

| Directory under `public/textures/` | Original material | Artist |
| --- | --- | --- |
| `dirt` | [Rocky Terrain 02](https://polyhaven.com/a/rocky_terrain_02) | Amal Kumar |
| `grass` | [Forest Ground 01](https://polyhaven.com/a/forrest_ground_01) | Rob Tuytel |
| `rock` | [Rock Face 03](https://polyhaven.com/a/rock_face_03) | Dario Barresi (photography), Rico Cilliers (processing) |
| `snow` | [Snow 02](https://polyhaven.com/a/snow_02) | Rob Tuytel |

The server also fetches and caches Poly Haven assets on demand. The [biomes](src/server/biomes.ts) and [road surfaces](src/shared/surfaceTextures.ts) select these additional works:

- Rob Tuytel: Aerial Asphalt 01, Aerial Beach 03, Aerial Grass Rock, Aerial Mud 1, Aerial Rocks 02, Aerial Sand, Coast Sand 01, Cobblestone 05, Cobblestone Floor 08, Rocks Ground 01 and Terrain Red 01.
- Charlotte Baglioni: Brick Pavement.
- Greg Zaal: Kloofendal 43d Clear, Kloofendal 48d Partly Cloudy and Venice Sunset. Qwantani Dusk 2 was photographed by Greg Zaal and processed by Jarod Guest.

The [live API terms](https://github.com/Poly-Haven/Public-API/blob/master/ToS.md) are separate from CC0. Identify the application in requests and keep a visible Poly Haven credit when using the API.

## Real-world routes

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). [OpenFreeMap](https://openfreemap.org/) serves vector tiles using the [© OpenMapTiles](https://openmaptiles.org/) schema ([design: CC BY 4.0](https://github.com/openmaptiles/openmaptiles/blob/master/LICENSE.md)). The default services for routing, place search and street details are [BRouter](https://brouter.de/), [Photon](https://photon.komoot.io/) and [Overpass API](https://overpass-api.de/).
- [Mapzen / Tilezen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) supply elevations. OpenPack filters and resamples heights and adjusts them to the road. The [data credits](public/terrain-attribution.html) include the individual elevation providers and [source terms](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).

Keep the visible map attribution. The source release does not include downloaded tiles or imported route caches. Check the ODbL’s share-alike provisions before distributing derived databases and the [public tile service terms](https://openfreemap.org/tos/) before enabling offline downloads.

## Software and references

- [Browser software notices](public/licenses/client.txt) include the ISC notice for the TypeScript adaptation of [Mapbox Earcut](https://github.com/mapbox/earcut) in `src/client/world/earcut.ts` and the MIT notice for Ian McEwan’s [Ashima Arts 2D simplex noise](https://github.com/ashima/webgl-noise/blob/master/src/noise2D.glsl) used in `WaterShader.tsx` and `WindGrassMaterial.ts`.
- The same file covers browser dependencies including React, Three.js, React Three Fiber, Drei, Zustand, React Router, polygon-clipping and QR Code Generator (MIT), MapLibre GL JS (BSD-3-Clause) and postprocessing (Zlib). [SJCL 1.0.8](public/licenses/sjcl.txt) is used under its BSD-2-Clause option. [OpenBikeControl v1](public/licenses/openbikecontrol.txt) is an MIT-licensed protocol specification, not a bundled controller application.
- [ClickShift](https://github.com/prioneto/ClickShift) and [Zwift Click V2 Universal PC Controller](https://github.com/cmdl-dev/Zwift-Click-V2-Universal-PC-Controller) informed controller packet handling. [Inigo Quilez’s articles](https://iquilezles.org/articles/) informed terrain noise, erosion, lighting and palettes. Street layouts follow [osm2lanes](https://github.com/a-b-street/osm2lanes) and the [NACTO Urban Street Design Guide](https://nacto.org/publication/urban-street-design-guide/).
- [Bebas Neue](https://fonts.google.com/specimen/Bebas+Neue), [Inter](https://fonts.google.com/specimen/Inter) and [JetBrains Mono](https://fonts.google.com/specimen/JetBrains+Mono) are loaded from Google Fonts, not bundled as font files.
- The source tree references, rather than vendors, packages pinned in [bun.lock](bun.lock) and [backend/go.mod](backend/go.mod). The Go service uses [modernc.org/sqlite](https://pkg.go.dev/modernc.org/sqlite@v1.60.1) (BSD-3-Clause) and [coder/websocket](https://github.com/coder/websocket/blob/v1.8.15/LICENSE.txt) (ISC). When shipping compiled binaries, include notices for the modules and runtime linked into that build.
