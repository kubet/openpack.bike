import { expect, test } from "bun:test";
import { clientOf, isPrivateAddress, proxyApi } from "./apiProxy";

test("the API proxy passes requests through, sets the client address itself, and says when the API is down", async () => {
  const seen: { path?: string; xff?: string | null; body?: string; cookie?: string | null } = {};
  const api = Bun.serve({ port: 0, async fetch(req) {
    const u = new URL(req.url);
    seen.path = u.pathname + u.search; seen.xff = req.headers.get("x-forwarded-for"); seen.cookie = req.headers.get("cookie"); seen.body = await req.text();
    return Response.json({ ok: true }, { status: 201, headers: { "Set-Cookie": "op_session=abc; Path=/; HttpOnly" } });
  } });
  try {
    const req = new Request("http://game.local/api/v1/me/preferences?x=1", { method: "PUT", body: '{"a":1}', headers: { "Content-Type": "application/json", Cookie: "op_session=zzz", "X-Forwarded-For": "6.6.6.6" } });
    const res = await proxyApi(req, new URL(req.url), "203.0.113.9", `http://127.0.0.1:${api.port}`);
    expect(res.status).toBe(201);
    expect(res.headers.get("set-cookie")).toContain("op_session=abc");
    expect(await res.json()).toEqual({ ok: true });
    expect(seen).toEqual({ path: "/api/v1/me/preferences?x=1", xff: "203.0.113.9", cookie: "op_session=zzz", body: '{"a":1}' });
  } finally { api.stop(true); }
  const down = new Request("http://game.local/api/v1/me");
  const res = await proxyApi(down, new URL(down.url), "203.0.113.9", "http://127.0.0.1:1");
  expect(res.status).toBe(503);
  expect((await res.json()).error.code).toBe("api_offline");
});

test("behind our proxy the rider's address is its X-Forwarded-For hop, believed only from a private peer and when trusted", () => {
  const req = new Request("http://game.local/", { headers: { "X-Forwarded-For": "6.6.6.6, 198.51.100.7", "X-Forwarded-Proto": "https" } });
  expect(clientOf(req, "172.19.0.4", true)).toEqual({ address: "198.51.100.7", proto: "https" });
  expect(clientOf(req, "::ffff:10.0.0.3", true).address).toBe("198.51.100.7");
  // A rider connecting straight in can't name their own address.
  expect(clientOf(req, "203.0.113.9", true)).toEqual({ address: "203.0.113.9", proto: undefined });
  // Not behind a proxy (development): the connection's address.
  expect(clientOf(req, "127.0.0.1", false)).toEqual({ address: "127.0.0.1", proto: undefined });
  expect([..."10.1.2.3 127.0.0.1 172.16.0.1 172.31.255.1 192.168.1.1 ::1 fd12:3456::1".split(" ")].every(isPrivateAddress)).toBe(true);
  expect(["172.32.0.1", "8.8.8.8", "192.169.0.1", "2001:db8::1", "11.0.0.1"].some(isPrivateAddress)).toBe(false);
});

// 17 MiB bodies, unauthenticated, to any API path took the server's memory (12 held open: 296 MiB);
// a body sent in chunks had no length to check. A ride's upload is the one large body.
test("the API proxy reads a body to its path's cap, and large ones a few at a time", async () => {
  let calls = 0, sizes: number[] = [];
  const api = Bun.serve({ port: 0, async fetch(req) { calls++; sizes.push((await req.arrayBuffer()).byteLength); return Response.json({ ok: true }); } });
  const origin = `http://127.0.0.1:${api.port}`;
  const send = (path: string, body: BodyInit, headers: Record<string, string> = {}) => { const req = new Request(`http://game.local${path}`, { method: "POST", body, headers }); return proxyApi(req, new URL(req.url), "203.0.113.9", origin); };
  const stream = (bytes: number, held?: Promise<void>) => new ReadableStream<Uint8Array>({ async pull(c) { if (bytes <= 0) { await held; c.close(); return; } const n = Math.min(bytes, 1 << 20); bytes -= n; c.enqueue(new Uint8Array(n)); } });
  try {
    expect((await send("/api/v1/me/preferences", stream(2 << 20))).status).toBe(413);
    expect(calls).toBe(0);
    const ride = await send("/api/v1/me/rides", new Uint8Array(5 << 20), { "Content-Length": String(5 << 20) });
    expect(ride.status).toBe(200);
    expect(sizes).toEqual([5 << 20]);
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    const open = [1, 2, 3, 4].map(() => send("/api/v1/me/rides", stream(4 << 20, held)));
    await Bun.sleep(50);
    const fifth = await send("/api/v1/me/rides", stream(4 << 20));
    expect(fifth.status).toBe(503);
    expect((await fifth.json()).error.code).toBe("busy");
    release();
    expect((await Promise.all(open)).map(r => r.status)).toEqual([200, 200, 200, 200]);
    expect((await send("/api/v1/me/rides", stream(4 << 20))).status).toBe(200);
  } finally { api.stop(true); }
});
