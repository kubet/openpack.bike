# Scaling the rides

How many people one machine carries, what limits it, what is built, and how it grows to many
machines. Every number here is measured with `cmd/openpack-load` unless it says otherwise.

## What a ride costs

`openpack-load` rides simulated people into a runner over real WebSockets: each says hello, then
sends its input 20 times a second (a trainer's watts and cadence) and reads everything the room
sends, as the game server's bridge does. The runner reports its own load at `/rt/v1/load`.

```
cd backend && go run ./cmd/openpack-load -url ws://127.0.0.1:8787/rt/v1 -riders 1000 -rooms 20 -seconds 20
```

Measured on a MacBook (8 cores) on 2026-10-02, rooms of 50 people riding together (every one
within sight of the others, the worst case for what follows). Other work was running on the machine,
so the CPU figures are approximate; the bytes are exact.

| People | Before: per person | Before: runner sends | Before: runner CPU | JSON diet: per person | JSON diet: runner sends | Binary: per person | Binary: runner sends |
|---|---|---|---|---|---|---|---|
| 500 | 93 KB/s | 47 MB/s | 0.4 core | 51 KB/s | 26 MB/s | | |
| 1000 | 88 KB/s | 106 MB/s | 0.8 core | 44 KB/s | 49 MB/s | 10.4 KB/s | 10.4 MB/s |

(Binary was measured at 1000 only; "Binary snapshots" below.)

- **The physics is nearly free.** Stepping 1000 riders 20 times a second took 0.06 of a core.
- **The cost is bytes.** Before, every person got every rider in their room 20 times a second, as
  JSON: a room of 50 sent each person 110 KB/s (0.9 Mbit/s, too much for a phone on mobile data),
  and 1000 people needed a whole gigabit link. Writing those bytes is also most of the CPU.
- **The game server's bridge was the first thing to give, with JSON snapshots.** Every ride is
  relayed by the Bun server (one thread). Through it, the longest gap between two snapshots was
  112 ms at 50 people, 165 ms at 200 and 738 ms at 500, against 101–108 ms straight to the runner.
- **With binary snapshots it holds the runner's whole cap** (2026-10-07, a MacBook, the public
  rooms of `desert_oval`, 100 a room): through the bridge the longest gap was 101 ms at 200
  people, 110 ms at 500 and 123 ms at 1000, all joined, none dropped, 13.6 MB/s to the riders.
  Straight to the runner, 101 ms at 200 and 128 ms at 500 (the load tool shares the machine). The
  runner's rooms took 0.03 of a core at 200. Two more rounds of 500 grew the bridge's memory by
  5 MB in all: nothing kept per ride. The cap (1000 a runner) is now the first limit, then the
  link: about 14 MB/s (110 Mbit/s) for 1000 in bunches of 100.

## The snapshot diet (built)

`protocol.ts` (`SNAP_NEAR_M`) and `room.go` (`SnapNearM`), identical, proven by the conformance
trace (now with a crowd of 41: 18,667 snapshots cut to the 33 nearest, 2,296 whole):

- **Near riders 20 times a second, everyone twice.** Each person gets the riders within 300 m along
  the road (at most the 33 nearest) every tick, and the whole room every 10th tick. What is drawn
  close and drafted behind stays smooth; far riders, on the map and in the lists, are carried on at
  their speed between their updates (the client no longer holds them still and jumps).
- **Centimetres.** Positions and speeds were sent with 15–17 digits; now to the centimetre.
- **Short ids.** A rider's id was a 36-character UUID, a third of every entry; now 10 characters.
- **Written once.** Each rider's entry is written once a tick, without reflection, and a person's
  snapshot is one allocation (a bunch of 50: 135 µs a tick; the old shared JSON took 10 µs, the
  first per-person version 272 µs).

In a room spread along its route the saving is larger than the table above: a person 2 km from
everyone gets one entry (their own) 18 ticks of 20.

## Limits (built)

| Setting | Default | What happens past it |
|---|---|---|
| `OPENPACK_ROOM_MAX_PEOPLE` | 100 | A public route rides in more rooms ("shards": `map#2`, `map#3`…), filled in turn; someone joining a friend starts in the friend's room; a private room (an invite link) says "This ride is full". |
| `OPENPACK_MAX_PEOPLE` | 1000 | The runner turns newcomers away ("full"); they ride on alone ("Rooms full · riding on your own" in the ride menu) and ask again every 20 s. |

- Bots don't count toward either. A route's shards show as one lobby.
- The game server's own rooms (used only while the backend is unreachable) take as many people as a
  backend room.
- The defaults keep one runner at about 50–65 MB/s at worst (1000 people in tight bunches of up
  to 100: the 33 nearest 18 ticks a second, all 100 twice), half a gigabit link.

## Who rides where

- **Everyone shares the same rooms.** Guests, free and paid riders ride the same route's public
  rooms, with the pack's bots when it is quiet. There is no peer-to-peer: rooms are run on our
  servers, so results are fair and the bots have a home (ARCHITECTURE.md).
- **Private rooms** (an invite link, your own routes) live on the same runners, up to 100 people.
- **Plans** decide storage and features, not who you can ride with (`internal/plans`).

## Many machines: runners (built)

```
browser ── wss ──► game server (Bun, stateless) ── wss + ticket ──► runner (Go: rooms only, in memory)
                    │ asks the API for the rider's ticket              │ segment times
                    ▼                                                  ▼
                   API (accounts, rides, boards, events: SQLite) ◄────┘   ◄── lobbies, riders (asks runners)
```

- **A runner** is the same binary with `OPENPACK_ROLE=runner`: rooms only, no database, no mail.
  It needs the API's secret (`OPENPACK_SECRET`), the game server to load routes from
  (`OPENPACK_GAME_ORIGIN`), the API to send segment times to (`OPENPACK_API_URL`), and the key
  runners, game servers and the API share (`OPENPACK_RUNNER_KEY`). It takes connections from this
  machine, or with that key.
- **Ride tickets.** As it bridges a rider, the game server asks the API for the rider's ticket
  (`GET /api/v1/rooms/ticket?map=&room=`, with the rider's cookie): their account and name, their
  weight for races, and the scheduled ride the room is, signed with the secret and good for two
  minutes. The runner trusts it with the secret alone; a ticket for another route or room counts
  for nothing.
- **Which runner holds a room: rendezvous hashing.** Game servers list the runners
  (`OPENPACK_RUNNERS`) and send a room's riders to the runner scoring highest for its key (`map`,
  `map~code`): every game server agrees without asking anyone, and adding a runner moves only the
  rooms it now wins (a quarter of them, going from three to four). An unreachable runner is passed
  over for the next, and so is a full one for a public route's rider (a private room lives on its
  runner: its next rider hears it is full); none reachable, the game server's own room as before.
- **Mixed versions.** A runner not yet updated answers a v2 hello with "protocol mismatch": the game
  server asks it again in v1 (JSON snapshots, which the client reads too), so a deploy can update
  game servers and runners in any order.
- **The API's view.** Lobbies and friends riding now come from every runner
  (`/rt/v1/lobbies`, `/rt/v1/riding`, asked with the key, a second at most) beside its own rooms.
- **One machine** (today): set nothing; the API's process runs the rooms and the game server
  bridges to it, with tickets too.

Two runners on one machine, as tried (the same secret everywhere: `OPENPACK_SECRET`, or the
development one in `data/dev-secret`):

```
KEY=some-shared-key RUNNERS=http://127.0.0.1:8790,http://127.0.0.1:8791
OPENPACK_RUNNERS=$RUNNERS OPENPACK_RUNNER_KEY=$KEY ./openpack-api                     # the API (8787)
OPENPACK_ROLE=runner OPENPACK_API_ADDR=127.0.0.1:8790 OPENPACK_RUNNER_KEY=$KEY ./openpack-api
OPENPACK_ROLE=runner OPENPACK_API_ADDR=127.0.0.1:8791 OPENPACK_RUNNER_KEY=$KEY ./openpack-api
OPENPACK_RUNNERS=$RUNNERS OPENPACK_RUNNER_KEY=$KEY bun server.ts                       # the game server
```

40 riders in 8 private rooms through the game server landed 3 and 5 rooms apiece; a public
route's lobby listed from the runner holding it; the whole feature suite (races, ride ons, segment
boards whose times reach the API from a runner, scheduled rides, friends) passed against it, 101 of
101, with nothing in either runner's log.

**Still to do, in order:** riders connect to runners directly (the game server's relay held 1000
people with binary snapshots, above; it hands out the ticket and the runner's address instead once
there are more runners than one machine's link; needs the deployment's hostnames and TLS);
WebTransport datagrams.

**What a rider costs, measured on openpack.bike (2026-10-07).**

| What | Bytes | How often |
|---|---|---|
| The home page (app 816 KB, styles 46 KB, fonts) | about 1 MB | once a device; then a 304 a visit |
| A first ride (rider model 2.0 MB, kit 0.5 MB, sky 1.1 MB, two ground textures 1.7 MB, the route 10–214 KB) | about 5.5 MB | once a device (the model is kept a year) |
| Riding: the room's snapshots | 2 KB/s alone, 14 KB/s in a bunch of 100 (7–50 MB an hour) | every ride |
| A stored ride (FIT, its seconds, its analysis) | about 80 KB (the database: 418 KB for 5 rides) | every ride kept (free: 120 rides, 60 days) |

So a rider who rides ten hours a month costs 70–500 MB of traffic and about 1 MB of storage. The
server (a KVM VPS: 4 EPYC cores, 8 GB, shared with another service) pays nothing for traffic: the host
only throttles to 200 Mbit/s past fair use (a VPS: over 2 TB a day on average; a root server:
over 120 TB a month with over 1 Gbit/s held for an hour). 1000 riders in tight bunches all day
would be about 1.2 TB a day, under the lower of the two. So traffic is not the limit: the cores
(shared) and the runner's cap (1000 at once, above) are.
What keeps it so: binary snapshots, near riders only at 20 Hz, the limits (100 a room, 1000 a
runner), the plans' storage caps, the imported routes' disk budget, route preparation on a worker
thread, and a share of each public map service (`routePlanner.ts` publicShare: BRouter, Photon,
Overpass; one polite client however many ride). Past them: our own BRouter/Photon/Overpass
(`BROUTER_URL`, `PHOTON_URL`, `OVERPASS_URL`), more cores or runners (above); a CDN only for riders
far from Germany (latency), not for cost.

**What a month costs in bytes.** A person in a tight bunch receives about 45 KB/s (measured
above); one riding alone along a route a few KB/s. Taking 25 KB/s as the average, an hour is 90 MB:
1000 people riding an hour a day is 2.7 TB a month; 1000 online at all hours, 65 TB. European hosts
commonly include 20 TB a month with a small server (ARCHITECTURE.md), so the diet and the caps make
a busy service affordable, and binary snapshots (4 times smaller again, below) make it cheap: about
16 TB a month for 1000 people online at all hours (within a small server's 20).

## Binary snapshots (built)

A snapshot entry in JSON is about 80 bytes (`{"id":"k3x9q2m7pa","s":1234.57,"v":8.12,"lap":0,
"power":231,"cadence":90,"draft":12}`). In binary it is 18 (`shared/snapshotCodec.ts`, `room.go`
`appendSnapRiderBinary`):

| Field | Bytes | Encoding |
|---|---|---|
| slot | 2 | u16: the rider's number in the room (the lowest free when it came), given in its `join` and the receiver's own in `welcome`; ids stay for everything else |
| s | 4 | u32 centimetres along the route |
| v | 2 | u16 cm/s |
| power | 2 | u16 W |
| lap | 2 | u16 |
| draft | 2 | u16 W saved |
| cadence | 1 | u8 rpm; 255: none measured |
| flags | 1 | bit 0: celebrating |
| tow | 2 | i16 tenths of a newton |

A frame is type 1, the tick (u32), ts (f64, Unix ms) and the count (u16): 15 + 18n bytes, little-endian.

- **Both ways at once.** A client saying `v: 2` in its hello gets binary snapshots; everything else
  stays JSON, and a tab opened before a deploy (`v: 1`) keeps JSON snapshots until it reloads.
- **Same numbers.** The rooms round as for JSON (centimetres, whole watts), then into the format's
  units. The conformance trace records a v2 rider's frames read back: 19,052 binary snapshots
  beside 81,353 JSON ones, Go matching all of them (mutation-checked).
- **Measured** (1000 people in bunches of 50, as above): 10.4 KB/s a person and 10.4 MB/s from the
  runner, against 42 with the JSON diet and 88 / 106 before it.

**Then WebTransport.** Snapshots as datagrams: a late one is dropped, never queued behind the next
(WebSocket's head-of-line blocking is what turns a lost packet into a stall).
