# openpack-api

Accounts, saved rides, preferences, friends and the multiplayer rooms for openpack. It is written
in Go with the standard library, a pure-Go SQLite driver and coder/websocket. Design and decisions
are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Run (development)

```sh
cd backend
OPENPACK_DEV=1 go run ./cmd/openpack-api
```

- It listens on `127.0.0.1:8787` and keeps its data in `backend/data/` (git-ignored).
- The game server (`bun --hot server.ts`) passes `/api/v1/*` through to it and bridges riders to its rooms (`/rt/v1`). Point it elsewhere with `OPENPACK_API_ORIGIN`.
- Rooms fetch route data from the game server at `OPENPACK_GAME_ORIGIN` (default `http://127.0.0.1:3000`).
- If this service is down, riding goes on in the game server's own rooms.
- In development:
  - Sign-in codes are printed to the log and returned in the response as `devCode`.
  - Cookies work over plain HTTP.

Check it end to end through the game server:

```sh
bun bin/api-smoke.ts http://localhost:3000
```

## Test

```sh
(cd backend && go test -race ./...)
bun test src/server/apiProxy.test.ts src/server/roomBridge.test.ts
bun bin/room-trace.ts   # after changing room physics, the pack or the protocol: rewrite the trace the Go rooms must match
```

## Settings

| Variable | Default | |
|---|---|---|
| `OPENPACK_API_ADDR` | `127.0.0.1:8787` | where to listen |
| `OPENPACK_DB` | `data/openpack.db` | SQLite file |
| `OPENPACK_DEV` | off | `1`: development behaviour (above) |
| `OPENPACK_SECRET` | dev: generated into `data/dev-secret` | 64+ hex characters; signs guest tokens and code hashes. Required in production. |
| `OPENPACK_ORIGINS` | dev: localhost:3000/3040 | sites allowed to call the API from a browser. Required in production. |
| `OPENPACK_SMTP_ADDR`, `_USER`, `_PASS`, `_FROM` | none | mail relay for sign-in codes. Production needs SMTP, Google sign-in or both. |
| `OPENPACK_GAME_ORIGIN` | `http://127.0.0.1:3000` | the game server, for route data |
| `OPENPACK_PACK` | on | `0`: no pack bots |
| `OPENPACK_GOOGLE_CLIENT_ID`, `_CLIENT_SECRET` | none | Sign in with Google (an OAuth client of type Web application); without them only email codes |
| `OPENPACK_GOOGLE_REDIRECT_URL` | `<site>/google/redirect` | the redirect URI that client lists |
| `OPENPACK_ENV_FILE` | `.env` | read at start for unset keys (KEY=value lines): keep secrets in `backend/.env`, which git ignores; `.env.example` lists them |

## Layout

```
cmd/openpack-api/   main: config, database, HTTP server, expiry sweep every 30 minutes
internal/api/       HTTP handlers and their tests
internal/game/      multiplayer rooms (port of src/server/room.ts) and the /rt/v1 endpoint
internal/auth/      session tokens, sign-in codes, guest tokens, rate limits
internal/store/     SQLite queries; migrations/ applied in order at start
internal/plans/     what guests, free and paid riders get
internal/mail/      sign-in code email (log in development, SMTP in production)
internal/config/    environment settings
```
