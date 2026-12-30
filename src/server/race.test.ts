import { afterEach, expect, test } from "bun:test";
import { Room } from "./room";
import { RACE_COUNTDOWN_MS, RACE_GRID_M, TICK_RATE, type RaceView } from "@shared/protocol";
import type { MapData } from "@shared/mapFormat";

const LOOP = { length: 1200, controlPoints: Array.from({ length: 24 }, (_, i) => { const a = i / 24 * Math.PI * 2; return { x: Math.cos(a) * 191, y: 0, z: Math.sin(a) * 191 }; }), meta: { weather: "sunny" } } as MapData;
const realNow = Date.now;
let clock = 1_750_000_000_000;
afterEach(() => { Date.now = realNow; });

function world(map = LOOP) {
  clock = 1_750_000_000_000;
  Date.now = () => clock;
  const room = new Room(map), inbox: Record<string, any[]> = {};
  // Each rider signed in (the backend adds their account), unless a guest.
  const join = (id: string, weightKg?: number, guest = false, pack: "steady" | "off" = "steady") => { inbox[id] = []; const r = room.add({ data: { id }, send: (m: string) => inbox[id].push(JSON.parse(m)) } as never, id, undefined, undefined, undefined, pack, weightKg); if (!guest) r.userId = `u-${id}`; return r; };
  const step = (ticks = 1, each?: () => void) => { for (let i = 0; i < ticks; i++) { each?.(); (room as any).step(); clock += 1000 / TICK_RATE; } };
  const race = (id: string): RaceView | null | undefined => inbox[id].filter(m => m.t === "race").at(-1)?.race;
  return { room, inbox, join, step, race };
}

test("a race counts down, lines everyone up on one grid, and times the finish with honest numbers", () => {
  const { room, join, step, race } = world();
  const ana = join("ana", 60), ben = join("ben", 80);
  room.handle(ana, { t: "race", action: "start", distance: 1000 });
  let view = race("ben")!;
  expect(view.phase).toBe("countdown");
  expect(view.host).toBe("ana");
  // The starter and the pack are in; Ben joins, ahead of the bots.
  expect(view.entrants.filter(e => !e.bot).map(e => e.id)).toEqual(["ana"]);
  room.handle(ben, { t: "race", action: "join" });
  view = race("ana")!;
  expect(view.entrants[1].id).toBe("ben");
  expect(view.entrants.slice(2).every(e => e.bot)).toBe(true);
  // Countdown over (both trainers already sending): everyone stopped on the grid, 2 m apart behind
  // the starter's line.
  const line = ana.s;
  step(RACE_COUNTDOWN_MS / 50 + 1, () => { room.handle(ana, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 0, cadence: 0 } }); room.handle(ben, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 0, cadence: 0 } }); });
  view = race("ana")!;
  expect(view.phase).toBe("racing");
  expect(view.entrants.map(e => e.cat)).toEqual(view.entrants.map(() => undefined));
  expect(view.entrants.map(e => e.offset)).toEqual(view.entrants.map((_, i) => 0 - i * RACE_GRID_M));
  expect((ben.s - (line - RACE_GRID_M) + 1200) % 1200).toBeCloseTo(0, 6);
  expect(ben.v).toBe(0);
  // Ana at 4.2 W/kg, Ben at 3.4.
  step(20 * 200, () => {
    room.handle(ana, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 252 + (clock / 1000 % 5), cadence: 92 } });
    room.handle(ben, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 272 + (clock / 1000 % 5), cadence: 90 } });
  });
  view = race("ana")!;
  expect(view.phase).toBe("done");
  const [a, b] = ["ana", "ben"].map(id => view!.entrants.find(e => e.id === id)!);
  expect(a.finishMs).toBeGreaterThan(60_000);
  expect(b.finishMs).toBeGreaterThan(60_000);
  expect(a.verdict).toBe("verified");
  expect(b.verdict).toBe("verified");
  // Results stay up, then clear.
  step(20 * 121);
  expect(race("ana")).toBeNull();
});

test("power set by hand is flagged; impossible watts are flagged with the reason", () => {
  const { room, join, step, race } = world();
  // The debug panel's power: a development server's tool (elsewhere it is refused, below).
  room.devTools = true;
  const cheat = join("cheat", 60), fake = join("fake", 55);
  room.handle(cheat, { t: "race", action: "start", distance: 1500 });
  room.handle(fake, { t: "race", action: "join" });
  room.handle(cheat, { t: "wattOverride", w: 400 });
  step(20 * 200, () => {
    room.handle(cheat, { t: "input", pedal: 0, brake: 0, seq: 1 });
    room.handle(fake, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 900 + (clock / 1000 % 3), cadence: 95 } });
  });
  const view = race("cheat")!;
  const [c, f] = ["cheat", "fake"].map(id => view.entrants.find(e => e.id === id)!);
  expect(c.verdict).toBe("flagged");
  expect(c.flag).toContain("set by hand");
  expect(f.verdict).toBe("flagged");
  expect(f.flag).toContain("W/kg");
});

test("without development tools power set by hand is refused, and a pace partner shelters nobody", () => {
  const { room, join, step } = world();
  room.devTools = false;
  const ana = join("ana", 60);
  room.handle(ana, { t: "pack", level: "off" });
  room.handle(ana, { t: "wattOverride", w: 900 });
  room.handle(ana, { t: "pacer", wkg: 1 });
  // Ana at 300 W rides up to her 1 W/kg pacer and past it: her watts her own, no draft from it.
  const pacer = room.riders.get("pacer-ana")!;
  let drafted = 0, peak = 0, onWheel = 0;
  step(20 * 20, () => {
    room.handle(ana, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 300, cadence: 90 } });
    drafted += ana.draft; peak = Math.max(peak, ana.power);
    if (pacer.s - ana.s > 2.5 && pacer.s - ana.s < 6) onWheel++;
  });
  expect(ana.wattOverride).toBeNull();
  expect(peak).toBeLessThan(900);
  expect(onWheel).toBeGreaterThan(5);
  expect(drafted).toBe(0);
});

test("a pack asked for during a race waits for its end: the field rides as it lined up", () => {
  const { room, inbox, join, step, race } = world();
  const ana = join("ana", 60);
  room.handle(ana, { t: "race", action: "start", distance: 500 });
  const bots = () => [...room.riders.values()].filter(r => r.pack).map(r => r.ftp);
  const lined = bots();
  room.handle(ana, { t: "pack", level: "strong" });
  expect(bots()).toEqual(lined);
  step(20 * 8, () => room.handle(ana, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 240, cadence: 90 } }));
  room.handle(ana, { t: "pack", level: "off" });
  expect(bots()).toEqual(lined);
  for (let t = 0; t < 20 * 400 && race("ana")?.phase !== "done"; t++) step(1, () => room.handle(ana, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 240, cadence: 90 } }));
  expect(race("ana")!.phase).toBe("done");
  expect(bots()).toEqual([]);
  expect(inbox.ana.filter(m => m.t === "pack").at(-1).level).toBe("off");
});

test("leaving: a race nobody is in is called off; the room's other riders can't join once it's on", () => {
  const { room, join, step, race } = world();
  const solo = join("solo"), late = join("late");
  room.handle(solo, { t: "race", action: "start", distance: 800 });
  room.handle(solo, { t: "race", action: "leave" });
  expect(race("late")).toBeNull();
  room.handle(solo, { t: "race", action: "start", distance: 800 });
  step(RACE_COUNTDOWN_MS / 50 + 2, () => room.handle(solo, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 200, cadence: 90 } }));
  room.handle(late, { t: "race", action: "join" });
  expect(race("late")!.entrants.some(e => e.id === "late")).toBe(false);
  // The starter leaving the room ends it.
  room.remove("solo");
  expect(race("late")).toBeNull();
});

test("on a point-to-point route a race is no longer than the road left", () => {
  const line = { ...LOOP, closed: false, controlPoints: Array.from({ length: 20 }, (_, i) => ({ x: i * 50, y: 0, z: 0 })), length: 950 } as MapData;
  const { room, join, race } = world(line);
  const r = join("r");
  r.s = 300;
  room.handle(r, { t: "race", action: "start", distance: 5000 });
  expect(race("r")!.distance).toBe(640);
  r.s = 600;
  (room as any).race = null;
  room.handle(r, { t: "race", action: "start", distance: 5000 });
  expect((room as any).race).toBeNull();
});

/** A race just started between Ana and Ben, both on trainers. */
function startedRace(distance = 1000) {
  const w = world(), ana = w.join("ana", 60), ben = w.join("ben", 80);
  w.room.handle(ana, { t: "race", action: "start", distance });
  w.room.handle(ben, { t: "race", action: "join" });
  w.step(RACE_COUNTDOWN_MS / 50 + 1, () => { for (const x of [ana, ben]) w.room.handle(x, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 0, cadence: 0 } }); });
  return { ...w, ana, ben };
}

test("a race counts one kind of power: a switch of input past a few seconds is flagged, a reconnect is not", () => {
  const { room, ana, ben, step, race } = startedRace(3000);
  // Ben drops to the keyboard for 4 s (a trainer reconnecting), Ana rides 30 s of it on the keyboard.
  step(20 * 400, () => {
    const t = (clock - 1_750_000_000_000) / 1000;
    if (t > 60 && t < 90) room.handle(ana, { t: "input", pedal: 1, brake: 0, seq: 1 });
    else room.handle(ana, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 230 + (clock / 1000 % 5), cadence: 88 } });
    if (t > 40 && t < 44) room.handle(ben, { t: "input", pedal: 1, brake: 0, seq: 1 });
    else room.handle(ben, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 260 + (clock / 1000 % 5), cadence: 90 } });
  });
  const view = race("ana")!, a = view.entrants.find(e => e.id === "ana")!, b = view.entrants.find(e => e.id === "ben")!;
  expect(a.verdict).toBe("flagged");
  expect(a.flag).toMatch(/on the keyboard in the trainer category/);
  expect(b.verdict).toBe("verified");
});

test("a short race is judged on its own seconds of power", () => {
  const { room, ben, step, race } = startedRace(500);
  step(20 * 120, () => room.handle(ben, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 300 + (clock / 1000 % 5), cadence: 95 } }));
  const b = race("ben")!.entrants.find(e => e.id === "ben")!;
  expect(b.finishMs).toBeLessThan(60_000);
  expect(b.verdict).toBe("verified");
});

test("keyboard riders all ride as one rider: a stated weight changes nothing", () => {
  const { room, join, step } = world();
  // (No pack: its wheels would draft them unequally.)
  const light = join("light", 45, false, "off"), heavy = join("heavy", 110, false, "off");
  step(20 * 90, () => { room.handle(light, { t: "input", pedal: 1, brake: 0, seq: 1 }); room.handle(heavy, { t: "input", pedal: 1, brake: 0, seq: 1 }); });
  expect(light.v).toBeGreaterThan(5);
  // Equal but for the draft between them (they ride side by side); 65 kg more would roll slower.
  expect(Math.abs(light.v - heavy.v)).toBeLessThan(.005);
});

test("a rider joins with the brakes on: no rolling downhill before their first input", () => {
  // A loop that starts 10 % downhill.
  const hill = { ...LOOP, controlPoints: LOOP.controlPoints.map((p, i) => ({ ...p, y: -Math.sin(i / 24 * Math.PI * 2) * 20 })) } as MapData;
  const { room, join, step } = world(hill);
  const r = join("r");
  step(20 * 5);
  expect(r.v).toBe(0);
  // Off the brakes, the slope takes it.
  step(20 * 5, () => room.handle(r, { t: "input", pedal: 0, brake: 0, seq: 1 }));
  expect(r.v).toBeGreaterThan(.5);
});

test("cheats a race can't use: jumping ahead, and watts sent honest only on the sampled tick or past the cap", () => {
  // A development jump: refused outside a development room, and in a race even there.
  {
    const { room, join, step } = world();
    const ana = join("ana", 75);
    step(2);
    const at = ana.s;
    room.handle(ana, { t: "teleport", s: 600 });
    expect(ana.s).toBe(at);
    room.devTools = true;
    room.handle(ana, { t: "teleport", s: 600 });
    expect(ana.s).toBe(600);
    room.handle(ana, { t: "race", action: "start", distance: 1000 });
    room.handle(ana, { t: "teleport", s: 1190 });
    expect(ana.s).toBe(600);
  }
  // Pulsing: 300 W on the tick a second is sampled, 2500 W on the others; and 99999 W, kept past the 2500 W cap.
  for (const send of [(sampled: boolean) => sampled ? 300 : 2500, () => 99999]) {
    const { room, join, step, race } = world();
    const ben = join("ben", 75);
    room.handle(ben, { t: "race", action: "start", distance: 1000 });
    const input = () => {
      const r = (room as any).race, sampled = !!r && r.phase === "racing" && ((room as any).tick + 1 - r.startTick) % TICK_RATE === 0;
      room.handle(ben, { t: "input", pedal: 1, brake: 0, seq: 1, trainer: { power: send(sampled), cadence: 90 } });
    };
    step(RACE_COUNTDOWN_MS / 50 + 1, input);
    for (let i = 0; i < 4000 && race("ben")!.entrants.find(e => e.id === "ben")!.finishMs === undefined; i++) step(1, input);
    const me = race("ben")!.entrants.find(e => e.id === "ben")!;
    expect(me.finishMs).toBeDefined();
    expect(me.verdict).toBe("flagged");
  }
});

test("a rider can't flood the room: messages it tells everyone come a few a second at most", () => {
  const { room, join } = world();
  const ana = join("ana", 75);
  // Ten changes at once: the first six (a burst) are taken, the rest dropped; a second later, two more.
  for (let i = 0; i < 10; i++) room.handle(ana, { t: "ftp", w: 200 + i });
  expect(ana.ftp).toBe(205);
  clock += 1000;
  for (let i = 0; i < 3; i++) room.handle(ana, { t: "ftp", w: 300 + i });
  expect(ana.ftp).toBe(301);
  // What isn't told to everyone (a ride's input) is never held back.
  for (let i = 0; i < 50; i++) room.handle(ana, { t: "input", pedal: 1, brake: 0, seq: i });
  expect(ana.ackSeq).toBe(49);
});

test("a racer whose connection drops keeps their place: back with the seat, still in the race; not back in 30 s, out", () => {
  const { room, inbox, step, race } = world();
  const seatJoin = (id: string, seat: string) => { inbox[id] = []; const ws = { data: { id }, send: (m: string) => inbox[id].push(JSON.parse(m)), readyState: 1 }; const rider = room.add(ws as never, id, undefined, undefined, undefined, "steady", 70, undefined, undefined, seat); rider.userId = `u-${rider.id}`; return { ws, rider }; };
  const ana = seatJoin("ana", "seat-ana-0123456789"), ben = seatJoin("ben", "seat-ben-0123456789");
  room.handle(ana.rider, { t: "race", action: "start", distance: 2000 });
  room.handle(ben.rider, { t: "race", action: "join" });
  step(20 * 16, () => { for (const x of [ana.rider, ben.rider]) room.handle(x, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 220, cadence: 90 } }); });
  expect(race("ben")!.phase).toBe("racing");
  // Ana's connection drops: held, no "leave" for anyone, the room keeps only Ben as connected.
  room.remove("ana", ana.ws as never);
  expect(room.humans()).toBe(1);
  step(20 * 10);
  expect(inbox.ben.some(m => m.t === "leave" && m.id === "ana")).toBe(false);
  // Back on a new connection with her seat: herself, still in the race.
  const back = seatJoin("ana2", "seat-ana-0123456789");
  expect(back.rider.id).toBe("ana");
  expect(inbox.ana2.find(m => m.t === "welcome").id).toBe("ana");
  expect(race("ana2")!.entrants.some(e => e.id === "ana")).toBe(true);
  // The old connection's end changes nothing now.
  room.remove("ana", ana.ws as never);
  expect(room.riders.has("ana")).toBe(true);
  // Ben drops and doesn't come back: out of the race when the hold ends.
  room.remove("ben", ben.ws as never);
  step(20 * 29);
  expect(room.riders.has("ben")).toBe(true);
  step(20 * 2);
  expect(room.riders.has("ben")).toBe(false);
  expect(inbox.ana2.some(m => m.t === "leave" && m.id === "ben")).toBe(true);
});

test("a race is for accounts on measured power: a guest neither starts nor joins one; the keyboard is out at the gun; a race left with nobody to race is off", () => {
  const { room, join, step, race } = world();
  const guest = join("guest", 70, true), ana = join("ana", 60), kim = join("kim", 70);
  room.handle(guest, { t: "race", action: "start", distance: 1000 });
  expect((room as any).race).toBeNull();
  room.handle(ana, { t: "race", action: "start", distance: 1000 });
  room.handle(guest, { t: "race", action: "join" });
  room.handle(kim, { t: "race", action: "join" });
  expect(race("ana")!.entrants.filter(e => !e.bot).map(e => e.id)).toEqual(["ana", "kim"]);
  // Ana on her trainer, Kim on the keyboard: at the gun only Ana (and the pack) race.
  step(RACE_COUNTDOWN_MS / 50 + 1, () => { room.handle(ana, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 220, cadence: 90 } }); room.handle(kim, { t: "input", pedal: 1, brake: 0, seq: 1 }); });
  expect(race("ana")!.phase).toBe("racing");
  expect(race("ana")!.entrants.filter(e => !e.bot).map(e => e.id)).toEqual(["ana"]);
  // Only the keyboard: no race once the countdown ends.
  (room as any).race = null;
  room.handle(kim, { t: "race", action: "start", distance: 1000 });
  step(RACE_COUNTDOWN_MS / 50 + 1, () => room.handle(kim, { t: "input", pedal: 1, brake: 0, seq: 1 }));
  expect((room as any).race).toBeNull();
});

test("a time trial: its racers take no draft and give none; a bunch race on the same road drafts", () => {
  const ride = (tt: boolean) => {
    const { room, join, step, race } = world();
    const ana = join("ana", 60), ben = join("ben", 80);
    room.handle(ana, { t: "race", action: "start", distance: 1000, ...(tt ? { tt: true } : {}) });
    room.handle(ben, { t: "race", action: "join" });
    expect(!!race("ben")!.tt).toBe(tt);
    // Both at the same watts: lined up 2 m apart, Ben sits on Ana's wheel all the way.
    let drafted = 0;
    const pedal = () => { for (const r of [ana, ben]) room.handle(r, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 250, cadence: 90 } }); };
    step(RACE_COUNTDOWN_MS / 50 + 1, pedal);
    step(20 * 60, () => { pedal(); if (race("ana")!.phase === "racing") drafted += ana.draft + ben.draft + [...(room as any).riders.values()].filter((r: any) => r.pack).reduce((t: number, r: any) => t + r.draft, 0); });
    return drafted;
  };
  expect(ride(true)).toBe(0);
  expect(ride(false)).toBeGreaterThan(0);
});

test("a slower rider in a long race still finishes: the cut is 3 minutes or half the winner's time", () => {
  const { room, join, step, race } = world();
  const ana = join("ana", 60), ben = join("ben", 80);
  room.handle(ana, { t: "race", action: "start", distance: 10_000 });
  room.handle(ben, { t: "race", action: "join" });
  const pedal = () => { room.handle(ana, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 300, cadence: 90 } }); room.handle(ben, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 160, cadence: 85 } }); };
  step(RACE_COUNTDOWN_MS / 50 + 1, pedal);
  for (let i = 0; i < 20 * 60 * 30 && race("ana")!.phase !== "done"; i++) step(1, pedal);
  const [a, b] = ["ana", "ben"].map(id => race("ana")!.entrants.find(e => e.id === id)!);
  expect(a.finishMs).toBeDefined();
  expect(b.finishMs).toBeDefined();
  // More than 3 minutes behind (the old cut), within half the winner's time.
  expect(b.finishMs! - a.finishMs!).toBeGreaterThan(180_000);
});

test("a time trial starts side by side: no one rides the grid's metres more", () => {
  const { room, join, step, race } = world();
  const ana = join("ana", 60), ben = join("ben", 80);
  room.handle(ana, { t: "race", action: "start", distance: 1000, tt: true });
  room.handle(ben, { t: "race", action: "join" });
  step(RACE_COUNTDOWN_MS / 50 + 1, () => { for (const r of [ana, ben]) room.handle(r, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 0, cadence: 0 } }); });
  const view = race("ana")!;
  expect(view.phase).toBe("racing");
  expect(view.entrants.every(e => e.offset === 0)).toBe(true);
  expect(ben.s).toBeCloseTo(ana.s, 9);
});

test("a finish is timed where the line was crossed within the tick: a few centimetres decide it, not who entered first", () => {
  const { room, join, step, race } = world();
  const ben = join("ben", 70), ana = join("ana", 70);
  // Ben starts it (first in the field), Ana joins; side by side (a time trial), Ana a hair stronger.
  room.handle(ben, { t: "race", action: "start", distance: 500, tt: true });
  room.handle(ana, { t: "race", action: "join" });
  const pedal = () => { room.handle(ana, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 250.3, cadence: 90 } }); room.handle(ben, { t: "input", pedal: 0, brake: 0, seq: 1, trainer: { power: 250, cadence: 90 } }); };
  step(RACE_COUNTDOWN_MS / 50 + 1, pedal);
  for (let i = 0; i < 20 * 120 && !race("ana")!.entrants.every(e => e.bot || e.finishMs !== undefined); i++) step(1, pedal);
  const [a, b] = ["ana", "ben"].map(id => race("ana")!.entrants.find(e => e.id === id)!);
  expect(a.finishMs).toBeLessThan(b.finishMs!);
  expect(b.finishMs! - a.finishMs!).toBeLessThan(50);
});
