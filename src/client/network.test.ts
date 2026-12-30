import { afterAll, beforeAll, expect, test } from "bun:test";
import { encode } from "@shared/protocol";
import { Net } from "./network";

// A socket that keeps what the client sends; the test opens it and speaks for the room.
class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  sent: string[] = [];
  binaryType = "";
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  send(data: string) { this.sent.push(data); }
  close() {}
}

const saved = { location: globalThis.location, WebSocket: globalThis.WebSocket };
beforeAll(() => {
  Object.assign(globalThis, { location: { protocol: "http:", host: "localhost", search: "?map=alpine&near=friend_1" }, WebSocket: FakeSocket });
});
afterAll(() => { Object.assign(globalThis, saved); });

// A new ride asked to start next to a friend: its first hello names the friend and no place of its
// own (one would win over the friend's); once welcomed, a reconnect keeps the rider where it is.
test("a new ride's first hello leaves its place to the room; a reconnect keeps it", () => {
  const firsts: boolean[] = [];
  const net = new Net("me", { spawnAt: first => (firsts.push(first), first ? null : { s: 120, lap: 1 }) });
  net.connect();
  const one = FakeSocket.all.at(-1)!;
  one.onopen!();
  const hello = JSON.parse(one.sent[0]);
  expect(hello).toMatchObject({ t: "hello", map: "alpine", near: "friend_1" });
  expect(hello.at).toBeUndefined();
  one.onmessage!({ data: encode({ t: "welcome", id: "me1", slot: 0, trackLength: 1000, tickRate: 20 }) });
  net.connect();
  const two = FakeSocket.all.at(-1)!;
  two.onopen!();
  const again = JSON.parse(two.sent[0]);
  expect(again.at).toEqual({ s: 120, lap: 1 });
  expect(again.near).toBeUndefined();
  expect(firsts).toEqual([true, false]);
});

// Told no (the room is for accounts), the client waits before asking again; the cause gone (signed
// in), retryNow asks at once.
test("a refusal's wait is cut short by retryNow", () => {
  const net = new Net("me", {});
  net.connect();
  const one = FakeSocket.all.at(-1)!, count = FakeSocket.all.length;
  one.onopen!();
  one.onmessage!({ data: encode({ t: "err", code: "account", msg: "Group rides are for riders with an account." }) });
  one.onclose!();
  expect(FakeSocket.all.length).toBe(count);
  net.retryNow();
  expect(FakeSocket.all.length).toBe(count + 1);
  net.retryNow(); // not waiting now: nothing more
  expect(FakeSocket.all.length).toBe(count + 1);
  net.close();
});

// The room's count of a route ridden whole reaches the ride (it shows the badge the account has).
test("a route badge from the room reaches the ride", () => {
  let heard = 0;
  const net = new Net("me", { onRouteBadge: () => heard++ });
  net.connect();
  const socket = FakeSocket.all.at(-1)!;
  socket.onopen!();
  socket.onmessage!({ data: encode({ t: "welcome", id: "me1", slot: 0, trackLength: 1000, tickRate: 20 }) });
  socket.onmessage!({ data: encode({ t: "routeBadge" }) });
  expect(heard).toBe(1);
});

// Signed in mid-ride: the ride joins again at once (on its seat), so the room knows the account.
test("a ride joins again when asked, from a live connection too", async () => {
  const net = new Net("me", {});
  net.connect();
  const socket = FakeSocket.all.at(-1)!;
  let closed = 0;
  socket.close = () => { closed++; socket.onclose?.(); };
  socket.onopen!();
  socket.onmessage!({ data: encode({ t: "welcome", id: "me1", slot: 0, trackLength: 1000, tickRate: 20 }) });
  const before = FakeSocket.all.length;
  net.rejoin();
  await new Promise(r => setTimeout(r, 900));
  expect(closed).toBe(1);
  expect(FakeSocket.all.length).toBe(before + 1);
  net.close();
});
