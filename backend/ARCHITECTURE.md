# openpack backend

The Go service behind accounts, saved rides, preferences and friends, and the multiplayer rooms.
The Bun server keeps what it does well (building route worlds, serving the client) and stays the
public face.

```
browser ──► Bun game server (:3000) ──/api/v1/*────────► Go (:8787): API ──► SQLite (one file)
             │ /ws: each rider bridged ──/rt/v1 (loopback)──► Go rooms (internal/game)
             │ GET /api/rooms/env ◄── rooms fetch a route's grade and wind samples once
             └ its own rooms (src/server/room.ts) when Go is unreachable, so riding never breaks
```

## Decisions

| Question | Choice | Why |
|---|---|---|
| HTTP framework | **None: Go's `net/http`** (Go 1.26) | Routing with methods and path parameters is built in since 1.22. HTTP/2 comes built in (over TLS, and unencrypted behind a proxy since 1.24). Every Go library speaks `net/http`. |
| Fiber? | No | Built on fasthttp: HTTP/2 is still an open pull request ([fasthttp#2347](https://github.com/valyala/fasthttp/pull/2347), open as of 29 Sep 2026). It doesn't work with `net/http` handlers or middleware, and our load is nowhere near where fasthttp's speed matters. |
| gRPC / Connect / raw TCP? | JSON over HTTP; WebSocket for realtime | Browsers can't open raw TCP or UDP sockets. gRPC needs a proxy for browsers. Connect RPC is a fine upgrade later if typed clients are worth adding protobuf. |
| Realtime transport | WebSocket now, **WebTransport later** | WebSocket works everywhere. WebTransport gives UDP-like datagrams and has been Baseline since Safari 26.4 (March 2026), so it's the upgrade path for snapshots (quic-go/webtransport-go). |
| WebSocket library | coder/websocket | Maintained by Coder, `context` throughout, concurrent writes handled inside. |
| Database | **SQLite** (modernc.org/sqlite, pure Go), WAL | One file and one process; backups are copying a file. Needs no C compiler. It handles thousands of riders on one machine. Move to Postgres when there is more than one API machine. |
| Sign-in | Emailed 6-digit code, or Google | No passwords to leak and nothing to install; works across devices. Google (OpenID Connect, code flow with PKCE) opens the same account as a code to that email, which Google must have verified. Passkeys can be added beside them. |
| Sessions | Random 256-bit token in an HttpOnly, SameSite=Lax cookie; SHA-256 stored | A leaked database can't be used to sign in. Sessions last 60 days, sliding forward. |
| Guests | Signed token, no database row | Guests cost no storage. The realtime server checks the token with the secret alone. |

## Riders

| | Guest | Free account | Paid (TBD) |
|---|---|---|---|
| Sign-in | none | emailed code or Google | same |
| Free lobbies (per-route rooms, pack bots) | yes | yes | yes |
| Rides on the server | no (kept in the browser, as today) | the last **60 days**, at most **120 rides**, ≤ 2 MB each | kept, ≤ 8 MB each |
| Lifetime progress (rides, time, km, climb, kJ) | no | yes, kept when old rides expire | yes |
| Preferences across devices | no | yes (one versioned JSON document) | yes |
| Friends (by friend code, e.g. `K7Q2-9XMD`) | no | up to 200 | up to 1,000 |

Limits live in `internal/plans` and are sent to the client, so the app can explain them.

**Storage.** A real openpack FIT is about 90 KB per hour of riding (30 KB for 20 minutes, measured).
A free rider who rides an hour every day stores at most about 5.4 MB (60 × 90 KB). 10,000 such riders
is about 54 GB, and most ride far less. Saving the same ride again as it goes on replaces it
(keyed by the browser's ride id), and lifetime totals move by the difference, so nothing counts twice.

## API (`/api/v1`)

| | |
|---|---|
| `GET /health`, `GET /plans` | status; what each tier gets |
| `POST /auth/guest` `{name?}` | guest id, name and token (30 days) |
| `POST /auth/email/start` `{email}` | sends a code; same answer whether or not the account exists |
| `POST /auth/email/verify` `{email, code, name?}` | creates the free account on first sign-in; sets the session cookie |
| `GET /auth/google/start?popup=1` | to Google's account picker; a signed 10-minute cookie holds the state, PKCE verifier and nonce |
| `GET /google/redirect` (outside `/api/v1`: the redirect URI the Google client lists) | checks the state against that cookie, exchanges the code with the client secret, checks the ID token (issuer, audience, expiry, nonce, verified email); signs in (a free account the first time). A popup tells the app's tabs on a `BroadcastChannel` and closes; a whole-page sign-in lands on `/profile/account` |
| `POST /auth/logout` | ends the session |
| `GET /me`, `PATCH /me` `{name}` | user, plan, lifetime totals |
| `GET/PUT /me/preferences` `{preferences, version}` | 409 when another device saved first |
| `GET /me/rides?before=&limit=`, `POST /me/rides` (multipart: `ride` JSON + `fit` file) | list, save or replace |
| `GET /me/rides/{id}`, `GET /me/rides/{id}/fit`, `DELETE /me/rides/{id}` | one ride, its FIT file, delete |
| `GET /me/friends`, `POST /me/friends` `{friendCode}` | friends, incoming and outgoing requests; request (mutual requests become friends) |
| `POST /me/friends/{id}/accept`, `DELETE /me/friends/{id}` | accept; unfriend, decline or withdraw |
| `GET /events?kind=race\|group`, `GET /events/{id}` | scheduled rides: the next ones (and those started in the last half hour), or one |
| `POST /events` `{map, kind, distance?, together?, startAt}`, `DELETE /events/{id}` | schedule one (signed in; five upcoming at most, 5 minutes to 30 days ahead, built-in routes); cancel your own |
| `PUT` / `DELETE /events/{id}/riders/me` | say you're in, or out |

Errors are `{"error": {"code", "message"}}`, with the message written for riders.

**Safety:**
- Browser requests that change something must come from our own sites (Origin check) and send JSON, so other sites can't use a rider's cookie.
- Sign-in codes are stored as a keyed hash, die after 5 wrong tries, and are rate-limited per client address and per email.
- A Google sign-in finishes only in the browser that started it (state bound to a signed, one-use cookie), only for this client's ID tokens with this sign-in's nonce, and only for emails Google has verified. The ID token comes straight from Google's token endpoint over TLS for our client secret, so its claims are checked and its signature is not (OpenID Connect Core 3.1.3.7).
- The proxy sets `X-Forwarded-For` itself, so clients can't forge their address.
- Uploads are size-capped by plan, FIT headers are checked, and summaries are range-checked.

## Multiplayer: our server, not peer-to-peer

Measured on the first rooms: **119 bytes per rider per snapshot, 20 snapshots a second** (JSON;
SCALING.md has what was done about it since).

| 1,000 riders online, rooms of 20 | per rider | server upload | per month |
|---|---|---|---|
| Today's JSON at 20 Hz | 47 KB/s | 47 MB/s | ~120 TB |
| Binary snapshots (~12 B a rider) | 4.8 KB/s | 4.8 MB/s | ~12 TB |
| + full rate only for riders within 200 m, 2 Hz beyond | ~1.5 KB/s | 1.5 MB/s | ~4 TB |

A €5–20 server includes 20 TB a month at typical European hosts, so **bandwidth is not the
problem once snapshots are binary**. CPU is negligible: each rider is one number moving along a road,
20 steps a second.

Peer-to-peer (WebRTC) would not save that and would cost more:
- **The pack bots need a host.** They are simulated on the server; peer-to-peer would make one rider's laptop run them and hand them over when that rider leaves.
- **No authority, so no fair results.** Each browser would report its own speed. Cheating is the biggest complaint in racing threads (27 of the 620 Reddit threads read).
- **NAT.** Roughly 10–20% of connections need a TURN relay, which is our bandwidth anyway, plus a signalling server.
- **Home uploads.** A full mesh sends every rider's state to every other rider from home upload links, and phones throttle background tabs.

So guests and free riders share the same server-run rooms, and the cost lever is the snapshot format.

## Rooms in Go

`internal/game` is a line-for-line port of the TypeScript rooms:
- Physics: road load, draft, the keyboard attack reserve.
- The pack's bots: power by feel, surges, holding wheels, the easy / steady / strong levels, starting around the rider who brings them.
- Joins and leaves, and the first rider's pack choice.
- 20 steps a second, catching up after a stall (at most 10 steps).

The client predicts with the TypeScript physics, so the two must not drift. `bin/room-trace.ts` runs
scripted rides through the TypeScript room on a fixed clock and writes every message each rider
received to `internal/game/testdata/room-trace.json.gz`. `TestRoomMatchesTheTypeScriptRoom` requires
the Go room to reproduce all 4,850 messages to 1e-9. The only differences are in the last bit, from
`sin` in the pack's power wobble.

Change room physics, the pack or the protocol on both sides, then run `bun bin/room-trace.ts` and `go test ./...`.

The game server bridges each rider's WebSocket to `/rt/v1`:
- Looks are normalized there (the rules are shared TypeScript).
- The rider's session cookie is passed along, so a signed-in rider appears under their account name.
- The rooms answer only connections from this machine, never forwarded ones.
- `OPENPACK_ROOMS=bun` keeps rooms in Bun.

## Roadmap

1. **Done:**
   - Accounts, sessions, guests, preferences, ride history with expiry and limits, lifetime totals, friends.
   - Rooms in Go with a conformance test.
   - The Bun pass-through and bridge with fallback.
   - Client: account dialog (start page and pause menu), rides uploaded on "Save ride", preferences synced, friends riding now with Join.
2. **Rooms at scale (SCALING.md):**
   - Done: snapshots at full rate only for nearby riders, centimetres, short ids (half the bytes in a bunch, far less spread out); limits per room and per runner, with shards for busy routes; a load tool and a load report.
   - Done too: rooms on many machines (runners, ride tickets, rendezvous hashing at the game servers); binary snapshots (protocol v2: 18 bytes a rider, 4 times less again).
   - Next: riders connect to runners directly (needs the deployment's hostnames); WebTransport datagrams.
3. **Paid:** billing sets `users.tier`; plan limits already switch on it.
