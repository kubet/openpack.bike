import { BIKE } from "@shared/bikes";
import { expect, test } from "bun:test";
import { Room } from "./room";
import { GROUP_WORKOUT_MAX_BYTES, groupWorkoutFits } from "@shared/protocol";
import { packState } from "./pack";
import type { MapData } from "@shared/mapFormat";
import { aerodynamicForce } from "@shared/ridePhysics";

const LOOP = { length: 400, controlPoints: [{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }, { x: 100, y: 0, z: 100 }, { x: 0, y: 0, z: 100 }], meta: { weather: "sunny" } } as MapData;
function socket(id: string) {
  const messages: any[] = [];
  return { messages, ws: { data: { id }, send: (raw: string) => messages.push(JSON.parse(raw)) } as unknown as Parameters<Room["add"]>[0] };
}

test("a reconnect spawns the rider where it was, not on the start line", () => {
  const room = new Room(LOOP);
  const back = room.add(socket("back").ws, "Back", undefined, undefined, { s: 250, lap: 3 });
  expect(back.s).toBeCloseTo(250, 6);
  expect(back.lap).toBe(3);
  // Out-of-range places wrap onto the loop; nonsense falls back to the start line.
  expect(room.add(socket("wrap").ws, "Wrap", undefined, undefined, { s: 650, lap: 1 }).s).toBeCloseTo(250, 6);
  const bad = room.add(socket("bad").ws, "Bad", undefined, undefined, { s: NaN, lap: Infinity });
  expect(bad.s).toBe(0); expect(bad.lap).toBe(0);
  // A point-to-point route has no laps to carry.
  const open = new Room({ ...LOOP, closed: false } as MapData);
  expect(open.add(socket("open").ws, "Open", undefined, undefined, { s: 120, lap: 2 }).lap).toBe(0);
});

// Stopped dead with its brakes on, a rider back on a new connection (a deploy) lost 110 m in 40 s.
test("a reconnect rides on at the speed it had, capped; a stopped one keeps its brakes on", () => {
  const room = new Room(LOOP);
  const back = room.add(socket("back").ws, "Back", undefined, undefined, { s: 250, lap: 3, v: 10.6 });
  expect(back.v).toBeCloseTo(10.6, 6); expect(back.brake).toBe(0);
  expect(room.add(socket("fast").ws, "Fast", undefined, undefined, { s: 250, lap: 3, v: 90 }).v).toBe(22);
  const still = room.add(socket("still").ws, "Still", undefined, undefined, { s: 250, lap: 3, v: 0 });
  expect(still.v).toBe(0); expect(still.brake).toBe(1);
});

// One back from a drop kept a ticked "keep together" (and a stopped group workout) the room had let go.
test("a rider back hears keep-together and the group workout as they are, off and none too", () => {
  const room = new Room(LOOP); room.privateRoom = true;
  const seat = "seat-of-ana-0123456789";
  room.add(socket("ana").ws, "Ana", undefined, undefined, undefined, undefined, undefined, undefined, undefined, seat);
  const ben = room.add(socket("ben").ws, "Ben");
  room.handle(ben, { t: "together", on: true });
  room.handle(ben, { t: "together", on: false });
  const back = socket("ana-again");
  room.add(back.ws, "Ana", undefined, undefined, undefined, undefined, undefined, undefined, undefined, seat);
  expect(back.messages.filter(m => m.t === "together" || m.t === "group")).toEqual([{ t: "together", on: false }, { t: "group", group: null }]);
});

// The Go room counts a workout's bytes: a Cyrillic one of 29,600 characters (54,600 bytes) started
// here and was dropped there. The ride menu asks the same before it sends (RideMenu begin).
test("a group workout is held to the rooms' caps in bytes, as the Go room counts them", () => {
  const cyrillic = { name: "Тест", steps: Array.from({ length: 100 }, () => ({ duration: 60, from: .6, to: .6, text: "Ж".repeat(250) })) };
  expect(JSON.stringify(cyrillic).length).toBeLessThan(GROUP_WORKOUT_MAX_BYTES);
  expect(groupWorkoutFits(cyrillic)).toBe(false);
  expect(groupWorkoutFits({ name: "Long", steps: Array.from({ length: 450 }, () => ({ duration: 30, from: .5, to: .5 })) })).toBe(false);
  expect(groupWorkoutFits({ name: "SS", steps: [{ duration: 600, from: .9, to: .9 }] })).toBe(true);
  const room = new Room(LOOP); room.privateRoom = true;
  const a = socket("a"), host = room.add(a.ws, "A");
  room.add(socket("b").ws, "B");
  room.handle(host, { t: "group", action: "start", workout: cyrillic as never });
  expect(a.messages.filter(m => m.t === "group" && m.group)).toEqual([]);
});

test("a private room's newcomer starts on the wheel of one riding: on the line with a group there, never by one paused or finished", () => {
  const room = new Room(LOOP); room.privateRoom = true;
  const ada = room.add(socket("ada").ws, "Ada");
  // Ada waits on the line: Ben starts there too, not a lap's end ahead (he "crossed" it at once).
  const ben = room.add(socket("ben").ws, "Ben");
  expect([ben.s, ben.lap]).toEqual([0, 0]);
  // Ada still braked, Ben riding at 200 m: Cal starts on Ben's wheel.
  Object.assign(ben, { s: 200, brake: 0, inputAt: Date.now() });
  expect(ada.brake).toBe(1);
  expect(room.add(socket("cal").ws, "Cal").s).toBeCloseTo(196, 6);
  // Point-to-point: Dot has finished (still sending), Eli rides: Fay starts by Eli.
  const line = new Room({ ...LOOP, closed: false } as MapData); line.privateRoom = true;
  line.add(socket("dot").ws, "Dot", undefined, undefined, { s: 400, lap: 0, v: 5 });
  line.add(socket("eli").ws, "Eli", undefined, undefined, { s: 100, lap: 0, v: 5 });
  expect(line.add(socket("fay").ws, "Fay").s).toBeCloseTo(96, 6);
});

test("a rider alongside does not cancel the draft from the wheel ahead", () => {
  const room = new Room(LOOP);
  const me = room.add(socket("me").ws, "Me");
  // The first human brings a pack; this test sets the road by hand.
  for (const [id, r] of [...(room as any).riders]) if (r.pack) (room as any).riders.delete(id);
  const side = room.add(socket("side").ws, "Side"), lead = room.add(socket("lead").ws, "Lead");
  me.s = 100; side.s = 100.5; lead.s = 103;
  for (const r of [me, side, lead]) r.v = 10;
  (room as any).computeDrafts();
  expect(me.draft).toBeGreaterThan(0);
  expect(side.draft).toBeGreaterThan(0);
  // The leader only gains the little a follower gives (~2% of its air, not a draft).
  expect(lead.draft).toBeGreaterThan(0);
  expect(lead.draft).toBeLessThan(me.draft / 10);
});

test("a line of wheels drafts more than one; the draft fades out by 6 m of wheel gap", () => {
  const room = new Room(LOOP);
  const riders = ["a", "b", "c", "d"].map(id => room.add(socket(id).ws, id));
  for (const [id, r] of [...(room as any).riders]) if (r.pack) (room as any).riders.delete(id);
  // Nose to tail, 0.3 m between wheels (2 m centre to centre): d behind c behind b behind a.
  riders.forEach((r, i) => { r.s = 100 - i * 2; r.v = 12; });
  (room as any).computeDrafts();
  const share = (r: typeof riders[0]) => r.draft / (aerodynamicForce(r.v, (room as any).headwindAt(r.s), BIKE.dragCoef * 0.45) * r.v);
  // b and c also have someone on their wheel (+2%); d, last in line, doesn't.
  expect(share(riders[1])).toBeCloseTo(0.38 + 0.02, 3);
  expect(share(riders[2])).toBeCloseTo(0.38 * 1.2 + 0.02, 3);
  expect(share(riders[3])).toBeCloseTo(0.38 * 1.3, 3);
  expect(share(riders[0])).toBeCloseTo(0.02, 3);
  // Alone, 7 m back (5.3 m of wheel gap): a little; 8 m back (6.3 m): none.
  riders[1].s = 93; riders[2].s = 50; riders[3].s = 20;
  (room as any).computeDrafts();
  expect(share(riders[1])).toBeCloseTo(0.38 * 0.7 / 5.5, 3);
  riders[1].s = 92; (room as any).computeDrafts();
  expect(riders[1].draft).toBe(0);
});

test("a pack joining an old room waits for its first surge", () => {
  const late = packState(1, 900);
  expect(late.nextSurge).toBeGreaterThanOrEqual(960);
  expect(packState(1).nextSurge).toBeGreaterThanOrEqual(60);
});

test("after a stall the room catches up with fixed steps, at most half a second", () => {
  const room = new Room(LOOP), rider = room.add(socket("r").ws, "R");
  for (const [id, r] of [...(room as any).riders]) if (r.pack) (room as any).riders.delete(id);
  rider.v = 10;
  const before = (room as any).tick;
  (room as any).lastAdvance = performance.now() - 2000;
  (room as any).advance();
  expect((room as any).tick - before).toBe(10);
});

test("while a race runs, its riders draft only off each other: no one outside it pulls a racer or sits on a racer's wheel", () => {
  const room = new Room(LOOP);
  const racer = room.add(socket("racer").ws, "Racer");
  for (const [id, r] of [...(room as any).riders]) if (r.pack) (room as any).riders.delete(id);
  const friend = room.add(socket("friend").ws, "Friend"), rival = room.add(socket("rival").ws, "Rival");
  (room as any).race = { id: 1, phase: "racing", entrants: [{ id: "racer" }, { id: "rival" }] };
  for (const r of [racer, friend, rival]) r.v = 10;
  // A friend outside the race 2 m ahead gives no draft; a rival there does.
  racer.s = 100; friend.s = 103; rival.s = 300;
  (room as any).computeDrafts();
  expect(racer.draft).toBe(0);
  rival.s = 103; friend.s = 300;
  (room as any).computeDrafts();
  expect(racer.draft).toBeGreaterThan(0);
  // A friend on the racer's wheel lends nothing either; once over the line, the racer rides with the room.
  rival.s = 300; friend.s = 98;
  (room as any).computeDrafts();
  expect(racer.draft).toBe(0);
  (room as any).race.entrants[0].finishMs = 1;
  (room as any).computeDrafts();
  expect(racer.draft).toBeGreaterThan(0);
});
