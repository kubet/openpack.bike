import { expect, test } from "bun:test";
import { BannerQueue, RELEASE_MS } from "./bannerQueue";

/** A queue on a clock the test moves. */
function setup() {
  let now = 0;
  const due: { at: number; f: () => void; id: number }[] = [], drawn: (string | null)[] = [];
  let ids = 0;
  const q = new BannerQueue<string>(b => drawn.push(b), { set: (f, ms) => { const id = ++ids; due.push({ at: now + ms, f, id }); return id; }, clear: id => { const i = due.findIndex(d => d.id === id); if (i >= 0) due.splice(i, 1); } });
  const pass = (ms: number) => { const end = now + ms; for (;;) { due.sort((a, b) => a.at - b.at); const next = due[0]; if (!next || next.at > end) break; due.shift(); now = next.at; next.f(); } now = end; };
  return { q, drawn, pass, up: () => drawn.at(-1) ?? null };
}

// A loop whose finish sprint ends on the lap line: the lap's banner and a first-time route badge go
// up at the line, the sprint's time a trip later. It replaced them; it waits behind them now.
test("a segment's time waits behind the lap's banner and a route badge", () => {
  const { q, pass, up } = setup();
  q.show("lap 3", 5000);
  q.after("route badge", 7000, 2);
  pass(120);
  q.after("sprint · personal record", 6000, 1);
  expect(up()).toBe("lap 3");
  pass(5000);
  expect(up()).toBe("route badge");
  pass(7000);
  expect(up()).toBe("sprint · personal record");
  pass(6000);
  expect(up()).toBeNull();
  // Nothing up: at once.
  q.after("climb done", 6000);
  expect(up()).toBe("climb done");
});

// A race's panel holds the spot: the best of what came meanwhile (a jersey over a record) waits for
// it to go, and its place on the board joins it there; a reconnect's moment without the race
// (welcome, then the room's race again) doesn't let it out.
test("a race holds back its best banner until its panel has gone", () => {
  const { q, pass, up, drawn } = setup();
  q.setRacing(true);
  q.show("sprint · personal record", 6000, 1);
  q.after("sprint jersey · Yours", 5000, 2);
  q.show("climb done", 6000);
  q.amend(b => b === "sprint jersey · Yours" ? "sprint jersey · Yours · 1st of 4" : b);
  q.setRacing(false); pass(5); q.setRacing(true);
  pass(RELEASE_MS * 2);
  expect(drawn.filter(b => b !== null)).toEqual([]);
  q.setRacing(false);
  q.show("race · out at the start", 6000);
  pass(RELEASE_MS);
  expect(up()).toBe("race · out at the start");
  pass(6000);
  expect(up()).toBe("sprint jersey · Yours · 1st of 4");
});

test("a board's line joins a time waiting behind another banner", () => {
  const { q, pass, up } = setup();
  q.show("lap 2", 5000);
  q.after("sprint 35.1", 6000);
  q.amend(b => b === "sprint 35.1" ? "sprint 35.1 · 2nd of 9 today" : b);
  pass(5000);
  expect(up()).toBe("sprint 35.1 · 2nd of 9 today");
});
