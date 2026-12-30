// The multiplayer rooms run in the Go backend (backend/internal/game). This server stays the public
// face: each rider's WebSocket is bridged to the rooms, with the rider's looks normalized here (the
// rules live in shared TypeScript) and their session cookie passed along. When the rooms can't be
// reached, the rider rides in this server's own room instead (src/server/room.ts), so riding never
// depends on the backend.
import type { ServerWebSocket } from "bun";
import type { MapData } from "@shared/mapFormat";
import { appearanceForSeed, normalizeAppearance, type CyclistAppearance } from "@shared/appearance";
import { BIKE_APPEARANCE_PRESETS, normalizeBikeAppearance, type BikeAppearance } from "@shared/bikeAppearance";
import { routeEnvironmentSamples } from "@shared/routeCurve";
import { ROOM_CODE, SEAT_KEY, isCustomRoute, newRoomCode, type C2S } from "@shared/protocol";
import { PACK } from "./pack";
import { API_ORIGIN } from "./apiProxy";

/** "go" (default): rooms in the backend, this server's rooms when it is down. "bun": this server's only. */
export const ROOMS_MODE = process.env.OPENPACK_ROOMS === "bun" ? "bun" : "go";
export const ROOMS_URL = API_ORIGIN.replace(/^http/, "ws") + "/rt/v1";
const CONNECT_MS = 1500;
/** An account id a hello may ask to start next to (the API checks it is a friend's). */
const NEAR = /^[A-Za-z0-9_]{1,64}$/;

export interface Bridge {
  upstream: WebSocket;
  appearance: CyclistAppearance;
  bikeAppearance: BikeAppearance;
}

/** The session cookie from a WebSocket upgrade request, if the rider is signed in. */
export function sessionFrom(req: Request): string | undefined {
  const cookie = req.headers.get("cookie") ?? "";
  const m = /(?:^|;\s*)op_session=([^;]+)/.exec(cookie);
  return m ? decodeURIComponent(m[1]) : undefined;
}

/** The rooms runners' endpoints (OPENPACK_RUNNERS: http://host:port, comma-separated, as the API
 *  lists them); by default this machine's backend, which runs rooms beside the API. */
const RUNNER_URLS = (process.env.OPENPACK_RUNNERS ?? "").split(",").map(s => s.trim().replace(/\/+$/, "")).filter(Boolean).map(o => o.replace(/^http/, "ws") + "/rt/v1");
export const ROOM_URLS: readonly string[] = RUNNER_URLS.length ? RUNNER_URLS : [ROOMS_URL];
/** The key runners and game servers share (OPENPACK_RUNNER_KEY): a runner on another machine takes
 *  a game server's connections only with it. */
const RUNNER_KEY = process.env.OPENPACK_RUNNER_KEY ?? "";

/** A 32-bit hash that mixes well (FNV-1a, then MurmurHash3's finalizer). */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
}

/** Rendezvous hashing: the runners in the order a room prefers them. The first holds the room, so
 *  every game server sends its riders to the same runner without asking anyone; adding a runner
 *  moves only the rooms it now wins. */
export function runnerOrder(key: string, runners: readonly string[]): string[] {
  return runners.map(r => ({ r, score: hash32(`${r}\n${key}`) })).sort((a, b) => b.score - a.score || (a.r < b.r ? -1 : 1)).map(x => x.r);
}

/** The API's ride ticket for this rider and room (who they are, signed: a runner without a
 *  database trusts it); undefined when the API can't be asked (the session goes along anyway). */
export async function rideTicket(session: string | undefined, map: string, room?: string, near?: string): Promise<string | undefined> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/v1/rooms/ticket?${new URLSearchParams({ map, ...(room ? { room } : {}), ...(near ? { near } : {}) })}`, {
      headers: session ? { cookie: `op_session=${encodeURIComponent(session)}` } : {}, signal: AbortSignal.timeout(CONNECT_MS),
    });
    return res.ok ? ((await res.json()) as { ticket?: string }).ticket : undefined;
  } catch { return undefined; }
}

/**
 * Connects a rider (hello already checked) to the room for `map` on its runner (`rooms`: the
 * runners' endpoints, tried in the room's order). Resolves to the bridge, or null when none can be
 * reached (the caller then uses its own room).
 */
export async function openBridge(ws: ServerWebSocket<{ id: string; session?: string }>, hello: Extract<C2S, { t: "hello" }>, map: string, rooms: string | readonly string[] = ROOM_URLS, ticketFor = rideTicket): Promise<Bridge | null> {
  const id = ws.data.id;
  const appearance = normalizeAppearance(hello.appearance, appearanceForSeed(id));
  const bikeAppearance = normalizeBikeAppearance(hello.bikeAppearance);
  // A rider's own route without an invite's code is a private room of its own: its code is made here,
  // so it picks the runner a friend joining by that code is sent to too.
  const room = hello.room && ROOM_CODE.test(hello.room) ? hello.room : isCustomRoute(map) ? newRoomCode() : undefined;
  // The friend to start next to goes in the API's ticket (it names only a friend's account).
  const ticket = await ticketFor(ws.data.session, map, room, typeof hello.near === "string" && NEAR.test(hello.near) ? hello.near : undefined);
  return first(runnerOrder(room ? `${map}~${room}` : map, typeof rooms === "string" ? [rooms] : rooms), hello.v);

  /** The first of these runners that can be reached (each later one is where a full one sends a
   *  public route's rider). */
  async function first(order: string[], v: number): Promise<Bridge | null> {
    for (let i = 0; i < order.length; i++) {
      const bridge = await connect(order[i], v, order.slice(i + 1));
      if (bridge) return bridge;
    }
    return null;
  }

  function connect(url: string, v: number, later: string[]): Promise<Bridge | null> {
    return new Promise(resolve => {
      let settled = false;
      const upstream = RUNNER_KEY ? new WebSocket(url, { headers: { "X-Openpack-Runner-Key": RUNNER_KEY } } as never) : new WebSocket(url);
      const fail = () => { if (!settled) { settled = true; clearTimeout(timer); try { upstream.close(); } catch { /* already closed */ } resolve(null); } };
      const timer = setTimeout(fail, CONNECT_MS);
      // Binary snapshots (protocol v2) are passed on as they came.
      upstream.binaryType = "arraybuffer";
      upstream.onerror = fail;
      upstream.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        upstream.send(JSON.stringify({ t: "hello", v, id, name: hello.name, map, at: hello.at, pack: hello.pack, weightKg: hello.weightKg, pacerWkg: hello.pacerWkg, ftp: hello.ftp, room, appearance, bikeAppearance, ...(ticket ? { ticket } : {}), ...(hello.seat && SEAT_KEY.test(hello.seat) ? { seat: hello.seat } : {}),
          // The session cookie (60 days) only to this machine's rooms; a runner elsewhere has the ticket (2 minutes).
          ...(RUNNER_URLS.includes(url) ? {} : { session: ws.data.session }) }));
        const bridge: Bridge = { upstream, appearance, bikeAppearance };
        let firstMessage = true, replaced = false;
        /** This connection given up for another: the bridge carries on with it; none, the rider
         *  hears this one's answer. */
        const replace = (other: () => Promise<Bridge | null>, answer: string) => {
          replaced = true;
          upstream.close();
          other().then(next => {
            // (The rider gone meanwhile: their new connection goes too, or the room keeps them.)
            if (next && ws.readyState !== 1) { next.upstream.close(); return; }
            if (next) { bridge.upstream = next.upstream; return; }
            if (ws.readyState === 1) { ws.send(answer); ws.close(1012, "Rooms full"); }
          });
        };
        upstream.onmessage = e => {
          const answer = firstMessage;
          firstMessage = false;
          const text = typeof e.data === "string" ? e.data : "";
          // Rooms from before protocol 2 (a runner not yet updated): asked again in 1, whose JSON
          // snapshots the client reads too, the bridge carrying on with that connection.
          if (answer && v === 2 && text.includes('"protocol mismatch"')) {
            replace(() => connect(url, 1, later), text);
            return;
          }
          // A full runner: a public route's rider rides on the next one (a private room lives on
          // its own runner: the rider hears it is full).
          if (answer && !room && later.length && text.includes('"code":"full"')) {
            replace(() => first(later, v), text);
            return;
          }
          if (ws.readyState === 1) ws.send(typeof e.data === "string" ? e.data : new Uint8Array(e.data as ArrayBuffer));
        };
        // The rooms went away mid-ride: close the rider's socket; the client reconnects where it was.
        upstream.onclose = () => { if (!replaced && ws.readyState === 1) ws.close(1012, "Rooms restarting"); };
        upstream.onerror = null;
        resolve(bridge);
      };
    });
  }
}

/** Forwards a rider's message to the rooms, normalizing looks against the rider's current ones. */
export function forward(bridge: Bridge, raw: string, msg: C2S) {
  if (bridge.upstream.readyState !== WebSocket.OPEN) return;
  if (msg.t === "appearance") {
    bridge.appearance = normalizeAppearance(msg.appearance, bridge.appearance);
    bridge.upstream.send(JSON.stringify({ t: "appearance", appearance: bridge.appearance }));
    return;
  }
  if (msg.t === "bikeAppearance") {
    bridge.bikeAppearance = normalizeBikeAppearance(msg.bikeAppearance, bridge.bikeAppearance);
    bridge.upstream.send(JSON.stringify({ t: "bikeAppearance", bikeAppearance: bridge.bikeAppearance }));
    return;
  }
  bridge.upstream.send(raw);
}

/** What a room needs of its route (GET /api/rooms/env): the curve's grade and headwind samples,
 *  exactly as this server's rooms compute them, and the pack's looks. */
export function roomEnvironment(map: MapData) {
  const { grades, headwinds, rollings } = routeEnvironmentSamples(map);
  return {
    length: map.length, closed: map.closed !== false, grades, headwinds, ...(rollings ? { rollings } : {}),
    bots: PACK.map((_, i) => ({ appearance: appearanceForSeed(`pack-${i}`), bikeAppearance: normalizeBikeAppearance(BIKE_APPEARANCE_PRESETS[(i * 2 + 1) % BIKE_APPEARANCE_PRESETS.length].style) })),
    pacer: { appearance: appearanceForSeed("pacer"), bikeAppearance: normalizeBikeAppearance(BIKE_APPEARANCE_PRESETS[0].style) },
    // The timed segments' spans: the Go room times them as the TypeScript room does (segments.go).
    ...(map.meta.segments?.length ? { segments: map.meta.segments.map(({ id, startS, endS, kind }) => ({ id, startS, endS, ...(kind ? { kind } : {}) })) } : {}),
  };
}

/** The phone relay (backend/internal/game/remote.go): a second-screen socket passed straight through. */
export const REMOTE_URL = API_ORIGIN.replace(/^http/, "ws") + "/rt/v1/remote";

export interface Pipe { upstream: WebSocket; queue: string[] }

/** Pipes a client socket to `url` both ways; messages sent before it opens wait. When the far end
 *  can't be reached the client hears why and is closed. */
export function openPipe(ws: ServerWebSocket<unknown>, url = REMOTE_URL): Pipe {
  // With the runners' key, as the rooms' bridge: the API answers only this machine or the key.
  const pipe: Pipe = { upstream: RUNNER_KEY ? new WebSocket(url, { headers: { "X-Openpack-Runner-Key": RUNNER_KEY } } as never) : new WebSocket(url), queue: [] };
  pipe.upstream.onopen = () => { for (const m of pipe.queue.splice(0)) pipe.upstream.send(m); };
  pipe.upstream.onmessage = e => { if (ws.readyState === 1) ws.send(typeof e.data === "string" ? e.data : new Uint8Array(e.data as ArrayBuffer)); };
  pipe.upstream.onclose = () => { if (ws.readyState === 1) ws.close(1011, "Phone link closed"); };
  pipe.upstream.onerror = () => { if (ws.readyState === 1) { ws.send(JSON.stringify({ t: "err", msg: "The phone link is offline right now." })); ws.close(1011, "Phone link offline"); } };
  return pipe;
}

export function pipeSend(pipe: Pipe, raw: string) {
  if (pipe.upstream.readyState === WebSocket.OPEN) pipe.upstream.send(raw);
  else if (pipe.upstream.readyState === WebSocket.CONNECTING && pipe.queue.length < 20) pipe.queue.push(raw);
}
