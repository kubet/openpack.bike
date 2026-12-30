import { expect, test } from "bun:test";
import { PACK, PACK_WKG, packPower, packState, type PackSituation } from "./pack";
import { Room } from "./room";
import { TICK_DT } from "@shared/protocol";

/** A pack rider's power after `seconds` in one situation (no surges unless asked). */
const settle = (situation: Partial<PackSituation>, seconds = 30, rider = PACK[0], surge = false) => {
  const state = packState(1); if (!surge) state.nextSurge = Infinity; let p = 0;
  for (let t = 0; t < seconds; t += .1) p = packPower(rider, state, { grade: 0, speed: 9, time: 1 + t, paceWkg: PACK_WKG, hold: () => 0, ...situation }, .1);
  return { power: p, state };
};

test("at the front a pack rider sets the bunch's pace: the pack's W/kg at its weight, harder uphill, coasting fast descents", () => {
  const flat = settle({}).power, pace = .78 * PACK_WKG * PACK[0].weightKg;
  expect(flat).toBeGreaterThan(pace * .95); expect(flat).toBeLessThan(pace * 1.05);
  expect(settle({ grade: .08, speed: 4 }).power).toBeGreaterThan(flat * 1.3);
  expect(settle({ grade: -.06, speed: 14 }).power).toBeLessThan(5);
});

test("the bunch waits for a human dropped behind, the more the further back, not for one already in it", () => {
  const flat = settle({}).power;
  expect(settle({ humanBehind: 8 }).power / flat).toBeCloseTo(.86, 1);
  expect(settle({ humanBehind: 90 }).power / flat).toBeCloseTo(.7, 1);
  expect(settle({ humanBehind: 8, humanDrafts: true }).power).toBeCloseTo(flat, 6);
  // No surging off the front while someone is dropped.
  const state = packState(1); state.nextSurge = 0;
  let waiting = 0;
  for (let t = 0; t < 10; t += .1) waiting = packPower(PACK[0], state, { grade: 0, speed: 9, time: 1 + t, paceWkg: PACK_WKG, hold: () => 0, humanBehind: 50 }, .1);
  expect(waiting).toBeLessThan(PACK[0].ftp);
});

test("on a wheel a pack rider rides what holds it, no harder than just over threshold outside a race", () => {
  // `hold`: what the room's physics says a speed costs; here 20 W per m/s.
  const hold = (speed: number) => speed * 20;
  // Sitting at its gap behind a wheel at 9 m/s: the wheel's speed.
  const sitting = settle({ wheelAhead: 1.7 + packState(1).gap, wheelSpeed: 9, hold }).power;
  expect(sitting).toBeCloseTo(180, 6);
  // 10 m back: closing, faster than the wheel.
  expect(settle({ wheelAhead: 11.7, wheelSpeed: 9, hold }).power).toBeGreaterThan(sitting);
  // A wheel going away hard: let go at 105% of threshold; in a race chased on the reserve.
  expect(settle({ wheelAhead: 30, wheelSpeed: 14, hold }).power).toBeCloseTo(PACK[0].ftp * 1.05, 6);
  expect(settle({ wheelAhead: 30, wheelSpeed: 14, hold, racing: true }, 3).power).toBeGreaterThan(PACK[0].ftp * 1.3);
});

test("a pack rider holds 150% of threshold on its reserve, then only its threshold", () => {
  const hard = { wheelAhead: 30, wheelSpeed: 20, hold: () => 2000, racing: true };
  const early = settle(hard, 5), spent = settle(hard, 240);
  expect(early.power).toBeGreaterThan(PACK[0].ftp * 1.4);
  expect(spent.state.reserve).toBeLessThan(.01 * 16000);
  expect(spent.power / PACK[0].ftp).toBeCloseTo(1, 1);
});

test("a room fills with a pack for the first human, which rides, drafts, and leaves with them", () => {
  const n = 64, controlPoints = Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2; return { x: Math.cos(a) * 800, y: 0, z: Math.sin(a) * 800 }; });
  const room = new Room({ closed: true, length: Math.PI * 1600, controlPoints, meta: { name: "test", seed: 1, weather: "sunny" } } as never);
  const sent: string[] = [];
  const ws = { data: { id: "human" }, send: (m: string) => sent.push(m), readyState: 1 } as never;
  const human = room.add(ws, "me");
  const pack = [...room.riders.values()].filter(r => r.id.startsWith("pack-"));
  expect(pack.length).toBe(PACK.length);
  // Keyboard rider at threshold for five minutes.
  const step = (room as unknown as { step(): void }).step.bind(room);
  let drafted = 0;
  for (let t = 0; t < 300 / TICK_DT; t++) { human.pedal = 1; human.brake = 0; human.inputAt = Date.now(); step(); if ([...room.riders.values()].some(r => r.draft > 0)) drafted++; }
  expect(human.v).toBeGreaterThan(7);
  for (const r of pack) { expect(r.v).toBeGreaterThan(5); expect(Number.isFinite(r.s)).toBe(true); }
  // Someone is riding near the human (a group formed), and somebody is drafting.
  const near = pack.filter(r => { const d = Math.abs(r.s - human.s); return Math.min(d, Math.PI * 1600 - d) < 60; });
  expect(near.length).toBeGreaterThan(0);
  // Somebody rides on a wheel for a good part of the ride.
  expect(drafted).toBeGreaterThan(300 / TICK_DT * .2);
  // Snapshots carry the pack.
  expect(sent.some(m => m.includes('"pack-0"'))).toBe(true);
  room.remove("human");
  expect(room.riders.size).toBe(0);
});

test("a keyboard rider who joins the steady pack rides in it: on a wheel, the pedal eased; Shift rides away", () => {
  const n = 64, length = Math.PI * 1600, controlPoints = Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2; return { x: Math.cos(a) * 800, y: 0, z: Math.sin(a) * 800 }; });
  const room = new Room({ closed: true, length, controlPoints, meta: { name: "test", seed: 1, weather: "sunny" } } as never);
  const human = room.add({ data: { id: "h" }, send() {}, readyState: 1 } as never, "me");
  const step = (room as unknown as { step(): void }).step.bind(room);
  let drafted = 0, seconds = 0, eased = 0;
  for (let t = 0; t < 600 / TICK_DT; t++) {
    human.pedal = 1; human.brake = 0; human.attack = false; human.inputAt = Date.now(); step();
    if (t * TICK_DT >= 120) { seconds++; if (human.draft > 0) { drafted++; if (human.power < 200) eased++; } }
  }
  // After the first two minutes (joining from a standing start), nearly always on a wheel, sitting in.
  expect(drafted / seconds).toBeGreaterThan(.8);
  expect(eased / drafted).toBeGreaterThan(.7);
  // An attack: past the wheel and off the front.
  const ahead = () => Math.min(...[...room.riders.values()].filter(r => r.pack).map(r => ((r.s - human.s) % length + length) % length));
  for (let t = 0; t < 20 / TICK_DT; t++) { human.pedal = 1; human.brake = 0; human.attack = true; human.inputAt = Date.now(); step(); }
  expect(human.power).toBeGreaterThan(400);
  expect(ahead()).toBeGreaterThan(20);
});

test("on a point-to-point route the pack waits for a human who hasn't set off, then rides with them and leaves at the finish", () => {
  const controlPoints = Array.from({ length: 40 }, (_, i) => ({ x: i * 25, y: 0, z: 0 }));
  const room = new Room({ closed: false, length: 975, controlPoints, meta: { name: "ab", seed: 1, weather: "sunny" } } as never);
  const sent: string[] = [];
  room.add({ data: { id: "h" }, send: (m: string) => sent.push(m), readyState: 1 } as never, "me");
  const step = (room as unknown as { step(): void }).step.bind(room), h = room.riders.get("h")!;
  const pack = () => [...room.riders.values()].filter(r => r.pack);
  // A minute without pedalling: the pack pulls up near and waits; the human hasn't moved.
  for (let t = 0; t < 60 / TICK_DT; t++) step();
  expect(pack().length).toBe(PACK.length);
  expect(Math.max(...pack().map(r => r.s))).toBeLessThan(400);
  expect(h.power).toBe(0);
  expect(h.s).toBe(0);
  // Riding: the pack rides with them and leaves at the finish.
  for (let t = 0; t < 400 / TICK_DT && pack().length; t++) { h.pedal = 1; h.brake = 0; h.inputAt = Date.now(); step(); }
  expect(pack().length).toBe(0);
  expect(sent.filter(m => m.includes('"t":"leave"')).length).toBe(PACK.length);
});

const loopRoom = () => {
  const n = 64, controlPoints = Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2; return { x: Math.cos(a) * 800, y: 0, z: Math.sin(a) * 800 }; });
  return new Room({ closed: true, length: Math.PI * 1600, controlPoints, meta: { name: "test", seed: 1, weather: "sunny" } } as never);
};
const human = (id: string) => { const sent: Record<string, unknown>[] = []; return { sent, ws: { data: { id }, send: (m: string) => sent.push(JSON.parse(m)), readyState: 1 } as never }; };
const packOf = (room: Room) => [...room.riders.values()].filter(r => r.pack);

test("a continued ride finds its pack where it rides, not back on the start line", () => {
  const room = loopRoom(), length = Math.PI * 1600;
  room.add(human("h").ws, "me", undefined, undefined, { s: 3000, lap: 2 });
  const pack = packOf(room);
  expect(pack.length).toBe(PACK.length);
  for (const r of pack) { const d = ((r.s - 3000) % length + length * 1.5) % length - length / 2; expect(Math.abs(d)).toBeLessThanOrEqual(140); }
  expect(pack.some(r => r.s < 3000)).toBe(true);
});

test("the pack is the choice of the room's first rider: none, easy, strong; the next rider's once they leave", () => {
  const room = loopRoom(), a = human("a"), b = human("b");
  room.add(a.ws, "Ana", undefined, undefined, undefined, "off");
  expect(packOf(room).length).toBe(0);
  expect(a.sent.filter(m => m.t === "pack").at(-1)).toEqual({ t: "pack", level: "off" });
  room.add(b.ws, "Bo", undefined, undefined, undefined, "strong");
  expect(packOf(room).length).toBe(0);
  expect(b.sent.filter(m => m.t === "pack").at(-1)).toEqual({ t: "pack", level: "off", host: "Ana" });
  // Ana asks for an easy pack: it gathers around her.
  room.handle(room.riders.get("a")!, { t: "pack", level: "easy" });
  expect(packOf(room).map(r => r.pack!.rider.ftp)).toEqual(PACK.map(p => Math.round(p.ftp * .8)));
  // Ana leaves: Bo's strong pack, the same riders where they were.
  const where = packOf(room).map(r => r.s);
  room.remove("a");
  expect(packOf(room).map(r => r.pack!.rider.ftp)).toEqual(PACK.map(p => Math.round(p.ftp * 1.25)));
  expect(packOf(room).map(r => r.s)).toEqual(where);
  expect(b.sent.at(-1)).toEqual({ t: "pack", level: "strong" });
  room.remove("b");
  expect(room.riders.size).toBe(0);
});

test("a pace partner holds its W/kg at the rider's weight, takes no draft, and a pack can't drag it faster", () => {
  const ride = (pack: "off" | "strong") => {
    const room = loopRoom(), a = human("a");
    room.add(a.ws, "Ana", undefined, undefined, undefined, pack, 62, 2.5);
    const step = (room as unknown as { step(): void }).step.bind(room);
    for (let t = 0; t < 120 / TICK_DT; t++) { const me = room.riders.get("a")!; me.pedal = 0; me.inputAt = Date.now(); step(); }
    return room.riders.get("pacer-a")!;
  };
  const alone = ride("off"), inPack = ride("strong");
  expect(alone.name).toBe("Pacer 2.5");
  expect(alone.power).toBeCloseTo(2.5 * 62, 6);
  expect(inPack.draft).toBe(0);
  expect(Math.abs(inPack.v - alone.v)).toBeLessThan(1e-9);
});

test("a pack at your level rides your W/kg, keeping its spread", async () => {
  const { PACK, PACK_WKG, packRider } = await import("./pack");
  const { riderFtp } = await import("@shared/protocol");
  // Mia: 240 W at 60 kg (4 W/kg). The pack's average rider sits at her W/kg; its spread stays.
  const riders = PACK.map((_, i) => packRider(i, "match", 240 / 60));
  const average = riders.reduce((a, r) => a + r.ftp / r.weightKg, 0) / riders.length;
  expect(average).toBeCloseTo(4, 1);
  riders.forEach((r, i) => expect(r.ftp / r.weightKg / (PACK[i].ftp / PACK[i].weightKg)).toBeCloseTo(4 / PACK_WKG, 2));
  // A steady pack is unchanged; an unknown FTP counts as 220 W.
  expect(packRider(0, "steady").ftp).toBe(PACK[0].ftp);
  expect(riderFtp(undefined)).toBe(220);
  expect(riderFtp(9999)).toBe(220);
  expect(riderFtp(251.6)).toBe(252);
});

// A racing bot kicks for the line, from 200-320 m out, at about twice its threshold and more: without
// it a bunch finish was always the human's (the bots rode the last metres at their flat pace).
test("a racing bot kicks for the line, on its reserve", () => {
  const far = settle({ racing: true, toLine: 2000 }, 10).power, kick = settle({ racing: true, toLine: 100 }, 5).power;
  expect(kick).toBeGreaterThan(PACK[0].ftp * 1.9);
  expect(kick).toBeGreaterThan(far * 2);
  // Out of the race (or before the line comes), no kick.
  expect(settle({ toLine: 100 }, 5).power).toBeLessThan(PACK[0].ftp * 1.1);
});

// A time trial gives no draft: a racing bot rides its own pace, not a wheel it gains nothing from
// (they sat on the human's and finished a second behind, whatever the human rode).
test("in a time trial a racing bot rides its own pace, not the wheel ahead", () => {
  const wheel = { wheelAhead: 3, wheelSpeed: 14, hold: () => 400 };
  expect(settle({ racing: true, ...wheel }).power).toBeGreaterThan(PACK[0].ftp * 1.3);
  const own = settle({ racing: true, tt: true, toLine: 5000, ...wheel }).power;
  expect(own).toBeGreaterThan(PACK[0].ftp * .93); expect(own).toBeLessThan(PACK[0].ftp * 1.01);
});

// Off the back of the bots' lead a racing bot chases at its own race pace: alone it rode the bunch's
// easy pace, and on a fading wheel it held that wheel, finishing slower than it time-trials (the
// strongest bot 64 s down on Dune Rollers behind the weakest).
test("a racing bot off the back of the bots' lead chases at its own pace, alone or round a fading wheel", () => {
  const alone = settle({ racing: true, toLine: 5000 }).power, chasing = settle({ racing: true, toLine: 5000, chase: true }).power;
  expect(alone).toBeLessThan(PACK[0].ftp * .9);
  expect(chasing).toBeGreaterThan(PACK[0].ftp * .93); expect(chasing).toBeLessThan(PACK[0].ftp * 1.01);
  const fading = { wheelAhead: 2.5, wheelSpeed: 6, hold: () => 120 };
  expect(settle({ racing: true, toLine: 5000, ...fading }).power).toBeLessThan(130);
  expect(settle({ racing: true, toLine: 5000, chase: true, ...fading }).power).toBeGreaterThan(PACK[0].ftp * .93);
  // A wheel faster than its own pace: still held (in the draft, as the bunch rides).
  expect(settle({ racing: true, toLine: 5000, chase: true, wheelAhead: 3, wheelSpeed: 14, hold: () => 400 }).power).toBeGreaterThan(PACK[0].ftp * 1.3);
});

// The bunch waits for a person off its back, and a bot on that person's wheel (its draft's leader
// bonus) is no sign they are in it: read so, the front rode on (on long routes kilometres apart,
// never regrouping). A slow climber (under 2 m/s) is riding, not stopped: the bots braked and stood.
test("the bunch waits for a person off its back even with a bot on their wheel; a slow climber isn't stopped", () => {
  const n = 64, controlPoints = Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2; return { x: Math.cos(a) * 1500, y: 0, z: Math.sin(a) * 1500 }; });
  const front = (onWheel: boolean, humanV = 8) => {
    const room = new Room({ closed: true, length: Math.PI * 3000, controlPoints, meta: { name: "test", seed: 1, weather: "sunny" } } as never);
    const human = room.add({ data: { id: "human" }, send: () => {}, readyState: 1 } as never, "me", undefined, undefined, { s: 100, lap: 0 }, "steady", 75);
    const pack = [...room.riders.values()].filter(r => r.pack);
    // The front 40 m up the road, one bot on the person's wheel (or far off), the rest far away.
    pack.forEach((r, i) => { r.s = i === 0 ? 140 : i === 1 && onWheel ? 98 : 3000 + i * 100; r.v = 8; });
    human.v = humanV; human.draft = onWheel ? 5 : 0;
    const drive = (room as unknown as { drivePack(): void }).drivePack.bind(room);
    for (let k = 0; k < 120; k++) drive();
    return pack[0];
  };
  // Eased alike with or without a bot on the person's wheel (it rode on at its pace).
  expect(Math.abs(front(true).wattOverride! - front(false).wattOverride!)).toBeLessThan(1);
  // A person climbing at 1.5 m/s 40 m back: riding (no bot pulls up), as one at 0.3 m/s is not.
  expect(front(false, 1.5).brake).toBe(0);
  expect(front(false, .3).brake).toBeGreaterThan(0);
});
