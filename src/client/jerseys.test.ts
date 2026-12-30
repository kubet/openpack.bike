import { expect, test } from "bun:test";
import { jerseyNote } from "./jerseys";

test("a change of the rider's own jersey: won, lost (beaten or aged), a loss before a win; nothing for what was", () => {
  const loud = { quiet: false, beaten: false };
  expect(jerseyNote(null, "sprint", loud, 1)).toEqual({ jersey: "sprint", won: true, at: 1 });
  expect(jerseyNote("sprint", null, { quiet: false, beaten: true }, 1)).toEqual({ jersey: "sprint", won: false, beaten: true, at: 1 });
  expect(jerseyNote("sprint", null, loud, 1)).toEqual({ jersey: "sprint", won: false, beaten: false, at: 1 });
  // The sprint lost, the climb kept: the loss is the news, not a climb "won".
  expect(jerseyNote("sprint", "kom", { quiet: false, beaten: true }, 1)).toEqual({ jersey: "sprint", won: false, beaten: true, at: 1 });
  // The sprint won by a rider who held the climb: a win (not the climb "over").
  expect(jerseyNote("kom", "sprint", loud, 1)).toEqual({ jersey: "sprint", won: true, at: 1 });
  expect(jerseyNote(null, "kom", { quiet: true, beaten: false })).toBeNull();
  expect(jerseyNote("kom", "kom", loud)).toBeNull();
});

// Wearing the sprint's jersey and taking the climb as well: the room's word that they lead it is
// said (the sprint's comes first, so the kit doesn't change): it was heard of nowhere.
test("the climb led by the sprint jersey's wearer is said", () => {
  expect(jerseyNote("sprint", "sprint", { quiet: false, beaten: false, led: "kom" }, 1)).toEqual({ jersey: "kom", won: true, led: true, at: 1 });
  expect(jerseyNote("sprint", "sprint", { quiet: true, beaten: false, led: "kom" }, 1)).toBeNull();
});
