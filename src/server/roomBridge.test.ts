import { expect, test } from "bun:test";
import { forward, openBridge, runnerOrder, sessionFrom } from "./roomBridge";

/** No API in these tests: no ticket. */
const noTicket = async () => undefined;

const hello = { t: "hello" as const, v: 1, name: "Ana", map: "loop1", appearance: { nope: 1 } as never };
const rider = () => { const sent: string[] = []; return { sent, ws: { data: { id: "abc-1", session: "tok" }, readyState: 1, send: (m: string) => sent.push(m), close() {} } as never }; };

test("the session cookie is read from the upgrade request", () => {
  expect(sessionFrom(new Request("http://x/ws", { headers: { cookie: "a=1; op_session=s3cr%2Bet; b=2" } }))).toBe("s3cr+et");
  expect(sessionFrom(new Request("http://x/ws"))).toBeUndefined();
});

test("a rider is bridged to the rooms with normalized looks and their session, and messages flow both ways", async () => {
  const got: unknown[] = [];
  const rooms = Bun.serve({ port: 0, fetch(req, srv) { return srv.upgrade(req) ? undefined : new Response("no", { status: 400 }); }, websocket: { message(ws, m) { got.push(JSON.parse(String(m))); ws.send(JSON.stringify({ t: "welcome", id: "abc-1" })); } } });
  try {
    const { sent, ws } = rider();
    const bridge = (await openBridge(ws, hello as never, "loop1", `ws://127.0.0.1:${rooms.port}`, noTicket))!;
    expect(bridge).not.toBeNull();
    await Bun.sleep(100);
    const first = got[0] as Record<string, unknown>;
    expect(first).toMatchObject({ t: "hello", v: 1, id: "abc-1", name: "Ana", map: "loop1", session: "tok" });
    expect(typeof first.appearance).toBe("object");
    expect((first.appearance as Record<string, unknown>).nope).toBeUndefined();
    expect(sent.map(m => JSON.parse(m).t)).toEqual(["welcome"]);
    forward(bridge, JSON.stringify({ t: "input", pedal: 1, brake: 0, seq: 1 }), { t: "input", pedal: 1, brake: 0, seq: 1 });
    await Bun.sleep(100);
    expect(got[1]).toEqual({ t: "input", pedal: 1, brake: 0, seq: 1 });
    bridge.upstream.close();
  } finally { rooms.stop(true); }
});

test("when the rooms can't be reached, the bridge gives way at once", async () => {
  const t = performance.now();
  expect(await openBridge(rider().ws, hello as never, "loop1", "ws://127.0.0.1:1/rt/v1", noTicket)).toBeNull();
  expect(performance.now() - t).toBeLessThan(1600);
});

test("rendezvous hashing: each room has one runner, rooms spread evenly, and a new runner takes only rooms it wins", () => {
  const three = ["http://r1:8787", "http://r2:8787", "http://r3:8787"], four = [...three, "http://r4:8787"];
  const keys = Array.from({ length: 3000 }, (_, i) => i % 3 ? `route_${i}` : `alpine_loop~room${i}`);
  expect(runnerOrder("alpine_loop", three)).toEqual(runnerOrder("alpine_loop", [...three].reverse()));
  const count = new Map<string, number>();
  for (const k of keys) count.set(runnerOrder(k, three)[0], (count.get(runnerOrder(k, three)[0]) ?? 0) + 1);
  for (const r of three) expect(count.get(r)! / keys.length).toBeGreaterThan(.28);
  let moved = 0;
  for (const k of keys) { const before = runnerOrder(k, three)[0], after = runnerOrder(k, four)[0]; if (before !== after) { moved++; expect(after).toBe("http://r4:8787"); } }
  expect(moved / keys.length).toBeGreaterThan(.18); expect(moved / keys.length).toBeLessThan(.32);
});

test("an unreachable runner is passed over for the next; the API's ticket (with the friend asked for) goes with the hello", async () => {
  const got: Record<string, unknown>[] = [];
  const rooms = Bun.serve({ port: 0, fetch(req, srv) { return srv.upgrade(req) ? undefined : new Response("no", { status: 400 }); }, websocket: { message(ws, m) { got.push(JSON.parse(String(m))); } } });
  try {
    const live = `ws://127.0.0.1:${rooms.port}`, dead = "ws://127.0.0.1:1/rt/v1";
    // Whatever the order, the bridge ends up on the live one.
    const bridge = await openBridge(rider().ws, { ...hello, room: "friends01", near: "u_ana" } as never, "loop1", [dead, live], async (_s, map, room, near) => `ticket-for-${map}-${room}-${near}`);
    expect(bridge).not.toBeNull();
    await Bun.sleep(100);
    // The friend asked for goes to the API with the ticket's ask, not to the rooms on its own say.
    expect(got[0]).toMatchObject({ t: "hello", room: "friends01", ticket: "ticket-for-loop1-friends01-u_ana", session: "tok" });
    expect(got[0].near).toBeUndefined();
    bridge!.upstream.close();
  } finally { rooms.stop(true); }
});

test("rooms from before protocol 2 are asked again in 1: the rider rides on, never told of the mismatch", async () => {
  const hellos: number[] = [];
  const old = Bun.serve({ port: 0, fetch(req, srv) { return srv.upgrade(req) ? undefined : new Response("no", { status: 400 }); }, websocket: { message(ws, m) {
    const msg = JSON.parse(String(m));
    if (msg.t !== "hello") return;
    hellos.push(msg.v);
    if (msg.v !== 1) { ws.send(JSON.stringify({ t: "err", msg: "protocol mismatch" })); ws.close(); }
    else ws.send(JSON.stringify({ t: "welcome", id: "abc-1" }));
  } } });
  try {
    const { sent, ws } = rider();
    const bridge = await openBridge(ws, { ...hello, v: 2 } as never, "loop1", `ws://127.0.0.1:${old.port}`, noTicket);
    await Bun.sleep(200);
    expect(hellos).toEqual([2, 1]);
    expect(sent.map(m => JSON.parse(m).t)).toEqual(["welcome"]);
    expect(bridge!.upstream.readyState).toBe(WebSocket.OPEN);
    bridge!.upstream.close();
  } finally { old.stop(true); }
});

test("a full runner sends a public route's rider to the next one; a private room's rider hears it is full", async () => {
  const fake = (full: boolean, got: string[]) => Bun.serve({ port: 0, fetch(req, srv) { return srv.upgrade(req) ? undefined : new Response("no", { status: 400 }); }, websocket: { message(ws, m) {
    const msg = JSON.parse(String(m));
    if (msg.t !== "hello") return;
    got.push(msg.room ?? "public");
    if (full) { ws.send(JSON.stringify({ t: "err", code: "full", msg: "The rooms are full right now." })); ws.close(); }
    else ws.send(JSON.stringify({ t: "welcome", id: "abc-1" }));
  } } });
  const fullGot: string[] = [], openGot: string[] = [];
  const full = fake(true, fullGot), open = fake(false, openGot);
  try {
    const urls = [`ws://127.0.0.1:${full.port}`, `ws://127.0.0.1:${open.port}`];
    // A route the full runner comes first for.
    const map = Array.from({ length: 50 }, (_, i) => `loop${i}`).find(m => runnerOrder(m, urls)[0] === urls[0])!;
    const a = rider(), bridge = await openBridge(a.ws, { ...hello, map } as never, map, urls, noTicket);
    await Bun.sleep(250);
    expect(fullGot).toEqual(["public"]); expect(openGot).toEqual(["public"]);
    expect(a.sent.map(m => JSON.parse(m).t)).toEqual(["welcome"]);
    bridge!.upstream.close();
    // A private room whose runner is the full one: no moving it.
    const room = Array.from({ length: 200 }, (_, i) => `friends${String(i).padStart(3, "0")}`).find(r => runnerOrder(`${map}~${r}`, urls)[0] === urls[0])!;
    const b = rider();
    await openBridge(b.ws, { ...hello, map, room } as never, map, urls, noTicket);
    await Bun.sleep(250);
    expect(b.sent.map(m => JSON.parse(m).code)).toEqual(["full"]);
    expect(openGot).toEqual(["public"]);
  } finally { full.stop(true); open.stop(true); }
});
