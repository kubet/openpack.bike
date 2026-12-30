import { expect, test } from "bun:test";
import { BodyGate, readBody } from "./requestBody";

const chunked = (sizes: number[]) => new ReadableStream<Uint8Array>({ start(c) { sizes.forEach((n, i) => c.enqueue(new Uint8Array(n).fill(i + 1))); c.close(); } });

test("a body is read to its cap: a declared length over it unread, chunks counted as they come", async () => {
  const declared = new Request("http://x/", { method: "POST", body: new Uint8Array(10), headers: { "Content-Length": "5000" } });
  expect(await readBody(declared, 4096)).toBeNull();
  expect(await readBody(new Request("http://x/", { method: "POST", body: chunked([3000, 3000]) }), 4096)).toBeNull();
  const ok = await readBody(new Request("http://x/", { method: "POST", body: chunked([1000, 2000]) }), 4096);
  expect(ok?.length).toBe(3000);
  expect([ok![0], ok![999], ok![1000], ok![2999]]).toEqual([1, 1, 2, 2]);
  expect((await readBody(new Request("http://x/", { method: "POST" }), 10))?.length).toBe(0);
});

test("a gate lets a few large bodies through at once", () => {
  const gate = new BodyGate(2);
  expect([gate.take(), gate.take(), gate.take()]).toEqual([true, true, false]);
  gate.give();
  expect(gate.take()).toBe(true);
});
