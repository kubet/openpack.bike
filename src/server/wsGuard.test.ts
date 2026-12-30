import { expect, test } from "bun:test";
import { MessageBudget, SocketGate, WS_DROPS_BEFORE_CLOSE, WS_MESSAGE_BURST, WS_OPEN_BURST, WS_PER_ADDRESS, sameOrigin } from "./wsGuard";

test("a socket opens from this site's own pages, or from no page at all", () => {
  expect(sameOrigin("https://openpack.bike", "openpack.bike")).toBe(true);
  expect(sameOrigin("http://192.168.1.20:3000", "192.168.1.20:3000")).toBe(true);
  expect(sameOrigin(null, "openpack.bike")).toBe(true);
  expect(sameOrigin("https://analytics.openpack.bike", "openpack.bike")).toBe(false);
  expect(sameOrigin("https://evil.example", "openpack.bike")).toBe(false);
  expect(sameOrigin("null", "openpack.bike")).toBe(false);
});

test("a rider's steady 20 inputs and a ping a second all go through, a backlog burst too", () => {
  const b = new MessageBudget(0);
  let refused = 0;
  for (let t = 0; t < 60_000; t += 50) if (!b.take(t)) refused++;
  for (let i = 0; i < WS_MESSAGE_BURST - 5; i++) if (!b.take(60_000)) refused++;
  expect(refused).toBe(0);
});

test("a flood is held to the budget, and a socket that keeps flooding reaches the close", () => {
  const b = new MessageBudget(0);
  let taken = 0, t = 0;
  for (; b.drops < WS_DROPS_BEFORE_CLOSE && t < 60_000; t += 1) if (b.take(t)) taken++;
  expect(b.drops).toBe(WS_DROPS_BEFORE_CLOSE);
  // A thousand a second: the burst, then forty a second.
  expect(taken).toBeLessThanOrEqual(WS_MESSAGE_BURST + Math.ceil(t / 1000 * 40) + 1);
  // Calm again (the bucket full), it starts over.
  b.take(t + 10_000);
  expect(b.drops).toBe(0);
});

test("one address holds a capped number of sockets and opens them at a pace; loopback is free", () => {
  const g = new SocketGate();
  for (let i = 0; i < WS_PER_ADDRESS; i++) expect(g.admit("203.0.113.9", 0)).toBe(true);
  expect(g.admit("203.0.113.9", 0)).toBe(false);
  g.release("203.0.113.9");
  expect(g.admit("203.0.113.9", 0)).toBe(true);
  expect(g.admit("198.51.100.1", 0)).toBe(true);
  // Opening and closing at once: the burst, then one a second.
  const h = new SocketGate();
  let opened = 0;
  for (let i = 0; i < 100; i++) if (h.admit("192.0.2.7", 0)) { opened++; h.release("192.0.2.7"); }
  expect(opened).toBe(WS_OPEN_BURST);
  expect(h.admit("192.0.2.7", 1000)).toBe(true);
  expect(h.admit("192.0.2.7", 1000)).toBe(false);
  for (let i = 0; i < 100; i++) expect(g.admit("127.0.0.1", 0)).toBe(true);
  expect(g.holding("127.0.0.1")).toBe(0);
});
