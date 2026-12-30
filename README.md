# OpenPack

An indoor cycling game that runs in the browser. Connect a smart trainer and ride real roads or built-in routes. No trainer? Use the keyboard or a touch screen.

**[Play at openpack.bike](https://openpack.bike)** · [Trainer setup](TRAINER_SETUP.md) · [Contribute](CONTRIBUTING.md) · [Credits](THIRD_PARTY.md)

![Riding in a group through Ljubljana in OpenPack](docs/ride.jpg)

<sub>Ljubljana, from a GPX file. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).</sub>

## Features

**Routes**
- 13 catalog routes, up to 167 km, in alpine, fjord, desert, sunset dunes and volcanic worlds
- Custom maps: draw a route on a map, or import a GPX or FIT file
- Imported routes use real streets, buildings and elevation from OpenStreetMap and terrain tiles, or a stylized world

**Riding**
- Live power, heart rate, cadence, speed, gradient and distance on screen
- Trainer resistance follows the gradient and the draft
- Virtual gears, manual or automatic
- Race your last ride as a ghost
- Timed sprints and climbs, segment jerseys, route badges, XP

**Multiplayer**
- Shared rooms with bots, private rooms for friends
- Quick races, time trials and scheduled group rides
- Races and leaderboards count measured power only

**Training**
- Structured workouts in ERG mode, ramp test, three training plans
- Import `.zwo`, `.erg` and `.mrc` workouts
- Hold a target heart rate, with the trainer adjusting the watts
- Power curve, zones, estimated FTP and training load
- Export FIT files, or send rides to Strava and intervals.icu

**Hardware**
- FTMS trainers, Bluetooth power meters, cadence sensors and heart rate monitors
- Zwift Click, Click 2, Play and Ride buttons, OpenBikeControl devices and gamepads
- Your phone as a remote, by QR code
- iPhone and iPad app, Apple Watch heart rate app (build them with Xcode)

See [sensor and controller compatibility](TRAINER_SETUP.md).

## First ride

From the repository root, with [Bun](https://bun.sh) 1.3.14:

```sh
bun install --frozen-lockfile
bun run dev
```

Open [localhost:3000](http://localhost:3000) in a WebGL 2 browser. Choose a route, start a free ride and select **Skip** on the first-ride setup if you just want to try it. Hold **W** to pedal, **A/D** to steer, **Shift** to attack and **Space** to brake. **Esc** opens the ride menu.

The rider and bike on openpack.bike are not included: this source comes with a simple [stand-in](cyclist/stand-in/README.md), so your game looks different from the picture above. Everything else works the same.

No account, trainer, API key or database is needed. Bun serves the game, builds the client and runs local rooms when the Go service is absent. Development skips the bulk asset download; individual skies and textures load on demand. Allow network access for those, fonts and real-world route services. Use a browser with Web Bluetooth on localhost or HTTPS to pair devices.

## Accounts and multiplayer backend

For sign-in, synced rides, friends and the Go room server, leave Bun running and start [Go 1.26](https://go.dev/dl/) in another terminal:

```sh
cd backend
OPENPACK_DEV=1 go run ./cmd/openpack-api
```

Reload the game on port 3000. Bun proxies the API on `127.0.0.1:8787`; SQLite and the development secret stay in `backend/data/`. **Keep development servers on a trusted network.** Development sign-in codes are returned to the caller and logged. Never run this mode on a public site.

See [backend configuration](backend/README.md) for production requirements. Before hosting your own instance, configure your own origins and credentials, review the [map providers](REAL_TERRAIN.md) and their usage limits, and replace the hosted site's domain, operator details, [terms](public/terms.html) and [privacy policy](public/privacy.html) with your own.

## Where to start

| Area | Code | Guide |
| --- | --- | --- |
| Ride physics, inputs and controllers | `src/shared/`, `src/client/ble/` | [Resistance](RESISTANCE_MODEL.md) · [Controllers](CONTROLLERS.md) |
| Routes, elevation and scenery | `maps/`, `src/terrain/`, `src/client/world/` | [Real terrain](REAL_TERRAIN.md) |
| Rider model and rendering | `src/client/scene/`, `cyclist/` | [Stand-in rider](cyclist/stand-in/README.md) |
| Web server and rooms | `server.ts`, `src/server/`, `backend/` | [Architecture](backend/ARCHITECTURE.md) |
| Optional Apple apps | `companion/` | [iPhone and iPad](companion/ios/README.md) · [Watch HR](companion/watch-hr/README.md) |

## License

Copyright (c) 2026 OpenPack contributors. OpenPack's original source code and documentation are licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). You may use, change and share them, including commercially. If you distribute a modified version or let people use one over a network, you must offer those users its source under the same license. This license does not cover third-party material, models, artwork or branding. See [THIRD_PARTY.md](THIRD_PARTY.md) for asset provenance, licences and notices. The hosted game's terms govern use of that service, not your right to modify the code.
